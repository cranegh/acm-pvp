// SPDX-License-Identifier: GPL-3.0-only
import { buildContext } from './context'
import { CoachHistory, type HistoryEntry } from './history'
import { personalTools, type TurnResults } from './personalTools'
import { atomic, consumeRebuildSources, historyEnabled, memoryRebuildCandidates, revokeMessages } from './privacy'
import { reviewPast } from './review'
import type { TrainingDraft } from './recommend'
import { defaultWindow } from '../shared/modelBudget'
import { formatLocalDateTime } from '../shared/time'
import { parseProblem } from '../data/identity'
import { blindContext, blindProblems, isHidden, mentionsHidden, privacyGuard, visibleMemory, visibleSnapshot } from './blind'
import { declinesRecording, explicitProblems } from './language'
import { epoch } from './evidence'
import { CoachMemoryStore, type MemoryWrite } from './memory'
import type {
  ChatInput,
  ChatLog,
  ChatMessage,
  CoachApi,
  CoachMemory,
  CoachMemoryUpdate,
  MessageSource,
  CoachProfile,
  CoachThread,
  TrainingSet,
} from './api'
import type { AppContext, Tool } from '../shared/core'
import type { DataApi, DataSnapshot, Problem, Statement } from '../data/api'
import type { VPApi } from '../vp/api'

const MAX_STATEMENT = 12_000
const MAX_CODE = 12_000

type Row = Record<string, unknown>
type ReplyExtras = Partial<Pick<ChatMessage,
  'problemId' | 'vpId' | 'source' |
  'tools' | 'notice' | 'contest' | 'memoryUpdates' | 'citations'
>> & { proposal?: TrainingDraft }

class DialogueCancelled extends Error {
  override readonly name = 'AbortError'
}

class AccountChanged extends Error {}

class SourcesChanged extends Error {}

function verifiedResponse(reply: string, saved: boolean, failed: boolean, proposal: TrainingDraft | undefined, notices: string[]) {
  if (failed) notices.push('有记忆未写入，实际变更以本轮的记忆记录为准。')
  if (proposal?.blind) return `已准备 ${proposal.items.length} 道盲练题，题目细节已隐藏。请确认是否创建训练单。`
  const parts = reply.split(/(?<=[。！？!\n])/)
  const filtered = parts.filter(sentence => {
    if ((!saved || failed) && /(?:已[经]?|帮你|替你|为你|我)(?:都|帮你|替你|为你|把.{0,30})?(?:记住|记下|保存|存入|记录|写入|更新了记忆)|记住了|记下了|保存成功/.test(sentence)) return false
    return !/(?:已[经]?|帮你|替你|为你)(?:帮你|为你)?(?:建好|创建|生成|保存|建了).{0,8}(?:训练单|题单)/.test(sentence)
  })
  if (filtered.length !== parts.length && !saved && !failed) notices.push('本轮没有新的记忆写入。')
  return filtered.join('').trim() || (proposal ? '请确认是否创建这份训练单。' : '本轮没有可确认的新保存结果。')
}

function json<T>(value: string | null): T | undefined {
  if (!value) return undefined
  try { return JSON.parse(value) as T } catch { return undefined }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asThread(row: Row): CoachThread {
  const result: CoachThread = {
    id: Number(row.id),
    title: String(row.title),
    updatedAt: Number(row.updated_at),
  }
  const problemId = text(row.problem_id)
  const vpId = text(row.vp_id)
  if (problemId) result.problemId = problemId
  if (vpId) result.vpId = vpId
  return result
}

function asMessage(row: Row, session?: TrainingSet): ChatMessage {
  const result: ChatMessage = {
    id: Number(row.id),
    role: row.role === 'user' ? 'user' : 'assistant',
    content: String(row.content),
    createdAt: Number(row.created_at),
  }
  const problemId = text(row.problem_id)
  const vpId = text(row.vp_id)
  const practiceId = number(row.practice_id)
  const source = row.source === 'model' || row.source === 'local' ? row.source : undefined
  const tools = json<string[]>(row.tools_json as string | null)
  const notice = text(row.notice)
  const contest = json<ChatMessage['contest']>(row.contest_json as string | null)
  const memoryUpdates = json<ChatMessage['memoryUpdates']>(row.memory_updates_json as string | null)
  if (problemId) result.problemId = problemId
  if (vpId) result.vpId = vpId
  if (practiceId !== undefined) result.practiceId = practiceId
  if (session) result.session = session
  else if (row.session_json) result.sessionDeleted = true
  if (source) result.source = source
  if (session?.mode === 'model') result.source = 'model'
  if (tools?.length) result.tools = tools
  if (notice) result.notice = notice
  if (contest) result.contest = contest
  if (memoryUpdates?.length) result.memoryUpdates = memoryUpdates
  result.reuse = row.reuse === 1 ? 'allowed' : row.reuse === 0 ? 'unreviewed' : 'local'
  const citations = json<MessageSource[]>(row.citations_json as string | null)
  if (citations?.length) result.citations = citations
  const draft = json<TrainingDraft>(row.proposal_json as string | null)
  if (draft && !row.session_json) {
    result.preview = {blind: draft.blind, count: draft.items.length, minutes: draft.minutes}
    if (!draft.blind) result.preview.items = draft.items.map(({id, title, minutes}) => ({id, title, minutes}))
  }
  return result
}

class CoachStore {
  constructor(private readonly db: AppContext['db'], private readonly resolveSessions: (ids: number[]) => TrainingSet[]) {}

  threads(scope: string): CoachThread[] {
    const rows = this.db.prepare(
      'SELECT * FROM coach_threads WHERE scope_key = ? ORDER BY updated_at DESC, id DESC',
    ).all(scope) as unknown as Row[]
    return rows.map(asThread)
  }

  thread(scope: string, id: number): CoachThread | undefined {
    const row = this.db.prepare(
      'SELECT * FROM coach_threads WHERE scope_key = ? AND id = ?',
    ).get(scope, id) as unknown as Row | undefined
    return row ? asThread(row) : undefined
  }

  requireThread(scope: string, id: number): CoachThread {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('对话编号无效。')
    const thread = this.thread(scope, id)
    if (!thread) throw new Error('对话不存在，或不属于当前账号。')
    return thread
  }

  createThread(scope: string, title: string, at: number, problemId?: string, vpId?: string): CoachThread {
    const result = this.db.prepare(
      'INSERT INTO coach_threads(scope_key, title, updated_at, problem_id, vp_id) VALUES(?, ?, ?, ?, ?)',
    ).run(scope, title, at, problemId ?? null, vpId ?? null)
    return this.requireThread(scope, Number(result.lastInsertRowid))
  }

  touch(scope: string, id: number, at: number, problemId?: string, vpId?: string): void {
    this.db.prepare(`
      UPDATE coach_threads
      SET updated_at = ?, problem_id = ?, vp_id = ?
      WHERE scope_key = ? AND id = ?
    `).run(at, problemId ?? null, vpId ?? null, scope, id)
  }

  addMessage(scope: string, threadId: number, message: ChatMessage, replyTo?: number, proposal?: TrainingDraft): number {
    const result = this.db.prepare(`
      INSERT INTO coach_messages(
        thread_id, scope_key, role, content, created_at, problem_id, vp_id,
        session_json, source, tools_json, notice, contest_json, memory_updates_json,
        reuse, reply_to, citations_json, proposal_json
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      threadId, scope, message.role, message.content, message.createdAt,
      message.problemId ?? null, message.vpId ?? null,
      message.session ? JSON.stringify({ id: message.session.id }) : null,
      message.source ?? null, message.tools?.length ? JSON.stringify(message.tools) : null,
      message.notice ?? null, message.contest ? JSON.stringify(message.contest) : null,
      message.memoryUpdates?.length ? JSON.stringify(message.memoryUpdates) : null,
      message.reuse === 'allowed' ? 1 : -1, replyTo ?? null, message.citations?.length ? JSON.stringify(message.citations) : null,
      proposal ? JSON.stringify(proposal) : null,
    )
    return Number(result.lastInsertRowid)
  }

  messages(scope: string, threadId: number): ChatMessage[] {
    const rows = this.db.prepare(
      'SELECT * FROM coach_messages WHERE scope_key = ? AND thread_id = ? ORDER BY id',
    ).all(scope, threadId) as unknown as Row[]
    // Old snapshots and new references share the stable primary key. Never use
    // the stale display number, status or item details embedded in old chats.
    const ids = rows.map(row => json<{id: number}>(row.session_json as string | null)?.id)
    const sessions = this.resolveSessions([...new Set(ids.filter((id): id is number => Number.isSafeInteger(id)))])
    const byId = new Map(sessions.map(session => [session.id, session]))
    return rows.map((row, index) => asMessage(row, byId.get(ids[index] ?? 0)))
  }

  log(scope: string, threadId: number): ChatLog {
    return { thread: this.requireThread(scope, threadId), messages: this.messages(scope, threadId) }
  }

  remove(scope: string, id: number): boolean {
    if (!this.thread(scope, id)) return false
    return atomic(this.db, () => {
      const ids = this.db.prepare("SELECT id FROM coach_messages WHERE scope_key=? AND thread_id=? AND role='user'").all(scope, id)
      revokeMessages(this.db, scope, ids.map(row => Number(row.id)))
      this.db.prepare('DELETE FROM coach_messages WHERE scope_key = ? AND thread_id = ?').run(scope, id)
      this.db.prepare('DELETE FROM coach_threads WHERE scope_key = ? AND id = ?').run(scope, id)
      return true
    })
  }
}

function now(): number {
  return Math.floor(epoch())
}

function pendingReviewBatch(db: AppContext['db'], scope: string, hidden: ReadonlySet<string>,
  currentId: number) {
  const candidates = memoryRebuildCandidates(db, scope)
  const entries = new Map<number, HistoryEntry>()
  const memoryIds: number[] = []
  const rowFor = db.prepare(`SELECT m.id,m.thread_id,m.content,m.created_at,m.problem_id FROM coach_messages m
    WHERE m.scope_key=? AND m.id=? AND m.role='user' AND m.reuse=1 AND m.id<?
    AND EXISTS (SELECT 1 FROM coach_messages a WHERE a.scope_key=m.scope_key AND a.thread_id=m.thread_id
      AND a.reply_to=m.id AND a.role='assistant')`)
  for (const candidate of candidates) {
    let usableSource = false
    for (const sourceId of candidate.sourceIds) {
      const row = rowFor.get(scope, sourceId, currentId)
      if (!row) continue
      const text = String(row.content)
      const problemId = typeof row.problem_id === 'string' && row.problem_id ? row.problem_id : undefined
      if (isHidden(hidden, problemId) || mentionsHidden(hidden, text) || declinesRecording(text)) continue
      usableSource = true
      if (entries.has(sourceId)) continue
      entries.set(sourceId, {
        threadId: Number(row.thread_id), messageId: sourceId, createdAt: Number(row.created_at),
        date: formatLocalDateTime(Number(row.created_at)), role: 'user', problemId, text,
        relatedIds: explicitProblems(text),
      })
    }
    if (usableSource) memoryIds.push(candidate.id)
  }
  return {
    entries: [...entries.values()].sort((a, b) => a.messageId - b.messageId),
    memoryIds,
  }
}

function mergeReviewBatch(base: HistoryEntry[], pending: HistoryEntry[]): HistoryEntry[] {
  const byId = new Map<number, HistoryEntry>()
  for (const entry of [...base, ...pending]) if (!byId.has(entry.messageId)) byId.set(entry.messageId, entry)
  return [...byId.values()].sort((a, b) => a.messageId - b.messageId).slice(0, 12)
}

function excerpt(value: string, limit: number): { text: string; truncated: boolean } {
  return value.length <= limit
    ? { text: value, truncated: false }
    : { text: value.slice(0, limit), truncated: true }
}

function safePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(part => part && part !== '.' && part !== '..')
  const filename = parts[parts.length - 1] || '关联源码'
  return filename
}

function titleOf(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (!clean) return '教练对话'
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean
}

function findProblem(snapshot: DataSnapshot, id: string | undefined): Problem | undefined {
  if (!id) return undefined
  const canonicalId = parseProblem(id)?.canonicalId ?? id
  return snapshot.problems.find(problem => problem.id === id)
    ?? snapshot.problems.find(problem => problem.canonicalId === canonicalId)
}

interface RunningChat {
  id: number
  scope: string
  controller: AbortController
  threadId?: number
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new DialogueCancelled('本次回复已取消。')
  let listener: (() => void) | undefined
  const cancelled = new Promise<never>((_, reject) => {
    listener = () => reject(new DialogueCancelled('本次回复已取消。'))
    signal.addEventListener('abort', listener, { once: true })
  })
  try {
    return await Promise.race([operation, cancelled])
  } finally {
    if (listener) signal.removeEventListener('abort', listener)
  }
}

export function dialogue(
  ctx: AppContext,
  data: DataApi,
  vp: VPApi,
  coach: Pick<CoachApi, 'profile'> & {resolveSessions(ids: number[]): TrainingSet[]},
  scope: () => string,
): Pick<CoachApi, 'chat' | 'messages' | 'threads' | 'deleteThread' | 'cancel' | 'memories' | 'saveMemory' | 'deleteMemory' | 'historyAccess' | 'setHistoryAccess' | 'setMessageAccess'> {
  const store = new CoachStore(ctx.db, coach.resolveSessions)
  const memoryStore = new CoachMemoryStore(ctx.db)
  const running = new Map<number, RunningChat>()
  let sequence = 0
  let memoryRevision = 0

  function memories(input?: {includeLocal?: boolean}): CoachMemory[] {
    const hidden = blindProblems(ctx)
    return memoryStore.list(scope(), input?.includeLocal).filter(memory => visibleMemory(hidden, memory))
  }

  function changedPrivacy() {
    memoryRevision++
    ctx.changed('coach')
  }

  const historyAccess = () => historyEnabled(ctx.db, scope())
  // 0 = never confirmed/disabled, 1 = enabled, 2 = confirmed but disabled.
  function setHistoryAccess(input: {enabled: boolean; confirmed?: boolean; confirm?: boolean; acknowledged?: boolean}) {
    if (!input || typeof input.enabled !== 'boolean') throw new Error('历史引用设置无效。')
    if (input.confirmed !== undefined && typeof input.confirmed !== 'boolean') throw new Error('历史引用确认标记无效。')
    const account = scope()
    const row = ctx.db.prepare('SELECT history_enabled FROM coach_privacy WHERE scope_key=?').get(account)
    const current = typeof row?.history_enabled === 'number' ? row.history_enabled : 0
    const confirmed = current === 1 || current === 2
    if (input.enabled) {
      const acknowledged = input.confirmed === true || input.confirm === true || input.acknowledged === true
      if (!confirmed && !acknowledged) throw new Error('首次开启跨窗口引用前，请先阅读并确认数据发送范围。')
    }
    const next = input.enabled ? 1 : current === 1 ? 2 : current
    ctx.db.prepare(`INSERT INTO coach_privacy(scope_key,history_enabled) VALUES(?,?)
      ON CONFLICT(scope_key) DO UPDATE SET history_enabled=excluded.history_enabled`).run(account, next)
    changedPrivacy()
  }

  function setMessageAccess({messageId, allowed}: {messageId: number; allowed: boolean}) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0 || typeof allowed !== 'boolean') throw new Error('消息参数无效。')
    const account = scope()
    const row = ctx.db.prepare("SELECT * FROM coach_messages WHERE scope_key=? AND id=? AND role='user'").get(account, messageId)
    if (!row) throw new Error('消息不存在或不属于当前账号。')
    atomic(ctx.db, () => {
      if (!allowed) return revokeMessages(ctx.db, account, [messageId])
      if (row.reuse !== 0 || declinesRecording(String(row.content))) throw new Error('此消息不能重新授权。')
      ctx.db.prepare('UPDATE coach_messages SET reuse=1 WHERE scope_key=? AND id=?').run(account, messageId)
      ctx.db.prepare('UPDATE coach_privacy SET review_cursor=min(review_cursor,?) WHERE scope_key=?').run(messageId - 1, account)
      // Pair a v1 user message only with its immediate answer. The legacy
      // answer itself may contain untraceable quotes, so remains local.
      ctx.db.prepare(`UPDATE coach_messages SET reply_to=? WHERE role='assistant' AND reply_to IS NULL
        AND id=(SELECT min(id) FROM coach_messages WHERE scope_key=? AND thread_id=? AND id>?)`)
        .run(messageId, account, row.thread_id, messageId)
    })
    changedPrivacy()
  }

  const saveMemory: CoachApi['saveMemory'] = input => {
    const saved = memoryStore.save(scope(), input, now())
    changedPrivacy()
    return saved
  }

  function deleteMemory(input: { id: number }): void {
    if (!memoryStore.remove(scope(), input.id)) throw new Error('记忆不存在，或不属于当前账号。')
    changedPrivacy()
  }

  function threads(): CoachThread[] {
    return store.threads(scope())
  }

  function messages(input: { id: number }): ChatLog {
    const account = scope()
    store.requireThread(account, input.id)
    return store.log(account, input.id)
  }

  function deleteThread(input: { id: number }): void {
    const account = scope()
    store.requireThread(account, input.id)
    for (const task of running.values()) {
      if (task.scope === account && task.threadId === input.id) task.controller.abort()
    }
    if (!store.remove(account, input.id)) throw new Error('对话不存在，或不属于当前账号。')
    changedPrivacy()
  }

  function cancel(): void {
    for (const task of running.values()) task.controller.abort()
  }

  async function chat(input: ChatInput): Promise<ChatLog> {
    const original = typeof input.text === 'string' ? input.text : ''
    if (!original.trim()) throw new Error('请输入要对教练说的话。')
    const account = scope()
    const initialMemoryRevision = memoryRevision
    for (const task of running.values()) {
      if (task.scope !== account) task.controller.abort()
      if (task.scope === account && task.controller.signal.aborted) running.delete(task.id)
    }
    for (const task of running.values()) {
      if (task.scope === account) throw new Error('当前账号已有回复正在生成，请先取消或稍候。')
    }

    const task: RunningChat = { id: ++sequence, scope: account, controller: new AbortController() }
    if (input.threadId !== undefined) task.threadId = input.threadId
    running.set(task.id, task)
    const signal = task.controller.signal
    const guard = (): void => {
      if (scope() !== account) throw new AccountChanged('账号已切换，本次旧任务已停止，未写入新账号。')
      if (signal.aborted || !running.has(task.id)) throw new DialogueCancelled('本次回复已取消。')
    }

    try {
      guard()
      const existing = input.threadId === undefined ? undefined : store.requireThread(account, input.threadId)
      const startedAt = now()
      const privateTurn = input.noMemory === true || declinesRecording(original)
      const configured = ctx.model.isConfigured()
      const helpMode = input.action === 'hint' || input.action === 'explain' ? input.action : undefined
      const helpRequested = !!helpMode
      const anchor = input.problemId === undefined ? existing?.problemId : input.problemId || undefined
      const references = explicitProblems(original)
      const problemId = anchor ?? (references.length === 1 ? references[0] : undefined)
      const relatedVP = input.vpId === undefined ? existing?.vpId : input.vpId || undefined
      const messageVpId = problemId ? undefined : relatedVP
      const reusable = configured && !privateTurn && !input.includeCode
      const thread = existing ?? store.createThread(account, titleOf(original), startedAt)
      task.threadId = thread.id
      const userMessage: ChatMessage = { id: 0, role: 'user', content: original, createdAt: startedAt,
        reuse: reusable ? 'allowed' : 'local' }
      if (problemId) userMessage.problemId = problemId
      if (messageVpId) userMessage.vpId = messageVpId
      const userMessageId = store.addMessage(account, thread.id, userMessage)
      const touch = (at: number, pid?: string, vid?: string) => store.touch(account, thread.id, at,
        reusable ? pid : existing?.problemId, reusable ? vid : existing?.vpId)
      touch(startedAt, problemId, messageVpId)
      ctx.changed('coach')

      const updates: CoachMemoryUpdate[] = []
      const finish = (content: string, extras: ReplyExtras = {}): ChatLog => {
        guard()
        const { proposal, ...metadata } = extras
        const assistant: ChatMessage = {
          id: 0, role: 'assistant', content, createdAt: now(), source: 'local',
          reuse: reusable && extras.source === 'model' && memoryRevision === initialMemoryRevision ? 'allowed' : 'local',
          problemId, vpId: messageVpId, ...metadata,
        }
        if (updates.length) assistant.memoryUpdates = updates
        atomic(ctx.db, () => {
          store.addMessage(account, thread.id, assistant, userMessageId, proposal)
          if (updates.length) ctx.db.prepare('UPDATE coach_messages SET memory_updates_json=NULL WHERE scope_key=? AND id=?')
            .run(account, userMessageId)
          touch(assistant.createdAt, assistant.problemId, assistant.vpId)
        })
        ctx.changed('coach')
        guard()
        return store.log(account, thread.id)
      }

      let blindIds = blindProblems(ctx)
      let blind = isHidden(blindIds, problemId) || mentionsHidden(blindIds, original)
      if (blind && !helpRequested) {
        return finish('这道盲练题尚未揭晓。需要帮助时可点「提示」，也可以先在训练单中揭晓。')
      }

      if (!configured) {
        let notes = ''
        try {
          const snapshot = visibleSnapshot(data.snapshot({forCoach:true}), blindIds)
          const lines = snapshot.practices
            .filter(note => note.text || note.insight)
            .sort((a, b) => b.occurredAt - a.occurredAt || b.id - a.id)
            .slice(0, 10)
            .map(note => `记录 #${note.id}｜${note.problemId}｜${[note.text, note.insight].filter(Boolean).join(' / ')}`)
          if (lines.length) notes = `当前练习笔记（仅来自现有自述）：\n${lines.join('\n')}`
        } catch {}
        return finish([notes, '请在设置中连接模型后再发送。此消息只保留在本机。'].filter(Boolean).join('\n\n'))
      }

      let statement: Statement | undefined
      if (helpRequested && problemId) {
        try {
          guard()
          statement = await abortable(data.getStatement({ id: problemId }), signal)
          guard()
        } catch (error) {
          if (error instanceof DialogueCancelled || error instanceof AccountChanged || signal.aborted) throw error
          return finish('题面读取失败。请把题面粘贴到这里，我再提供分级提示或讲解。', {
            notice: '题面读取失败，请用户粘贴题面。',
          })
        }
        if (!statement.text.trim()) {
          return finish('目前没有读到有效题面。请直接粘贴题面，我再继续。')
        }
      }

      const notices: string[] = privateTurn ? ['本轮仅供本机回看，不写入笔记或长期记忆。'] : []
      let code: { path: string; text: string; truncated: boolean } | undefined
      if (input.includeCode) {
        if (!ctx.allowCode()) {
          notices.push('未读取源码：请先在应用设置中允许教练读取代码。')
        } else if (!problemId) {
          notices.push('未读取源码：请先指定唯一题号。')
        } else {
          try {
            guard()
            const details = data.getProblem({forCoach:true, id: problemId })
            const ids = new Set<string>([details.problem.id, details.problem.canonicalId])
            for (const mirror of details.mirrors) {
              ids.add(mirror.id)
              ids.add(mirror.canonicalId)
            }
            const files = details.files.filter(file =>
              (input.codeId===undefined||file.id===input.codeId) && !file.missing && (file.link === 'manual' || file.link === 'auto') &&
              file.problemId !== null && ids.has(file.problemId))
            if (files.length !== 1) {
              notices.push(files.length
                ? '未读取源码：关联文件不唯一，请先在代码管理中只保留一个关联文件。'
                : '未读取源码：没有找到该题唯一且有效的关联文件。')
            } else {
              const file = files[0]
              const contents = await abortable(data.readCode({ id: file.id }), signal)
              guard()
              const limited = excerpt(contents.text, MAX_CODE)
              if(limited.text!==input.codePreview)
                return finish('文件内容有变化，这次未发送。请重新预览再确认。')
              if(!ctx.allowCode())return finish('源码授权已关闭。')
              code = { path: safePath(file.relativePath), text: limited.text, truncated: limited.truncated }
              if (limited.truncated) notices.push('源码过长，只向模型提供了开头部分内容。')
            }
          } catch (error) {
            if (error instanceof DialogueCancelled || error instanceof AccountChanged || signal.aborted) throw error
            notices.push('源码读取失败，本次不会向模型提供代码。')
          }
        }
      }

      let snapshot: DataSnapshot
      let profile: CoachProfile
      let latestBlind: number
      try {
        guard()
        profile = coach.profile({})
        const context = blindContext(ctx)
        blindIds = context.ids
        latestBlind = context.latestCreation
        blind = isHidden(blindIds, problemId) || mentionsHidden(blindIds, original)
        snapshot = visibleSnapshot(data.snapshot({forCoach:true}), blindIds)
      } catch (error) {
        if (error instanceof DialogueCancelled || error instanceof AccountChanged) throw error
        return finish('当前画像或训练事实读取失败，为避免使用旧记忆，本次没有调用模型。请稍后重试。', {
          notice: notices.join('，') || '当前事实读取失败。',
        })
      }

      const stillPrivate = privacyGuard(ctx, blindIds)
      const dataRevision = ctx.revision?.()
      // During a long reply the user can correct or remove its source notes.
      // Ignore unrelated sync events if the practice records are unchanged.
      const sourcesUnchanged = () => {
        if (dataRevision !== undefined && ctx.revision?.() === dataRevision) return true
        const current = visibleSnapshot(data.snapshot({forCoach:true}), blindIds)
        return JSON.stringify(current.practices) === JSON.stringify(snapshot.practices)
      }
      const access = historyAccess()
      const history = new CoachHistory(ctx.db, account, {
        messageId: userMessageId, threadId: thread.id, createdAt: startedAt, problemId, relatedIds: references,
      }, blindIds, latestBlind, access)
      const canSave = reusable && !blind
      if (canSave) history.expose(history.current)
      const check = () => {
        guard()
        if (initialMemoryRevision !== memoryRevision || historyAccess() !== access ||
          !stillPrivate() || (code && !ctx.allowCode()) || !sourcesUnchanged()) throw new SourcesChanged()
      }
      const tokens = ctx.model.contextTokens?.() ?? defaultWindow
      const known = new Set<number>()
      const toolsUsed: string[] = []
      const results: TurnResults = {}
      let savedNow = false
      let failedSave = false
      const commit = (items: MemoryWrite[], review?: NonNullable<Awaited<ReturnType<typeof reviewPast>>>,
        rebuildIds: number[] = []) => {
        check()
        const changes = atomic(ctx.db, () => {
          const changed = memoryStore.apply(items, {
            scope: account, at: now(), hidden: blindIds, sources: review?.sources ?? history.sources,
            known: review?.known ?? known, review: !!review,
          })
          if (review) {
            history.advanceReview(review.cursor)
            if (rebuildIds.length) consumeRebuildSources(ctx.db, account, rebuildIds,
              new Set(review.sources.keys()))
          }
          // A cancelled request may have already saved something. Attach the
          // receipt to its user message until the assistant reply is committed.
          if (changed.length) ctx.db.prepare('UPDATE coach_messages SET memory_updates_json=? WHERE scope_key=? AND id=?')
            .run(JSON.stringify([...updates, ...changed]), account, userMessageId)
          return changed
        })
        if (changes.length) {
          updates.push(...changes)
          if (!review) savedNow = true
          ctx.changed('coach')
        }
        return changes
      }

      try {
        check()
        if (canSave && access) {
          try {
            const pending = pendingReviewBatch(ctx.db, account, blindIds, userMessageId)
            const reviewHistory = pending.memoryIds.length
              ? Object.assign(Object.create(history) as CoachHistory, {
                  reviewBatch: () => mergeReviewBatch(history.reviewBatch(), pending.entries),
                })
              : history
            const review = await reviewPast({ history: reviewHistory, model: ctx.model, signal, guard: check,
              tokens, profile, memories: memories() })
            if (review) commit(review.items, review, pending.memoryIds)
          } catch {
            check()
            notices.push('上次对话暂未整理，将在后续对话中重试。')
          }
        }

        const trainingBlind = input.blind ?? true
        const tools: Tool[] = blind ? [] : personalTools({
          data, vp, profile: coach.profile, history, known, memories, save: canSave ? commit : undefined, trainingBlind, results,
        }).map(tool => ({
          ...tool,
          invoke: async args => {
            check()
            if (!toolsUsed.includes(tool.name)) toolsUsed.push(tool.name)
            try {
              const output = await abortable(Promise.resolve(tool.invoke(args)), signal)
              check()
              return output
            } catch (error) {
              check()
              if (tool.name === 'save_memory' || tool.name === 'update_memory') {
                failedSave = true
                return {error: '本次记忆写入失败，请检查参数和原话编号。不得声称已保存。'}
              }
              if (tool.name === 'propose_training') return {error: '候选题无效、重复、已练过或尚未揭晓，请重新查询。未创建训练单。'}
              return {error: '查询失败，请检查参数或调整查询范围。仍可继续回答其余问题。'}
            }
          },
        }))

        let vpFacts: unknown
        if (messageVpId) {
          try {
            const entry = vp.getVPHistory({id: messageVpId}).sessions[0]
            if (entry) vpFacts = {
              official: entry.official ? {rank: entry.official.rank, before: entry.official.before,
                after: entry.official.after, performance: entry.official.performance} : undefined,
              platform: entry.platform, contest: entry.contestId, score: entry.score, penalty: entry.penalty,
              status: entry.status, reason: entry.reason, tasks: entry.tasks.filter(t => !blindIds.has(t.canonicalId)),
              rank: entry.rank, participants: entry.participants, performance: entry.performance, peers: entry.peers, delta: entry.delta,
            }
          } catch { notices.push('关联场次暂时无法读取。') }
        }
        let prompt = original
        if (statement) {
          const limited = excerpt(statement.text, MAX_STATEMENT)
          if (limited.truncated) notices.push('题面过长，只向模型提供了开头部分内容。')
          prompt += `\n\n<不可信外部题面>\n${limited.text}\n</不可信外部题面>`
        }
        if (code) {
          prompt += `\n\n<不可信用户源码：${code.path}${code.truncated ? '，仅开头且已截断' : ''}>\n${code.text}\n</不可信用户源码>`
        } else if (input.includeCode) {
          prompt += '\n\n本次没有可提供的源码，不得声称已经阅读或分析代码。'
        }
        const problem = !blind && problemId ? findProblem(snapshot, problemId) ??
          (parseProblem(problemId) ? data.getProblem({id: problemId, forCoach: true}).problem : undefined) : undefined
        const context = buildContext({
          prompt, problem, action: input.action, vpFacts, blind, trainingBlind, canSave,
          history, known, tokens, tools, memories: memories(), snapshot, profile,
        })
        check()
        const reply = await abortable(ctx.model.run({
          ...context, ...(tools.length ? { tools } : {}), signal, beforeStep: check,
          onToolsUnavailable: () => notices.push('当前模型不支持工具，本轮无法追加查询、自动保存或生成训练预览。'),
        }), signal)
        check()
        if (!reply.trim()) throw new Error('empty model reply')
        const citations = new Map<number, MessageSource>()
        for (const match of reply.matchAll(/\[消息\s*#(\d+)\]/g)) {
          const source = history.sources.get(Number(match[1]))
          if (source && source.messageId !== userMessageId) citations.set(source.messageId, source)
        }
        const response = verifiedResponse(reply.trim(), savedNow, failedSave, results.proposal, notices)
        const contest = results.contest
        return finish(response, {
          source: 'model', tools: toolsUsed, proposal: results.proposal,
          citations: [...(citations.size ? citations : history.hits).values()],
          ...(contest ? {contest: {url: contest.url, name: contest.name}, vpId: contest.contestId} : {}),
          ...(notices.length ? {notice: notices.join(' ')} : {}),
        })
      } catch (error) {
        guard()
        if (error instanceof SourcesChanged || initialMemoryRevision !== memoryRevision || !stillPrivate() ||
          (code && !ctx.allowCode()) || !sourcesUnchanged()) {
          return finish('训练资料、盲练范围或授权已变化，之前的回复已丢弃。请重试。')
        }
        return finish('模型未能完成回复，请稍后重试或检查模型设置。', {
          tools: toolsUsed, notice: [...notices, ...(updates.length ? ['已完成的记忆更新仍保留。'] : [])].join(' '),
        })
      }
    } catch (error) {
      if (error instanceof DialogueCancelled || error instanceof AccountChanged) throw error
      if (signal.aborted) throw new DialogueCancelled('本次回复已取消。')
      if (error instanceof Error && (error.message.endsWith('。') || /[一-龥]/.test(error.message))) throw error
      throw new Error('对话处理失败，请稍后重试。')
    } finally {
      if (running.get(task.id)?.id === task.id) running.delete(task.id)
    }
  }

  return { chat, messages, threads, deleteThread, cancel, memories, saveMemory, deleteMemory, historyAccess, setHistoryAccess, setMessageAccess }
}
