// SPDX-License-Identifier: GPL-3.0-only
import { practiceChanging } from '../coach/privacy'
import type { AppContext } from '../shared/core'
import type { Platform } from '../shared/types'
import type {
  Assistance,
  DataSnapshot,
  DataSummary,
  OfficialRating,
  Practice,
  PracticeInput,
  PracticeOutcome,
  Problem,
  ProblemDetails,
  ProblemQuery,
  Submission,
} from './api'
import { asProblem, problemRef, requireProblem } from './identity'
import { supplementTags } from './starter'
import type { RecordRow } from './ojparse'

type SqlValue = string | number | null
type Row = Record<string, unknown>
type ProblemRefValue = ReturnType<typeof requireProblem>
type AccountRef = { platform: Platform; account: string }

const PLATFORMS: readonly Platform[] = ['codeforces', 'atcoder', 'luogu']
const ASSISTANCES: readonly Assistance[] = ['unknown', 'independent', 'hint', 'editorial']
const OUTCOMES: readonly PracticeOutcome[] = ['unknown', 'solved', 'stuck', 'attempted', 'seen']
const SCHEMA_VERSION = 1

const PROBLEM_COLUMNS = 'id, canonical_id, platform, key, title, url, tags, difficulty, contest_id'
const PROBLEM_UPSERT_SQL = `
  INSERT INTO data_problems (${PROBLEM_COLUMNS})
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    canonical_id = excluded.canonical_id,
    platform = excluded.platform,
    key = excluded.key,
    title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE data_problems.title END,
    url = CASE WHEN excluded.url <> '' THEN excluded.url ELSE data_problems.url END,
    tags = CASE WHEN excluded.tags <> '[]' THEN excluded.tags ELSE data_problems.tags END,
    difficulty = COALESCE(excluded.difficulty, data_problems.difficulty),
    contest_id = COALESCE(excluded.contest_id, data_problems.contest_id)`

const SUBMISSION_SELECT = `
  s.id, s.account, s.external_id AS externalId, s.problem_id AS problemId,
  s.canonical_id AS canonicalId, s.platform, s.key, s.contest_id AS contestId,
  s.verdict, s.submitted_at AS submittedAt, s.language, s.url,
  s.participant_type AS participantType, s.start_time_seconds AS startTimeSeconds,
  s.relative_time_seconds AS relativeTimeSeconds`

const PRACTICE_SELECT = `
  p.id, p.account, p.platform, p.problem_id AS problemId,
  p.canonical_id AS canonicalId, p.submission_id AS submissionId, p.text,
  p.insight, p.mistakes, p.assistance, p.outcome, p.minutes,
  p.occurred_at AS occurredAt, p.updated_at AS updatedAt`

const RATING_SELECT = `
  r.platform, r.account, r.contest_id AS contestId, r.contest_name AS contestName,
  r.contest_rank AS rank, r.old_rating AS oldRating, r.new_rating AS newRating,
  r.performance, r.inner_performance AS innerPerformance, r.rated_at AS ratedAt`

function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as readonly string[]).includes(value)
}

function requiredPlatform(value: unknown): Platform {
  if (!isPlatform(value)) throw new Error('不支持的平台')
  return value
}

function requiredString(value: unknown, label: string, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串`)
  const result = value.trim()
  if (!allowEmpty && !result) throw new Error(`${label}不能为空`)
  return result
}

function optionalString(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === '') return null
  return requiredString(value, label)
}

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}必须是有限数字`)
  return value
}

function nullableNumber(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null
  return finiteNumber(value, label)
}

function timestamp(value: unknown, label: string): number {
  const result = finiteNumber(value, label)
  if (!Number.isSafeInteger(result) || result < 0) throw new Error(`${label}必须是非负整数秒时间戳`)
  return result
}

function nonNegativeInteger(value: unknown, label: string): number {
  const result = finiteNumber(value, label)
  if (!Number.isSafeInteger(result) || result < 0) throw new Error(`${label}必须是非负整数`)
  return result
}

function positiveId(value: unknown, label: string): number {
  const result = nonNegativeInteger(value, label)
  if (result === 0) throw new Error(`${label}必须大于零`)
  return result
}

function stringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label}必须是字符串数组`)
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const text = requiredString(item, label)
    if (!seen.has(text)) {
      seen.add(text)
      result.push(text)
    }
  }
  return result
}

function rowString(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

function rowNumber(value: unknown): number {
  return Number(value ?? 0)
}

function rowNullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

function parseStoredList(value: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(rowString(value) || '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function accountKey(platform: Platform, account: string): string {
  return `${platform}\0${account}`
}

function dayKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export class Store {
  private transactionSequence = 0

  constructor(private ctx: AppContext) {
    this.ctx.db.exec('PRAGMA foreign_keys = ON')
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS data_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`)
    const versionRow = this.row("SELECT value FROM data_meta WHERE key = 'schema_version'")
    const version = versionRow ? Number(versionRow.value) : 0
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('本地数据架构版本无效')
    if (version > SCHEMA_VERSION) throw new Error('本地数据由更新版本创建，请升级应用后再打开')
    this.transaction(() => {
      this.migrate()
      this.ctx.db.prepare(`
        INSERT INTO data_meta (key, value) VALUES ('schema_version', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(String(SCHEMA_VERSION))
    })
  }

  private migrate(): void {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS data_problems (
        id TEXT PRIMARY KEY,
        canonical_id TEXT NOT NULL,
        platform TEXT NOT NULL CHECK (platform IN ('codeforces', 'atcoder', 'luogu')),
        key TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
        difficulty REAL,
        contest_id TEXT,
        UNIQUE (platform, key)
      );
      CREATE TABLE IF NOT EXISTS data_catalog (
        problem_id TEXT PRIMARY KEY REFERENCES data_problems(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS data_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        external_id TEXT NOT NULL,
        problem_id TEXT NOT NULL REFERENCES data_problems(id),
        canonical_id TEXT NOT NULL,
        platform TEXT NOT NULL CHECK (platform IN ('codeforces', 'atcoder', 'luogu')),
        key TEXT NOT NULL,
        contest_id TEXT,
        verdict TEXT NOT NULL,
        submitted_at INTEGER NOT NULL CHECK (submitted_at >= 0),
        language TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        participant_type TEXT,
        start_time_seconds REAL,
        relative_time_seconds REAL,
        UNIQUE (platform, account, external_id)
      );
      CREATE TABLE IF NOT EXISTS data_practices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        platform TEXT NOT NULL CHECK (platform IN ('codeforces', 'atcoder', 'luogu')),
        problem_id TEXT NOT NULL REFERENCES data_problems(id),
        canonical_id TEXT NOT NULL,
        submission_id INTEGER REFERENCES data_submissions(id),
        text TEXT NOT NULL DEFAULT '',
        insight TEXT NOT NULL DEFAULT '',
        mistakes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mistakes)),
        assistance TEXT NOT NULL CHECK (assistance IN ('unknown', 'independent', 'hint', 'editorial')),
        outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'solved', 'stuck', 'attempted', 'seen')),
        minutes REAL CHECK (minutes IS NULL OR minutes >= 0),
        occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
        updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
      );
      CREATE TABLE IF NOT EXISTS data_ratings (
        platform TEXT NOT NULL CHECK (platform IN ('codeforces', 'atcoder', 'luogu')),
        account TEXT NOT NULL,
        contest_id TEXT NOT NULL,
        contest_name TEXT NOT NULL DEFAULT '',
        contest_rank INTEGER,
        old_rating REAL NOT NULL,
        new_rating REAL NOT NULL,
        performance REAL,
        inner_performance REAL,
        rated_at INTEGER NOT NULL CHECK (rated_at >= 0),
        PRIMARY KEY (platform, account, contest_id)
      );
      CREATE INDEX IF NOT EXISTS data_problems_canonical ON data_problems(canonical_id);
      CREATE INDEX IF NOT EXISTS data_problems_platform ON data_problems(platform, difficulty);
      CREATE INDEX IF NOT EXISTS data_submissions_account_time
        ON data_submissions(platform, account, submitted_at DESC);
      CREATE INDEX IF NOT EXISTS data_submissions_canonical ON data_submissions(canonical_id);
      CREATE INDEX IF NOT EXISTS data_practices_account_time
        ON data_practices(platform, account, occurred_at DESC);
      CREATE INDEX IF NOT EXISTS data_practices_canonical ON data_practices(canonical_id);
      CREATE INDEX IF NOT EXISTS data_ratings_account_time
        ON data_ratings(platform, account, rated_at DESC);
    `)
  }

  private transaction<T>(work: () => T): T {
    const name = `data_store_${++this.transactionSequence}`
    this.ctx.db.exec(`SAVEPOINT ${name}`)
    try {
      const result = work()
      this.ctx.db.exec(`RELEASE SAVEPOINT ${name}`)
      return result
    } catch (error) {
      try {
        this.ctx.db.exec(`ROLLBACK TO SAVEPOINT ${name}`)
        this.ctx.db.exec(`RELEASE SAVEPOINT ${name}`)
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], '本地数据操作失败，且事务回滚失败')
      }
      throw error
    }
  }

  private rows(sql: string, params: SqlValue[] = []): Row[] {
    return this.ctx.db.prepare(sql).all(...params) as unknown as Row[]
  }

  private row(sql: string, params: SqlValue[] = []): Row | undefined {
    return this.ctx.db.prepare(sql).get(...params) as unknown as Row | undefined
  }

  private boundAccounts(): AccountRef[] {
    const configured = this.ctx.accounts()
    if (!Array.isArray(configured)) throw new Error('账号配置无效')
    const result: AccountRef[] = []
    const seen = new Set<string>()
    for (const value of configured) {
      if (!value || typeof value !== 'object') throw new Error('账号配置无效')
      const candidate = value as unknown as {
        platform?: unknown
        account?: unknown
        username?: unknown
        handle?: unknown
        name?: unknown
      }
      const platform = requiredPlatform(candidate.platform)
      const raw = [candidate.account, candidate.username, candidate.handle, candidate.name]
        .find((item) => typeof item === 'string')
      const account = typeof raw === 'string' ? raw.trim() : ''
      if (!account) continue
      const key = accountKey(platform, account)
      if (!seen.has(key)) {
        seen.add(key)
        result.push({ platform, account })
      }
    }
    return result
  }

  private visibleAccounts(): AccountRef[] {
    const result = this.boundAccounts()
    const seen = new Set(result.map((item) => accountKey(item.platform, item.account)))
    for (const platform of PLATFORMS) {
      const key = accountKey(platform, '')
      if (!seen.has(key)) {
        seen.add(key)
        result.push({ platform, account: '' })
      }
    }
    return result
  }

  private accountFor(platform: Platform): string {
    return this.boundAccounts().find((item) => item.platform === platform)?.account ?? ''
  }

  private isVisibleAccount(platform: Platform, account: string): boolean {
    return this.visibleAccounts().some((item) => item.platform === platform && item.account === account)
  }

  private visibleCte(): { sql: string; params: SqlValue[] } {
    const accounts = this.visibleAccounts()
    const params: SqlValue[] = []
    for (const item of accounts) params.push(item.platform, item.account)
    return {
      sql: `WITH visible_accounts(platform, account) AS (
        VALUES ${accounts.map(() => '(?, ?)').join(', ')}
      )`,
      params,
    }
  }

  private activityCte(forCoach = false): { sql: string; params: SqlValue[] } {
    const visible = this.visibleCte()
    return {
      sql: `${visible.sql},
        activity(canonical_id, happened_at, kind, accepted, manual_solved) AS (
          SELECT s.canonical_id, s.submitted_at, 0,
            CASE WHEN UPPER(TRIM(s.verdict)) IN ('AC', 'OK', 'ACCEPTED') THEN 1 ELSE 0 END,
            0
          FROM data_submissions s
          JOIN visible_accounts v ON v.platform = s.platform AND v.account = s.account
          UNION ALL
          SELECT p.canonical_id, p.occurred_at, 1, 0,
            CASE WHEN p.outcome = 'solved' THEN 1 ELSE 0 END
          FROM data_practices p
          JOIN visible_accounts v ON v.platform = p.platform AND v.account = p.account
          ${forCoach ? 'WHERE p.coach_allowed=1' : ''}
        )`,
      params: visible.params,
    }
  }

  private parseProblemRef(input: string): ProblemRefValue {
    const value = requiredString(input, '题号或链接')
    try {
      return requireProblem(value)
    } catch {
      throw new Error(`无法识别题目“${value}”，请输入有效的题目 ID 或链接`)
    }
  }

  private normalizeProblem(seed: {
    platform: Platform
    key: string
    contestId?: string | null
    title?: string | null
    url?: string | null
    difficulty?: number | null
    tags?: string[]
  }): SqlValue[] {
    const platform = requiredPlatform(seed.platform)
    const key = requiredString(seed.key, '题目键')
    const contestId = optionalString(seed.contestId, '比赛 ID')
    let ref: ProblemRefValue | null
    try {
      ref = problemRef(platform, key, contestId ?? undefined)
    } catch {
      ref = null
    }
    if (!ref) throw new Error(`无法识别题目“${platform}/${key}”`)
    const title = seed.title === null || seed.title === undefined
      ? ''
      : requiredString(seed.title, '题目标题', true)
    const difficulty = nullableNumber(seed.difficulty, '题目难度')
    const tags = supplementTags(ref.id,stringList(seed.tags ?? [], '题目标签'))
    const suppliedUrl = seed.url === null || seed.url === undefined
      ? ''
      : requiredString(seed.url, '题目链接', true)
    const generated = asProblem(ref, title || undefined, difficulty, tags)
    return [
      ref.id,
      ref.canonicalId,
      ref.platform,
      ref.key,
      title,
      suppliedUrl || generated.url,
      JSON.stringify(tags),
      difficulty,
      ref.contestId,
    ]
  }

  private ensureProblem(ref: ProblemRefValue): void {
    const generated = asProblem(ref)
    this.ctx.db.prepare(`
      INSERT INTO data_problems (${PROBLEM_COLUMNS})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(...this.normalizeProblem(generated))
  }

  private toProblem(row: Row): Problem {
    return {
      id: rowString(row.id),
      canonicalId: rowString(row.canonical_id),
      platform: requiredPlatform(row.platform),
      key: rowString(row.key),
      title: rowString(row.title).trim() || rowString(row.key),
      url: rowString(row.url),
      tags: parseStoredList(row.tags),
      difficulty: rowNullableNumber(row.difficulty),
      contestId: row.contest_id === null || row.contest_id === undefined ? null : rowString(row.contest_id),
      seen: rowNumber(row.seen) !== 0,
      solved: rowNumber(row.solved) !== 0,
      attempts: rowNumber(row.attempts),
      firstAt: rowNullableNumber(row.first_at),
      lastAt: rowNullableNumber(row.last_at),
    }
  }

  private toSubmission(row: Row): Submission {
    return {
      id: rowNumber(row.id),
      account: rowString(row.account),
      externalId: rowString(row.externalId),
      problemId: rowString(row.problemId),
      canonicalId: rowString(row.canonicalId),
      platform: requiredPlatform(row.platform),
      key: rowString(row.key),
      contestId: row.contestId === null || row.contestId === undefined ? null : rowString(row.contestId),
      verdict: rowString(row.verdict),
      submittedAt: rowNumber(row.submittedAt),
      language: rowString(row.language),
      url: rowString(row.url),
      participantType: row.participantType === null || row.participantType === undefined
        ? null
        : rowString(row.participantType),
      startTimeSeconds: rowNullableNumber(row.startTimeSeconds),
      relativeTimeSeconds: rowNullableNumber(row.relativeTimeSeconds),
    }
  }

  private toPractice(row: Row): Practice {
    const assistance = rowString(row.assistance) as Assistance
    const outcome = rowString(row.outcome) as PracticeOutcome
    return {
      id: rowNumber(row.id),
      account: rowString(row.account),
      platform: requiredPlatform(row.platform),
      problemId: rowString(row.problemId),
      canonicalId: rowString(row.canonicalId),
      submissionId: rowNullableNumber(row.submissionId),
      text: rowString(row.text),
      insight: rowString(row.insight),
      mistakes: parseStoredList(row.mistakes),
      assistance: ASSISTANCES.includes(assistance) ? assistance : 'unknown',
      outcome: OUTCOMES.includes(outcome) ? outcome : 'unknown',
      minutes: rowNullableNumber(row.minutes),
      occurredAt: rowNumber(row.occurredAt),
      updatedAt: rowNumber(row.updatedAt),
    }
  }

  private toRating(row: Row): OfficialRating {
    return {
      platform: requiredPlatform(row.platform),
      account: rowString(row.account),
      contestId: rowString(row.contestId),
      contestName: rowString(row.contestName),
      rank: rowNullableNumber(row.rank),
      oldRating: rowNumber(row.oldRating),
      newRating: rowNumber(row.newRating),
      performance: rowNullableNumber(row.performance),
      innerPerformance: rowNullableNumber(row.innerPerformance),
      ratedAt: rowNumber(row.ratedAt),
    }
  }

  private buildProblemQuery(input: ProblemQuery): {
    cte: string
    params: SqlValue[]
    statusWhere: string
    orderBy: string
  } {
    if (!input || typeof input !== 'object') throw new Error('题目查询条件无效')
    const filters: string[] = []
    const filterParams: SqlValue[] = []
    if (input.syncedOnly) filters.push('p.id IN (SELECT problem_id FROM data_catalog)')
    if (input.excludeCanonicalIds?.length) {
      filters.push('p.canonical_id NOT IN (SELECT value FROM json_each(?))')
      filterParams.push(JSON.stringify(input.excludeCanonicalIds))
    }
    if (input.platform !== undefined) {
      filters.push('p.platform = ?')
      filterParams.push(requiredPlatform(input.platform))
    }
    if (input.q !== undefined) {
      const q = requiredString(input.q, '搜索词', true)
      if (q) {
        const escaped = q.replace(/[\\%_]/g, (character) => `\\${character}`)
        const pattern = `%${escaped}%`
        filters.push(`(
          p.title LIKE ? ESCAPE '\\' OR p.key LIKE ? ESCAPE '\\' OR
          p.id LIKE ? ESCAPE '\\' OR p.canonical_id LIKE ? ESCAPE '\\' OR
          COALESCE(p.contest_id, '') LIKE ? ESCAPE '\\'
        )`)
        filterParams.push(pattern, pattern, pattern, pattern, pattern)
      }
    }
    if (input.tag !== undefined) {
      const tag = requiredString(input.tag, '标签')
      filters.push("EXISTS (SELECT 1 FROM json_each(p.tags) jt WHERE jt.value = ?)")
      filterParams.push(tag)
    }
    const min = input.min === undefined ? null : finiteNumber(input.min, '最低难度')
    const max = input.max === undefined ? null : finiteNumber(input.max, '最高难度')
    if (min !== null && max !== null && min > max) throw new Error('最低难度不能高于最高难度')
    if (min !== null) {
      filters.push('p.difficulty IS NOT NULL AND p.difficulty >= ?')
      filterParams.push(min)
    }
    if (max !== null) {
      filters.push('p.difficulty IS NOT NULL AND p.difficulty <= ?')
      filterParams.push(max)
    }

    let statusWhere = ''
    switch (input.status ?? 'all') {
      case 'all': break
      case 'seen': statusWhere = ' AND seen = 1'; break
      case 'solved': statusWhere = ' AND solved = 1'; break
      case 'tried': statusWhere = ' AND seen = 1 AND solved = 0'; break
      case 'unseen': statusWhere = ' AND seen = 0'; break
      case 'noted': statusWhere = ' AND note_count > 0'; break
      default: throw new Error('题目状态筛选无效')
    }

    let orderBy: string
    switch (input.sort ?? 'recent') {
      case 'recent': orderBy = 'last_at IS NULL, last_at DESC, id'; break
      case 'easy': orderBy = 'difficulty IS NULL, difficulty, id'; break
      case 'hard': orderBy = 'difficulty IS NULL, difficulty DESC, id'; break
      case 'number': orderBy = 'platform, key COLLATE NOCASE, id'; break
      default: throw new Error('题目排序方式无效')
    }

    const activity = this.activityCte(input.forCoach)
    const cte = `${activity.sql},
      stats AS (
        SELECT canonical_id,
          SUM(CASE WHEN kind = 0 THEN 1 ELSE 0 END) AS submission_count,
          SUM(CASE WHEN kind = 1 THEN 1 ELSE 0 END) AS practice_count,
          MAX(accepted) AS submission_solved,
          MAX(manual_solved) AS practice_solved,
          MIN(happened_at) AS first_at,
          MAX(happened_at) AS last_at
        FROM activity
        GROUP BY canonical_id
      ),
      prepared AS (
        SELECT p.*,
          CASE WHEN st.canonical_id IS NULL THEN 0 ELSE 1 END AS seen,
          CASE WHEN COALESCE(st.submission_solved, 0) = 1
            OR COALESCE(st.practice_solved, 0) = 1 THEN 1 ELSE 0 END AS solved,
          COALESCE(st.submission_count, 0) AS attempts,
          COALESCE(st.practice_count, 0) AS note_count,
          st.first_at,
          st.last_at
        FROM data_problems p
        LEFT JOIN stats st ON st.canonical_id = p.canonical_id
        ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
      ),
      ranked AS (
        SELECT prepared.*,
          ROW_NUMBER() OVER (
            PARTITION BY canonical_id
            ORDER BY CASE WHEN id = canonical_id THEN 0 ELSE 1 END, id
          ) AS source_rank
        FROM prepared
      )`
    return { cte, params: [...activity.params, ...filterParams], statusWhere, orderBy }
  }

  private listProblems(input: ProblemQuery, limit?: number, includeMirrors = false): Problem[] {
    const query = this.buildProblemQuery(input)
    const params = [...query.params]
    let suffix = ''
    if (limit !== undefined) {
      suffix = ' LIMIT ?'
      params.push(limit)
    }
    return this.rows(`${query.cte}
      SELECT * FROM ranked
      WHERE ${includeMirrors ? '1' : 'source_rank = 1'}${query.statusWhere}
      ORDER BY ${query.orderBy}${suffix}`, params).map((row) => this.toProblem(row))
  }

  snapshot(input: { includeCatalog?: boolean; syncedOnly?: boolean; forCoach?: boolean } = {}): DataSnapshot {
    if (!input || typeof input !== 'object') throw new Error('快照参数无效')
    if (input.includeCatalog !== undefined && typeof input.includeCatalog !== 'boolean') {
      throw new Error('includeCatalog 必须是布尔值')
    }
    return {
      problems: this.listProblems({
        status: input.includeCatalog || input.syncedOnly ? 'all' : 'seen',
        syncedOnly: input.syncedOnly,
        forCoach: input.forCoach,
        sort: 'recent',
      }, undefined, input.syncedOnly),
      submissions: this.submissionHistory(),
      practices: this.practiceHistory(undefined, input.forCoach),
      ratings: this.ratingHistory(),
    }
  }

  summary(input: { days?: number } = {}): DataSummary {
    if (!input || typeof input !== 'object') throw new Error('统计参数无效')
    const days = input.days === undefined ? 30 : nonNegativeInteger(input.days, '统计天数')
    if (days > 3650) throw new Error('统计天数不能超过 3650 天')
    const activity = this.activityCte()
    const totals = this.row(`${activity.sql}
      SELECT
        COUNT(DISTINCT canonical_id) AS seen,
        COUNT(DISTINCT CASE WHEN accepted = 1 OR manual_solved = 1 THEN canonical_id END) AS solved,
        COALESCE(SUM(CASE WHEN kind = 0 THEN 1 ELSE 0 END), 0) AS submissions,
        COALESCE(SUM(CASE WHEN kind = 1 THEN 1 ELSE 0 END), 0) AS practices,
        COUNT(DISTINCT date(happened_at, 'unixepoch', 'localtime')) AS activeDays
      FROM activity`, activity.params) ?? {}

    const now = new Date()
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const calendar: { day: string; count: number }[] = []
    for (let index = days - 1; index >= 0; index--) {
      const date = new Date(today)
      date.setDate(today.getDate() - index)
      calendar.push({ day: dayKey(date), count: 0 })
    }
    if (calendar.length) {
      const counts = new Map(calendar.map((item) => [item.day, 0]))
      const cutoff = Math.floor(new Date(calendar[0].day + 'T00:00:00').getTime() / 1000)
      const events = this.rows(`${activity.sql}
        SELECT happened_at FROM activity WHERE happened_at >= ?`,
      [...activity.params, cutoff])
      for (const event of events) {
        const key = dayKey(new Date(rowNumber(event.happened_at) * 1000))
        if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      for (const item of calendar) item.count = counts.get(item.day) ?? 0
    }

    return {
      solved: rowNumber(totals.solved),
      seen: rowNumber(totals.seen),
      submissions: rowNumber(totals.submissions),
      practices: rowNumber(totals.practices),
      activeDays: rowNumber(totals.activeDays),
      calendar,
      recent: this.listProblems({ status: 'seen', sort: 'recent' }, 10),
      ratings: this.latestRatings(),
    }
  }

  search(input: ProblemQuery = {}): { total: number; problems: Problem[] } {
    const query = this.buildProblemQuery(input)
    const offset = input.offset === undefined ? 0 : nonNegativeInteger(input.offset, '分页偏移')
    const limit = input.limit === undefined ? 100 : nonNegativeInteger(input.limit, '分页大小')
    const total = rowNumber(this.row(`${query.cte}
      SELECT COUNT(*) AS total FROM ranked
      WHERE source_rank = 1${query.statusWhere}`, query.params)?.total)
    if (limit === 0) return { total, problems: [] }
    const problems = this.rows(`${query.cte}
      SELECT * FROM ranked
      WHERE source_rank = 1${query.statusWhere}
      ORDER BY ${query.orderBy} LIMIT ? OFFSET ?`,
    [...query.params, limit, offset]).map((row) => this.toProblem(row))
    return { total, problems }
  }

  tags(input: { platform?: Platform } = {}): string[] {
    if (!input || typeof input !== 'object') throw new Error('标签查询参数无效')
    const params: SqlValue[] = []
    let where = ''
    if (input.platform !== undefined) {
      where = 'WHERE p.platform = ?'
      params.push(requiredPlatform(input.platform))
    }
    return this.rows(`
      SELECT DISTINCT jt.value AS tag
      FROM data_problems p, json_each(p.tags) jt
      ${where}`, params)
      .map((row) => rowString(row.tag))
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right, 'zh-CN'))
  }

  private submissionHistory(canonicalId?: string): Submission[] {
    const visible = this.visibleCte()
    const params = [...visible.params]
    let where = ''
    if (canonicalId !== undefined) {
      where = 'WHERE s.canonical_id = ?'
      params.push(canonicalId)
    }
    return this.rows(`${visible.sql}
      SELECT ${SUBMISSION_SELECT}
      FROM data_submissions s
      JOIN visible_accounts v ON v.platform = s.platform AND v.account = s.account
      ${where}
      ORDER BY s.submitted_at DESC, s.id DESC`, params).map((row) => this.toSubmission(row))
  }

  private practiceHistory(canonicalId?: string, forCoach = false): Practice[] {
    const visible = this.visibleCte()
    const params = [...visible.params]
    let where = ''
    if (canonicalId !== undefined) {
      where = 'WHERE p.canonical_id = ?'
      params.push(canonicalId)
    }
    return this.rows(`${visible.sql}
      SELECT ${PRACTICE_SELECT}
      FROM data_practices p
      JOIN visible_accounts v ON v.platform = p.platform AND v.account = p.account
      ${where} ${forCoach ? (where ? 'AND' : 'WHERE') + ' p.coach_allowed=1' : ''}
      ORDER BY p.occurred_at DESC, p.id DESC`, params).map((row) => this.toPractice(row))
  }

  private ratingHistory(): OfficialRating[] {
    const visible = this.visibleCte()
    return this.rows(`${visible.sql}
      SELECT ${RATING_SELECT}
      FROM data_ratings r
      JOIN visible_accounts v ON v.platform = r.platform AND v.account = r.account
      ORDER BY r.rated_at DESC, r.platform, r.account, r.contest_id DESC`, visible.params)
      .map((row) => this.toRating(row))
  }

  private latestRatings(): OfficialRating[] {
    const visible = this.visibleCte()
    return this.rows(`${visible.sql},
      ranked_ratings AS (
        SELECT r.*,
          ROW_NUMBER() OVER (
            PARTITION BY r.platform, r.account
            ORDER BY r.rated_at DESC, r.contest_id DESC
          ) AS rating_rank
        FROM data_ratings r
        JOIN visible_accounts v ON v.platform = r.platform AND v.account = r.account
      )
      SELECT
        platform, account, contest_id AS contestId, contest_name AS contestName,
        contest_rank AS rank, old_rating AS oldRating, new_rating AS newRating,
        performance, inner_performance AS innerPerformance, rated_at AS ratedAt
      FROM ranked_ratings
      WHERE rating_rank = 1
      ORDER BY platform, account`, visible.params).map((row) => this.toRating(row))
  }

  private canonicalActivity(canonicalId: string, forCoach = false): {
    seen: boolean
    solved: boolean
    attempts: number
    firstAt: number | null
    lastAt: number | null
  } {
    const activity = this.activityCte(forCoach)
    const row = this.row(`${activity.sql}
      SELECT COUNT(*) AS activities,
        COALESCE(SUM(CASE WHEN kind = 0 THEN 1 ELSE 0 END), 0) AS attempts,
        MAX(accepted) AS submission_solved,
        MAX(manual_solved) AS practice_solved,
        MIN(happened_at) AS first_at,
        MAX(happened_at) AS last_at
      FROM activity
      WHERE canonical_id = ?`, [...activity.params, canonicalId]) ?? {}
    return {
      seen: rowNumber(row.activities) > 0,
      solved: rowNumber(row.submission_solved) === 1 || rowNumber(row.practice_solved) === 1,
      attempts: rowNumber(row.attempts),
      firstAt: rowNullableNumber(row.first_at),
      lastAt: rowNullableNumber(row.last_at),
    }
  }

  private applyActivity(problem: Problem, activity: ReturnType<Store['canonicalActivity']>): Problem {
    return { ...problem, ...activity }
  }

  getProblem(input: { id: string; forCoach?: boolean }): ProblemDetails {
    if (!input || typeof input !== 'object') throw new Error('题目查询参数无效')
    const ref = this.parseProblemRef(input.id)
    const activity = this.canonicalActivity(ref.canonicalId, input.forCoach)
    const exact = this.row('SELECT * FROM data_problems WHERE id = ?', [ref.id])
    const sources = this.rows(`
      SELECT * FROM data_problems
      WHERE canonical_id = ?
      ORDER BY CASE WHEN id = canonical_id THEN 0 ELSE 1 END, id`, [ref.canonicalId])
    const problem = exact
      ? this.applyActivity(this.toProblem(exact), activity)
      : this.applyActivity(asProblem(ref), activity)
    return {
      problem,
      submissions: this.submissionHistory(ref.canonicalId),
      practices: this.practiceHistory(ref.canonicalId, input.forCoach),
      files: [],
      mirrors: sources
        .filter((row) => rowString(row.id) !== problem.id)
        .map((row) => this.applyActivity(this.toProblem(row), activity)),
    }
  }

  ingest(account: string, rows: RecordRow[]): number {
    const owner = requiredString(account, '账号', true)
    if (!Array.isArray(rows)) throw new Error('提交记录必须是数组')
    if (!rows.length) return 0
    const normalized = rows.map((row) => {
      if (!row || typeof row !== 'object') throw new Error('提交记录无效')
      const problem = this.normalizeProblem({
        platform: row.platform,
        key: row.key,
        contestId: row.contestId,
        title: row.title,
        url: '',
        tags: row.tags,
        difficulty: row.difficulty,
      })
      const externalId = requiredString(row.externalId, '提交外部 ID')
      const submission: SqlValue[] = [
        owner,
        externalId,
        problem[0],
        problem[1],
        problem[2],
        problem[3],
        problem[8],
        requiredString(row.verdict, '提交判定', true),
        timestamp(row.submittedAt, '提交时间'),
        requiredString(row.language, '提交语言', true),
        requiredString(row.url, '提交链接', true),
        optionalString(row.participantType, '参赛类型'),
        nullableNumber(row.startTimeSeconds, '比赛开始时间'),
        nullableNumber(row.relativeTimeSeconds, '比赛相对时间'),
      ]
      return { problem, submission }
    })

    return this.transaction(() => {
      const upsertProblem = this.ctx.db.prepare(PROBLEM_UPSERT_SQL)
      const insertSubmission = this.ctx.db.prepare(`
        INSERT INTO data_submissions (
          account, external_id, problem_id, canonical_id, platform, key, contest_id,
          verdict, submitted_at, language, url, participant_type,
          start_time_seconds, relative_time_seconds
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(platform, account, external_id) DO NOTHING
      `)
      const updateSubmission = this.ctx.db.prepare(`
        UPDATE data_submissions SET
          problem_id = ?, canonical_id = ?, key = ?, contest_id = ?, verdict = ?,
          submitted_at = ?, language = ?, url = ?, participant_type = ?,
          start_time_seconds = ?, relative_time_seconds = ?
        WHERE platform = ? AND account = ? AND external_id = ?
      `)
      let inserted = 0
      for (const item of normalized) {
        upsertProblem.run(...item.problem)
        const values = item.submission
        const result = insertSubmission.run(...values)
        if (Number(result.changes) === 1) {
          inserted++
        } else {
          updateSubmission.run(
            values[2], values[3], values[5], values[6], values[7], values[8], values[9],
            values[10], values[11], values[12], values[13], values[4], values[0], values[1],
          )
        }
      }
      return inserted
    })
  }

  catalog(items: Problem[], source: 'sync' | 'starter' = 'sync'): void {
    if (!Array.isArray(items)) throw new Error('题库记录必须是数组')
    if (!items.length) return
    const normalized = items.map((item) => {
      if (!item || typeof item !== 'object') throw new Error('题库记录无效')
      return this.normalizeProblem(item)
    })
    this.transaction(() => {
      const statement = this.ctx.db.prepare(PROBLEM_UPSERT_SQL)
      const mark = this.ctx.db.prepare('INSERT OR IGNORE INTO data_catalog(problem_id) VALUES (?)')
      for (const values of normalized) {
        statement.run(...values)
        if (source === 'sync') mark.run(values[0])
      }
    })
  }

  ratings(items: OfficialRating[]): void {
    if (!Array.isArray(items)) throw new Error('官方成绩必须是数组')
    if (!items.length) return
    const normalized = items.map((item): SqlValue[] => {
      if (!item || typeof item !== 'object') throw new Error('官方成绩记录无效')
      return [
        requiredPlatform(item.platform),
        requiredString(item.account, '账号', true),
        requiredString(item.contestId, '比赛 ID'),
        requiredString(item.contestName, '比赛名称', true),
        item.rank === null || item.rank === undefined ? null : nonNegativeInteger(item.rank, '比赛排名'),
        finiteNumber(item.oldRating, '原官方分'),
        finiteNumber(item.newRating, '新官方分'),
        nullableNumber(item.performance, '表现分'),
        nullableNumber(item.innerPerformance, '内部表现分'),
        timestamp(item.ratedAt, '评级时间'),
      ]
    })
    this.transaction(() => {
      const statement = this.ctx.db.prepare(`
        INSERT INTO data_ratings (
          platform, account, contest_id, contest_name, contest_rank,
          old_rating, new_rating, performance, inner_performance, rated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(platform, account, contest_id) DO UPDATE SET
          contest_name = excluded.contest_name,
          contest_rank = excluded.contest_rank,
          old_rating = excluded.old_rating,
          new_rating = excluded.new_rating,
          performance = excluded.performance,
          inner_performance = excluded.inner_performance,
          rated_at = excluded.rated_at
      `)
      for (const values of normalized) statement.run(...values)
    })
  }

  count(platform: Platform, account: string): number {
    const owner = requiredString(account, '账号', true)
    return rowNumber(this.row(`
      SELECT COUNT(*) AS total FROM data_submissions
      WHERE platform = ? AND account = ?`, [requiredPlatform(platform), owner])?.total)
  }

  catalogSize(platform: Platform): number {
    return rowNumber(this.row(
      'SELECT COUNT(*) AS total FROM data_problems p JOIN data_catalog c ON c.problem_id=p.id WHERE p.platform = ?',
      [requiredPlatform(platform)],
    )?.total)
  }

  latest(platform: Platform, account: string): number {
    const owner = requiredString(account, '账号', true)
    return rowNumber(this.row(`
      SELECT MAX(submitted_at) AS latest FROM data_submissions
      WHERE platform = ? AND account = ?`, [requiredPlatform(platform), owner])?.latest)
  }

  has(platform: Platform, account: string, externalId: string): boolean {
    const owner = requiredString(account, '账号', true)
    const external = requiredString(externalId, '提交外部 ID')
    return this.row(`
      SELECT 1 AS present FROM data_submissions
      WHERE platform = ? AND account = ? AND external_id = ?`,
    [requiredPlatform(platform), owner, external]) !== undefined
  }

  private validAssistance(value: unknown): Assistance {
    if (typeof value !== 'string' || !ASSISTANCES.includes(value as Assistance)) {
      throw new Error('练习帮助程度无效')
    }
    return value as Assistance
  }

  private validOutcome(value: unknown): PracticeOutcome {
    if (typeof value !== 'string' || !OUTCOMES.includes(value as PracticeOutcome)) {
      throw new Error('练习结果无效')
    }
    return value as PracticeOutcome
  }

  private practiceById(id: number): Practice | undefined {
    const row = this.row(`SELECT ${PRACTICE_SELECT} FROM data_practices p WHERE p.id = ?`, [id])
    return row ? this.toPractice(row) : undefined
  }

  savePractice(input: PracticeInput): Practice {
    if (!input || typeof input !== 'object') throw new Error('练习记录参数无效')
    const ref = this.parseProblemRef(input.problemId)
    if (typeof input.text !== 'string') throw new Error('练习文字必须是字符串')
    if (input.insight !== undefined && typeof input.insight !== 'string') {
      throw new Error('练习收获必须是字符串')
    }
    const id = input.id === undefined ? null : positiveId(input.id, '练习记录 ID')

    const saved = this.transaction(() => {
      const existing = id === null ? undefined : this.practiceById(id)
      if (id !== null && (!existing || !this.isVisibleAccount(existing.platform, existing.account))) {
        throw new Error('练习记录不存在或无权修改')
      }

      const submissionId = input.submissionId === undefined
        ? existing?.submissionId ?? null
        : input.submissionId === null ? null : positiveId(input.submissionId, '提交 ID')
      if (submissionId !== null) {
        const submission = this.row(`SELECT ${SUBMISSION_SELECT} FROM data_submissions s WHERE s.id = ?`, [submissionId])
        if (!submission || !this.isVisibleAccount(requiredPlatform(submission.platform), rowString(submission.account))) {
          throw new Error('关联提交不存在或无权使用')
        }
        if (rowString(submission.canonicalId) !== ref.canonicalId) {
          throw new Error('关联提交与题目不匹配')
        }
      }

      const insight = input.insight === undefined ? existing?.insight ?? '' : input.insight
      const mistakes = input.mistakes === undefined
        ? existing?.mistakes ?? []
        : stringList(input.mistakes, '错误类型')
      const assistance = input.assistance === undefined
        ? existing?.assistance ?? 'unknown'
        : this.validAssistance(input.assistance)
      const outcome = input.outcome === undefined
        ? existing?.outcome ?? 'unknown'
        : this.validOutcome(input.outcome)
      const minutesValue = input.minutes === undefined ? existing?.minutes ?? null : input.minutes
      const minutes = minutesValue === null ? null : finiteNumber(minutesValue, '练习用时')
      if (minutes !== null && minutes < 0) throw new Error('练习用时不能为负数')
      const now = Math.floor(Date.now() / 1000)
      const occurredAt = input.occurredAt === undefined
        ? existing?.occurredAt ?? now
        : timestamp(input.occurredAt, '练习时间')

      let account = existing?.account ?? this.accountFor(ref.platform)
      if (!this.isVisibleAccount(ref.platform, account)) account = this.accountFor(ref.platform)
      this.ensureProblem(ref)
      const common: SqlValue[] = [
        account,
        ref.platform,
        ref.id,
        ref.canonicalId,
        submissionId,
        input.text,
        insight,
        JSON.stringify(mistakes),
        assistance,
        outcome,
        minutes,
        occurredAt,
        now,
      ]
      let savedId: number
      if (existing) {
        practiceChanging(this.ctx.db, existing.id)
        this.ctx.db.prepare(`
          UPDATE data_practices SET
            account = ?, platform = ?, problem_id = ?, canonical_id = ?, submission_id = ?,
            text = ?, insight = ?, mistakes = ?, assistance = ?, outcome = ?, minutes = ?,
            occurred_at = ?, updated_at = ?
          WHERE id = ?
        `).run(...common, existing.id)
        savedId = existing.id
      } else {
        const result = this.ctx.db.prepare(`
          INSERT INTO data_practices (
            account, platform, problem_id, canonical_id, submission_id, text, insight,
            mistakes, assistance, outcome, minutes, occurred_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(...common)
        savedId = Number(result.lastInsertRowid)
      }
      const practice = this.practiceById(savedId)
      if (!practice) throw new Error('保存练习记录后读取失败')
      return practice
    })
    this.ctx.changed('data')
    return saved
  }

  deletePractice(input: { id: number }): void {
    if (!input || typeof input !== 'object') throw new Error('删除练习记录参数无效')
    const id = positiveId(input.id, '练习记录 ID')
    this.transaction(() => {
      const existing = this.practiceById(id)
      if (!existing || !this.isVisibleAccount(existing.platform, existing.account)) {
        throw new Error('练习记录不存在或无权删除')
      }
      practiceChanging(this.ctx.db, id)
      this.ctx.db.prepare('DELETE FROM data_practices WHERE id = ?').run(id)
    })
    this.ctx.changed('data')
  }
}
