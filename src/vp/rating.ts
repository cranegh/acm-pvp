// SPDX-License-Identifier: GPL-3.0-only
import { Contestant, RatingCalculator, MAX_RATING_LIMIT, MIN_RATING_LIMIT } from './carrot/predict.mjs'
import { emptySession, finite, normalize } from './domain'
import type { Board, Opponent, SessionData } from './domain'
import type { VPSession } from './api'

type Entry = {score: number; penalty: number; old: number | null; performance: number | null}

function validEntry(value: Opponent): Entry | null {
  if (!Array.isArray(value) || !finite(value[0]) || !finite(value[1])) return null
  const old = value[2]
  const performance = value[3]
  return {
    score: value[0],
    penalty: value[1],
    old: finite(old) && old >= 0 ? old : null,
    performance: finite(performance) ? performance : null,
  }
}

function compare(a: {score: number; penalty: number}, b: {score: number; penalty: number}): number {
  return b.score - a.score || a.penalty - b.penalty
}

function sameResult(a: {score: number; penalty: number}, b: {score: number; penalty: number}): boolean {
  return a.score === b.score && a.penalty === b.penalty
}

function ratedEntries(board: Board): Entry[] {
  return board.field.map(validEntry).filter((entry): entry is Entry => entry !== null)
}

function atcoderPerformance(
  entries: Entry[],
  self: {score: number; penalty: number},
  ownOfficial: boolean,
): {value: number | null; method: string} {
  const ranked = entries.map(entry => ({...entry, own: false, rank:0}))
  if (ownOfficial) {
    const index = ranked.findIndex(entry => sameResult(entry, self))
    if (index >= 0) ranked[index] = {...ranked[index], own: true}
  } else {
    ranked.push({...self, old: null, performance: null, own: true, rank:0})
  }
  ranked.sort(compare)
  for (let i = 0; i < ranked.length; i++) {
    ranked[i].rank = i > 0 && sameResult(ranked[i], ranked[i - 1])
      ? ranked[i - 1].rank
      : i + 1
  }

  const ownRank = ranked.find(entry => entry.own)?.rank
  const anchors = ranked
    .filter(entry => !entry.own && entry.performance !== null)
    .map(entry => ({rank: entry.rank, value: entry.performance as number}))
    .sort((a, b) => a.rank - b.rank)

  if (ownRank !== undefined && anchors.length > 0) {
    let below: {rank: number; value: number} | undefined
    let above: {rank: number; value: number} | undefined
    for (const anchor of anchors) {
      if (anchor.rank <= ownRank) below = anchor
      if (anchor.rank >= ownRank) {
        above = anchor
        break
      }
    }
    if (below && above) {
      const value = below.rank === above.rank
        ? (below.value + above.value) / 2
        : below.value + (above.value - below.value) * (ownRank - below.rank) / (above.rank - below.rank)
      return {value, method: 'AtCoder 实测 Performance 按名次邻近线性插值'}
    }
    return {value: (below ?? above)?.value ?? null, method: 'AtCoder 实测 Performance 使用最近名次样本'}
  }

  const segment = ranked.filter(entry => entry.score === self.score)
  const rated = segment
    .filter(entry => !entry.own && entry.old !== null && entry.old > 0)
    .map(entry => entry.old as number)
    .sort((a, b) => a - b)
  const ownIndex = segment.findIndex(entry => entry.own)
  if (rated.length === 0 || ownIndex < 0) {
    return {value: null, method: 'AtCoder 同分段缺少可用的实测表现与赛前分样本'}
  }

  const percentile = 1 - (ownIndex + 0.5) / (segment.length + 1)
  const position = percentile * (rated.length - 1)
  const low = Math.floor(position)
  const high = Math.ceil(position)
  const quantile = rated[low] + (rated[high] - rated[low]) * (position - low)
  const median = rated[Math.floor((rated.length - 1) / 2)]
  return {
    value: quantile * 0.75 + median * 0.25,
    method: 'AtCoder 同分段赛前分按罚时名次作经验分位估计，并以中位数作 25% 平滑',
  }
}

export function settle(data: SessionData, board: Board | null, before: number, disqualified?: string): VPSession {
  const session = emptySession(data)
  const result = data.result
  const matchingBoard = board !== null &&
    board.platform === data.contest.platform &&
    board.contestId.toLowerCase() === data.contest.contestId.toLowerCase()
  const entries = matchingBoard ? ratedEntries(board) : []
  const usableResult = result !== null &&
    finite(result.score) && result.score >= 0 &&
    finite(result.penalty) && result.penalty >= 0

  if (matchingBoard && usableResult) {
    const self = {score: result.score, penalty: result.penalty}
    const ranked = entries.slice()
    ranked.push({...self, old:null, performance:null})
    session.rank = ranked.filter(entry => compare(entry, self) < 0).length + 1
    session.participants = ranked.length
    session.missedRated = finite(board.missedRated) && board.missedRated > 0
      ? Math.floor(board.missedRated)
      : 0

    const peersEntries = entries
    const reference = data.contest.platform === 'codeforces' && before <= 0
      ? 1400
      : Math.max(0, finite(before) ? before : 0)
    let selected: Entry[] = []
    let width = 100
    for (width = 100; width <= 300; width += 50) {
      selected = peersEntries.filter(entry =>
        entry.old !== null && entry.old > 0 && Math.abs(entry.old - reference) <= width,
      )
      if (selected.length >= 10) break
    }
    if (selected.length > 0) {
      session.peers = {
        width: Math.min(width, 300),
        wins: selected.filter(entry => compare(self, entry) < 0).length,
        draws: selected.filter(entry => sameResult(self, entry)).length,
        losses: selected.filter(entry => compare(self, entry) > 0).length,
      }
    }
  }

  if (data.integrity === 'practice') {
    session.status = 'practice'
    session.reason = '本场标记为练习，不更新训练分。'
    return session
  }
  if (disqualified) {
    session.status = 'practice'
    session.reason = `本场不计分，${disqualified}`
    return session
  }
  if (matchingBoard && board.ownOfficial) {
    session.status = 'practice'
    session.reason = '账号已参加原赛，本场不属于盲打，不更新训练分。'
    return session
  }
  if (data.integrity !== 'blind') {
    session.reason = '完成方式未确认为盲打，暂不更新训练分。'
    return session
  }
  if (!matchingBoard) {
    session.reason = board ? '榜单与本场比赛不匹配，无法可靠计算。' : '缺少原赛完整榜单，暂不能计算名次与训练分。'
    return session
  }
  if (!usableResult) {
    session.reason = '缺少可靠的本场得分或罚时，暂不能计算。'
    return session
  }
  if (!finite(data.startedAt) || !finite(data.contest.durationSeconds) ||
      !finite(data.lastSync) || data.lastSync < data.startedAt + data.contest.durationSeconds) {
    session.reason = '尚无数据证明本场已完成完整时长，暂不更新训练分。'
    return session
  }

  const ratedCount = entries.filter(entry => entry.old !== null && entry.old > 0).length
  if (ratedCount < 20) {
    session.reason = `可用的已评级对手仅 ${ratedCount} 人，至少需要 20 人才更新训练分。`
    return session
  }

  const self = {score: result.score, penalty: result.penalty}
  const effectiveBefore = finite(before) ? before : 0

  if (data.contest.platform === 'codeforces') {
    const contestants: Contestant[] = []
    for (const entry of entries) {
      if (entry.old === null) continue
      contestants.push(new Contestant(
        '',
        entry.score,
        entry.penalty,
        entry.old === 0 ? 1400 : entry.old,
      ))
    }
    const base = effectiveBefore > 0 ? effectiveBefore : 1400
    const own = new Contestant(normalize(data.account), self.score, self.penalty, base)
    contestants.push(own)

    try {
      const calculator = new RatingCalculator(contestants)
      calculator.calculate(false)
      const rawDelta = own.delta
      if (!finite(rawDelta)) throw new Error('invalid delta')

      const min = Math.ceil(MIN_RATING_LIMIT)
      const max = Math.floor(MAX_RATING_LIMIT) - 1
      const expression = (rating: number): number =>
        calculator.calculateDelta(own, rating) + calculator.adjustment
      let low = min
      let high = max
      if (expression(low) <= 0) {
        high = low
      } else if (expression(high) > 0) {
        low = high
      } else {
        while (low + 1 < high) {
          const mid = Math.floor((low + high) / 2)
          if (expression(mid) <= 0) high = mid
          else low = mid
        }
        low = high
      }
      const performance = Math.max(min, Math.min(max, low))
      const after = Math.max(min, Math.min(max, Math.round(base + rawDelta)))
      session.status = 'rated'
      session.reason = '依据完整榜单与 Carrot RatingCalculator 虚拟插入估算，新手赛前分按 1400 暂定。'
      session.before = base
      session.after = after
      session.delta = after - base
      session.performance = performance
      session.ratingModel = 'cf-carrot-virtual-insert-v1'
      return session
    } catch {
      session.reason = 'Codeforces 评分计算未能可靠完成，训练分保持不变。'
      return session
    }
  }

  const estimate = atcoderPerformance(entries, self, board.ownOfficial)
  if (estimate.value === null || !finite(estimate.value)) {
    session.reason = `${estimate.method}，无法可靠估算本场表现。`
    return session
  }
  const base = Math.max(0, effectiveBefore)
  const delta = Math.round((estimate.value - base) * 0.25)
  const after = Math.max(0, base + delta)
  session.status = 'rated'
  session.reason = `${estimate.method}，按表现与赛前分差的 25% 更新训练分。`
  session.before = base
  session.after = after
  session.delta = after - base
  session.performance = Math.round(estimate.value)
  session.ratingModel = 'abc-performance-interpolation-ewma25-v1'
  return session
}
