// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {ojRequests} from '../../src/main/network'

const url = 'https://www.luogu.com.cn/record/list?user=12345&page=1'
const cookie = '_uid=12345; __client_id=test-secret'
const headers = {Cookie: cookie, 'x-lentille-request': 'content-only'}

test('仅洛谷使用应用标识，保留手动 Cookie 和请求隔离', async () => {
  const calls: RequestInit[] = []
  const request = ojRequests(async (_, init) => {
    calls.push(init!)
    return new Response()
  }, undefined, {})
  await request(url, {headers})
  await request('https://kenkoooo.com/atcoder/atcoder-api/v3/user/submissions')
  const sent = new Headers(calls[0].headers)
  assert.match(sent.get('user-agent') ?? '', /^ACM-PvP\//)
  assert.equal(sent.get('cookie'), cookie)
  assert.equal(sent.get('x-lentille-request'), 'content-only')
  assert.equal(calls[0].credentials, 'omit')
  assert.equal(calls[0].redirect, 'manual')
  assert.equal(new Headers(calls[1].headers).has('user-agent'), false)
  await assert.rejects(request('https://www.luogu.com.cn.example.org/', {headers}))
  await assert.rejects(request('https://kenkoooo.com/', {headers}))
  await assert.rejects(request(url.replace('https:', 'http:'), {headers}))
  assert.equal(calls.length, 2)
})

for (const mode of ['Electron', 'HTTP 302']) {
  test(`洛谷 ${mode} 跳转不会重试或转发 Cookie`, async () => {
    let calls = 0
    const request = ojRequests(async () => {
      calls++
      if (mode === 'Electron') throw new Error('Redirect was cancelled')
      return Response.redirect('https://example.org/login', 302)
    }, undefined, {})
    await assert.rejects(request(url, {headers}), /跳转/)
    assert.equal(calls, 1)
  })
}

test('洛谷代理失败只重试一次，错误保留安全代码且不泄露 URL 或 Cookie', async () => {
  let calls = 0
  const request = ojRequests(async () => {
    calls++
    throw new Error(`net::ERR_PROXY_CONNECTION_FAILED at ${url} Cookie: ${cookie}`)
  }, undefined, {})
  await assert.rejects(request(url, {headers}), (err: unknown) => {
    assert.ok(err instanceof Error)
    assert.match(err.message, /代理/)
    assert.match(err.message, /ERR_PROXY_CONNECTION_FAILED/)
    assert.doesNotMatch(err.message, /https:|record\/list|12345|test-secret/)
    return true
  })
  assert.equal(calls, 2)
})

test('洛谷限流和主动取消均不重试', async () => {
  let calls = 0
  const controller = new AbortController()
  const limited = ojRequests(async () => {
    calls++
    return new Response(null, {status: 429})
  }, undefined, {})
  await assert.rejects(limited(url), /频繁/)
  assert.equal(calls, 1)
  const cancelled = ojRequests(async () => {
    calls++
    controller.abort()
    throw new Error('aborted')
  }, undefined, {})
  await assert.rejects(cancelled(url, {signal: controller.signal}), /取消/)
  assert.equal(calls, 2)
})
