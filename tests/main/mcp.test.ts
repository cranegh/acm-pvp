// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalMCP } from '../../src/main/mcp'

import { createServer } from 'node:net'
async function canListen(): Promise<boolean> {
  const server = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(0, '127.0.0.1', () => resolve())
    })
    return true
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code
    if (code === 'EPERM' || code === 'EACCES') return false
    throw err
  } finally {
    if (server.listening) server.close()
  }
}

const rpc = (url: string, headers: Record<string, string>, method: string, params: unknown = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })

test('本地 MCP 仅提供授权的只读工具，重启后旧令牌失效', async (t) => {
  if (!await canListen()) return t.skip('当前环境禁止监听本机回环地址')
  const mcp = new LocalMCP(
    () => [{ name: 'ping', description: 'ping', parameters: { type: 'object', properties: {} }, invoke: () => ({ ok: true }) }],
    '1.0.0',
  )
  t.after(() => mcp.stop())
  const readConn = () => JSON.parse(mcp.connection()).mcpServers['acm-pvp'] as { url: string; headers: { Authorization: string } }
  assert.equal(mcp.state().running, false)
  await mcp.start()
  const { url, headers: { Authorization: auth } } = readConn()
  assert.equal(mcp.state().running, true)
  assert.equal(mcp.state().url, url)
  assert.equal(new URL(url).hostname, '127.0.0.1')
  assert.ok(typeof auth === 'string' && auth.length > 0)

  assert.equal((await rpc(url, {}, 'tools/list')).status, 401)
  assert.equal((await rpc(url, { Authorization: auth, Origin: 'http://127.0.0.1:1' }, 'tools/list')).status, 403)

  const listRes = await rpc(url, { Authorization: auth }, 'tools/list')
  assert.equal(listRes.status, 200)
  assert.match(listRes.headers.get('content-type') ?? '', /application\/json/i)
  const list = (await listRes.json()) as { result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> } }
  assert.equal(list.result.tools.find((tool) => tool.name === 'ping')?.annotations?.readOnlyHint, true)

  const callRes = await rpc(url, { Authorization: auth }, 'tools/call', { name: 'ping', arguments: {} })
  assert.equal(callRes.status, 200)
  assert.match(callRes.headers.get('content-type') ?? '', /application\/json/i)
  const call = (await callRes.json()) as { result: { isError?: boolean; structuredContent?: unknown; content?: Array<{ type: string; text?: string }> } }
  assert.notEqual(call.result.isError, true)
  assert.deepEqual(call.result.structuredContent ?? JSON.parse(call.result.content?.find((c) => c.type === 'text')?.text ?? ''), { ok: true })

  mcp.stop()
  assert.equal(mcp.state().running, false)
  await mcp.start()
  const { url: nextUrl, headers: { Authorization: nextAuth } } = readConn()
  assert.equal(mcp.state().running, true)
  assert.equal(mcp.state().url, nextUrl)
  assert.equal(new URL(nextUrl).hostname, '127.0.0.1')
  assert.equal(nextAuth === auth, false)
  assert.equal((await rpc(nextUrl, { Authorization: auth }, 'tools/list')).status, 401)
  assert.equal((await rpc(nextUrl, { Authorization: nextAuth }, 'tools/list')).status, 200)
})
