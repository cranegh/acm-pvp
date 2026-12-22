// SPDX-License-Identifier: GPL-3.0-only
import type { VPPlatform } from './api'

// The selector is a time budget shared by both sites. A particular platform
// may have no contests short enough for the selected budget.
const timeBudgets = [100, 120, 135, 150, 180] as const
export const VP_DURATION_OPTIONS: Record<VPPlatform, readonly number[]> = {
  codeforces: timeBudgets,
  atcoder: timeBudgets,
}

export function vpDurationOptions(platform: VPPlatform): readonly number[] {
  return VP_DURATION_OPTIONS[platform]
}

export function defaultDurationMinutes(platform: VPPlatform): number {
  return platform === 'atcoder' ? 100 : 120
}

export function normalizeDurationMinutes(platform: VPPlatform, minutes: number): number {
  return VP_DURATION_OPTIONS[platform].includes(minutes)
    ? minutes
    : defaultDurationMinutes(platform)
}

export function formatDurationOption(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} 小时`
  return `${minutes} 分钟`
}
