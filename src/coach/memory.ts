// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core'
import type { CoachMemory, CoachMemoryUpdate, MessageSource } from './api'
import { z } from 'zod'
import { atomic, blockVersion, invalidateReplies, revokeMessages } from './privacy'
import { mentionsHidden, visibleMemory } from './blind'
import { canonicalTag } from './tags'

type Row = Record<string, unknown>

export function normalizeMemoryContent(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim()
}

export function normalizeMemoryTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = canonicalTag(item.trim()).slice(0, 24)
    if (!clean || seen.has(clean.toLowerCase())) continue
    seen.add(clean.toLowerCase())
    result.push(clean)
    if (result.length >= 5) break
  }
  return result
}

function dedupKey(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[。.]$/, '')
}

function parseTags(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    return normalizeMemoryTags(JSON.parse(raw))
  } catch {
    return []
  }
}

function asMemory(row: Row): CoachMemory {
  const item: CoachMemory = {
    id: Number(row.id),
    sources: JSON.parse(String(row.sources_json)) as MessageSource[],
    observedAt: Number(row.observed_at || row.updated_at),
    ...(row.usable !== 1 ? {localOnly: true} : {}),
    content: String(row.content),
    tags: parseTags(row.tags_json),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
  if (typeof row.source_thread_id === 'number' && Number.isFinite(row.source_thread_id)) {
    item.sourceThreadId = row.source_thread_id
  }
  if (typeof row.source_problem_id === 'string' && row.source_problem_id) {
    item.sourceProblemId = row.source_problem_id
  }
  return item
}

const memoryFields = {
  content: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1).max(24)).max(5).optional(),
}
const manualInput = z.strictObject({ id: z.number().int().positive().optional(), ...memoryFields })
const evidence = z.array(z.number().int().positive()).min(1)
export const addMemory = z.strictObject({ content: memoryFields.content, sourceMessageIds: evidence })
export const changeMemory = addMemory.extend({ id: z.number().int().positive(), correction: z.boolean().optional() })
export type MemoryWrite = z.infer<typeof addMemory> | z.infer<typeof changeMemory>

interface WriteAccess {
  scope: string
  hidden: ReadonlySet<string>
  /** Only sources and memories actually supplied in this request can be used. */
  sources: Map<number, MessageSource>
  known: Set<number>
  at: number
  review?: boolean
}

function newest(sources: MessageSource[]) {
  return sources.reduce((latest, source) => source.createdAt > latest.createdAt ||
    (source.createdAt === latest.createdAt && source.messageId > latest.messageId) ? source : latest)
}

export class CoachMemoryStore {
  constructor(private readonly db: AppContext['db']) {}

  list(scope: string, includeLocal = false): CoachMemory[] {
    const rows = this.db.prepare(`
      SELECT * FROM coach_memories WHERE scope_key=? AND (usable=1 OR (usable=0 AND ?))
      ORDER BY updated_at DESC, id DESC`).all(scope, Number(includeLocal))
    return rows.map(asMemory)
  }

  get(scope: string, id: number): CoachMemory | undefined {
    const row = this.db.prepare('SELECT * FROM coach_memories WHERE scope_key=? AND id=? AND usable>=0').get(scope, id)
    return row ? asMemory(row) : undefined
  }

  private put(scope: string, input: z.infer<typeof manualInput>, sources: MessageSource[], at: number,
    previous?: CoachMemory, preserveMeta = false): CoachMemory {
    const latest = sources.length ? newest(sources) : undefined
    const threadId = preserveMeta
      ? previous?.sourceThreadId ?? latest?.threadId ?? null
      : latest?.threadId ?? previous?.sourceThreadId ?? null
    const problemId = preserveMeta
      ? previous?.sourceProblemId ?? latest?.problemId ?? null
      : latest?.problemId ?? previous?.sourceProblemId ?? null
    const observedAt = preserveMeta
      ? previous?.observedAt ?? latest?.createdAt ?? at
      : latest?.createdAt ?? previous?.observedAt ?? at
    const fields = [normalizeMemoryContent(input.content), JSON.stringify(normalizeMemoryTags(input.tags)),
      JSON.stringify(sources), threadId, problemId, observedAt, at]
    let id = input.id
    if (id !== undefined) {
      this.db.prepare(`UPDATE coach_memories SET content=?, tags_json=?, sources_json=?,
        source_thread_id=?, source_problem_id=?, observed_at=?, updated_at=?, usable=1
        WHERE scope_key=? AND id=?`).run(...fields, scope, id)
    } else {
      id = Number(this.db.prepare(`INSERT INTO coach_memories(content,tags_json,sources_json,
        source_thread_id,source_problem_id,observed_at,updated_at,usable,scope_key,created_at)
        VALUES(?,?,?,?,?,?,?,1,?,?)`).run(...fields, scope, at).lastInsertRowid)
    }
    return this.get(scope, id)!
  }

  private retire(scope: string, memory: CoachMemory) {
    blockVersion(this.db, 'coach_memories', memory.id)
    if (memory.sources.length) revokeMessages(this.db, scope, memory.sources.map(s => s.messageId))
    else invalidateReplies(this.db, scope)
  }

  save(scope: string, input: z.infer<typeof manualInput>, at: number): CoachMemory {
    const parsed = manualInput.safeParse(input)
    if (!parsed.success) throw new Error('请检查记忆内容、标签和编号。')
    return atomic(this.db, () => {
      const value = parsed.data
      if (value.id !== undefined) {
        const old = this.get(scope, value.id)
        if (!old) throw new Error('记忆不存在，或不属于当前账号。')
        value.tags ??= old.tags
        // A manual edit supersedes the text but keeps the original event time
        // and allowed provenance chain. Do not revoke those source messages.
        const keep = old.sources.filter(source => this.db.prepare(`SELECT 1 FROM coach_messages
          WHERE scope_key=? AND id=? AND role='user' AND reuse=1 AND thread_id=? AND created_at=?`)
          .get(scope, source.messageId, source.threadId, source.createdAt))
        blockVersion(this.db, 'coach_memories', old.id)
        return this.put(scope, value, keep, at, old, true)
      }
      return this.put(scope, value, [], at)
    })
  }

  remove(scope: string, id: number): boolean {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('记忆编号无效。')
    return atomic(this.db, () => {
      const old = this.get(scope, id)
      if (!old) return false
      this.retire(scope, old)
      this.db.prepare('DELETE FROM coach_memories WHERE scope_key=? AND id=?').run(scope, id)
      return true
    })
  }

  apply(items: MemoryWrite[], access: WriteAccess): CoachMemoryUpdate[] {
    const { scope, hidden, known, at } = access
    return atomic(this.db, () => {
      const updates: CoachMemoryUpdate[] = []
      const all = this.list(scope).filter(m => visibleMemory(hidden, m))
      const byContent = new Map(all.map(m => [dedupKey(m.content), m.id]))
      const written = new Set<number>()
      for (const item of items) {
        const id = 'id' in item ? item.id : undefined
        const old = id === undefined ? undefined : this.get(scope, id)
        if (id !== undefined && (!known.has(id) || !old || old.localOnly || !visibleMemory(hidden, old))) {
          throw new Error('记忆不可用，请先查询当前记忆。')
        }
        const sources = [...new Set(item.sourceMessageIds)].map(messageId => {
          const source = access.sources.get(messageId)
          const row = this.db.prepare(`SELECT 1 FROM coach_messages WHERE scope_key=? AND id=?
            AND role='user' AND reuse=1 AND thread_id=? AND created_at=?`)
          if (!source || !row.get(scope, messageId, source.threadId, source.createdAt)) throw new Error('原话来源无效。')
          return source
        })
        const content = normalizeMemoryContent(item.content)
        const tags = old?.tags ?? []
        if (!dedupKey(content) || mentionsHidden(hidden, [content, ...tags].join(' '))) throw new Error('记忆内容无效。')
        const collision = byContent.get(dedupKey(content))
        if (collision !== undefined && collision !== id) continue
        const latest = newest(sources)
        if (old) {
          const previousId = old.sources.length ? newest(old.sources).messageId : 0
          // Arrival time is not event time. Never let a delayed review revert a
          // manual correction or the result of a newer user report.
          if (written.has(old.id) || latest.createdAt < old.observedAt ||
              (latest.createdAt === old.observedAt && (latest.messageId < previousId ||
                (access.review && latest.messageId === previousId)))) continue
          if (dedupKey(old.content) === dedupKey(content)) continue
          byContent.delete(dedupKey(old.content))
          if ('correction' in item && item.correction && !access.review) {
            if (old.sources.some(source => item.sourceMessageIds.includes(source.messageId))) throw new Error('更正时请引用新的原话。')
            this.retire(scope, old)
          } else {
            for (const source of old.sources) if (!item.sourceMessageIds.includes(source.messageId)) sources.push(source)
            blockVersion(this.db, 'coach_memories', old.id)
          }
        }
        const saved = this.put(scope, { id, content, tags }, sources, at)
        written.add(saved.id)
        byContent.set(dedupKey(content), saved.id)
        updates.push({ id: saved.id, content: saved.content, action: old ? 'update' : 'add' })
      }
      return updates
    })
  }
}
