// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export function atomic<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('SAVEPOINT coach_change')
  try {
    const result = operation()
    db.exec('RELEASE coach_change')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO coach_change; RELEASE coach_change')
    throw error
  }
}

export function historyEnabled(db: DatabaseSync, scope: string): boolean {
  return db.prepare('SELECT history_enabled FROM coach_privacy WHERE scope_key=?').get(scope)?.history_enabled === 1
}

// Keep only digests of revoked versions so a restore cannot silently resurrect
// them. IDs alone can collide after a restore or import from another device.
const records = {
  coach_messages: 'id, scope_key, created_at, content',
  coach_memories: 'id, scope_key, created_at, content, tags_json',
  data_practices: 'id, platform, account, occurred_at, text, insight, mistakes, assistance, outcome, minutes',
}
type Table = keyof typeof records
function fingerprint(table: Table, row: Record<string, unknown>) {
  return createHash('sha256').update(JSON.stringify([table, ...Object.values(row)])).digest('hex')
}

export function blockVersion(db: DatabaseSync, table: Table, id: number) {
  const row = db.prepare(`SELECT ${records[table]} FROM ${table} WHERE id=?`).get(id)
  if (row) db.prepare('INSERT OR IGNORE INTO coach_exclusions VALUES(?)').run(fingerprint(table, row))
}

// An answer can paraphrase anything the model saw, including an older answer.
// Drop derived text conservatively. Other original user messages remain usable.
export function invalidateReplies(db: DatabaseSync, scope: string) {
  db.prepare(`INSERT INTO coach_privacy(scope_key,assistant_cutoff)
    SELECT ?,coalesce(max(id),0) FROM coach_messages WHERE scope_key=? AND role='assistant'
    ON CONFLICT(scope_key) DO UPDATE SET assistant_cutoff=max(assistant_cutoff,excluded.assistant_cutoff)`).run(scope, scope)
  db.prepare(`UPDATE coach_messages SET reuse=-1, proposal_json=NULL
    WHERE scope_key=? AND role='assistant' AND (reuse=1 OR proposal_json IS NOT NULL)`).run(scope)
}

export function revokeMessages(db: DatabaseSync, scope: string, ids: number[], mutePractice = true) {
  if (!ids.length) return
  const list = JSON.stringify(ids)
  const rows = db.prepare(`SELECT id,practice_id FROM coach_messages WHERE scope_key=? AND role='user'
    AND id IN (SELECT value FROM json_each(?))`).all(scope, list)
  for (const row of rows) {
    blockVersion(db, 'coach_messages', Number(row.id))
    if (mutePractice && typeof row.practice_id === 'number') {
      blockVersion(db, 'data_practices', row.practice_id)
      db.prepare('UPDATE data_practices SET coach_allowed=0 WHERE id=?').run(row.practice_id)
    }
  }
  db.prepare(`UPDATE coach_messages SET reuse=-1 WHERE scope_key=? AND id IN (SELECT value FROM json_each(?))`).run(scope, list)
  const derived = db.prepare(`SELECT id FROM coach_memories WHERE scope_key=? AND usable=1 AND EXISTS (
    SELECT 1 FROM json_each(sources_json) s WHERE s.value ->> 'messageId' IN (SELECT value FROM json_each(?)))`).all(scope, list)
  for (const { id } of derived) {
    blockVersion(db, 'coach_memories', Number(id))
    db.prepare('UPDATE coach_memories SET usable=-1 WHERE id=?').run(id)
  }
  invalidateReplies(db, scope)
}

/** Deactivated mixed memories may be rebuilt only from source messages that
 * are still allowed. Revoked sources stay hidden behind reuse=-1. */
export function memoryRebuildCandidates(db: DatabaseSync, scope: string) {
  const allowed = db.prepare(`SELECT 1 FROM coach_messages
    WHERE scope_key=? AND id=? AND role='user' AND reuse=1`)
  const rows = db.prepare("SELECT id,sources_json FROM coach_memories WHERE scope_key=? AND usable=-1").all(scope)
  const result: { id: number; sourceIds: number[] }[] = []
  for (const row of rows) {
    let parsed: unknown
    try { parsed = JSON.parse(String(row.sources_json)) } catch { continue }
    if (!Array.isArray(parsed)) continue
    const sourceIds = [...new Set(parsed.map(item =>
      item && typeof item === 'object' ? Number((item as {messageId?: unknown}).messageId) : NaN)
      .filter(id => Number.isSafeInteger(id) && id > 0 && allowed.get(scope, id)))]
    if (sourceIds.length) result.push({ id: Number(row.id), sourceIds })
  }
  return result
}

/** Drop already reprocessed or still-revoked source pointers from a disabled
 * memory so the same rebuild is not requested again. */
export function consumeRebuildSources(db: DatabaseSync, scope: string,
  ids: number[], covered: ReadonlySet<number>) {
  if (!ids.length) return
  const allowed = db.prepare(`SELECT 1 FROM coach_messages
    WHERE scope_key=? AND id=? AND role='user' AND reuse=1`)
  for (const id of ids) {
    const row = db.prepare("SELECT sources_json FROM coach_memories WHERE scope_key=? AND id=? AND usable=-1").get(scope, id)
    if (!row) continue
    let parsed: unknown
    try { parsed = JSON.parse(String(row.sources_json)) } catch { parsed = [] }
    const list = Array.isArray(parsed) ? parsed : []
    const keep = list.filter(item => {
      if (!item || typeof item !== 'object') return false
      const messageId = Number((item as {messageId?: unknown}).messageId)
      return Number.isSafeInteger(messageId) && !covered.has(messageId) && !!allowed.get(scope, messageId)
    })
    db.prepare('UPDATE coach_memories SET sources_json=? WHERE scope_key=? AND id=? AND usable=-1')
      .run(JSON.stringify(keep), scope, id)
  }
}

// Also runs when editing from the problem/history page instead of the coach.
export function practiceChanging(db: DatabaseSync, id: number) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='coach_privacy'").get()) return
  blockVersion(db, 'data_practices', id)
  const sources = db.prepare("SELECT id,scope_key FROM coach_messages WHERE role='user' AND practice_id=?").all(id)
  for (const row of sources) revokeMessages(db, String(row.scope_key), [Number(row.id)], false)
  // A practice can be part of profiles for several overlapping account sets.
  for (const row of db.prepare("SELECT DISTINCT scope_key FROM coach_messages WHERE role='assistant' AND reuse=1").all()) {
    invalidateReplies(db, String(row.scope_key))
  }
}

export function privacyBeforeRestore(db: DatabaseSync) {
  return {
    exclusions: db.prepare('SELECT fingerprint FROM coach_exclusions').all(),
    cutoffs: db.prepare('SELECT scope_key,assistant_cutoff FROM coach_privacy WHERE assistant_cutoff>0').all(),
  }
}

export function applyRestorePrivacy(db: DatabaseSync, prior: ReturnType<typeof privacyBeforeRestore>) {
  const insert = db.prepare('INSERT OR IGNORE INTO coach_exclusions VALUES(?)')
  for (const row of prior.exclusions) insert.run(row.fingerprint)
  const blocked = new Set(db.prepare('SELECT fingerprint FROM coach_exclusions').all().map(r => r.fingerprint))
  if (blocked.size) {
    for (const table of Object.keys(records) as Table[]) {
      const field = { coach_messages: 'reuse=-1', coach_memories: 'usable=-1', data_practices: 'coach_allowed=0' }[table]
      const disable = db.prepare(`UPDATE ${table} SET ${field} WHERE id=?`)
      for (const row of db.prepare(`SELECT ${records[table]} FROM ${table}`).iterate()) {
        if (blocked.has(fingerprint(table, row))) disable.run(row.id)
      }
    }
  }
  for (const { scope_key, assistant_cutoff } of prior.cutoffs) {
    db.prepare(`INSERT INTO coach_privacy(scope_key,assistant_cutoff) VALUES(?,?)
      ON CONFLICT(scope_key) DO UPDATE SET assistant_cutoff=max(assistant_cutoff,excluded.assistant_cutoff)`).run(scope_key, assistant_cutoff)
  }
  db.exec(`
    UPDATE coach_privacy SET history_enabled=0;
    UPDATE coach_messages SET reuse=-1,proposal_json=NULL WHERE role='assistant' AND
      id <= (SELECT assistant_cutoff FROM coach_privacy WHERE scope_key=coach_messages.scope_key);
    UPDATE coach_memories SET usable=-1 WHERE EXISTS (
      SELECT 1 FROM json_each(sources_json) s WHERE NOT EXISTS (
        SELECT 1 FROM coach_messages m WHERE m.scope_key=coach_memories.scope_key
        AND m.id=s.value ->> 'messageId' AND m.role='user' AND m.reuse=1));
  `)
}
