// Timestamps are Unix seconds. IDs are stable platform/key pairs, never DB row IDs.
import type { Platform } from '../shared/types'

export type Difficulty = number | null
export interface Problem {
  /** Exact source, e.g. luogu/CF1921D. */
  id: string
  /** Shared key for equivalent statements, e.g. codeforces/1921D. */
  canonicalId: string
  platform: Platform
  key: string
  title: string
  url: string
  tags: string[]
  /** CF rating, AtCoder Problems difficulty estimate or Luogu 1–7. */
  difficulty: Difficulty
  contestId: string | null
  /** A submission or a user-recorded practice in any matching OJ. */
  seen: boolean
  solved: boolean
  attempts: number
  firstAt: number | null
  lastAt: number | null
}
export interface Submission {
  id: number
  account: string
  externalId: string
  problemId: string
  canonicalId: string
  platform: Platform
  key: string
  contestId: string | null
  verdict: string
  submittedAt: number
  language: string
  url: string
  /** Original participant type, e.g. VIRTUAL, CONTESTANT, PRACTICE. */
  participantType: string | null
  startTimeSeconds: number | null
  relativeTimeSeconds: number | null
}
export interface OfficialRating {
  platform: Platform
  account: string
  contestId: string
  contestName: string
  rank: number | null
  oldRating: number
  newRating: number
  performance: number | null
  innerPerformance?: number | null
  ratedAt: number
}
export type Assistance = 'unknown' | 'independent' | 'hint' | 'editorial'
export type PracticeOutcome = 'unknown' | 'solved' | 'stuck' | 'attempted' | 'seen'
export interface Practice {
  id: number
  account: string
  platform: Platform
  problemId: string
  canonicalId: string
  submissionId: number | null
  /** User-authored reflection. A wrong submission alone never generates a note. */
  text: string
  insight: string
  mistakes: string[]
  assistance: Assistance
  outcome: PracticeOutcome
  minutes: number | null
  occurredAt: number
  updatedAt: number
}
export interface PracticeInput {
  /** Set id when editing an existing practice, omit when creating a new one. */
  id?: number
  /** Source id, canonical id or a URL on a supported platform. */
  problemId: string
  text: string
  submissionId?: number | null
  insight?: string
  mistakes?: string[]
  assistance?: Assistance
  outcome?: PracticeOutcome
  minutes?: number | null
  occurredAt?: number
}
export interface DataSnapshot {
  problems: Problem[]
  submissions: Submission[]
  practices: Practice[]
  ratings: OfficialRating[]
}
export interface ProblemQuery {
  forCoach?: boolean
  /** Restrict to exact source IDs returned by a catalog sync. */
  syncedOnly?: boolean
  excludeCanonicalIds?: string[]
  q?: string
  platform?: Platform
  tag?: string
  min?: number
  max?: number
  status?: 'all' | 'seen' | 'solved' | 'tried' | 'unseen' | 'noted'
  offset?: number
  limit?: number
  sort?: 'recent' | 'easy' | 'hard' | 'number'
}
export interface SourceFile {
  id: number
  problemId: string | null
  relativePath: string
  rootIndex: number
  size: number
  modifiedAt: number
  link: 'manual' | 'auto' | 'ambiguous' | 'none'
  missing: boolean
  snapshots: {id: number; createdAt: number; size: number; submissionId: number | null}[]
}
export interface ProblemDetails {
  problem: Problem
  submissions: Submission[]
  practices: Practice[]
  files: SourceFile[]
  mirrors: Problem[]
}
export interface SyncStatus {
  platform: Platform
  account: string
  running: boolean
  lastSuccess: number | null
  error: string | null
  warning: string | null
  hasMore: boolean
  submissions: number
  catalogSize: number
  catalogAt: number | null
  catalogRunning: boolean
  catalogError: string | null
}
export interface DataSummary {
  solved: number
  seen: number
  submissions: number
  practices: number
  activeDays: number
  calendar: {day: string; count: number}[]
  recent: Problem[]
  ratings: OfficialRating[]
}
export interface Statement {
  problemId: string
  url: string
  text: string
  fetchedAt: number
}
export interface DataService {
  /** In-process API. IPC bridges may wrap synchronous methods with Promise. */
  snapshot(input?: {includeCatalog?: boolean; syncedOnly?: boolean; forCoach?: boolean}): DataSnapshot
  summary(input?: {days?: number}): DataSummary
  status(): SyncStatus[]
  sync(input?: {platform?: Platform; full?: boolean}): Promise<SyncStatus[]>
  syncCatalog(input: {platform: Platform; full?: boolean}): Promise<SyncStatus>
  search(input?: ProblemQuery): {total: number; problems: Problem[]}
  tags(input?: {platform?: Platform}): string[]
  getProblem(input: {id: string; forCoach?: boolean}): ProblemDetails
  getStatement(input: {id: string; refresh?: boolean}): Promise<Statement>
  savePractice(input: PracticeInput): Practice
  deletePractice(input: {id: number}): void
  scanCode(): Promise<{files: number; linked: number; ambiguous: number; skipped: number}>
  files(input?: {problemId?: string; q?: string; offset?: number; limit?: number}): {total: number; files: SourceFile[]}
  linkCode(input: {id: number; problemId: string | null}): SourceFile
  readCode(input: {id: number; snapshotId?: number}): Promise<{name: string; text: string}>
  snapshotCode(input: {id: number; submissionId?: number}): Promise<SourceFile>
  deleteCodeSnapshot(input: {id: number}): void
}

export type DataApi = DataService
