// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import type {DataApi} from '../../src/data/api'
import type {AppContext} from '../../src/shared/core'
import {fixture, json} from '../fixture'
import {ojRequests} from '../../src/main/network'
import {SettingsStore} from '../../src/main/settings'

const cf = {platform: 'codeforces', handle: 'alice', hasCookie: false} as const
const at = {platform: 'atcoder', handle: 'alice', hasCookie: false} as const
const lg = {platform: 'luogu', handle: '12345', hasCookie: true} as const
const epoch = 1700000000

function cfRow(id: number, verdict: string, handle = 'alice') {
  return {
    id,
    problem: {contestId: 4, index: 'A', name: 'Watermelon', tags: ['math'], rating: 800},
    creationTimeSeconds: epoch + id,
    author: {members: [{handle}], participantType: 'PRACTICE'},
    verdict,
    programmingLanguage: 'GNU C++17',
  }
}

function lgRow(id: number, status: number, pid = 'P1001') {
  return {
    id, user: {uid: 12345, name: 'alice'}, submitTime: epoch + id,
    status, language: 28, problem: {pid, name: pid, difficulty: 1},
  }
}

function mockCF(ctx: AppContext, rows: ReturnType<typeof cfRow>[]) {
  let sent = false
  ctx.fetch = async url => {
    if (url.includes('user.rating')) return json({status: 'OK', result: []})
    assert.ok(url.includes('user.status'), url)
    const result = sent ? [] : rows
    sent = true
    return json({status: 'OK', result})
  }
}

function mockLuogu(ctx: AppContext, rows: ReturnType<typeof lgRow>[]) {
  let sent = false
  ctx.cookie = platform => platform === 'luogu' ? '_uid=12345; __client_id=test' : ''
  ctx.fetch = async (url, init) => {
    if (url.includes('/_lfe/tags')) return json({})
    const u = new URL(url)
    assert.equal(u.pathname, '/record/list')
    assert.equal(u.searchParams.get('user'), '12345')
    assert.ok(new Headers(init?.headers).get('Cookie')?.includes('_uid=12345'))
    const result = !sent && u.searchParams.get('page') === '1' ? rows : []
    sent = true
    return json({status: 200, data: {records: {result}}})
  }
}

function checkSuccess(data: DataApi, platform: typeof cf.platform | typeof at.platform | typeof lg.platform, count: number) {
  const status = data.status().find(s => s.platform === platform)
  assert.ok(status)
  assert.equal(status.running, false)
  assert.equal(status.error, null)
  assert.ok(status.lastSuccess)
  assert.equal(status.submissions, count)
}

test('CF 同步保留提交时间、语言和参赛类型，重复同步不重复入库', async t => {
  const {ctx, data} = fixture(t, [{...cf}])
  const rows = [cfRow(102, 'OK'), cfRow(101, 'WRONG_ANSWER')]
  for (let i = 0; i < 2; i++) {
    mockCF(ctx, rows)
    await data.sync({platform: 'codeforces'})
    checkSuccess(data, 'codeforces', 2)
  }
  const {problem, submissions} = data.getProblem({id: 'codeforces/4A'})
  assert.equal(problem.solved, true)
  assert.equal(problem.attempts, 2)
  assert.equal(problem.firstAt, epoch + 101)
  assert.equal(problem.lastAt, epoch + 102)
  assert.deepEqual(submissions.map(s => s.externalId), ['102', '101'])
  assert.equal(submissions[0].verdict, 'AC')
  assert.equal(submissions[0].language, 'GNU C++17')
  assert.equal(submissions[0].participantType, 'PRACTICE')
})

test('CF 第二次同步更新判题中的提交为 WA 和 AC', async t => {
  const {ctx, data} = fixture(t, [{...cf}])
  mockCF(ctx, [cfRow(102, 'TESTING'), cfRow(101, 'TESTING')])
  await data.sync({platform: 'codeforces'})
  checkSuccess(data, 'codeforces', 2)
  assert.equal(data.summary().solved, 0)
  mockCF(ctx, [cfRow(102, 'OK'), cfRow(101, 'WRONG_ANSWER')])
  await data.sync({platform: 'codeforces'})
  checkSuccess(data, 'codeforces', 2)
  const {problem, submissions} = data.getProblem({id: 'codeforces/4A'})
  assert.deepEqual(submissions.map(s => [s.externalId, s.verdict]), [['102', 'AC'], ['101', 'WA']])
  assert.equal(problem.attempts, 2)
  assert.equal(problem.solved, true)
  assert.equal(data.summary().practices, 0)
})

test('切换 CF 账号隔离提交、补记和做题状态', async t => {
  const {ctx, accounts, data} = fixture(t, [{...cf}])
  mockCF(ctx, [cfRow(101, 'OK')])
  await data.sync({platform: 'codeforces'})
  data.savePractice({problemId: 'codeforces/4A', text: '注意偶数边界'})
  accounts[0].handle = 'bob'
  assert.equal(data.summary().submissions, 0)
  assert.equal(data.summary().practices, 0)
  mockCF(ctx, [cfRow(102, 'WRONG_ANSWER', 'bob')])
  await data.sync({platform: 'codeforces'})
  checkSuccess(data, 'codeforces', 1)
  assert.equal(data.getProblem({id: 'codeforces/4A'}).problem.solved, false)
  accounts[0].handle = 'alice'
  assert.equal(data.summary().solved, 1)
  assert.equal(data.summary().practices, 1)
  assert.deepEqual(data.snapshot().submissions.map(s => s.externalId), ['101'])
})

test('洛谷正常同步，乱序重复记录按提交时间倒序去重', async t => {
  const {ctx, data} = fixture(t, [{...lg}])
  mockLuogu(ctx, [lgRow(101, 6), lgRow(103, 12), lgRow(102, 6), lgRow(101, 6)])
  await data.sync({platform: 'luogu'})
  checkSuccess(data, 'luogu', 3)
  const {problem, submissions} = data.getProblem({id: 'luogu/P1001'})
  assert.equal(problem.solved, true)
  assert.equal(problem.attempts, 3)
  assert.deepEqual(submissions.map(s => s.externalId), ['103', '102', '101'])
  assert.deepEqual(submissions.map(s => s.verdict), ['AC', 'WA', 'WA'])
})

test('洛谷镜像提交计入 CF 原题且保留实际提交来源', async t => {
  const {ctx, data} = fixture(t, [{...cf}, {...lg}])
  mockLuogu(ctx, [lgRow(201, 12, 'CF4A')])
  await data.sync({platform: 'luogu'})
  checkSuccess(data, 'luogu', 1)
  const {problem, submissions} = data.getProblem({id: 'codeforces/4A'})
  assert.equal(problem.solved, true)
  assert.equal(problem.attempts, 1)
  assert.equal(submissions[0].problemId, 'luogu/CF4A')
  assert.equal(submissions[0].canonicalId, 'codeforces/4A')
  assert.equal(data.summary().solved, 1)
})

test('无提交时手动补记，后续同步保留原笔记且不伪造提交', async t => {
  const {ctx, data} = fixture(t, [{...cf}])
  const note = data.savePractice({
    problemId: 'codeforces/4A', text: '先排除 2', outcome: 'attempted', occurredAt: epoch,
  })
  assert.equal(note.submissionId, null)
  assert.equal(data.summary().submissions, 0)
  assert.equal(data.getProblem({id: 'codeforces/4A'}).problem.seen, true)
  mockCF(ctx, [cfRow(101, 'OK')])
  await data.sync({platform: 'codeforces'})
  checkSuccess(data, 'codeforces', 1)
  const {problem, practices, submissions} = data.getProblem({id: 'codeforces/4A'})
  assert.equal(problem.solved, true)
  assert.equal(submissions.length, 1)
  assert.deepEqual(practices.map(p => [p.id, p.text, p.submissionId]), [[note.id, '先排除 2', null]])
})

test('洛谷未登录时提示登录且不写入提交', async t => {
  const {ctx, data} = fixture(t, [{...lg, hasCookie: false}])
  ctx.cookie = () => ''
  await data.sync({platform: 'luogu'})
  const status = data.status().find(s => s.platform === 'luogu')
  assert.ok(status)
  assert.match(`${status.error ?? ''}${status.warning ?? ''}`, /登录|Cookie/i)
  assert.equal(status.running, false)
  assert.equal(data.summary().submissions, 0)
})

test('洛谷从设置到提交同步，接受带字段名的 Cookie，标签请求不带登录信息', async t => {
  const {ctx, data, dir} = fixture(t)
  const settings = new SettingsStore(dir, null)
  const account = {platform: lg.platform, handle: lg.handle}
  const cookie = '_uid=12345; __client_id=test'
  settings.updateAccount({...account, cookie: 'Cookie: ' + cookie})
  assert.throws(() => settings.updateAccount({...account, cookie: '_uid=999; __client_id=wrong'}), /UID 不一致/)
  assert.throws(() => settings.updateAccount({...account, cookie: 'Cookie: '}), /格式/)
  ctx.accounts = () => settings.accounts
  ctx.cookie = platform => settings.cookie(platform)
  const calls: {path: string; headers: Headers}[] = []
  ctx.fetch = ojRequests(async (raw, init) => {
    const url = new URL(raw)
    calls.push({path: url.pathname, headers: new Headers(init?.headers)})
    if (url.pathname === '/_lfe/tags') return json({})
    const result = url.searchParams.get('page') === '1' ? [lgRow(301, 12)] : []
    return json({status: 200, currentData: {records: {result}}})
  }, undefined, {})
  await data.sync({platform: 'luogu'})
  checkSuccess(data, 'luogu', 1)
  assert.equal(calls.filter(c => c.path === '/record/list').length, 2)
  for (const {path, headers} of calls) {
    assert.match(headers.get('user-agent') ?? '', /^ACM-PvP\//)
    assert.equal(headers.get('cookie'), path === '/record/list' ? cookie : null)
    assert.equal(headers.get('x-lentille-request'), 'content-only')
  }
})

test('洛谷无效 Cookie 提示重新登录并保留已同步记录', async t => {
  const {ctx, data} = fixture(t, [{...lg}])
  mockLuogu(ctx, [lgRow(101, 12)])
  await data.sync({platform: 'luogu'})
  checkSuccess(data, 'luogu', 1)
  ctx.cookie = () => '_uid=12345; __client_id=expired'
  ctx.fetch = async url => url.includes('/_lfe/tags')
    ? json({})
    : json({status: 401, errorMessage: '请先登录'}, 401)
  await data.sync({platform: 'luogu'})
  const status = data.status().find(s => s.platform === 'luogu')
  assert.ok(status)
  assert.match(status.error ?? '', /HTTP 401/)
  assert.match(`${status.error ?? ''}${status.warning ?? ''}`, /登录|Cookie|过期/i)
  assert.equal(status.running, false)
  assert.equal(data.summary().submissions, 1)
  assert.equal(data.getProblem({id: 'luogu/P1001'}).problem.solved, true)
})

test('AtCoder 同步 ABC 题史，保留比赛编号和提交结果', async t => {
  const {ctx, data} = fixture(t, [{...at}])
  let sent = false
  ctx.fetch = async url => {
    if (url.includes('/history/json')) return json([])
    assert.ok(url.includes('kenkoooo.com'), url)
    if (sent) return json([])
    sent = true
    return json([101, 102].map(id => ({
      id, contest_id: 'abc300', problem_id: 'abc300_d', user_id: 'alice',
      epoch_second: epoch + id, result: id === 101 ? 'WA' : 'AC', language: 'C++',
    })))
  }
  await data.sync({platform: 'atcoder'})
  checkSuccess(data, 'atcoder', 2)
  const {problem, submissions} = data.getProblem({id: 'atcoder/abc300_d'})
  assert.equal(problem.solved, true)
  assert.equal(problem.attempts, 2)
  assert.deepEqual(submissions.map(s => [s.contestId, s.verdict]), [['abc300', 'AC'], ['abc300', 'WA']])
})

test('无效网络响应不覆盖上次成功状态和提交历史', async t => {
  const {ctx, data} = fixture(t, [{...cf}])
  mockCF(ctx, [cfRow(101, 'OK')])
  await data.sync({platform: 'codeforces'})
  checkSuccess(data, 'codeforces', 1)
  const before = data.snapshot().submissions
  const lastSuccess = data.status().find(s => s.platform === 'codeforces')?.lastSuccess
  ctx.fetch = async url => url.includes('user.rating')
    ? json({status: 'OK', result: []})
    : json({status: 'FAILED', comment: '服务暂不可用'}, 503)
  await data.sync({platform: 'codeforces'})
  const status = data.status().find(s => s.platform === 'codeforces')
  assert.ok(status)
  assert.ok(status.error)
  assert.equal(status.running, false)
  assert.equal(status.lastSuccess, lastSuccess)
  assert.equal(status.submissions, 1)
  assert.deepEqual(data.snapshot().submissions, before)
})
