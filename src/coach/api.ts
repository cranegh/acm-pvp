import type { Assistance, Practice, Problem } from '../data/api'
import type { Platform } from '../shared/types'

export type TopicLevel = 'collecting' | 'revisit' | 'stable' | 'building'
export interface Topic {
  tag: string
  attempted: number
  solved: number
  independent: number
  assisted: number
  /** Ranking signal for choosing exercises, not a proficiency percentage. */
  priority: number
  state: TopicLevel
  evidence: string[]
}
export interface Mistake {
  name: string
  count: number
  recentAt: number
  advice: string
  evidence: { id: string; practiceId: number; quote: string; at: number; inferred: boolean }[]
  /** Confirmed independent solves on other related problems after the last report. */
  subsequent: string[]
}
export interface CoachProfile {
  summary: {
    practiced: number
    solved: number
    independent: number
    assisted: number
    reportedTimes: number
    medianMinutes: number | null
    due: number
    noted: number
  }
  topics: Topic[]
  mistakes: Mistake[]
  /** Current notes are the source of personal memories. Edits take effect on the next read. */
  memories: Practice[]
  evidence: { id: string; title: string; url: string; tags: string[]; solved: boolean }[]
  levels: Partial<Record<Platform, { value: number; basis: string }>>
}
export interface RecommendInput {
  minutes?: number
  blind?: boolean
  tag?: string
  min?: number
  max?: number
  platform?: Platform
  count?: number
  sourceId?: string
  forceLocal?: boolean
  /** A manually assembled set can also contain previously seen questions. */
  problemIds?: string[]
  excludeIds?: string[]
  /** User instructions for AI reranking. Links and problem IDs must still come from the catalog. */
  preference?: string
}
export interface TrainingItem {
  id: string
  /** A placeholder such as 练习 1 when still blind. */
  title: string
  url: string
  minutes: number
  platform: Platform
  openedAt?: number
  submitted?: boolean
  solved?: boolean
  tags?: string[]
  difficulty?: number | null
  reason?: string
  focus?: string
  evidenceId?: string
  verified?: boolean
}
export interface TrainingSet {
  id: number
  createdAt: number
  minutes: number
  blind: boolean
  mode: 'model' | 'local' | 'manual'
  status: 'active' | 'finished' | 'skipped'
  items: TrainingItem[]
  notice?: string
  revealedAt?: number
}
export interface ScheduledReview {
  problem: Problem
  stage: number
  nextDueOn: string
  due: boolean
  feedback?: ReviewFeedback
  reviewedAt?: number
  reason: string
}
export type ReviewFeedback = 'hard' | 'ok' | 'easy'
export interface ReviewQueue {
  due: number
  items: ScheduledReview[]
  backlog: Problem[]
}
export interface CoachThread {
  id: number
  title: string
  updatedAt: number
  problemId?: string
  vpId?: string
}
export type CoachAction = 'hint' | 'explain' | 'review' | 'note' | 'vp' | 'analyse'
export interface ChatInput {
  text: string
  threadId?: number
  problemId?: string
  vpId?: string
  blind?: boolean
  action?: CoachAction
  /** Only valid with a specific problem and permission in the app settings. */
  includeCode?: boolean
  codeId?: number
  codePreview?: string
}
export interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  problemId?: string
  vpId?: string
  practiceId?: number
  /** When a user's note is ambiguous, let them pick and save their original words. */
  choices?: {id: string; label: string}[]
  session?: TrainingSet
  source?: 'model' | 'local'
  tools?: string[]
  notice?: string
  contest?: { name: string; url: string }
}
export interface ChatLog {
  thread: CoachThread
  messages: ChatMessage[]
}
export interface CoachApi {
  profile(input?: Record<string, never>): CoachProfile
  recommend(input?: RecommendInput): Promise<TrainingSet>
  sessions(input?: {limit?: number; id?: number}): TrainingSet[]
  updateSession(input: {id: number; action: 'open' | 'reveal' | 'finish' | 'skip' | 'delete'; problemId?: string}): TrainingSet | null
  reviewQueue(input?: Record<string, never>): ReviewQueue
  schedule(input: {id: string; action: 'add' | 'remove' | ReviewFeedback}): ReviewQueue
  chat(input: ChatInput): Promise<ChatLog>
  threads(input?: Record<string, never>): CoachThread[]
  messages(input: {id: number}): ChatLog
  deleteThread(input: {id: number}): void
  cancel(input?: Record<string, never>): void
  /** Apply a confirmed correction or remove a saved memory. Does not edit OJ submissions. */
  revise(input: {id: number; remove?: boolean; text?: string; assistance?: Assistance; minutes?: number | null; problemId?: string}): Practice | null
}
export type CoachService = CoachApi
