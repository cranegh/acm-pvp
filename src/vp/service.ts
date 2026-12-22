// SPDX-License-Identifier: GPL-3.0-only
import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {gzipSync, gunzipSync} from 'node:zlib'
import type {
  VPApi, VPHistory, VPImport, VPIntegrity, VPPlatform, VPRecommendInput,
  VPRecommendation, VPRating, VPSession,
} from './api'
import type {DataApi, DataSnapshot, Submission} from '../data/api'
import type {AppContext} from '../shared/core'
import {
  PLATFORMS, assertResult, contestOf, finite, idString, integrityOf, normalize,
  now, platformOf, whole,
} from './domain'
import type {Board, Contest, Personal, SessionData} from './domain'
import {baseline, officialHistory, type OfficialResult} from './official'
import {settle} from './rating'
import {fetchBoard, importBoard, ownResult, suggest} from './remote'

interface Envelope {
  data: SessionData
  virtualJson?: string
  origin: 'manual' | 'auto'
}
interface Row {
  id: string
  platform: VPPlatform
  account: string
  account_key: string
  contest_id: string
  started_at: number
  duration_seconds: number
  data_json: string
  updated_at: number
}
interface BoundAccount {platform: VPPlatform; account: string}

const AUTO_FETCH_LIMIT = 3
const MANUAL_FETCH_LIMIT = 16
const AUTO_RETRY_SECONDS = 6 * 60 * 60
const AUTO_RECENT_SECONDS = 120 * 24 * 60 * 60
const MAX_DURATION = 14 * 24 * 60 * 60

class StaleWrite extends Error {}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}
function canonical(value: string): string {return value.trim().toLowerCase()}
function contestKey(value: string | null): string {return value?.trim().toLowerCase() ?? ''}
function sessionId(platform: VPPlatform, account: string, contestId: string, startedAt: number): string {
  return [platform, normalize(account), contestId, startedAt].join(':')
}
function placeholderContest(platform: VPPlatform, contestId: string, durationSeconds: number): Contest {
  return {
    platform, contestId, name: platform === 'codeforces' ? `CF ${contestId}` : contestId.toUpperCase(),
    start: 0, durationSeconds, format: platform === 'codeforces' ? 'CF' : 'ABC',
  }
}
function contestFromBoard(board: Board): Contest {
  return {
    platform: board.platform, contestId: board.contestId, name: board.name, start: board.start,
    durationSeconds: board.durationSeconds, format: board.format,
  }
}
function fingerprint(platform: VPPlatform, account: string, contestId: string, startedAt: number, submissions: Submission[]): string {
  const ids = submissions.map(s => `${s.externalId}:${s.submittedAt}:${s.verdict}:${s.canonicalId}:${s.relativeTimeSeconds}`).sort()
  return createHash('sha256').update(JSON.stringify([platform, normalize(account), contestId, startedAt, ids])).digest('hex')
}
function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS vp_sessions (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      account TEXT NOT NULL,
      account_key TEXT NOT NULL,
      contest_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      duration_seconds INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(platform, account_key, contest_id, started_at)
    );
    CREATE INDEX IF NOT EXISTS vp_sessions_order
      ON vp_sessions(platform, account_key, started_at DESC);
    CREATE TABLE IF NOT EXISTS vp_boards (
      session_id TEXT PRIMARY KEY,
      board_gzip BLOB NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)
}

export function createVP(ctx: AppContext, data: DataApi): VPApi {
  initSchema(ctx.db)
  const officialErrors = new Map<string, {at:number; message:string}>()
  const boardCache = new Map<string, Board>()
  let dirty = true
  let revision = 0
  let writeStamp = 0
  let cacheAccounts = ''
  let historyCache: VPSession[] = []
  let ratingsCache: VPRating[] = []

  function accounts(): BoundAccount[] {
    const result: BoundAccount[] = []
    const seen = new Set<string>()
    for (const value of ctx.accounts() as unknown[]) {
      if (value === null || typeof value !== 'object') continue
      const item = value as Record<string, unknown>
      if (item.platform !== 'codeforces' && item.platform !== 'atcoder') continue
      const platform = item.platform
      const candidate = [item.account, item.username, item.handle, item.login, item.name]
        .find(v => typeof v === 'string' && v.trim())
      if (typeof candidate !== 'string') continue
      const account = candidate.trim()
      if (account.length > 120) continue
      const key = `${platform}:${normalize(account)}`
      if (!seen.has(key)) {
        seen.add(key)
        result.push({platform, account})
      }
    }
    return result.sort((a, b) => `${a.platform}:${normalize(a.account)}`.localeCompare(`${b.platform}:${normalize(b.account)}`))
  }
  function accountToken(): string {
    return accounts().map(a => `${a.platform}:${normalize(a.account)}`).join('|')
  }
  function accountsOn(platform: VPPlatform): BoundAccount[] {
    return accounts().filter(a => a.platform === platform)
  }
  function requireAccount(platform: VPPlatform): string {
    const bound = accountsOn(platform)
    const label = platform === 'codeforces' ? 'Codeforces' : 'AtCoder'
    if (!bound.length) throw new Error(`请先在设置中绑定当前 ${label} 账号。`)
    if (bound.length > 1) throw new Error(`检测到多个 ${label} 账号，请先选择唯一的当前账号。`)
    return bound[0].account
  }
  function isCurrent(platform: VPPlatform, account: string): boolean {
    return accountsOn(platform).some(a => normalize(a.account) === normalize(account))
  }

  function rowOf(id: string): Row | undefined {
    return ctx.db.prepare('SELECT * FROM vp_sessions WHERE id = ?').get(id) as unknown as Row | undefined
  }
  function rowsAll(): Row[] {
    return ctx.db.prepare('SELECT * FROM vp_sessions').all() as unknown as Row[]
  }
  function envelopeOf(row: Row): Envelope {
    try {
      const value = JSON.parse(row.data_json) as Envelope
      if (!value || !value.data || !value.data.contest) throw new Error('missing data')
      return value
    } catch {
      throw new Error(`本场 VP 数据已损坏（${row.contest_id}），请删除后重新登记。`)
    }
  }
  function boardOf(id: string): Board | null {
    const cached = boardCache.get(id)
    if (cached) return cached
    const row = ctx.db.prepare('SELECT board_gzip FROM vp_boards WHERE session_id = ?').get(id) as {board_gzip?: Uint8Array} | undefined
    if (!row) return null
    try {
      if (!(row.board_gzip instanceof Uint8Array)) throw new Error('invalid blob')
      const board = JSON.parse(gunzipSync(row.board_gzip).toString('utf8')) as Board
      boardCache.set(id, board)
      return board
    } catch {
      throw new Error('缓存原榜无法解压或解析，请重新同步该场。')
    }
  }
  function transaction(write: () => void): void {
    ctx.db.exec('BEGIN IMMEDIATE')
    try {
      write()
      ctx.db.exec('COMMIT')
    } catch (error) {
      try {ctx.db.exec('ROLLBACK')} catch {/* Preserve the original error. */}
      throw error
    }
  }
  function persist(id: string, envelope: Envelope, board?: Board | null): void {
    const {data: session} = envelope
    const stamp = Math.max(Date.now(), writeStamp + 1)
    writeStamp = stamp
    const accountKey = normalize(session.account)
    transaction(() => {
      ctx.db.prepare(`
        INSERT INTO vp_sessions
          (id, platform, account, account_key, contest_id, started_at, duration_seconds, data_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          platform=excluded.platform, account=excluded.account, account_key=excluded.account_key,
          contest_id=excluded.contest_id, started_at=excluded.started_at,
          duration_seconds=excluded.duration_seconds, data_json=excluded.data_json, updated_at=excluded.updated_at
      `).run(id, session.contest.platform, session.account, accountKey, session.contest.contestId,
        session.startedAt, session.contest.durationSeconds, JSON.stringify(envelope), stamp)
      if (board === null) {
        ctx.db.prepare('DELETE FROM vp_boards WHERE session_id = ?').run(id)
      } else if (board) {
        ctx.db.prepare(`
          INSERT INTO vp_boards(session_id, board_gzip, updated_at) VALUES(?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET board_gzip=excluded.board_gzip, updated_at=excluded.updated_at
        `).run(id, gzipSync(JSON.stringify(board)), stamp)
      }
    })
    if (board === null) boardCache.delete(id)
    else if (board) boardCache.set(id, board)
    revision++
    dirty = true
  }
  function ownedRow(id: string): Row {
    const row = rowOf(id)
    if (!row || !isCurrent(row.platform, row.account)) throw new Error('未找到当前账号的这场 VP 记录。')
    return row
  }
  function assertUnchanged(row: Row): void {
    if (!isCurrent(row.platform, row.account)) throw new StaleWrite('账号已切换，已放弃过期网络结果。')
    const latest = rowOf(row.id)
    if (!latest || latest.updated_at !== row.updated_at) throw new StaleWrite('本场已修改或删除，已放弃过期网络结果。')
  }

  function buildEvidence(snapshot: DataSnapshot) {
    const catalog = new Map<string, {canonical: Set<string>; firstSeen: number | null}>()
    const byProblemKey = new Map<string, string>()
    for (const problem of snapshot.problems) {
      byProblemKey.set(`${problem.platform}:${canonical(problem.key)}`, canonical(problem.canonicalId))
      if (!problem.contestId) continue
      const key = `${problem.platform}:${contestKey(problem.contestId)}`
      let entry = catalog.get(key)
      if (!entry) {
        entry = {canonical: new Set<string>(), firstSeen: null}
        catalog.set(key, entry)
      }
      entry.canonical.add(canonical(problem.canonicalId))
      if (problem.seen && problem.firstAt !== null && (!entry.firstSeen || problem.firstAt < entry.firstSeen))
        entry.firstSeen = problem.firstAt
    }
    const submissionsByContest = new Map<string, Submission[]>()
    const submissionsByCanonical = new Map<string, Submission[]>()
    for (const submission of snapshot.submissions) {
      const account = normalize(submission.account)
      const contest = `${account}:${submission.platform}:${contestKey(submission.contestId)}`
      const problem = canonical(submission.canonicalId)
      const contestList = submissionsByContest.get(contest) ?? []
      contestList.push(submission)
      submissionsByContest.set(contest, contestList)
      const problemList = submissionsByCanonical.get(problem) ?? []
      problemList.push(submission)
      submissionsByCanonical.set(problem, problemList)
    }
    const practicesByCanonical = new Map<string, DataSnapshot['practices']>()
    for (const practice of snapshot.practices) {
      const key = canonical(practice.canonicalId)
      const list = practicesByCanonical.get(key) ?? []
      list.push(practice)
      practicesByCanonical.set(key, list)
    }
    const officials = new Map<string, DataSnapshot['ratings']>()
    for (const rating of snapshot.ratings) {
      const key = `${normalize(rating.account)}:${rating.platform}:${contestKey(rating.contestId)}`
      const list = officials.get(key) ?? []
      list.push(rating)
      officials.set(key, list)
    }
    return {catalog, byProblemKey, submissionsByContest, submissionsByCanonical, practicesByCanonical, officials}
  }
  type Evidence = ReturnType<typeof buildEvidence>

  function disqualification(
    row: Row, envelope: Envelope, board: Board | null, repeated: boolean, evidence: Evidence,
  ): string | undefined {
    const account = normalize(row.account)
    const key = `${account}:${row.platform}:${row.contest_id}`
    const official = evidence.officials.get(key) ?? []
    const contestSubmissions = evidence.submissionsByContest.get(key) ?? []
    const original = contestSubmissions.some(s => {
      const type = s.participantType?.trim().toUpperCase().replace(/[ -]/g, '_')
      return type === 'CONTESTANT' || type === 'OUT_OF_COMPETITION' || type === 'OUTOFCOMPETITION'
    })
    if (official.length || original || board?.ownOfficial) return '已参加过原赛'
    if (repeated) return '重复打同场，仅首次可能计分'

    const catalogKey = `${row.platform}:${row.contest_id}`
    const catalogEntry = evidence.catalog.get(catalogKey)
    const canonicalIds = new Set(catalogEntry?.canonical ?? [])
    for (const task of envelope.data.result?.tasks ?? []) canonicalIds.add(canonical(task.canonicalId))
    if (board) {
      for (const task of board.tasks) {
        const mapped = evidence.byProblemKey.get(`${row.platform}:${canonical(task.key)}`)
        canonicalIds.add(mapped ?? canonical(task.key))
      }
    }
    if (catalogEntry?.firstSeen !== null && catalogEntry?.firstSeen !== undefined && catalogEntry.firstSeen < row.started_at)
      return '赛前已见题'
    if (contestSubmissions.some(s => s.submittedAt < row.started_at)) return '赛前已见题'
    for (const canonicalId of canonicalIds) {
      const submissions = evidence.submissionsByCanonical.get(canonicalId) ?? []
      if (submissions.some(s => s.submittedAt < row.started_at)) return '赛前已见题'
      const practices = evidence.practicesByCanonical.get(canonicalId) ?? []
      if (practices.some(p => p.occurredAt < row.started_at)) return '赛前已见题'
    }
    if (envelope.data.contest.durationSeconds > 0) {
      const end = row.started_at + envelope.data.contest.durationSeconds
      for (const canonicalId of canonicalIds) {
        const practices = evidence.practicesByCanonical.get(canonicalId) ?? []
        if (practices.some(p => p.occurredAt >= row.started_at && p.occurredAt <= end &&
          (p.assistance === 'hint' || p.assistance === 'editorial'))) return '本场使用了提示'
      }
    }
    return undefined
  }

  function calculate(account: BoundAccount, rows: Row[], snapshot: DataSnapshot, evidence: Evidence): {
    rating: VPRating; sessions: VPSession[]
  } {
    const officialRatings = snapshot.ratings
      .filter(r => r.platform === account.platform && normalize(r.account) === normalize(account.account) && finite(r.newRating))
      .sort((a, b) => a.ratedAt - b.ratedAt || a.contestId.localeCompare(b.contestId))
    const official = officialRatings.length ? officialRatings[officialRatings.length - 1].newRating : null
    const start = baseline(ctx.db, account.platform, account.account, official ?? undefined)
    const initial = start?.rating ?? (account.platform === 'codeforces' ? 1200 : 600)
    let training = initial
    let ratedCount = 0
    let pendingCount = 0
    const points: VPRating['points'] = []
    const sessions: VPSession[] = []
    const played = new Set<string>()
    const chronological = [
      ...rows.map(row => ({at: row.started_at, id: row.id, row})),
      ...officialHistory(officialRatings).map(result => ({
        at: boardOf(result.id)?.start || result.ratedAt, id: result.id, result,
      })),
    ].sort((a,b) => a.at - b.at || a.id.localeCompare(b.id))
    for (const event of chronological) {
      const board = boardOf(event.id)
      const archived = !!start && event.at <= start.at
      let session: VPSession
      if ('result' in event) {
        const result = event.result
        const contest = board ? contestFromBoard(board) : placeholderContest(result.platform,result.contestId,0)
        const sessionData: SessionData = {
          contest: {...contest,name:result.name}, account: result.account, startedAt: event.at,
          integrity:'unknown', result:board?.officialResult ?? null, lastSync:board?.fetchedAt ?? null,
          boardSource:board?'online':null, fingerprint:'', warning:officialErrors.get(event.id)?.message ?? null,
        }
        session = {...settle(sessionData,board,training,archived?'早于初始化':undefined,true), id:event.id, official:result}
        if (!board) session.reason = '等待同步正式榜单，完成后按应用算法估分。'
      } else {
        const {row} = event
        const envelope = envelopeOf(row)
        const disqualified = disqualification(row, envelope, board, played.has(row.contest_id), evidence)
        const contest = board ? contestFromBoard(board) : envelope.data.contest
        const settled = settle({...envelope.data, contest}, board, training, archived?'早于初始化':disqualified)
        session = {...settled, id: row.id, account: row.account}
        played.add(row.contest_id)
      }
      if (archived) {
        session.status = 'archived'
        session.reason = '初始化前的历史记录，仅供查看，不计入训练分。'
      }
      sessions.push(session)
      if (session.status === 'pending' && !session.official) pendingCount++
      if (session.status === 'rated') {
        ratedCount++
        if (finite(session.after)) training = session.after
        if (finite(session.after) && finite(session.performance) && finite(session.delta)) {
          points.push({
            id: session.id, at: session.startedAt, rating: session.after,
            performance: session.performance, delta: session.delta,
          })
        }
      }
    }
    return {
      rating: {
        platform: account.platform, account: account.account, official, training, baseline:start ?? undefined,
        provisional: official === null, ratedCount, pendingCount,
        delta: ratedCount ? training - initial : null, points,
      },
      sessions,
    }
  }

  function ensure(): void {
    const token = accountToken()+":"+(ctx.revision?.()??ctx.db.prepare("SELECT total_changes() AS n").get()?.n)
    if (!dirty && token === cacheAccounts) return
    const bound = accounts()
    if (!bound.length) {
      ratingsCache = PLATFORMS.map(platform => ({
        platform, account: null, official: null, training: null, provisional: false,
        ratedCount: 0, pendingCount: 0, delta: null, points: [],
      }))
      historyCache = []
      cacheAccounts = token
      dirty = false
      return
    }
    const allowed = new Set(bound.map(a => `${a.platform}:${normalize(a.account)}`))
    const allRows = rowsAll().filter(row => allowed.has(`${row.platform}:${normalize(row.account)}`))
    const snapshot = data.snapshot({includeCatalog: true})
    const evidence = buildEvidence(snapshot)
    const ratings: VPRating[] = []
    const sessions: VPSession[] = []
    for (const platform of PLATFORMS) {
      const platformAccounts = bound.filter(a => a.platform === platform)
      if (!platformAccounts.length) {
        ratings.push({
          platform, account: null, official: null, training: null, provisional: false,
          ratedCount: 0, pendingCount: 0, delta: null, points: [],
        })
        continue
      }
      for (const account of platformAccounts) {
        const rows = allRows.filter(row => row.platform === platform && normalize(row.account) === normalize(account.account))
        const result = calculate(account, rows, snapshot, evidence)
        ratings.push(result.rating)
        sessions.push(...result.sessions)
      }
    }
    sessions.sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id))
    ratingsCache = ratings
    historyCache = sessions
    cacheAccounts = token
    dirty = false
  }

  function getVPHistory(input: {platform?: VPPlatform; limit?: number; offset?: number; id?: string} = {}): VPHistory {
    const platform = input.platform === undefined ? undefined : platformOf(input.platform)
    const limit = input.limit ?? 50
    const offset = input.offset ?? 0
    if (!whole(limit, 1, 200)) throw new Error('历史数量须为 1–200 的整数。')
    if (!whole(offset, 0, 1_000_000)) throw new Error('历史偏移量无效。')
    ensure()
    let selected = historyCache
    if (platform) selected = selected.filter(s => s.platform === platform)
    if (input.id !== undefined) {
      const id = idString(input.id)
      selected = selected.filter(s => s.id === id)
    }
    return {
      ratings: ratingsCache.filter(r => !platform || r.platform === platform),
      sessions: selected.slice(offset, offset + limit),
      total: selected.length,
    }
  }

  function warningFor(board: Board | null, result: Personal | null): string | null {
    if (!board && result?.source === 'manual')
      return '已保存手填成绩；缺少原榜，暂不能计算排名和表现分。可稍后同步或导入原榜。'
    if (!board)
      return '已保存本场；缺少原榜和本人成绩。请同步原站数据，或手填成绩并导入原榜。'
    if (!result)
      return '已保存原榜，但无法从原站或提交记录还原本人成绩。请检查提交记录，或手填得分和罚时。'
    return null
  }
  function submissionsFor(snapshot: DataSnapshot, platform: VPPlatform, account: string, contestId: string): Submission[] {
    return snapshot.submissions
      .filter(s => s.platform === platform && normalize(s.account) === normalize(account) && contestKey(s.contestId) === contestId)
      .sort((a, b) => a.submittedAt - b.submittedAt || a.externalId.localeCompare(b.externalId))
  }
  function assertSaveUnchanged(existing: Row | undefined, id: string, platform: VPPlatform, account: string): void {
    if (!isCurrent(platform, account)) throw new StaleWrite('账号已切换，已放弃保存过期的原站结果。')
    const latest = rowOf(id)
    if (existing && (!latest || latest.updated_at !== existing.updated_at))
      throw new StaleWrite('本场已在等待期间被修改或删除，请重新保存。')
    if (!existing && latest) throw new StaleWrite('本场已在等待期间被其他操作登记，请重新保存。')
  }

  async function saveVP(input: VPImport): Promise<VPSession> {
    if (!input || typeof input !== 'object') throw new Error('缺少本场 VP 数据。')
    const platform = platformOf(input.platform)
    const contestId = contestOf(platform, input.contestId)
    const account = requireAccount(platform)
    const integrity = integrityOf(input.integrity)
    if (!whole(input.startedAt, 1_262_304_000) || input.startedAt > now())
      throw new Error('VP 开始时间无效：须为不晚于当前时间的 Unix 秒时间戳。')
    if (!whole(input.durationSeconds, 300, MAX_DURATION))
      throw new Error('原赛时长须为 300 秒至 14 天的整数。')
    if (input.result !== undefined) {
      if (!input.result || typeof input.result !== 'object') throw new Error('手填成绩格式无效。')
      assertResult(input.result)
    }
    if (input.boardJson !== undefined && (typeof input.boardJson !== 'string' || !input.boardJson.trim()))
      throw new Error('原榜 JSON 不能为空。')
    if (input.virtualJson !== undefined && (typeof input.virtualJson !== 'string' || !input.virtualJson.trim()))
      throw new Error('虚拟榜 JSON 不能为空。')

    const id = sessionId(platform, account, contestId, input.startedAt)
    const existing = rowOf(id)
    const previous = existing ? envelopeOf(existing) : undefined
    const oldBoard = existing ? boardOf(id) : null
    const imported = input.boardJson === undefined ? undefined
      : importBoard(input.boardJson, platform, contestId, account, input.durationSeconds)
    const board = imported ?? oldBoard
    if (board) {
      if (board.durationSeconds !== input.durationSeconds)
        throw new Error(`登记时长与原榜不一致：原榜为 ${board.durationSeconds} 秒，请核对后重试。`)
      if (board.start > 0 && input.startedAt < board.start)
        throw new Error('VP 开始时间早于原赛开始时间，请核对登记时间。')
    }

    let personal: Personal | null
    let submissions: Submission[] = []
    if (input.result) {
      personal = {score: input.result.score, penalty: input.result.penalty, tasks: [], source: 'manual'}
    } else if (previous?.data.result?.source === 'manual') {
      personal = previous.data.result
    } else if (board && (imported !== undefined || !previous?.data.result)) {
      const snapshot = data.snapshot({includeCatalog: true})
      submissions = submissionsFor(snapshot, platform, account, contestId)
      personal = await ownResult(ctx, board, account, input.startedAt, submissions, input.virtualJson ?? previous?.virtualJson)
      assertSaveUnchanged(existing, id, platform, account)
    } else {
      personal = previous?.data.result ?? null
    }
    assertSaveUnchanged(existing, id, platform, account)
    const boardSource = imported ? 'import' : (board ? previous?.data.boardSource ?? 'online' : null)
    const contest = board ? contestFromBoard(board) : placeholderContest(platform, contestId, input.durationSeconds)
    const sessionData: SessionData = {
      contest, startedAt: input.startedAt, account, integrity, result: personal, boardSource,
      lastSync: imported ? now() : previous?.data.lastSync ?? null,
      warning: warningFor(board, personal),
      fingerprint: previous?.data.fingerprint ?? fingerprint(platform, account, contestId, input.startedAt, submissions),
    }
    persist(id, {data: sessionData, virtualJson: input.virtualJson ?? previous?.virtualJson, origin: 'manual'}, imported)
    ctx.changed('vp')
    ensure()
    const saved = historyCache.find(s => s.id === id)
    if (!saved) throw new Error('本场已保存，但当前账号已切换，无法返回该记录。')
    return saved
  }

  function setVPIntegrity(input: {id: string; integrity: VPIntegrity}): VPSession {
    if (!input || typeof input !== 'object') throw new Error('缺少要修改的 VP 记录。')
    const row = ownedRow(idString(input.id))
    const envelope = envelopeOf(row)
    const integrity = integrityOf(input.integrity)
    persist(row.id, {...envelope, data: {...envelope.data, integrity}})
    ctx.changed('vp')
    ensure()
    const saved = historyCache.find(s => s.id === row.id)
    if (!saved) throw new Error('修改后未找到本场 VP，请刷新历史。')
    return saved
  }

  function removeVP(input: {id: string}): void {
    if (!input || typeof input !== 'object') throw new Error('缺少要删除的 VP 记录。')
    const row = ownedRow(idString(input.id))
    transaction(() => {
      ctx.db.prepare('DELETE FROM vp_boards WHERE session_id = ?').run(row.id)
      ctx.db.prepare('DELETE FROM vp_sessions WHERE id = ?').run(row.id)
    })
    boardCache.delete(row.id)
    revision++
    dirty = true
    ctx.changed('vp')
  }

  function discoverCF(account: string, snapshot: DataSnapshot, auto: boolean): number {
    const groups = new Map<string, {contestId: string; startedAt: number; submissions: Submission[]}>()
    for (const submission of snapshot.submissions) {
      if (submission.platform !== 'codeforces' || normalize(submission.account) !== normalize(account) ||
        submission.participantType?.trim().toUpperCase() !== 'VIRTUAL' ||
        !whole(submission.startTimeSeconds, 1_262_304_000) || submission.startTimeSeconds > now()) continue
      let contestId: string
      try {contestId = contestOf('codeforces', submission.contestId)} catch {continue}
      const startedAt = submission.startTimeSeconds
      const key = `${contestId}:${startedAt}`
      const group = groups.get(key) ?? {contestId, startedAt, submissions: []}
      group.submissions.push(submission)
      groups.set(key, group)
    }
    const discovered = [...groups.values()]
      .sort((a, b) => b.startedAt - a.startedAt || a.contestId.localeCompare(b.contestId))
      .slice(0, auto ? 12 : 50)
    let added = 0
    for (const group of discovered) {
      const id = sessionId('codeforces', account, group.contestId, group.startedAt)
      if (rowOf(id)) continue
      const sessionData: SessionData = {
        contest: placeholderContest('codeforces', group.contestId, 0),
        startedAt: group.startedAt, account, integrity: 'unknown', result: null, boardSource: null,
        lastSync: null,
        warning: '已从 Codeforces 虚拟参赛提交发现本场，等待获取原榜并核验成绩。',
        fingerprint: fingerprint('codeforces', account, group.contestId, group.startedAt, group.submissions),
      }
      persist(id, {data: sessionData, origin: 'auto'}, null)
      added++
    }
    return added
  }

  function needsRefresh(row: Row, snapshot: DataSnapshot): boolean {
    const envelope = envelopeOf(row)
    if (envelope.data.result?.source === 'manual' && envelope.data.boardSource === 'import') return false
    if (row.platform === 'codeforces' && envelope.data.result?.source !== 'manual' &&
        envelope.data.fingerprint !== fingerprint(row.platform,row.account,row.contest_id,row.started_at,
          submissionsFor(snapshot,row.platform,row.account,row.contest_id))) return true
    if (envelope.data.boardSource === 'import') return !envelope.data.result
    if (!row.duration_seconds || !envelope.data.boardSource) return true
    return !envelope.data.result
  }
  async function refresh(row: Row, snapshot: DataSnapshot): Promise<void> {
    const envelope = envelopeOf(row)
    const account = row.account
    const submissions = submissionsFor(snapshot, row.platform, account, row.contest_id)
    const print = fingerprint(row.platform, account, row.contest_id, row.started_at, submissions)
    const oldBoard = boardOf(row.id)
    if (envelope.data.boardSource === 'import') {
      if (!oldBoard) throw new Error('导入原榜的缓存缺失，请重新导入原榜，不会用网络榜覆盖。')
      const personal = envelope.data.result?.source === 'manual' ? envelope.data.result
        : await ownResult(ctx, oldBoard, account, row.started_at, submissions, envelope.virtualJson)
      assertUnchanged(row)
      persist(row.id, {
        ...envelope,
        data: {
          ...envelope.data, contest: contestFromBoard(oldBoard), result: personal,
          warning: warningFor(oldBoard, personal), lastSync: now(), fingerprint: print,
        },
      })
      return
    }

    const duration = envelope.data.contest.durationSeconds
    const board = await fetchBoard(ctx, row.platform, row.contest_id, account, duration)
    assertUnchanged(row)
    if (board.platform !== row.platform || contestOf(row.platform, board.contestId) !== row.contest_id)
      throw new Error('原站返回了其他比赛，已拒绝写入。')
    if (envelope.origin === 'manual' && duration > 0 && board.durationSeconds !== duration)
      throw new Error(`原站时长为 ${board.durationSeconds} 秒，与登记的 ${duration} 秒不一致，请核对原场。`)
    if (board.start > 0 && row.started_at < board.start)
      throw new Error('登记的 VP 开始时间早于原赛，请核对时间关联。')
    const personal = envelope.data.result?.source === 'manual' ? envelope.data.result
      : await ownResult(ctx, board, account, row.started_at, submissions, envelope.virtualJson)
    assertUnchanged(row)
    persist(row.id, {
      ...envelope,
      data: {
        ...envelope.data, contest: contestFromBoard(board), result: personal, boardSource: 'online',
        lastSync: now(), warning: warningFor(board, personal), fingerprint: print,
      },
    }, board)
  }

  // Official history comes from data_ratings. Only the extra evidence needed
  // for local scoring is cached, never a mutable or user-confirmable VP row.
  async function refreshOfficial(result: OfficialResult) {
    const {id,platform,contestId,account} = result
    const board = await fetchBoard(ctx, platform, contestId, account, 0)
    if (!isCurrent(platform,account)) throw new StaleWrite('账号已切换。')
    if (!board.ownOfficial || !board.officialResult) throw new Error('正式榜中没有找到本账号的完整成绩。')
    if (!board.start || !board.durationSeconds) throw new Error('无法核对正式赛时间。')
    board.fetchedAt = now()
    ctx.db.prepare('INSERT OR REPLACE INTO vp_boards(session_id,board_gzip,updated_at) VALUES(?,?,?)')
      .run(id, gzipSync(JSON.stringify(board)), Date.now())
    boardCache.set(id,board)
    officialErrors.delete(id)
    revision++
    dirty = true
  }

  async function syncVP(input: {auto?: boolean; platform?: VPPlatform; id?: string} = {}): Promise<{
    added: number; updated: number; warnings: string[]
  }> {
    if (input.auto !== undefined && typeof input.auto !== 'boolean') throw new Error('同步方式无效。')
    const auto = input.auto ?? false
    const requestedPlatform = input.platform === undefined ? undefined : platformOf(input.platform)
    const requestedId = input.id === undefined ? undefined : idString(input.id)
    const startRevision = revision
    const warnings: string[] = []
    let added = 0
    let updated = 0
    try {
      async function syncOfficial(result: OfficialResult) {
        try {
          await refreshOfficial(result)
          updated++
        } catch(error) {
          if (error instanceof StaleWrite) return
          const message = messageOf(error)
          officialErrors.set(result.id,{at:now(),message})
          warnings.push(result.contestId+'：'+message)
          revision++
          dirty = true
        }
      }
      if (requestedId?.startsWith('official:')) {
        ensure()
        const match = historyCache.find(s=>s.id===requestedId)?.official
        if (!match || (requestedPlatform && match.platform!==requestedPlatform)) throw new Error('找不到当前账号的正式赛。')
        await syncOfficial(match)
        return {added,updated,warnings}
      }
      if (requestedId) {
        const row = ownedRow(requestedId)
        if (requestedPlatform && row.platform !== requestedPlatform) throw new Error('本场 VP 不属于所选平台。')
        const snapshot = data.snapshot({includeCatalog: true})
        try {
          await refresh(row, snapshot)
          updated++
        } catch (error) {
          warnings.push(`${row.contest_id}：${messageOf(error)}`)
          if (!(error instanceof StaleWrite)) await recordSyncFailure(row, error, warnings)
        }
        return {added, updated, warnings}
      }

      for (const platform of PLATFORMS) {
        if (requestedPlatform && platform !== requestedPlatform) continue
        const bound = accountsOn(platform)
        if (bound.length !== 1) {
          if (!auto && (requestedPlatform || bound.length)) warnings.push(platform === 'codeforces'
            ? '请绑定唯一的当前 Codeforces 账号后再同步。'
            : '请绑定唯一的当前 AtCoder 账号后再同步正式赛历史；AtCoder 不会猜测 VP 开始时间。')
          continue
        }
        const account = bound[0].account
        const snapshot = data.snapshot({includeCatalog: true})
        if (platform === 'codeforces') added += discoverCF(account, snapshot, auto)
        const timestamp = now()
        ensure()
        const budget = auto ? AUTO_FETCH_LIMIT : MANUAL_FETCH_LIMIT
        const missing = historyCache.filter(s => s.platform===platform && s.official && s.status==='pending' &&
          (!auto || timestamp - (officialErrors.get(s.id)?.at ?? s.lastSync ?? 0) >= AUTO_RETRY_SECONDS))
        missing.sort((a,b)=>(officialErrors.get(a.id)?.at ?? a.lastSync ?? 0)-(officialErrors.get(b.id)?.at ?? b.lastSync ?? 0))
        for (const session of missing.slice(0,budget)) await syncOfficial(session.official!)
        if(!auto && missing.length>budget) warnings.push('其余正式赛榜单将在下次同步时继续补齐。')
        const candidates = rowsAll()
          .filter(row => row.platform === platform && normalize(row.account) === normalize(account) && needsRefresh(row, snapshot))
          .map(row => ({row, lastSync: envelopeOf(row).data.lastSync}))
          .sort((a, b) => {
            const recent = Number(a.row.started_at < timestamp - AUTO_RECENT_SECONDS) -
              Number(b.row.started_at < timestamp - AUTO_RECENT_SECONDS)
            const fresh = Number(a.lastSync !== null) - Number(b.lastSync !== null)
            return recent || fresh || b.row.started_at - a.row.started_at || a.row.id.localeCompare(b.row.id)
          })
        const eligible = candidates.filter(({row, lastSync}) => {
          if (!auto) return true
          if (lastSync !== null && timestamp - lastSync < AUTO_RETRY_SECONDS) return false
          if (lastSync !== null && row.started_at < timestamp - AUTO_RECENT_SECONDS) return false
          return true
        })
        const selected = eligible.slice(0, budget)
        if (eligible.length > selected.length)
          warnings.push(`${platform === 'codeforces' ? 'Codeforces' : 'AtCoder'}：为避免频繁请求，本次仅处理 ${selected.length} 场，其余等待下次同步。`)
        for (const {row} of selected) {
          try {
            await refresh(row, snapshot)
            updated++
          } catch (error) {
            warnings.push(`${row.contest_id}：${messageOf(error)}`)
            if (!(error instanceof StaleWrite)) await recordSyncFailure(row, error, warnings)
          }
        }
      }
      return {added, updated, warnings}
    } finally {
      if (revision !== startRevision) {
        dirty = true
        ctx.changed('vp')
      }
    }
  }

  async function recordSyncFailure(row: Row, error: unknown, warnings: string[]): Promise<void> {
    try {
      assertUnchanged(row)
      const envelope = envelopeOf(row)
      persist(row.id, {
        ...envelope,
        data: {
          ...envelope.data, lastSync: now(),
          warning: `同步失败：${messageOf(error)}。可稍后重试；若原站数据不公开，请导入原榜或手填成绩。`,
        },
      })
    } catch (stale) {
      if (stale instanceof StaleWrite) warnings.push(`${row.contest_id}：${stale.message}`)
    }
  }

  async function recommendVP(input: VPRecommendInput = {}): Promise<VPRecommendation | null> {
    if (input.platform !== undefined) platformOf(input.platform)
    ensure()
    return suggest(ctx, data, input, ratingsCache, historyCache)
  }

  return {getVPHistory, recommendVP, syncVP, saveVP, setVPIntegrity, removeVP}
}
