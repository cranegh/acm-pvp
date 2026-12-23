// SPDX-License-Identifier: GPL-3.0-only
import { blindProblems, coachScope, visibleSnapshot } from './blind'
import { requireProblem } from '../data/identity'
import type { Submission, Problem } from '../data/api'
import type { AppContext } from '../shared/core'
import type { DataApi } from '../data/api'
import type { VPApi } from '../vp/api'
import { ensureCoachSchema } from './schema'
import { dialogue } from './dialogue'
import { choose, verifiedDraft, type TrainingDraft } from './recommend'
import { atomic } from './privacy'
import { analyze, epoch } from './evidence'
import { nextReview, reviewDate } from './schedule'
import type {
  CoachApi,
  CoachProfile,
  ReviewFeedback,
  ReviewQueue,
  ScheduledReview,
  TrainingItem,
  TrainingSet
} from './api'

interface SetRow {
  id: number
  data: string
}

interface ReviewRow {
  canonical_id: string
  stage: number
  next_due_on: string
  feedback: ReviewFeedback | null
  reviewed_at: number | null
}

interface StoredSet extends Omit<TrainingSet, 'id' | 'displayNo'> {}

const nowSeconds = epoch

function encode(value: unknown): string {
  return JSON.stringify(value)
}

function decode<T>(value: string): T {
  return JSON.parse(value) as T
}

function validFeedback(value: string): value is ReviewFeedback {
  return value === 'hard' || value === 'ok' || value === 'easy'
}

export function createCoach(ctx: AppContext, data: DataApi, vp: VPApi): CoachApi {
  ctx.db.exec(`
    CREATE TABLE IF NOT EXISTS coach_sets (
      scope TEXT NOT NULL,
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS coach_sets_scope_id ON coach_sets(scope, id DESC);
    CREATE TABLE IF NOT EXISTS coach_reviews (
      scope TEXT NOT NULL,
      canonical_id TEXT NOT NULL,
      stage INTEGER NOT NULL DEFAULT 0,
      next_due_on TEXT NOT NULL,
      feedback TEXT,
      reviewed_at INTEGER,
      PRIMARY KEY(scope, canonical_id)
    );
  `)

  ensureCoachSchema(ctx.db)
  const scope = (): string => coachScope(ctx)
  const notify = (): void => ctx.changed('coach')
  let activeController: AbortController | undefined

  const readReviews = (key = scope()): Map<string, { feedback?: ReviewFeedback; reviewedAt?: number }> => {
    const rows = ctx.db.prepare(
      'SELECT canonical_id, feedback, reviewed_at FROM coach_reviews WHERE scope = ?'
    ).all(key) as unknown as ReviewRow[]
    const result = new Map<string, { feedback?: ReviewFeedback; reviewedAt?: number }>()
    for (const row of rows) {
      const entry: { feedback?: ReviewFeedback; reviewedAt?: number } = {}
      if (row.feedback && validFeedback(row.feedback)) entry.feedback = row.feedback
      if (row.reviewed_at !== null) entry.reviewedAt = row.reviewed_at
      result.set(row.canonical_id, entry)
    }
    return result
  }

  const reviewRows = (key = scope()): ReviewRow[] => ctx.db.prepare(
    'SELECT canonical_id, stage, next_due_on, feedback, reviewed_at FROM coach_reviews WHERE scope = ?'
  ).all(key) as unknown as ReviewRow[]

  const profile = (_input?: Record<string, never>): CoachProfile => {
    const hidden = blindProblems(ctx)
    const snapshot = visibleSnapshot(data.snapshot({forCoach:true}), hidden)
    const reviews = readReviews()
    const due = reviewRows().filter(row => !hidden.has(row.canonical_id) && row.next_due_on <= reviewDate(nowSeconds())).length
    return analyze(snapshot, vp.getVPHistory(), reviews, due).profile
  }

  const problemForCanonical = (canonicalId: string, snapshot = data.snapshot({forCoach:true})): Problem | undefined =>
    snapshot.problems.find(problem => problem.canonicalId === canonicalId)

  const reviewQueue = (_input?: Record<string, never>): ReviewQueue => {
    const today = reviewDate(nowSeconds())
    const hidden = blindProblems(ctx)
    const snapshot = visibleSnapshot(data.snapshot({forCoach:true}), hidden)
    const rows = reviewRows().filter(row => !hidden.has(row.canonical_id))
    const scheduled: ScheduledReview[] = []
    for (const row of rows) {
      const problem = problemForCanonical(row.canonical_id, snapshot) ?? data.getProblem({forCoach:true,id:row.canonical_id}).problem
      if (!problem) continue
      const item: ScheduledReview = {
        problem,
        stage: row.stage,
        nextDueOn: row.next_due_on,
        due: row.next_due_on <= today,
        reason: row.feedback ? `上次反馈为${({hard:'仍有困难',ok:'基本掌握',easy:'很轻松'} as Record<string,string>)[row.feedback]}` : '已加入间隔复习'
      }
      if (row.feedback && validFeedback(row.feedback)) item.feedback = row.feedback
      if (row.reviewed_at !== null) item.reviewedAt = row.reviewed_at
      scheduled.push(item)
    }
    scheduled.sort((a, b) => a.nextDueOn.localeCompare(b.nextDueOn) || a.problem.title.localeCompare(b.problem.title))

    const byCanonical = new Map(snapshot.problems.map(problem => [problem.canonicalId, problem]))
    const scheduledIds = new Set(rows.map(row => row.canonical_id))
    const backlog = [...byCanonical.values()].filter(p=>p.seen && !p.solved && !scheduledIds.has(p.canonicalId) &&
      (p.attempts > 0 || snapshot.practices.some(n=>n.canonicalId === p.canonicalId && n.outcome !== 'seen')))
    backlog.sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
    return { due: scheduled.filter(item => item.due).length, items: scheduled, backlog }
  }

  const storedSessions = (key: string, ids?: number[], limit = 200, offset = 0): TrainingSet[] => {
    const rows = (ids
      ? ctx.db.prepare('SELECT id, data FROM coach_sets WHERE scope = ? AND id IN (SELECT value FROM json_each(?))').all(key, encode(ids))
      : ctx.db.prepare('SELECT id, data FROM coach_sets WHERE scope = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(key, limit, offset)
    ) as unknown as SetRow[]
    return rows.map(row => ({ ...decode<StoredSet>(row.data), id: row.id }))
  }

  const displayOrder = (key = scope()): Map<number, number> => {
    const rows = ctx.db.prepare(
      'SELECT id FROM coach_sets WHERE scope = ? ORDER BY id ASC'
    ).all(key) as unknown as { id: number }[]
    const order = new Map<number, number>()
    rows.forEach((row, index) => order.set(row.id, index + 1))
    return order
  }

  function submissionIndex() {
    const map=new Map<string,Submission[]>()
    for(const entry of data.snapshot({forCoach:true}).submissions) {
      const list=map.get(entry.canonicalId) ?? []
      list.push(entry)
      map.set(entry.canonicalId,list)
    }
    return map
  }
  const presentSession = (session: TrainingSet, records = submissionIndex(), order = displayOrder()): TrainingSet => {
    const items = session.items.map(item => {
      const submissions = (records.get(requireProblem(item.id).canonicalId)??[]).filter(s=>s.submittedAt >= session.createdAt)
      const presented: TrainingItem = {
        ...item,
        submitted: submissions.length > 0,
        solved: submissions.some(submission => /^(?:ACCEPTED|OK|AC)$/i.test(submission.verdict))
      }
      if (session.blind && !session.revealedAt ) {
        return {
          id: item.id,
          openedAt: item.openedAt,
          title: `练习 ${session.items.indexOf(item) + 1}`,
          url: item.url,
          minutes: item.minutes,
          platform: item.platform,
          ...(presented.submitted !== undefined ? { submitted: presented.submitted } : {}),
          ...(presented.solved !== undefined ? { solved: presented.solved } : {})
        }
      }
      return presented
    })
    const displayNo = order.get(session.id)
    return displayNo !== undefined ? { ...session, displayNo, items } : { ...session, items }
  }

  const canonicalFor = (id: string): string => requireProblem(id).canonicalId

  const persistSession = (session: TrainingSet): void => {
    const { id, displayNo: _displayNo, ...stored } = session
    ctx.db.prepare('UPDATE coach_sets SET data = ? WHERE scope = ? AND id = ?')
      .run(encode(stored), scope(), id)
  }

  const presentSessions = (found: TrainingSet[], key: string): TrainingSet[] => {
    if (!found.length) return []
    const records = submissionIndex()
    const order = displayOrder(key)
    return found.map(item => presentSession(item, records, order))
  }

  const resolveSessions = (ids: number[]): TrainingSet[] => {
    const key = scope()
    return ids.length ? presentSessions(storedSessions(key, ids), key) : []
  }

  const sessions: CoachApi['sessions'] = input => {
    if (input?.id !== undefined) return resolveSessions([input.id])
    const key = scope()
    const limit = Math.max(1, Math.min(200, Math.floor(input?.limit ?? 50)))
    const offset = Math.max(0, Math.floor(input?.offset ?? 0))
    return presentSessions(storedSessions(key, undefined, limit, offset), key)
  }

  function insertSession(key: string, draft: TrainingDraft): TrainingSet {
    const stored: StoredSet = { ...draft, createdAt: nowSeconds(), status: 'active' }
    const insert = ctx.db.prepare('INSERT INTO coach_sets(scope, data) VALUES(?, ?)').run(key, encode(stored))
    return { ...stored, id: Number(insert.lastInsertRowid) }
  }

  const confirmTraining: CoachApi['confirmTraining'] = ({messageId}) => {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) throw new Error('训练预览编号无效。')
    const key = scope()
    const id = atomic(ctx.db, () => {
      const row = ctx.db.prepare(`SELECT thread_id,session_json,proposal_json FROM coach_messages
        WHERE scope_key=? AND id=? AND role='assistant'`).get(key, messageId)
      if (!row) throw new Error('找不到当前账号的训练预览。')
      if (row.session_json) return Number(row.thread_id)
      if (typeof row.proposal_json !== 'string') throw new Error('训练预览已失效，请重新选题。')
      const draft = verifiedDraft(data, blindProblems(ctx), JSON.parse(row.proposal_json))
      const session = insertSession(key, draft)
      ctx.db.prepare('UPDATE coach_messages SET session_json=?, proposal_json=NULL WHERE scope_key=? AND id=?')
        .run(encode({id: session.id}), key, messageId)
      return Number(row.thread_id)
    })
    notify()
    return chatApi.messages({id})
  }

  const recommend: CoachApi['recommend'] = async input => {
    const key = scope()
    activeController?.abort()
    const controller = new AbortController()
    activeController = controller
    try {
      const hidden = blindProblems(ctx)
      const bundle = analyze(visibleSnapshot(data.snapshot({forCoach:true}), hidden), vp.getVPHistory(), readReviews(key), reviewQueue().due)
      let vpSummary: string[] = []
      try {
        vpSummary = vp.getVPHistory({ limit: 5 }).sessions.map(session => {
          const perf = session.performance !== null ? `表现分 ${Math.round(session.performance)}` : '暂无表现分'
          const status = session.status === 'rated' ? '计分' : session.status === 'practice' ? '练习' : session.status === 'archived' ? '初始化前' : '待定'
          return `${session.name}（${session.platform}，${session.official?'正式赛':'VP'}，${status}，${perf}）`
        })
      } catch {
        vpSummary = []
      }
      const result = await choose(ctx, data, bundle, input ?? {}, controller.signal, {
        hidden,
        memories: chatApi.memories(),
        vpSummary,
      })
      if (controller.signal.aborted || scope() !== key) throw new Error('账号已切换或推荐已取消')
      if (result.mode === 'model') {
        try { verifiedDraft(data, blindProblems(ctx), result) }
        catch { throw new Error('选题期间题目记录已变化，请重新选题。') }
      }
      const session = insertSession(key, result)
      notify()
      return presentSession(session, submissionIndex(), displayOrder(key))
    } finally {
      if (activeController === controller) activeController = undefined
    }
  }

  const updateSession: CoachApi['updateSession'] = input => {
    const key = scope()
    const session = storedSessions(key, [input.id])[0]
    if (!session) return null
    if (input.action === 'delete') {
      ctx.db.prepare('DELETE FROM coach_sets WHERE scope = ? AND id = ?').run(key, input.id)
      notify()
      return null
    }
    const now = nowSeconds()
    if (input.action === 'finish') { session.status = 'finished'; session.revealedAt ??= now }
    if (input.action === 'skip') session.status = 'skipped'
    if (input.action === 'reveal') session.revealedAt = now
    if (input.action === 'open' && input.problemId) {
      const item = session.items.find(candidate =>
        candidate.id === input.problemId || canonicalFor(candidate.id) === canonicalFor(input.problemId as string)
      )
      if (item) item.openedAt = now
    }
    persistSession(session)
    notify()
    return presentSession(session, submissionIndex(), displayOrder(key))
  }

  const schedule: CoachApi['schedule'] = input => {
    const key = scope()
    const snapshot = data.snapshot({forCoach:true})
    const canonicalId = canonicalFor(input.id)
    if (input.action === 'remove') {
      ctx.db.prepare('DELETE FROM coach_reviews WHERE scope = ? AND canonical_id = ?').run(key, canonicalId)
      notify()
      return reviewQueue()
    }
    const existing = reviewRows(key).find(row => row.canonical_id === canonicalId)
    const now = nowSeconds()
    if (input.action === 'add') {
      if (!existing) {
        const planned = nextReview(0, undefined, now)
        ctx.db.prepare(`
          INSERT INTO coach_reviews(scope, canonical_id, stage, next_due_on, feedback, reviewed_at)
          VALUES(?, ?, ?, ?, NULL, NULL)
        `).run(key, canonicalId, planned.stage, planned.nextDueOn)
      }
    } else {
      const feedback = input.action as ReviewFeedback
      if (!validFeedback(feedback)) throw new Error('无效的复习反馈')
      const planned = nextReview(existing?.stage ?? 0, feedback, now)
      ctx.db.prepare(`
        INSERT INTO coach_reviews(scope, canonical_id, stage, next_due_on, feedback, reviewed_at)
        VALUES(?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, canonical_id) DO UPDATE SET
          stage = excluded.stage,
          next_due_on = excluded.next_due_on,
          feedback = excluded.feedback,
          reviewed_at = excluded.reviewed_at
      `).run(key, canonicalId, planned.stage, planned.nextDueOn, feedback, now)
    }
    notify()
    return reviewQueue()
  }

  const revise: CoachApi['revise'] = input => {
    const snapshot = data.snapshot({forCoach:true})
    const practice = snapshot.practices.find(item => item.id === input.id)
    if (!practice) return null
    if (input.remove) {
      data.deletePractice({ id: practice.id })
      notify()
      return null
    }
    const text = input.text ?? practice.text
    const problemId = input.problemId ?? practice.problemId
    const changedProblem = canonicalFor(problemId) !== practice.canonicalId
    const saved = data.savePractice({
      id: practice.id,
      problemId,
      text,
      submissionId: changedProblem ? null : practice.submissionId,
      insight: practice.insight,
      mistakes: practice.mistakes,
      assistance: input.assistance ?? practice.assistance,
      outcome: practice.outcome,
      minutes: input.minutes !== undefined ? input.minutes : practice.minutes,
      occurredAt: practice.occurredAt
    })
    notify()
    return saved
  }

  const chatApi = dialogue(ctx, data, vp, {
    profile,
    resolveSessions
  }, scope)

  return {
    profile,
    recommend,
    sessions,
    updateSession,
    reviewQueue,
    schedule,
    ...chatApi,
    confirmTraining,
    cancel: input => {
      activeController?.abort()
      chatApi.cancel(input)
    },
    revise
  }
}
