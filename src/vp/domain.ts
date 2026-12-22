// SPDX-License-Identifier: GPL-3.0-only
import type { VPIntegrity, VPPlatform, VPSession, VPTask } from './api'

export type Format = 'CF' | 'ICPC' | 'ABC'
export interface Contest {
  platform: VPPlatform
  contestId: string
  name: string
  /** Original round start in Unix seconds. Zero only before fetching a round. */
  start: number
  durationSeconds: number
  format: Format
}
export interface Result {score: number; penalty: number}
export interface Personal extends Result {tasks: VPTask[]; source: Exclude<VPSession['source'], 'unknown'>}
// No handles, titles, source code or affiliations are required for recomputation.
// Zero denotes a newcomer. Null denotes a non-rated participant.
export type Opponent = [score: number, penalty: number, old: number | null, performance?: number | null]
export interface Board extends Contest {
  field: Opponent[]
  missedRated: number
  ownOfficial: boolean
  officialResult?: Personal
  fetchedAt?: number
  tasks: {index: string; key: string; max: number}[]
  /** Calibrated score rules, including all alternatives if the evidence is ambiguous. */
  models: (10 | 20 | 'normal' | 'scaled')[]
}
export interface SessionData {
  contest: Contest
  startedAt: number
  account: string
  integrity: VPIntegrity
  result: Personal | null
  boardSource: 'online' | 'import' | null
  lastSync: number | null
  warning: string | null
  /** For corrections and automatic reconnection. */
  fingerprint: string
}

export const PLATFORMS = ['codeforces', 'atcoder'] as const
export function platformOf(v: unknown): VPPlatform {
  if (v !== 'codeforces' && v !== 'atcoder') throw new Error('VP 仅支持 Codeforces 和 AtCoder。')
  return v
}
export function integrityOf(v: unknown): VPIntegrity {
  if (v !== 'blind' && v !== 'practice' && v !== 'unknown') throw new Error('请选择本场的完成方式。')
  return v
}
export function contestOf(platform: VPPlatform, value: unknown): string {
  if (typeof value !== 'string') throw new Error('缺少原场编号。')
  const id = value.trim().toLowerCase()
  if (platform === 'codeforces' && /^[1-9]\d{0,4}$/.test(id)) return id
  if (platform === 'atcoder' && /^abc\d{3,4}$/.test(id)) return id
  throw new Error(platform === 'codeforces' ? '请输入常规 Codeforces 比赛编号，如 1921。' : '请输入 ABC 比赛编号，如 abc400。')
}
export function contestUrl(platform: VPPlatform, contestId: string): string {
  const id = contestOf(platform, contestId)
  return platform === 'codeforces' ? 'https://codeforces.com/contest/' + id : 'https://atcoder.jp/contests/' + id
}
export function sessionKey({contest, account, startedAt}: SessionData): string {
  return [contest.platform, normalize(account), contest.contestId, startedAt].join(':')
}
export function normalize(account: string): string { return account.trim().toLowerCase() }
export function now(): number { return Math.floor(Date.now()/1000) }
export function finite(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v) }
export function whole(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number {
  return finite(v) && Number.isSafeInteger(v) && v >= min && v <= max
}
export function idString(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 120) throw new Error('比赛数据缺少有效标识。')
  return v.trim()
}
export function assertResult(r: Result): void {
  if (!finite(r.score) || r.score < 0 || r.score > 1e8 || !finite(r.penalty) || r.penalty < 0 || r.penalty > 1e8)
    throw new Error('本场得分或罚时超出可用范围。')
}
export type JsonObject = Record<string, unknown>
export function object(v: unknown, message = '原站数据格式不匹配。'): JsonObject {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(message)
  return v as JsonObject
}
export function rows(v: unknown, message = '原站数据缺少记录列表。', max = 100_000): JsonObject[] {
  if (!Array.isArray(v) || v.length > max) throw new Error(message)
  for (const item of v) object(item, message)
  return v as JsonObject[]
}

export function parseJson(data: string, message = '无法解析原站 JSON。请检查内容和登录状态。'): unknown {
  if (typeof data !== 'string' || data.length > 100_000_000) throw new Error('数据太大，暂不支持该场。')
  try {return JSON.parse(data)} catch {throw new Error(message)}
}

export function emptySession(data: SessionData): VPSession {
  const {contest, account, startedAt, integrity, result} = data
  const {platform, contestId, name, durationSeconds} = contest
  return {
    id: sessionKey(data), platform, contestId, account, name,
    url: contestUrl(platform, contestId), startedAt, durationSeconds, integrity, status:'pending',
    reason: '', source:result?.source ?? 'unknown', boardSource:data.boardSource,
    score:result?.score ?? null, penalty:result?.penalty ?? null, tasks:result?.tasks ?? [],
    rank:null, participants:null, missedRated:0, peers:null, performance:null,
    before:null, after:null, delta:null, ratingModel:null, lastSync:data.lastSync, warning:data.warning,
  }
}
