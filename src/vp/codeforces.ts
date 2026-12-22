// SPDX-License-Identifier: GPL-3.0-only
// Adapted from CF Compass 313fb6e, MIT (carrot/CF-COMPASS-LICENSE).
// See electron/services/{virtual-reference,virtual-score,contest-session}.cjs.
import {assertResult, finite, idString, normalize, object, rows, whole} from './domain'
import type {Board, Contest, JsonObject, Personal, Result} from './domain'
import type {VPTask} from './api'

const ignored = new Set(['COMPILATION_ERROR', 'DENIAL_OF_JUDGEMENT', 'CE'])
const rejected = new Set(['WRONG_ANSWER', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'RUNTIME_ERROR',
  'IDLENESS_LIMIT_EXCEEDED', 'PRESENTATION_ERROR', 'CRASHED', 'WA', 'TLE', 'MLE', 'RE', 'ILE', 'PE'])

export function unwrapCF(value: unknown): unknown {
  if (value && typeof value === 'object' && 'status' in value) {
    if (value.status !== 'OK') throw new Error('Codeforces 暂未提供该数据，请稍后重试。')
    return object(value).result
  }
  return value
}

export function cfContest(v: JsonObject): Contest {
  if (!whole(v.id, 1, 99_999) || !['CF','ICPC'].includes(String(v.type)) || v.phase !== 'FINISHED' || v.frozen ||
      !whole(v.startTimeSeconds, 1) || !whole(v.durationSeconds, 60, 86_400))
    throw new Error('需使用已结束且解冻的 Codeforces 常规赛或 ICPC 赛。')
  return {platform:'codeforces', contestId:String(v.id), format:v.type as Contest['format'],
    start:v.startTimeSeconds, durationSeconds:v.durationSeconds, name:idString(v.name)}
}

export function cfPartyHandle(raw: unknown): string | null {
  const party = object(raw)
  if (party.teamId || party.ghost || !Array.isArray(party.members) || party.members.length !== 1) return null
  return normalize(idString(object(party.members[0]).handle))
}

export function cfPoints(maximum: number, elapsed: number, wrong: number, duration: number, scaled = false) {
  return Math.max(.3 * maximum, maximum - Math.floor(maximum * Math.floor(elapsed/60) / 250 * (scaled ? 7200/duration : 1) + 1e-9) - 50 * wrong)
}

// Determine the valid penalty or decay rules by replaying the official scoreboard.
// An unsupported custom rule still permits an explicitly entered final score.
function consistent(board: Board, cells: JsonObject[], score: number, penalty: number): number {
  let solved = 0, minutes = 0, wrong = 0
  for (const [i,cell] of cells.entries()) {
    if (!finite(cell.points) || cell.points <= 0) continue
    const t = cell.bestSubmissionTimeSeconds, wa = cell.rejectedAttemptCount
    const max = board.tasks[i].max
    if (!whole(t,0,board.durationSeconds) || !whole(wa)) {board.models=[]; return 0}
    solved++
    if (board.format === 'ICPC') {
      if (cell.points !== 1) board.models = []
      minutes += Math.floor(t/60)
      wrong += wa
    } else if (penalty !== 0 || max <= 0) board.models = []
    else board.models = board.models.filter(m => Math.abs(cfPoints(max,t,wa,board.durationSeconds,m==='scaled') - Number(cell.points)) < 1e-7)
  }
  if (board.format === 'ICPC') board.models = board.models.filter(m => solved === score && penalty === minutes + Number(m)*wrong)
  return solved
}

function cfRowScore(row: JsonObject): Result {
  const score = row.points, penalty = row.penalty
  if (!finite(score) || !whole(penalty)) throw new Error('榜单缺少分数或罚时。')
  // Hacks can make an official competitor's score negative. A VP never earns hack points.
  return {score, penalty}
}

function finalCells(row: JsonObject, taskCount: number): JsonObject[] {
  const cells = rows(row.problemResults, '榜单缺少各题成绩。', 100)
  if (cells.length !== taskCount || cells.some(c => c.type !== 'FINAL' || !finite(c.points)))
    throw new Error('原场成绩还未全部确定，请等待判题完成。')
  return cells
}

export function parseCFBoard(input: unknown, ratingChanges: unknown, contestId: string, account: string): Board {
  const raw = object(unwrapCF(input))
  const contest = cfContest(object(raw.contest))
  if (contest.contestId !== contestId) throw new Error('榜单不属于所选比赛。')
  const tasks = rows(raw.problems,'缺少原场题单。',100).map(p => {
    const index = idString(p.index)
    if (!/^[a-zA-Z0-9]{1,10}$/.test(index)) throw new Error('原题编号无效。')
    return {index,key:'codeforces/' + contestId + index.toUpperCase(),max:finite(p.points) ? p.points : 0}
  })
  if (!tasks.length || new Set(tasks.map(t=>t.key)).size !== tasks.length) throw new Error('原场题单为空或重复。')
  const board: Board = {...contest, tasks, field:[], missedRated:0, ownOfficial:false,
    models:contest.format==='ICPC' ? [10,20] : ['normal','scaled']}
  const me = normalize(account)
  const old = new Map<string,number>()
  for (const change of rows(unwrapCF(ratingChanges),'缺少原场 ratingChanges 数据。')) {
    const key = normalize(idString(change.handle))
    if (String(change.contestId) !== contestId || old.has(key) || !whole(change.oldRating,-500,5999))
      throw new Error('原场赛前分缺失、重复或与所选比赛不符。')
    if (key === me) board.ownOfficial = true
    else old.set(key,change.oldRating)
  }
  let checks = 0
  const seen = new Set<string>()
  for (const row of rows(raw.rows)) {
    if (object(row.party).participantType !== 'CONTESTANT') continue
    const key = cfPartyHandle(row.party)
    if (!key) continue
    if (seen.has(key)) throw new Error('榜单中参赛者重复。')
    seen.add(key)
    const {score,penalty} = cfRowScore(row)
    const cells = finalCells(row,tasks.length)
    if (board.models.length) checks += consistent(board,cells,score,penalty)
    if (key === me) {
      board.ownOfficial = true
      board.officialResult = {score,penalty,tasks:personalCells(cells,board),source:'standings'}
      continue
    }
    board.field.push([score,penalty,old.get(key) ?? null])
    old.delete(key)
  }
  board.missedRated = old.size
  if (checks < 2) board.models = []
  if (!board.field.length) throw new Error('原场没有可比较的个人成绩。')
  return board
}

/** Prefer a supplied native VP row if available, never assume it occurs in public standings. */
export function cfOwnRow(input: unknown, board: Board, account: string, start: number): Personal | null {
  const fits = rows(object(unwrapCF(input)).rows).filter(row => {
    const party = object(row.party)
    return party.participantType==='VIRTUAL' && party.startTimeSeconds===start && cfPartyHandle(party)===normalize(account)
  })
  if (!fits.length) return null
  if (fits.length > 1) throw new Error('发现多条同场同时间的 VP 成绩，暂不计分。')
  const result = cfRowScore(fits[0])
  assertResult(result)
  return {...result,tasks:personalCells(finalCells(fits[0],board.tasks.length),board),source:'standings'}
}

function personalCells(cells: JsonObject[], board: Board): VPTask[] {
  return cells.map((cell,i) => ({
    canonicalId:board.tasks[i].key, index:board.tasks[i].index,
    accepted: Number(cell.points)>0, score:Number(cell.points),
    wrong:whole(cell.rejectedAttemptCount) ? cell.rejectedAttemptCount : 0,
    elapsedSeconds: whole(cell.bestSubmissionTimeSeconds) ? cell.bestSubmissionTimeSeconds : null,
  }))
}

export interface CFAttempt {id:string; index:string; elapsed:number; verdict:string}
export function cfAttemptFromRaw(v: JsonObject, board: Board, account:string, start:number): CFAttempt|null {
  const party = object(v.author)
  if (party.participantType !== 'VIRTUAL') return null
  const abs = v.creationTimeSeconds, rel = v.relativeTimeSeconds
  if (!whole(abs,1) || (rel != null && !whole(rel))) throw new Error('比赛提交时间不完整。')
  const identified = party.startTimeSeconds ?? (rel != null ? abs-rel : null)
  if (identified !== start) return null
  if (String(v.contestId ?? object(v.problem).contestId) !== board.contestId || cfPartyHandle(party)!==normalize(account) || !whole(v.id,1))
    throw new Error('本场提交账号、题号或场次不符。')
  const elapsed = abs-start
  if (elapsed >= board.durationSeconds && (rel==null || rel>=board.durationSeconds)) return null
  if (!whole(elapsed,0,board.durationSeconds-1) || (rel!=null && (rel>=board.durationSeconds || Math.abs(elapsed-rel)>1)))
    throw new Error('本场提交的时间在场次边界或有冲突。')
  return {id:String(v.id), index:idString(object(v.problem).index), elapsed, verdict:String(v.verdict)}
}

export function reconstructCF(board: Board, attempts: CFAttempt[]): Personal {
  if (!attempts.length) throw new Error('没有找到这场 VP 的有效提交。请检查场次和开始时间。')
  if (new Set(attempts.map(a=>a.id)).size!==attempts.length) throw new Error('本场提交记录重复。')
  if (attempts.some(a => !board.tasks.some(p=>p.index===a.index) || !whole(a.elapsed,0,board.durationSeconds-1)))
    throw new Error('提交题号或用时不属于本次 VP。')
  if (attempts.some(a => !['OK','AC'].includes(a.verdict) && !ignored.has(a.verdict) && !rejected.has(a.verdict)))
    throw new Error('提交仍在判题中或判定类型暂不支持，请稍后再试或填写最终成绩。')
  const variants = board.models.map(model => {
    let penalty = 0, score = 0
    const tasks: VPTask[] = board.tasks.map(p => {
      const list = attempts.filter(a=>a.index===p.index && !ignored.has(a.verdict))
        .sort((a,b)=>a.elapsed-b.elapsed || Number(a.id)-Number(b.id))
      const hit = list.findIndex(a=>['OK','AC'].includes(a.verdict))
      if (board.format==='CF' && hit>=0 && list.length>hit+1)
        throw new Error('通过后有重复提交，无法从终判还原预评测，请填写原站成绩。')
      const wrong = hit<0 ? list.length : hit
      const elapsed = hit<0 ? null : list[hit].elapsed
      let earned = 0
      if (elapsed!==null) {
        if (typeof model==='number') {
          earned = 1
          penalty += Math.floor(elapsed/60)+wrong*model
        } else {
          if (p.max<=0) throw new Error('原场缺少基础分值，请填写原站成绩。')
          earned = cfPoints(p.max,elapsed,wrong,board.durationSeconds,model==='scaled')
        }
      }
      score += earned
      return {canonicalId:p.key,index:p.index,accepted:hit>=0,wrong,elapsedSeconds:elapsed,score:earned}
    })
    return {score,penalty,tasks}
  })
  if (!variants.length || variants.some(v=>v.score!==variants[0].score || v.penalty!==variants[0].penalty))
    throw new Error('无法从原榜确定本场计分规则，请填写原站成绩。')
  return {...variants[0],source:'submissions'}
}
