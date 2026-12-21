// SPDX-License-Identifier: GPL-3.0-only
// Adapted from ZF3373/icpc-workbench@5e126d1 server/src/reviews/schedule.ts.
// Use local calendar days across clock changes. A review is never counted as a submission.
import type { ReviewFeedback } from './api'

export const REVIEW_INTERVALS = [3, 7, 14, 30, 60, 120, 240, 480] as const

export function reviewDate(unix: number, offset = 0): string {
  const local = new Date(unix * 1000)
  const day = new Date(Date.UTC(local.getFullYear(), local.getMonth(), local.getDate() + offset))
  return day.toISOString().slice(0, 10)
}

export function nextReview(previous: number, feedback: ReviewFeedback | undefined, now: number) {
  const max = REVIEW_INTERVALS.length - 1
  const old = Number.isFinite(previous) ? Math.min(Math.max(0, Math.floor(previous)), max) : 0
  const stage = !feedback ? 0 : feedback === 'hard' ? Math.max(0, old - 2) : Math.min(max, old + (feedback === 'easy' ? 2 : 1))
  return { stage, nextDueOn: reviewDate(now, REVIEW_INTERVALS[stage]) }
}
