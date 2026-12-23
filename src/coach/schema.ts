// SPDX-License-Identifier: GPL-3.0-only
import type { DatabaseSync } from 'node:sqlite'

// Keep the v1 definitions intact. Both fresh installs and upgrades append the
// same trusted columns, so backups never supply DDL to the live database.
export const coachColumns = {
  coach_messages: [
    'reuse INTEGER NOT NULL DEFAULT 0 CHECK(reuse IN (-1, 0, 1))',
    'reply_to INTEGER',
    'citations_json TEXT',
    'proposal_json TEXT',
  ],
  coach_memories: [
    "sources_json TEXT NOT NULL DEFAULT '[]'",
    'observed_at INTEGER NOT NULL DEFAULT 0',
    'usable INTEGER NOT NULL DEFAULT 0',
  ],
  data_practices: ['coach_allowed INTEGER NOT NULL DEFAULT 1'],
}

export function ensureCoachSchema(db: DatabaseSync): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS coach_threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL,
        title TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        problem_id TEXT,
        vp_id TEXT
      );
      CREATE INDEX IF NOT EXISTS coach_threads_scope_idx
        ON coach_threads(scope_key, updated_at DESC);
      CREATE TABLE IF NOT EXISTS coach_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id INTEGER NOT NULL,
        scope_key TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        problem_id TEXT,
        vp_id TEXT,
        practice_id INTEGER,
        choices_json TEXT,
        session_json TEXT,
        source TEXT,
        tools_json TEXT,
        notice TEXT,
        contest_json TEXT,
        memory_updates_json TEXT,
        FOREIGN KEY(thread_id) REFERENCES coach_threads(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS coach_messages_thread_idx
        ON coach_messages(scope_key, thread_id, id);
    `)
    db.exec(`
      CREATE TABLE IF NOT EXISTS coach_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_thread_id INTEGER,
        source_problem_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS coach_memories_scope_idx
        ON coach_memories(scope_key, updated_at DESC, id DESC);
    `)
  const columns = (name: string) => new Set(db.prepare(`PRAGMA table_info(${name})`).all().map(row => row.name))
  if (!columns('coach_messages').has('memory_updates_json')) {
    db.exec('ALTER TABLE coach_messages ADD COLUMN memory_updates_json TEXT')
  }
  for (const [name, fields] of Object.entries(coachColumns)) {
    const existing = columns(name)
    if (!existing.size) continue
    for (const field of fields) {
      if (!existing.has(field.split(' ')[0])) db.exec(`ALTER TABLE ${name} ADD COLUMN ${field}`)
    }
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS coach_messages_recall_idx
      ON coach_messages(scope_key, reuse, role, id);
    CREATE INDEX IF NOT EXISTS coach_messages_reply_idx
      ON coach_messages(scope_key, reply_to);
    CREATE TABLE IF NOT EXISTS coach_privacy (
      scope_key TEXT PRIMARY KEY,
      history_enabled INTEGER NOT NULL DEFAULT 0,
      review_cursor INTEGER NOT NULL DEFAULT 0,
      assistant_cutoff INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS coach_exclusions (
      fingerprint TEXT PRIMARY KEY
    );
  `)
}
