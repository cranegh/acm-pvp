// SPDX-License-Identifier: GPL-3.0-only
import { z } from 'zod'
import type { DataApi, Practice, Submission } from '../data/api'
import { platforms } from '../shared/types'
import { formatLocalDateTime, parseLocalDateTime } from '../shared/time'
import { visiblePractice } from './blind'
import { isAC } from './evidence'
import { dateBounds, dates, paging } from './history'
import { reviewDate } from './schedule'

export const windowQuery = z.strictObject({
  start: dates.start.unwrap(), end: dates.end.unwrap(), platform: z.enum(platforms).optional(), ...paging,
})

function counts(records: Submission[]) {
  return {
    submissions: records.length,
    distinctProblems: new Set(records.map(s => s.canonicalId)).size,
    acProblems: new Set(records.filter(isAC).map(s => s.canonicalId)).size,
    activeDays: new Set(records.map(s => reviewDate(s.submittedAt))).size,
  }
}

function manualCounts(records: Practice[]) {
  const solved = records.filter(row => row.outcome === 'solved')
  return {
    records: records.length,
    distinctProblems: new Set(records.map(s => s.canonicalId)).size,
    solvedProblems: new Set(solved.map(s => s.canonicalId)).size,
    acProblems: new Set(solved.map(s => s.canonicalId)).size,
    activeDays: new Set(records.map(s => reviewDate(s.occurredAt))).size,
    linked: records.filter(row => row.submissionId !== null).length,
    standalone: records.filter(row => row.submissionId === null).length,
  }
}

function combinedCounts(submissions: Submission[], practices: Practice[]) {
  const problems = new Set([
    ...submissions.map(s => s.canonicalId),
    ...practices.map(p => p.canonicalId),
  ])
  const solved = new Set([
    ...submissions.filter(isAC).map(s => s.canonicalId),
    ...practices.filter(p => p.outcome === 'solved').map(p => p.canonicalId),
  ])
  const days = new Set([
    ...submissions.map(s => reviewDate(s.submittedAt)),
    ...practices.map(p => reviewDate(p.occurredAt)),
  ])
  return {
    records: submissions.length + practices.length,
    distinctProblems: problems.size,
    solvedProblems: solved.size,
    activeDays: days.size,
  }
}

function monthBounds(month: string) {
  const year = Number(month.slice(0, 4))
  const number = Number(month.slice(5, 7))
  const next = number === 12 ? `${year + 1}-01-01` : `${month.slice(0, 5)}${String(number + 1).padStart(2, '0')}-01`
  const start = parseLocalDateTime(`${month}-01T00:00`)!
  const end = parseLocalDateTime(`${next}T00:00`)! - 1
  return { start, end }
}

export function trainingWindow(data: DataApi, hidden: ReadonlySet<string>, input: z.infer<typeof windowQuery>) {
  const { first, last } = dateBounds(input)
  const status = data.status()
  const snapshot = data.snapshot({forCoach: true})
  const submissions = snapshot.submissions.filter(row => !hidden.has(row.canonicalId))
  const practices = snapshot.practices.filter(row => visiblePractice(hidden, row))
  const {start, end, offset = 0, limit = 12} = input
  const index = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1
  const monthCount = Math.max(0, index(end) - index(start) + 1)
  const monthAt = (value: number) =>
    String(Math.floor(value / 12)).padStart(4, '0') + '-' + String(value % 12 + 1).padStart(2, '0')
  const allMonths = Array.from({length: monthCount}, (_, i) => monthAt(index(start) + i))
  const page = allMonths.slice(offset, offset + limit)
  const requestedEnd = input.end ? last : undefined
  return {
    start, end, nextOffset: offset + limit < monthCount ? offset + limit : undefined,
    note: '本地日期含首尾，按站点内原题去重，排除未揭晓盲练。synced 是平台同步提交，manual 是用户手工补录，分开统计；缺失/未同步月份和补录状态见各站 coverage。汇总读取全部获准记录，最近 20 条只用于查看近况。无记录月份未必未训练，同步失败、历史未补全或延迟会造成缺失。AC 不能证明独立完成。',
    platforms: platforms.filter(p => !input.platform || p === input.platform).map(platform => {
      const sync = status.find(s => s.platform === platform)
      const all = submissions.filter(s => s.platform === platform)
      const manualAll = practices.filter(s => s.platform === platform)
      const rows = all.filter(s => s.submittedAt >= first && s.submittedAt <= last)
      const manualRows = manualAll.filter(s => s.occurredAt >= first && s.occurredAt <= last)
      const months = new Map<string, Submission[]>()
      for (const row of rows) {
        const month = reviewDate(row.submittedAt).slice(0, 7)
        if (!months.has(month)) months.set(month, [])
        months.get(month)!.push(row)
      }
      const manualMonths = new Map<string, Practice[]>()
      for (const row of manualRows) {
        const month = reviewDate(row.occurredAt).slice(0, 7)
        if (!manualMonths.has(month)) manualMonths.set(month, [])
        manualMonths.get(month)!.push(row)
      }
      const syncedCounts = counts(rows)
      const earliestMonth = all.length ? reviewDate(all.at(-1)!.submittedAt).slice(0, 7) : undefined
      const firstAvailable = all.length ? reviewDate(all.at(-1)!.submittedAt) : null
      const latestAvailable = all.length ? reviewDate(all[0].submittedAt) : null
      const syncIncomplete = !sync?.account || !sync.lastSuccess || !!sync.error || !!sync.warning ||
        !!sync.hasMore || (requestedEnd !== undefined && sync.lastSuccess < requestedEnd)
      const syncState = !sync?.account ? 'unbound'
        : sync.running ? 'running'
        : sync.error ? 'failed'
        : !sync.lastSuccess ? 'pending'
        : sync.warning ? 'warning'
        : sync.hasMore ? 'partial'
        : (requestedEnd !== undefined && sync.lastSuccess < requestedEnd) ? 'stale'
        : 'complete'
      const baseUnsynced = !sync?.account || !sync.lastSuccess || !!sync.error || !!sync.warning
      const monthUnsynced = (month: string) => {
        if (baseUnsynced) return true
        if (sync!.lastSuccess! < monthBounds(month).end) return true
        if (sync!.hasMore && (!earliestMonth || month <= earliestMonth)) return true
        return false
      }
      const monthRows = page.map(month => {
        const synced = counts(months.get(month) ?? [])
        const manual = manualCounts(manualMonths.get(month) ?? [])
        const missing = synced.submissions === 0 && manual.records === 0
        const unsynced = monthUnsynced(month)
        const backfilled = manual.records > 0 && synced.submissions === 0
        return {
          month, ...synced, synced, manual,
          manualRecords: manual.records,
          missing, unsynced, backfilled, noRecords: missing,
          hasSynced: synced.submissions > 0, hasManual: manual.records > 0,
          status: missing ? 'missing'
            : backfilled ? 'manual'
            : unsynced ? (synced.submissions > 0 ? 'partial' : 'unsynced')
            : manual.records > 0 ? 'mixed'
            : 'synced',
        }
      })
      const missingMonths = allMonths.filter(month => (months.get(month)?.length ?? 0) === 0 &&
        (manualMonths.get(month)?.length ?? 0) === 0)
      const unsyncedMonths = allMonths.filter(month => monthUnsynced(month))
      const manualInfo = {
        ...manualCounts(manualRows),
        totalRecords: manualAll.length,
        hasRecords: manualRows.length > 0,
        anyRecords: manualAll.length > 0,
        firstDate: manualAll.length ? reviewDate(manualAll.at(-1)!.occurredAt) : null,
        latestDate: manualAll.length ? reviewDate(manualAll[0].occurredAt) : null,
        latestAt: manualAll.length ? formatLocalDateTime(manualAll[0].occurredAt) : null,
        months: [...new Set(manualRows.map(row => reviewDate(row.occurredAt).slice(0, 7)))].sort(),
        backfilledMonths: page.filter(month => (manualMonths.get(month)?.length ?? 0) > 0 &&
          (months.get(month)?.length ?? 0) === 0).map(month => month),
        status: manualRows.length ? 'recorded' : manualAll.length ? 'outside-range' : 'none',
      }
      const syncInfo = {
        bound: !!sync?.account,
        lastSuccess: sync?.lastSuccess ? formatLocalDateTime(sync.lastSuccess) : null,
        lastSuccessAt: sync?.lastSuccess ?? null,
        running: !!sync?.running,
        syncFailed: !!sync?.error,
        warning: !!sync?.warning,
        hasMore: !!sync?.hasMore,
        firstAvailable, latestAvailable,
        incomplete: syncIncomplete,
        status: syncState,
      }
      return {
        platform, ...syncedCounts,
        synced: syncedCounts,
        manual: manualInfo,
        combined: combinedCounts(rows, manualRows),
        coverage: {
          ...syncInfo,
          sync: syncInfo,
          manual: manualInfo,
          manualStatus: manualInfo.status,
          missingMonths,
          unsyncedMonths,
        },
        months: monthRows,
      }
    }),
  }
}
