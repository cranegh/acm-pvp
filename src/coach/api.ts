import type { Assistance, Practice, Problem } from '../data/api'
import type { Platform } from '../shared/types'
import type { DifficultyBand } from './difficulty'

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
  /** Manually entered practice records. Separate from the model-maintained memory. */
  memories: Practice[]
  evidence: { id: string; title: string; url: string; tags: string[]; solved: boolean }[]
  levels: Partial<Record<Platform, { value: number; basis: string }>>
}
export interface RecommendInput {
  minutes?: number
  blind?: boolean
  tag?: string
  band?: DifficultyBand
  min?: number
  max?: number
  platform?: Platform
  count?: number
  sourceId?: string
  excludeIds?: string[]
  /** User instructions for personalized AI selection. Links and problem IDs must still come from the catalog. */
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
  /** Contiguous 1-based display order within the current scope; id stays the DB primary key. */
  displayNo?: number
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
export type CoachAction = 'hint' | 'explain' | 'review' | 'vp' | 'analyse'
export interface ChatInput {
  text: string
  threadId?: number
  /** Omit to keep the current association, null to clear it. */
  problemId?: string | null
  vpId?: string | null
  blind?: boolean
  action?: CoachAction
  noMemory?: boolean
  /** Only valid with a specific problem and permission in the app settings. */
  includeCode?: boolean
  codeId?: number
  codePreview?: string
}
export interface MessageSource {
  threadId: number
  messageId: number
  createdAt: number
  problemId?: string
  /** Other problems mentioned in this source also inherit blind protection. */
  relatedIds?: string[]
}
export interface CoachMemory {
  sources: MessageSource[]
  observedAt: number
  localOnly?: boolean
  id: number
  content: string
  tags: string[]
  sourceThreadId?: number
  sourceProblemId?: string
  createdAt: number
  updatedAt: number
}
export interface CoachMemoryUpdate {
  id: number
  content: string
  action: 'add' | 'update'
}
export interface TrainingPreview {
  blind: boolean
  count: number
  minutes: number
  items?: Pick<TrainingItem, 'id' | 'title' | 'minutes'>[]
}
export interface ChatMessage {
  reuse?: 'allowed' | 'local' | 'unreviewed'
  citations?: MessageSource[]
  preview?: TrainingPreview
  id: number
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  problemId?: string
  vpId?: string
  practiceId?: number
  session?: TrainingSet
  sessionDeleted?: boolean
  source?: 'model' | 'local'
  tools?: string[]
  notice?: string
  contest?: { name: string; url: string }
  memoryUpdates?: CoachMemoryUpdate[]
}
export interface ChatLog {
  thread: CoachThread
  messages: ChatMessage[]
}
export interface CoachApi {
  profile(input?: Record<string, never>): CoachProfile
  recommend(input?: RecommendInput): Promise<TrainingSet>
  sessions(input?: {limit?: number; offset?: number; id?: number}): TrainingSet[]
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
  historyAccess(): boolean
  setHistoryAccess(input: {enabled: boolean}): void
  setMessageAccess(input: {messageId: number; allowed: boolean}): void
  confirmTraining(input: {messageId: number}): ChatLog
  memories(input?: {includeLocal?: boolean}): CoachMemory[]
  saveMemory(input: {id?: number; content: string; tags?: string[]}): CoachMemory
  deleteMemory(input: {id: number}): void
}
export type CoachService = CoachApi
