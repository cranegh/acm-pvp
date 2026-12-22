// SPDX-License-Identifier: GPL-3.0-only
import type { DatabaseSync } from 'node:sqlite'
import type { OfficialRating } from '../data/api'
import type { VPPlatform } from './api'
import { contestUrl, normalize, now } from './domain'

export interface Baseline { at: number; rating: number }

// Keep the cutover independent of later changes to the official rating history.
export function baseline(db: DatabaseSync, platform: VPPlatform, account: string, latest?: number | null): Baseline | null {
  const key = 'ranking-v1:' + platform + ':' + normalize(account)
  const row = db.prepare('SELECT value FROM data_meta WHERE key=?').get(key)
  if (row) {
    let saved: Baseline
    try {
      saved = JSON.parse(String(row.value))
    } catch {
      throw new Error('训练分起点数据无效。')
    }
    if (!Number.isSafeInteger(saved?.at) || !Number.isFinite(saved.rating)) throw new Error('训练分起点数据无效。')
    return saved
  }
  // Undefined means the first official sync has not succeeded yet.
  if (latest === undefined) return null
  const start = {at: now(), rating: latest ?? (platform === 'codeforces' ? 1200 : 600)}
  db.prepare('INSERT INTO data_meta(key,value) VALUES(?,?)').run(key, JSON.stringify(start))
  return start
}

export function officialHistory(rows: readonly OfficialRating[]) {
  const latest = new Map<string, OfficialRating & {platform: VPPlatform}>()
  for (const row of rows) {
    const {platform, contestId} = row
    if (platform === 'luogu' || !(platform === 'atcoder' ? /^abc\d{3,4}$/ : /^[1-9]\d{0,4}$/).test(contestId)) continue
    const id = `official:${platform}:${normalize(row.account)}:${contestId}`
    const existing = latest.get(id)
    if (!existing || row.ratedAt >= existing.ratedAt) latest.set(id, {...row, platform})
  }
  return Array.from(latest, ([id, row]) => ({
    id, name: row.contestName, platform: row.platform, contestId: row.contestId,
    account: row.account, ratedAt: row.ratedAt, rank: row.rank, performance: row.performance,
    before: row.oldRating, after: row.newRating, delta: row.newRating - row.oldRating,
    url: contestUrl(row.platform, row.contestId),
  })).sort((a, b) => b.ratedAt - a.ratedAt || a.id.localeCompare(b.id))
}
export type OfficialResult = ReturnType<typeof officialHistory>[number]
