// SPDX-License-Identifier: GPL-3.0-only
import type {DataApi, SyncStatus} from './api'
import type {AppContext} from '../shared/core'
import {platforms} from '../shared/types'
import type {Account, Platform} from '../shared/types'
import type {Store} from './store'
import {extractLuogu, parseAT, parseCF, parseLuogu} from './ojparse'
import {fetchCatalog, getLuoguTags} from './catalog'
import {baseline} from '../vp/official'
import {fetchRatings} from './official'

type Row = NonNullable<ReturnType<typeof parseCF>>
type AccountState = {
  cursor: number
  hasMore: boolean
  lastSuccess: number | null
  error: string | null
  warning: string | null
}
type CatalogState = {nextPage: number; at: number | null; error: string | null}

const now = () => Math.floor(Date.now() / 1000)
const object = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null
const reason = (error: unknown) =>
  error instanceof Error && error.message ? error.message : '未知错误'

function ensureCatalogItems<T>(items: T[]): T[] {
  if (items.length === 0) {
    throw new Error('没有读取到可用的题目，已保留原有题库。')
  }
  return items
}

export class SyncEngine implements Pick<DataApi, 'status' | 'sync' | 'syncCatalog'> {
  private locks = new Map<Platform, Promise<void>>()
  private catalogLocks = new Map<Platform, Promise<void>>()

  constructor(private ctx: AppContext, private store: Store) {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_account (
        platform TEXT NOT NULL, account TEXT NOT NULL,
        cursor INTEGER NOT NULL DEFAULT 0,
        has_more INTEGER NOT NULL DEFAULT 1,
        last_success INTEGER, error TEXT, warning TEXT,
        PRIMARY KEY (platform, account)
      );
      CREATE TABLE IF NOT EXISTS sync_catalog (
        platform TEXT PRIMARY KEY,
        next_page INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER, error TEXT
      );
    `)
  }

  status(): SyncStatus[] {
    const accounts = this.ctx.accounts()
    return platforms.map(platform => {
      const account = accounts.find(item => item.platform === platform)?.handle ?? ''
      const state = account ? this.accountState(platform, account) : null
      const catalog = this.catalogState(platform)
      const catalogSize = this.store.catalogSize(platform)
      return {
        platform, account,
        running: this.locks.has(platform),
        lastSuccess: state?.lastSuccess ?? null,
        error: state?.error ?? null,
        warning: state?.warning ?? null,
        hasMore: state?.hasMore ?? false,
        submissions: account ? this.store.count(platform, account) : 0,
        catalogSize,
        catalogAt: catalogSize ? catalog.at : null,
        catalogRunning: this.catalogLocks.has(platform),
        catalogError: catalog.error,
      }
    })
  }

  async sync(input?: {platform?: Platform; full?: boolean}): Promise<SyncStatus[]> {
    const selected = input?.platform ? [input.platform] : platforms
    const tasks: Promise<void>[] = []
    for (const platform of selected) {
      const existing = this.locks.get(platform)
      if (existing) { tasks.push(existing); continue }
      const account = this.ctx.accounts().find(item => item.platform === platform)
      if (!account) continue
      const task = Promise.resolve().then(() => this.run(account, input?.full ?? false))
        .finally(() => {
          this.locks.delete(platform)
          this.ctx.changed('data')
        })
      this.locks.set(platform, task)
      tasks.push(task)
    }
    await Promise.all(tasks)
    return this.status()
  }

  async syncCatalog(input: {platform: Platform; full?: boolean}): Promise<SyncStatus> {
    const {platform} = input
    let task = this.catalogLocks.get(platform)
    if (!task) {
      task = Promise.resolve().then(() => this.runCatalog(platform, input.full ?? false))
        .finally(() => {
          this.catalogLocks.delete(platform)
          this.ctx.changed('data')
        })
      this.catalogLocks.set(platform, task)
    }
    await task
    return this.status().find(item => item.platform === platform)!
  }

  private async run(account: Account, full: boolean): Promise<void> {
    const {platform} = account
    const handle = account.handle
    const state = this.accountState(platform, handle)
    state.error = null
    state.warning = null
    if (full) {
      state.cursor = platform === 'atcoder' ? 0 : 1
      state.hasMore = true
    }
    this.saveAccount(platform, handle, state)
    try {
      let tags = new Map<number, string>()
      if (platform === 'luogu') {
        if (!/^\d+$/.test(handle)) throw new Error('洛谷账号必须是数字 UID。')
        const current = this.sameAccount(platform, handle)
        if (!current.hasCookie || !this.ctx.cookie(platform).trim())
          throw new Error('洛谷尚未登录或 Cookie 已失效，请先登录。')
        try {
          tags = await getLuoguTags(this.ctx)
        } catch (error) {
          state.warning = `题目标签字典获取失败：${reason(error)}`
          this.saveAccount(platform, handle, state)
        }
      }
      if (platform === 'atcoder') await this.syncAtCoder(handle, state, full)
      else await this.syncPaged(platform, handle, tags, state, full)
      this.sameAccount(platform, handle)
      state.lastSuccess = now()
      state.error = null
      this.saveAccount(platform, handle, state)
    } catch (error) {
      state.error = `同步失败：${reason(error)}`
      this.saveAccount(platform, handle, state)
    }
    // Official history is independent of the community submissions endpoint.
    if (platform !== 'luogu') {
      try {
        this.sameAccount(platform, handle)
        const ratings = await fetchRatings(this.ctx, platform, handle)
        this.sameAccount(platform, handle)
        this.store.ratings(ratings)
        baseline(this.ctx.db, platform, handle, ratings.at(-1)?.newRating ?? null)
      } catch (error) {
        const warning = `官方分同步失败：${reason(error)}`
        state.warning = state.warning ? `${state.warning}；${warning}` : warning
      }
      this.saveAccount(platform, handle, state)
    }
  }

  private async syncPaged(
    platform: 'codeforces' | 'luogu', handle: string,
    tags: Map<number, string>, state: AccountState, full: boolean,
  ): Promise<void> {
    const limit = full ? 100 : 5
    let page = 1
    let cursor = Math.max(1, Math.trunc(state.cursor) || 1)
    const historyComplete = !state.hasMore
    for (let request = 0; request < limit; request++) {
      const url = platform === 'codeforces'
        ? `https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=${(page - 1) * 500 + 1}&count=500`
        : `https://www.luogu.com.cn/record/list?user=${handle}&page=${page}`
      const body = await this.fetchJson(platform, handle, url)
      let raw: unknown[]
      if (platform === 'codeforces') {
        const data = object(body)
        if (!data || data.status !== 'OK' || !Array.isArray(data.result)) {
          const comment = data && typeof data.comment === 'string' ? `：${data.comment}` : ''
          throw new Error(`Codeforces 返回错误或数据不完整${comment}。`)
        }
        raw = data.result
      } else {
        raw = extractLuogu(body)
      }
      const rows: Row[] = []
      for (const item of raw) {
        const source = platform === 'luogu' ? this.withLuoguTags(item, tags) : item
        const row = platform === 'codeforces'
          ? parseCF(source, handle) : parseLuogu(source, handle)
        if (row) rows.push(row)
      }
      const known = rows.length > 0 && rows.every(row =>
        this.store.has(platform, handle, row.externalId))
      this.store.ingest(handle, rows)
      if (historyComplete && known) {
        state.cursor = cursor
        state.hasMore = false
        this.saveAccount(platform, handle, state)
        return
      }
      if (raw.length === 0 || (platform === 'codeforces' && raw.length < 500)) {
        state.cursor = page + 1
        state.hasMore = false
        this.saveAccount(platform, handle, state)
        return
      }
      let next = page + 1
      if (historyComplete) cursor = next
      else {
        if (known && cursor > next) next = cursor
        if (page >= cursor) cursor = page + 1
      }
      state.cursor = cursor
      state.hasMore = true
      this.saveAccount(platform, handle, state)
      page = next
    }
  }

  private async syncAtCoder(handle: string, state: AccountState, full: boolean): Promise<void> {
    const limit = full ? 100 : 5
    let from = state.hasMore
      ? Math.max(0, Math.trunc(state.cursor) || 0)
      : Math.max(0, this.store.latest('atcoder', handle) - 300)
    for (let request = 0; request < limit; request++) {
      const url = 'https://kenkoooo.com/atcoder/atcoder-api/v3/user/submissions'
        + `?user=${encodeURIComponent(handle)}&from_second=${from}`
      const body = await this.fetchJson('atcoder', handle, url)
      if (!Array.isArray(body)) throw new Error('AtCoder 返回数据不完整。')
      if (body.length === 0) {
        state.cursor = from
        state.hasMore = false
        this.saveAccount('atcoder', handle, state)
        return
      }
      let newest = from - 1
      const rows: Row[] = []
      for (const item of body) {
        const data = object(item)
        if (!data || typeof data.epoch_second !== 'number'
          || !Number.isFinite(data.epoch_second) || data.epoch_second < 0)
          throw new Error('AtCoder 提交缺少有效时间，数据不完整。')
        newest = Math.max(newest, Math.floor(data.epoch_second))
        const row = parseAT(item, handle)
        if (row) rows.push(row)
      }
      if (newest < from) throw new Error('AtCoder 返回的时间游标无效，已停止以避免重复拉取。')
      this.store.ingest(handle, rows)
      from = newest + 1
      state.cursor = from
      state.hasMore = body.length >= 500
      this.saveAccount('atcoder', handle, state)
      if (body.length < 500) return
    }
  }

  private async fetchJson(platform: Platform, handle: string, url: string): Promise<unknown> {
    const account = this.sameAccount(platform, handle)
    let init: RequestInit | undefined
    if (platform === 'luogu') {
      if (!account.hasCookie) throw new Error('洛谷尚未登录或 Cookie 已失效，请先登录。')
      const cookie = this.ctx.cookie(platform)
      if (!cookie.trim()) throw new Error('洛谷 Cookie 为空，请重新登录。')
      init = {headers: {'x-lentille-request': 'content-only', Cookie: cookie}}
    }
    const response = await this.ctx.fetch(url, init)
    if (!response.ok) {
      if (platform === 'luogu' && response.status === 401)
        throw new Error('洛谷未识别登录状态（HTTP 401）。请登录洛谷后，在「设置 → 刷题账号」更新 Cookie。')
      if (platform === 'luogu' && response.status === 403)
        throw new Error('洛谷拒绝访问（HTTP 403）。请在浏览器确认能查看本人的提交记录，并检查 UID 和 Cookie。')
      throw new Error(`请求失败（HTTP ${response.status}），请稍后再试。`)
    }
    try {
      return await response.json()
    } catch {
      const suffix = platform === 'luogu' ? '，或登录已失效，请重新登录' : ''
      throw new Error(`返回的不是有效 JSON，数据不完整${suffix}。`)
    }
  }

  private withLuoguTags(raw: unknown, tags: Map<number, string>): unknown {
    const data = object(raw)
    const problem = object(data?.problem)
    if (!data || !problem || !Array.isArray(problem.tags)) return raw
    return {...data, problem: {...problem, tags: problem.tags.map(tag =>
      typeof tag === 'number' ? tags.get(tag) ?? String(tag) : tag)}}
  }

  private async runCatalog(platform: Platform, full: boolean): Promise<void> {
    const state = this.catalogState(platform)
    state.error = null
    if (full || !this.store.catalogSize(platform)) state.nextPage = 1
    this.saveCatalog(platform, state)
    try {
      if (platform !== 'luogu') {
        const result = await fetchCatalog(this.ctx, platform)
        this.store.catalog(ensureCatalogItems(result.items))
        state.nextPage = 1
        state.at = now()
        this.saveCatalog(platform, state)
        return
      }
      let page = Math.max(1, Math.trunc(state.nextPage) || 1)
      for (let count = 0; count < 4; count++) {
        const result = await fetchCatalog(this.ctx, platform, page)
        if (result.nextPage !== null && (!Number.isInteger(result.nextPage)
          || result.nextPage < 1)) throw new Error('洛谷题录返回了无效的分页游标。')
        this.store.catalog(ensureCatalogItems(result.items))
        state.at = now()
        state.nextPage = result.nextPage ?? 1
        this.saveCatalog(platform, state)
        if (result.nextPage === null) return
        page = result.nextPage
      }
    } catch (error) {
      state.error = `题录同步失败：${reason(error)}`
      this.saveCatalog(platform, state)
    }
  }

  private sameAccount(platform: Platform, handle: string): Account {
    const account = this.ctx.accounts().find(item => item.platform === platform)
    if (!account || account.handle !== handle)
      throw new Error('账号已切换或解绑，本次同步已停止，请重新同步。')
    return account
  }

  private accountState(platform: Platform, account: string): AccountState {
    const row = this.ctx.db.prepare(`
      SELECT cursor, has_more, last_success, error, warning
      FROM sync_account WHERE platform = ? AND account = ?
    `).get(platform, account) as {
      cursor: number; has_more: number; last_success: number | null
      error: string | null; warning: string | null
    } | undefined
    return row ? {
      cursor: row.cursor,
      hasMore: row.has_more !== 0,
      lastSuccess: row.last_success,
      error: row.error,
      warning: row.warning,
    } : {
      cursor: platform === 'atcoder' ? 0 : 1,
      hasMore: true, lastSuccess: null, error: null, warning: null,
    }
  }

  private saveAccount(platform: Platform, account: string, state: AccountState): void {
    this.ctx.db.prepare(`
      INSERT INTO sync_account
        (platform, account, cursor, has_more, last_success, error, warning)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (platform, account) DO UPDATE SET
        cursor = excluded.cursor, has_more = excluded.has_more,
        last_success = excluded.last_success, error = excluded.error,
        warning = excluded.warning
    `).run(platform, account, state.cursor, state.hasMore ? 1 : 0,
      state.lastSuccess, state.error, state.warning)
    this.ctx.changed('data')
  }

  private catalogState(platform: Platform): CatalogState {
    const row = this.ctx.db.prepare(`
      SELECT next_page, updated_at, error FROM sync_catalog WHERE platform = ?
    `).get(platform) as {
      next_page: number; updated_at: number | null; error: string | null
    } | undefined
    return {nextPage: row?.next_page ?? 1, at: row?.updated_at ?? null, error: row?.error ?? null}
  }

  private saveCatalog(platform: Platform, state: CatalogState): void {
    this.ctx.db.prepare(`
      INSERT INTO sync_catalog (platform, next_page, updated_at, error)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (platform) DO UPDATE SET
        next_page = excluded.next_page, updated_at = excluded.updated_at,
        error = excluded.error
    `).run(platform, state.nextPage, state.at, state.error)
    this.ctx.changed('data')
  }
}
