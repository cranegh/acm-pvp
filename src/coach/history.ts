// SPDX-License-Identifier: GPL-3.0-only
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { parseProblem } from '../data/identity'
import { formatLocalDateTime, parseLocalDateTime } from '../shared/time'
import type { MessageSource } from './api'
import { isHidden, mentionsHidden } from './blind'
import { declinesRecording, explicitProblems, mentionedTopics } from './language'
import { sameTopic } from './tags'
import { reviewDate } from './schedule'

export const paging = {
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(20).optional(),
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export const dates = { start: day.optional(), end: day.optional() }
export const historyQuery = z.strictObject({
  q: z.string().trim().max(160).optional(),
  keywords: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  topic: z.string().trim().max(80).optional(),
  problemId: z.string().trim().max(160).optional(),
  ...dates, ...paging,
})
export const conversationQuery = z.strictObject({
  messageId: z.number().int().positive(),
  radius: z.number().int().min(0).max(6).optional(),
  offset: z.number().int().nonnegative().optional(),
})

export function dateBounds({start, end}: {start?: string; end?: string}) {
  const first = start ? parseLocalDateTime(start + 'T00:00') : 0
  const last = end ? parseLocalDateTime(end + 'T23:59:59') : Number.MAX_SAFE_INTEGER
  if (first === null || last === null || first > last) throw new Error('请提供有效、顺序正确的本地日期。')
  return { first, last }
}

export interface HistoryEntry extends MessageSource {
  role: 'user' | 'assistant'
  text: string
  date: string
}

export function sourceOf(entry: MessageSource): MessageSource {
  const { threadId, messageId, createdAt, problemId, relatedIds } = entry
  return { threadId, messageId, createdAt, ...(problemId ? { problemId } : {}),
    ...(relatedIds?.length ? { relatedIds } : {}) }
}

function excerpt(entry: HistoryEntry, start: number, size: number) {
  const end = start + size
  const { relatedIds: _, ...item } = entry
  return { ...item, text: item.text.slice(start, end), offset: start, nextOffset: item.text.length > end ? end : undefined }
}

const columns = 'id,thread_id,role,content,created_at,problem_id,source,practice_id,session_json,choices_json,reply_to'
const normalize = (s: string) => s.normalize('NFKC').toLowerCase()
type Row = Record<string, unknown>

/** All model-facing reads go through this single per-turn, account-bound view. */
export class CoachHistory {
  readonly sources = new Map<number, MessageSource>()
  readonly hits = new Map<number, MessageSource>()

  constructor(
    private readonly db: DatabaseSync,
    readonly scope: string,
    readonly current: MessageSource,
    readonly hidden: Set<string>,
    readonly latestBlind: number,
    readonly enabled: boolean,
  ) {}

  expose(entry: MessageSource, hit = false) {
    const source = sourceOf(entry)
    this.sources.set(source.messageId, source)
    if (hit) this.hits.set(source.messageId, source)
  }

  private visible(row: Row): HistoryEntry | undefined {
    const text = String(row.content)
    const problemId = typeof row.problem_id === 'string' ? row.problem_id : undefined
    if (isHidden(this.hidden, problemId) || mentionsHidden(this.hidden, text)) return
    if (row.role === 'user') {
      if (declinesRecording(text)) return
    } else if (row.source !== 'model' || row.session_json || row.choices_json || row.practice_id ||
        Number(row.created_at) <= this.latestBlind) return
    const createdAt = Number(row.created_at)
    return {
      threadId: Number(row.thread_id), messageId: Number(row.id), createdAt, date: formatLocalDateTime(createdAt),
      role: row.role === 'user' ? 'user' : 'assistant', problemId, text, relatedIds: explicitProblems(text),
    }
  }

  private *rows(filter: string, params: (string | number)[], order: 'ASC' | 'DESC', by: 'id' | 'time' = 'id'): Generator<HistoryEntry> {
    const orderBy = by === 'time' ? `created_at ${order}, id ${order}` : `id ${order}`
    const rows = this.db.prepare(`SELECT ${columns} FROM coach_messages m
      WHERE scope_key=? AND reuse=1 AND id<? AND (? OR thread_id=?) AND ${filter}
      ORDER BY ${orderBy}`).iterate(this.scope, this.current.messageId, Number(this.enabled), this.current.threadId, ...params)
    for (const row of rows) {
      const entry = this.visible(row)
      if (entry) yield entry
    }
  }

  recent() {
    return this.rows('thread_id=?', [this.current.threadId], 'DESC')
  }

  search(input: z.infer<typeof historyQuery>, expose = true) {
    const { first, last } = dateBounds(input)
    const problem = input.problemId ? parseProblem(input.problemId) : undefined
    if (input.problemId && !problem) throw new Error('题号无效。')
    const terms = [input.q, ...input.keywords ?? []].filter((s): s is string => !!s).map(normalize)
    const items: ReturnType<typeof excerpt>[] = []
    const {offset = 0, limit = 6} = input
    let skipped = 0
    const rows = this.rows("role='user' AND created_at BETWEEN ? AND ?", [first, last], 'DESC')
    for (const entry of rows) {
      if (problem && ![entry.problemId, ...entry.relatedIds ?? []].some(id => id && parseProblem(id)?.canonicalId === problem.canonicalId)) continue
      if (input.topic && !mentionedTopics(entry.text).some(tag => sameTopic(tag, input.topic!))) continue
      const clean = normalize(entry.text)
      const match = terms.length ? terms.map(term => clean.indexOf(term)).find(index => index >= 0) : 0
      if (match === undefined || skipped++ < offset) continue
      if (items.length >= limit) return { items, nextOffset: offset + limit }
      if (expose) this.expose(entry, true)
      items.push(excerpt(entry, Math.max(0, match - 120), 480))
    }
    return { items, nextOffset: undefined }
  }

  read({messageId, radius = 2, offset = 0}: z.infer<typeof conversationQuery>) {
    const source = this.sources.get(messageId)
    if (!source || source.messageId === this.current.messageId) throw new Error('请先查找获准引用的历史消息。')
    const rows = (side: 'before' | 'after') => {
      const result: HistoryEntry[] = []
      const before = side === 'before'
      for (const item of this.rows(`thread_id=? AND id${before ? '<=' : '>'}?`, [source.threadId, messageId], before ? 'DESC' : 'ASC')) {
        if (result.length >= radius * 2 + Number(before)) break
        result.push(item)
      }
      return result
    }
    const before = rows('before')
    if (before[0]?.messageId !== messageId) throw new Error('原话已不可用。')
    return { items: [...before.reverse(), ...rows('after')].map(entry => {
      this.expose(entry, entry.role === 'user')
      return entry.messageId === messageId ? excerpt(entry, offset, 4000) : excerpt(entry, 0, 600)
    }) }
  }

  reviewBatch() {
    if (!this.enabled) return []
    const cursor = Number(this.db.prepare('SELECT review_cursor FROM coach_privacy WHERE scope_key=?').get(this.scope)?.review_cursor ?? 0)
    // The cursor stores the last processed message id. Use that row's event
    // time as the timeline anchor so batches follow created_at even when ids
    // were inserted out of chronological order.
    const anchor = cursor > 0
      ? this.db.prepare('SELECT created_at FROM coach_messages WHERE scope_key=? AND id=?').get(this.scope, cursor)
      : undefined
    const reply = `EXISTS (
      SELECT 1 FROM coach_messages a WHERE a.scope_key=m.scope_key AND a.thread_id=m.thread_id
      AND a.reply_to=m.id AND a.role='assistant')`
    const after = anchor
      ? { filter: `role='user' AND (created_at>? OR (created_at=? AND id>?)) AND ${reply}`,
          params: [Number(anchor.created_at), Number(anchor.created_at), cursor] }
      : { filter: `role='user' AND id>? AND ${reply}`, params: [cursor] }
    const batch: HistoryEntry[] = []
    for (const row of this.rows(after.filter, after.params, 'ASC', 'time')) {
      batch.push(row)
      if (batch.length >= 12) break
    }
    if (!batch.length) return []
    const latest = batch.at(-1)!
    if (batch.length < 8 && latest.threadId === this.current.threadId &&
        this.current.createdAt - latest.createdAt < 6 * 3600 && batch.every(row => row.threadId === latest.threadId)) return []
    return batch
  }

  advanceReview(id: number) {
    this.db.prepare('UPDATE coach_privacy SET review_cursor=? WHERE scope_key=? AND history_enabled=1')
      .run(id, this.scope)
  }

  memoryAvailable(id: number) {
    return !!this.db.prepare('SELECT 1 FROM coach_memories WHERE scope_key=? AND id=? AND usable=1')
      .get(this.scope, id)
  }
}

export function datedSource(source: MessageSource) {
  return { messageId: source.messageId, threadId: source.threadId, date: reviewDate(source.createdAt) }
}
