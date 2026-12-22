// SPDX-License-Identifier: GPL-3.0-only
import type { Platform } from '../shared/types'

// A UI filter, not a conversion between official rating systems. Each threshold
// is the first score of the next band, on that site's own scale.
export const difficultyBands = ['入门', '简单', '中等', '较难', '困难'] as const
export type DifficultyBand = typeof difficultyBands[number]
const thresholds: Record<Platform, number[]> = {
  codeforces: [1000, 1300, 1700, 2100],
  atcoder: [400, 800, 1200, 1600],
  luogu: [2, 3, 4, 5],
}

export function difficultyBand(platform: Platform, value: number): DifficultyBand {
  const index = thresholds[platform].filter(start => value >= start).length
  return difficultyBands[index]
}

export function bandDescription(band: DifficultyBand): string {
  const index = difficultyBands.indexOf(band)
  const range = (platform: Platform) => {
    const levels = thresholds[platform]
    const min = levels[index - 1], max = levels[index]
    if (min === undefined) return `≤ ${max - 1}`
    if (max === undefined) return `≥ ${min}`
    return max - min === 1 ? String(min) : `${min}–${max - 1}`
  }
  return `Codeforces ${range('codeforces')} · AtCoder ${range('atcoder')} · 洛谷 ${range('luogu')}`
}
