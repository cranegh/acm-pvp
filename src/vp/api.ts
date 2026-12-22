/** Unix timestamps in seconds. Ratings are training estimates, never official updates. */
export type VPPlatform = 'codeforces' | 'atcoder'
export type VPIntegrity = 'unknown' | 'blind' | 'practice'
export type VPStatus = 'archived' | 'pending' | 'rated' | 'practice'
export interface VPRating {
  platform: VPPlatform
  account: string | null
  official: number | null
  training: number | null
  baseline?: import('./official').Baseline
  provisional: boolean
  ratedCount: number
  pendingCount: number
  delta: number | null
  /** Chronological and independent of history list pagination. */
  points: {id: string; at: number; rating: number; performance: number; delta: number}[]
}
export interface VPTask {
  canonicalId: string
  index: string
  accepted: boolean
  wrong: number
  elapsedSeconds: number | null
  score: number
}
export interface VPSession {
  official?: import('./official').OfficialResult
  id: string
  platform: VPPlatform
  contestId: string
  account: string
  name: string
  url: string
  startedAt: number
  durationSeconds: number
  integrity: VPIntegrity
  status: VPStatus
  reason: string
  /** Source of this user's score, distinct from ranking evidence. */
  source: 'standings' | 'submissions' | 'manual' | 'unknown'
  boardSource: 'online' | 'import' | null
  score: number | null
  /** CF uses minutes. AtCoder uses seconds including wrong-answer penalties. */
  penalty: number | null
  tasks: VPTask[]
  rank: number | null
  participants: number | null
  missedRated: number
  peers: {width: number; wins: number; draws: number; losses: number} | null
  performance: number | null
  before: number | null
  after: number | null
  delta: number | null
  ratingModel: string | null
  lastSync: number | null
  warning: string | null
}
export interface VPHistory {
  ratings: VPRating[]
  sessions: VPSession[]
  total: number
}
export interface VPRecommendation {
  platform: VPPlatform
  contestId: string
  name: string
  url: string
  durationSeconds: number
  targetRating: number
  /** Deliberately excludes problem names, concepts, tags and outcomes. */
  reason: string
}
export interface VPRecommendInput {
  platform?: VPPlatform
  /** Maximum duration of the original contest, in minutes. */
  minutes?: number
  /** Platform-specific targeting override. */
  level?: number
  /** Previously presented suggestions to skip this time, e.g. 1921, abc400. */
  exclude?: string[]
}
export interface VPImport {
  platform: VPPlatform
  contestId: string
  startedAt: number
  durationSeconds: number
  integrity: VPIntegrity
  /** When omitted, use the platform's result or reconstruct from submissions. */
  result?: {score: number; penalty: number}
  /** Optional JSON: official CF standings & ratingChanges or AtCoder StandingsData. */
  boardJson?: string
  /** Optional AtCoder native virtual standings JSON, e.g. when sign-in is required. */
  virtualJson?: string
}
export interface VPApi {
  getVPHistory(input?: {platform?: VPPlatform; limit?: number; offset?: number; id?: string}): VPHistory
  recommendVP(input?: VPRecommendInput): Promise<VPRecommendation | null>
  syncVP(input?: {auto?: boolean; platform?: VPPlatform; id?: string}): Promise<{added: number; updated: number; warnings: string[]}>
  saveVP(input: VPImport): Promise<VPSession>
  setVPIntegrity(input: {id: string; integrity: VPIntegrity}): VPSession
  removeVP(input: {id: string}): void
}
