// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from 'node:crypto'
import { requireProblem } from '../data/identity'
import type { Submission, Problem } from '../data/api'
import type { AppContext } from '../shared/core'
import type { DataApi } from '../data/api'
import type { VPApi } from '../vp/api'
import { dialogue } from './dialogue'
import { choose } from './recommend'
import { analyze, epoch } from './evidence'
import { nextReview, reviewDate } from './schedule'
import { reflectionDetails } from './language'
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

interface StoredSet extends Omit<TrainingSet, 'id'> {}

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

  const scope = (): string => createHash('sha256').update(JSON.stringify(ctx.accounts().map(a=>a.platform+'/'+a.handle.toLowerCase()).sort())).digest('hex')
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
    const snapshot = data.snapshot()
    const reviews = readReviews()
    const due = reviewRows().filter(row => row.next_due_on <= reviewDate(nowSeconds())).length
    return analyze(snapshot, vp.getVPHistory(), reviews, due).profile
  }

  const problemForCanonical = (canonicalId: string, snapshot = data.snapshot()): Problem | undefined =>
    snapshot.problems.find(problem => problem.canonicalId === canonicalId)

  const reviewQueue = (_input?: Record<string, never>): ReviewQueue => {
    const today = reviewDate(nowSeconds())
    const snapshot = data.snapshot()
    const rows = reviewRows()
    const scheduled: ScheduledReview[] = []
    for (const row of rows) {
      const problem = problemForCanonical(row.canonical_id, snapshot) ?? data.getProblem({id:row.canonical_id}).problem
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

  const storedSessions = (key = scope()): TrainingSet[] => {
    const rows = ctx.db.prepare(
      'SELECT id, data FROM coach_sets WHERE scope = ? ORDER BY id DESC'
    ).all(key) as unknown as SetRow[]
    return rows.map(row => ({ ...decode<StoredSet>(row.data), id: row.id }))
  }

  function submissionIndex() {
    const map=new Map<string,Submission[]>()
    for(const entry of data.snapshot().submissions) {
      const list=map.get(entry.canonicalId) ?? []
      list.push(entry)
      map.set(entry.canonicalId,list)
    }
    return map
  }
  const presentSession = (session: TrainingSet, records = submissionIndex()): TrainingSet => {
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
    return { ...session, items }
  }

  const canonicalFor = (id: string): string => requireProblem(id).canonicalId

  const persistSession = (session: TrainingSet): void => {
    const { id, ...stored } = session
    ctx.db.prepare('UPDATE coach_sets SET data = ? WHERE scope = ? AND id = ?')
      .run(encode(stored), scope(), id)
  }

  const sessions: CoachApi['sessions'] = input => {
    const key = scope()
    const found = storedSessions(key)
    if (input?.id !== undefined) {
      const session = found.find(item => item.id === input.id)
      return session ? [presentSession(session)] : []
    }
    const limit = Math.max(1, Math.min(200, Math.floor(input?.limit ?? 50)))
    const records=submissionIndex()
    return found.slice(0, limit).map(item => presentSession(item, records))
  }

  const recommend: CoachApi['recommend'] = async input => {
    const key = scope()
    activeController?.abort()
    const controller = new AbortController()
    activeController = controller
    try {
      const bundle = analyze(data.snapshot(), vp.getVPHistory(), readReviews(key), reviewQueue().due)
      const result = await choose(ctx, data, bundle, input ?? {}, controller.signal)
      if (controller.signal.aborted || scope() !== key) throw new Error('账号已切换或推荐已取消')
      const createdAt = nowSeconds()
      const draft = result as Omit<TrainingSet, 'id' | 'createdAt' | 'status'>
      const stored: StoredSet = {
        ...draft,
        createdAt,
        status: 'active',
        items: (draft.items ?? []).map(item => ({ ...item }))
      }
      const insert = ctx.db.prepare('INSERT INTO coach_sets(scope, data) VALUES(?, ?)')
        .run(key, encode(stored))
      const session: TrainingSet = { ...stored, id: Number(insert.lastInsertRowid) }
      notify()
      return presentSession(session)
    } finally {
      if (activeController === controller) activeController = undefined
    }
  }

  const updateSession: CoachApi['updateSession'] = input => {
    const key = scope()
    const session = storedSessions(key).find(item => item.id === input.id)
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
    return presentSession(session)
  }

  const schedule: CoachApi['schedule'] = input => {
    const key = scope()
    const snapshot = data.snapshot()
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
    const snapshot = data.snapshot()
    const practice = snapshot.practices.find(item => item.id === input.id)
    if (!practice) return null
    if (input.remove) {
      data.deletePractice({ id: practice.id })
      notify()
      return null
    }
    const text = input.text ?? practice.text
    const details = reflectionDetails(text)
    const problemId = input.problemId ?? practice.problemId
    const changedProblem = canonicalFor(problemId) !== practice.canonicalId
    const saved = data.savePractice({
      id: practice.id,
      problemId,
      text,
      submissionId: changedProblem ? null : practice.submissionId,
      insight: practice.insight,
      mistakes: practice.mistakes,
      assistance: input.assistance ?? (input.text===undefined ? practice.assistance : details.assistance),
      outcome: input.text===undefined ? practice.outcome : details.outcome,
      minutes: input.minutes !== undefined ? input.minutes : (input.text===undefined ? practice.minutes : details.minutes),
      occurredAt: practice.occurredAt
    })
    notify()
    return saved
  }

  const chatApi = dialogue(ctx, data, vp, {
    profile,
    recommend,
    schedule,
    sessions,
    revise
  }, scope)

  return {
    profile,
    recommend,
    sessions,
    updateSession,
    reviewQueue,
    schedule,
    chat: chatApi.chat,
    threads: chatApi.threads,
    messages: chatApi.messages,
    deleteThread: chatApi.deleteThread,
    cancel: input => {
      activeController?.abort()
      chatApi.cancel(input)
    },
    revise
  }
}
