// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core'
import type { Practice, Problem } from '../data/api'
import type { CoachMemory, CoachMemoryUpdate } from './api'
import { declinesRecording, inferPatterns, mentionedTopics } from './language'
import { blindProblems, isHidden, mentionsHidden, visibleMemory, visiblePractice } from './blind'
import { canonicalTag } from './tags'

export const MAX_MEMORY_LENGTH = 60
export const MAX_COACH_MEMORIES = 20
export const MAX_DISTILL_OPS = 2

type Row = Record<string, unknown>

export function normalizeMemoryContent(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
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
  return value.normalize('NFKC').toLowerCase().replace(/[\s，。、；：！？,.;:!?'"“”‘’()（）\[\]【】-]/g, '')
}

function isNearDuplicate(a: string, b: string): boolean {
  const ka = dedupKey(a)
  const kb = dedupKey(b)
  if (!ka || !kb) return false
  if (ka === kb) return true
  const shorter = ka.length <= kb.length ? ka : kb
  const longer = ka.length <= kb.length ? kb : ka
  return shorter.length >= 8 && longer.includes(shorter)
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

export class CoachMemoryStore {
  constructor(private readonly db: AppContext['db']) {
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
  }

  list(scope: string): CoachMemory[] {
    const rows = this.db.prepare(
      'SELECT * FROM coach_memories WHERE scope_key = ? ORDER BY updated_at DESC, id DESC',
    ).all(scope) as unknown as Row[]
    return rows.map(asMemory)
  }

  get(scope: string, id: number): CoachMemory | undefined {
    const row = this.db.prepare(
      'SELECT * FROM coach_memories WHERE scope_key = ? AND id = ?',
    ).get(scope, id) as unknown as Row | undefined
    return row ? asMemory(row) : undefined
  }

  private enforceCap(scope: string): void {
    const rows = this.db.prepare(
      'SELECT id FROM coach_memories WHERE scope_key = ? ORDER BY updated_at DESC, id DESC',
    ).all(scope) as unknown as { id: number }[]
    if (rows.length <= MAX_COACH_MEMORIES) return
    const drop = this.db.prepare('DELETE FROM coach_memories WHERE scope_key = ? AND id = ?')
    for (const row of rows.slice(MAX_COACH_MEMORIES)) drop.run(scope, row.id)
  }

  save(
    scope: string,
    input: {
      id?: number
      content: string
      tags?: string[]
      sourceThreadId?: number
      sourceProblemId?: string
      at: number
    },
  ): CoachMemory {
    const content = normalizeMemoryContent(input.content)
    if (!content) throw new Error('记忆内容不能为空。')
    if (content.length > MAX_MEMORY_LENGTH) {
      throw new Error(`单条记忆不能超过 ${MAX_MEMORY_LENGTH} 个字符。`)
    }
    const tags = normalizeMemoryTags(input.tags ?? [])
    if (input.id !== undefined) {
      if (!Number.isSafeInteger(input.id) || input.id <= 0) throw new Error('记忆编号无效。')
      const existing = this.get(scope, input.id)
      if (!existing) throw new Error('记忆不存在，或不属于当前账号。')
      this.db.prepare(`
        UPDATE coach_memories
        SET content = ?, tags_json = ?, updated_at = ?
        WHERE scope_key = ? AND id = ?
      `).run(content, JSON.stringify(tags), input.at, scope, input.id)
      return this.get(scope, input.id)!
    }
    const result = this.db.prepare(`
      INSERT INTO coach_memories(
        scope_key, content, tags_json, source_thread_id, source_problem_id, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?)
    `).run(
      scope,
      content,
      JSON.stringify(tags),
      input.sourceThreadId ?? null,
      input.sourceProblemId ?? null,
      input.at,
      input.at,
    )
    this.enforceCap(scope)
    return this.get(scope, Number(result.lastInsertRowid))!
  }

  remove(scope: string, id: number): boolean {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('记忆编号无效。')
    const info = this.db.prepare(
      'DELETE FROM coach_memories WHERE scope_key = ? AND id = ?',
    ).run(scope, id)
    return info.changes > 0
  }
}

export interface RecalledNote {
  id: number
  problemId: string
  text: string
  assistance: Practice['assistance']
  outcome: Practice['outcome']
  minutes: number | null
  updatedAt: number
  matchReasons: string[]
}

function queryKeywords(text: string): string[] {
  const tokens = text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[\s，。、；：！？,.;:!?'"“”‘’()（）\[\]【】/\\|]+/)
    .filter(token => token.length >= 2 && !/^\d+$/.test(token))
  return [...new Set(tokens)].slice(0, 12)
}

export function recallSelfReports(
  practices: Practice[],
  problems: Problem[],
  options: {
    problemId?: string
    text: string
    blind: boolean
    blindIds?: Set<string>
    limit?: number
  },
): RecalledNote[] {
  if (!practices.length) return []
  const limit = options.limit ?? 8
  const blindIds = options.blindIds ?? new Set<string>()
  const byId = new Map<string, Problem>()
  const byCanonical = new Map<string, Problem>()
  for (const problem of problems) {
    byId.set(problem.id, problem)
    if (!byCanonical.has(problem.canonicalId) || problem.id === problem.canonicalId) {
      byCanonical.set(problem.canonicalId, problem)
    }
  }
  const currentProblem = options.problemId ? (byId.get(options.problemId) ?? byCanonical.get(options.problemId)) : undefined
  const currentCanonical = currentProblem?.canonicalId
  const queryTags = new Set<string>(mentionedTopics(options.text).map(canonicalTag))
  if (!options.blind && currentProblem) {
    for (const tag of currentProblem.tags) queryTags.add(canonicalTag(tag))
  }
  const queryPatterns = new Set(inferPatterns(options.text).map(p => p.name))
  const keywords = queryKeywords(options.text)

  const scored: { note: Practice; score: number; reasons: string[] }[] = []
  for (const note of practices) {
    const isCurrentProblem = !!currentCanonical && note.canonicalId === currentCanonical
    if (!visiblePractice(blindIds, note) || (options.blind && isCurrentProblem)) continue

    const noteProblem = byCanonical.get(note.canonicalId) ?? byId.get(note.problemId)
    const reasons: string[] = []
    let score = 0

    if (isCurrentProblem) {
      score += 100
      reasons.push('同题自述')
    }
    if (queryTags.size && !(options.blind && isCurrentProblem)) {
      const noteTags = new Set<string>([
        ...(noteProblem?.tags ?? []).map(canonicalTag),
        ...mentionedTopics(note.text).map(canonicalTag),
      ])
      const matchedTags = [...queryTags].filter(tag => noteTags.has(tag))
      if (matchedTags.length) {
        score += 14 * Math.min(3, matchedTags.length)
        reasons.push(`同标签:${matchedTags.slice(0, 2).join('/')}`)
      }
    }
    if (queryPatterns.size) {
      const notePatterns = new Set<string>([
        ...note.mistakes,
        ...inferPatterns(note.text).map(p => p.name),
      ])
      const matchedPatterns = [...queryPatterns].filter(name => notePatterns.has(name))
      if (matchedPatterns.length) {
        score += 16 * Math.min(3, matchedPatterns.length)
        reasons.push(`同类卡点:${matchedPatterns.slice(0, 2).join('/')}`)
      }
    }
    if (keywords.length) {
      const lower = note.text.normalize('NFKC').toLowerCase()
      const hits = keywords.filter(kw => lower.includes(kw))
      if (hits.length) {
        score += Math.min(12, hits.length * 4)
        if (!reasons.length) reasons.push('关键词匹配')
      }
    }
    if (score > 0) {
      scored.push({ note, score, reasons })
    }
  }

  scored.sort((a, b) => b.score - a.score || b.note.updatedAt - a.note.updatedAt || b.note.id - a.note.id)

  const picked: RecalledNote[] = []
  const used = new Set<number>()
  for (const item of scored.slice(0, limit)) {
    used.add(item.note.id)
    picked.push({
      id: item.note.id,
      problemId: item.note.problemId,
      text: item.note.text.slice(0, 280),
      assistance: item.note.assistance,
      outcome: item.note.outcome,
      minutes: item.note.minutes,
      updatedAt: item.note.updatedAt,
      matchReasons: item.reasons,
    })
  }
  if (picked.length < Math.min(4, limit)) {
    const recents = [...practices]
      .filter(note => !used.has(note.id) && visiblePractice(blindIds, note) && !(options.blind && note.canonicalId === currentCanonical))
      .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id)
    for (const note of recents) {
      if (picked.length >= Math.min(4, limit)) break
      picked.push({
        id: note.id,
        problemId: note.problemId,
        text: note.text.slice(0, 280),
        assistance: note.assistance,
        outcome: note.outcome,
        minutes: note.minutes,
        updatedAt: note.updatedAt,
        matchReasons: ['近期自述'],
      })
    }
  }
  return picked
}

export function recallCoachMemories(
  memories: CoachMemory[],
  options: {
    text: string
    problem?: Problem
    blind: boolean
    blindIds?: Set<string>
    limit?: number
  },
): CoachMemory[] {
  if (!memories.length) return []
  const limit = options.limit ?? 8
  const blindIds = options.blindIds ?? new Set<string>()
  const currentId = options.problem?.id
  const currentCanonical = options.problem?.canonicalId
  const queryTags = new Set<string>(mentionedTopics(options.text).map(canonicalTag))
  if (!options.blind && options.problem) {
    for (const tag of options.problem.tags) queryTags.add(canonicalTag(tag))
  }
  const queryPatterns = new Set(inferPatterns(options.text).map(p => p.name))
  const keywords = queryKeywords(options.text)

  const filtered = memories.filter(memory => visibleMemory(blindIds, memory))

  const scored = filtered.map(memory => {
    let score = 0
    if (currentId && memory.sourceProblemId && (memory.sourceProblemId === currentId || memory.sourceProblemId === currentCanonical)) {
      score += 20
    }
    const memTags = new Set(memory.tags.map(canonicalTag))
    for (const tag of queryTags) {
      if (memTags.has(tag) || memory.content.includes(tag)) score += 12
    }
    for (const pattern of queryPatterns) {
      if (memTags.has(pattern) || memory.content.includes(pattern)) score += 14
    }
    const lower = memory.content.normalize('NFKC').toLowerCase()
    for (const kw of keywords) {
      if (lower.includes(kw)) score += 4
    }
    return { memory, score }
  })

  scored.sort((a, b) => b.score - a.score || b.memory.updatedAt - a.memory.updatedAt || b.memory.id - a.memory.id)
  return scored.slice(0, limit).map(entry => entry.memory)
}

interface RawOp {
  action?: unknown
  id?: unknown
  content?: unknown
  tags?: unknown
}

function extractJsonObject(raw: string): string | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const text = (fenced ? fenced[1] : raw).trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  return text.slice(start, end + 1)
}

export function shouldDistillTurn(options: {
  configured: boolean
  blind: boolean
  action?: string
  helpMode?: 'hint' | 'explain'
  hasSavedNote: boolean
  userText: string
}): boolean {
  if (!options.configured || options.blind || declinesRecording(options.userText)) return false
  if (options.hasSavedNote) return true
  if (options.action === 'review' || options.action === 'explain' || options.action === 'vp') return true
  if (options.helpMode === 'explain') return true
  return inferPatterns(options.userText).length > 0 ||
    /复盘|总结|教训|以后|下次|容易错|总是|卡在|没想到|学到|踩坑/.test(options.userText)
}

export async function distillCoachMemories(options: {
  ctx: AppContext
  store: CoachMemoryStore
  scope: string
  userText: string
  assistantReply: string
  threadId: number
  problemId?: string
  signal: AbortSignal
  at: number
  guard: () => void
  canApply: () => boolean
}): Promise<CoachMemoryUpdate[]> {
  const hidden = blindProblems(options.ctx)
  if (!options.canApply() || declinesRecording(options.userText) || isHidden(hidden, options.problemId)
    || mentionsHidden(hidden, options.userText) || mentionsHidden(hidden, options.assistantReply)) return []
  const existing = options.store.list(options.scope).filter(memory => visibleMemory(hidden, memory))
  const prompt = [
    '你是本地 ACM 教练的长期记忆提炼器。只输出合法 JSON，不要输出任何额外文字。',
    '从本轮对话中提炼 0 到 2 条值得跨对话长期保留的个人学习规律、易错点或训练结论。',
    `硬性要求：
- 每条 content 必须简短（不超过 ${MAX_MEMORY_LENGTH} 字），中文单行，不带编号或引号。
- 只能基于本轮用户表达或明确复盘结论提炼；没有新且可长期迁移的收获时返回 {"ops":[]}。
- 若与已有记忆重复或只是细节补充，用 action: "update" 并带上已有 id，否则用 "add"；无价值的返回 "skip"。
- 绝不记录盲练隐藏信息、一次性闲聊、泛泛鼓励或 AI 猜测的用户经历。
- 最多 2 条 add/update。`,
    '输出格式：{"ops":[{"action":"add"|"update"|"skip","id":数字可选,"content":"...","tags":["标签可选"]}]}',
    `当前已有长期记忆 JSON：\n${JSON.stringify(existing.map(m => ({ id: m.id, content: m.content, tags: m.tags })))}`,
    `本轮用户输入：\n${options.userText.slice(0, 800)}`,
    `本轮教练回复摘要：\n${options.assistantReply.slice(0, 1200)}`,
  ].join('\n\n')

  options.guard()
  const raw = await options.ctx.model.run({
    system: '严格按要求返回 JSON 对象，不要包含解释性文本。',
    messages: [{ role: 'user', content: prompt }],
    signal: options.signal,
  })
  options.guard()
  if (!options.canApply()) return []

  const jsonText = extractJsonObject(raw)
  if (!jsonText) return []
  let parsed: { ops?: unknown }
  try {
    parsed = JSON.parse(jsonText) as { ops?: unknown }
  } catch {
    return []
  }
  if (!Array.isArray(parsed.ops)) return []

  const updates: CoachMemoryUpdate[] = []
  const nowHidden = blindProblems(options.ctx)
  if (isHidden(nowHidden, options.problemId) || mentionsHidden(nowHidden, options.userText)
    || mentionsHidden(nowHidden, options.assistantReply)) return []
  const current = options.store.list(options.scope)
  const byId = new Map(existing.map(m => [m.id, m]))
  const knownContents = new Map(current.map(m => [m.id, m.content]))

  for (const item of parsed.ops as RawOp[]) {
    if (updates.length >= MAX_DISTILL_OPS) break
    if (!item || typeof item !== 'object') continue
    const action = item.action
    if (action !== 'add' && action !== 'update') continue
    const content = typeof item.content === 'string' ? normalizeMemoryContent(item.content) : ''
    if (!content || content.length > MAX_MEMORY_LENGTH) continue
    const inferredTags = [
      ...mentionedTopics(content),
      ...inferPatterns(content).map(p => p.name),
    ]
    const tags = normalizeMemoryTags([
      ...(Array.isArray(item.tags) ? item.tags : []),
      ...inferredTags,
    ])
    if (mentionsHidden(nowHidden, [content, ...tags].join(' '))) continue
    const id = action === 'update' && typeof item.id === 'number' && Number.isSafeInteger(item.id) ? item.id : undefined
    if ([...knownContents].some(([key, value]) => key !== id && isNearDuplicate(value, content))) continue

    if (action === 'update') {
      if (!id || !byId.has(id) || !options.store.get(options.scope, id)) continue
      const target = byId.get(id)!
      if (!visibleMemory(nowHidden, target) || dedupKey(target.content) === dedupKey(content)) continue
      options.guard()
      const saved = options.store.save(options.scope, {
        id,
        content,
        tags: tags.length ? tags : target.tags,
        at: options.at,
      })
      byId.delete(saved.id)
      knownContents.set(saved.id, saved.content)
      updates.push({ id: saved.id, content: saved.content, action: 'update' })
      continue
    }

    options.guard()
    const saved = options.store.save(options.scope, {
      content,
      tags,
      sourceThreadId: options.threadId,
      ...(options.problemId ? { sourceProblemId: options.problemId } : {}),
      at: options.at,
    })
    knownContents.set(saved.id, saved.content)
    updates.push({ id: saved.id, content: saved.content, action: 'add' })
  }

  return updates
}
