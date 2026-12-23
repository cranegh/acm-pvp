// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import type { ModelRequest } from '../../src/shared/core'
import { fixture } from '../fixture'
import { invoke, simulate } from './modelFixture'
import { coachScope } from '../../src/coach/blind'
import { defaultWindow, fitExcerpt, replyReserve, tokenCost, toolReserve } from '../../src/shared/modelBudget'
import { parseLocalDateTime } from '../../src/shared/time'

function addThread(db: DatabaseSync, scope: string, title: string, at = 1_700_000_000) {
  return Number(db.prepare(
    'INSERT INTO coach_threads(scope_key,title,updated_at) VALUES(?,?,?)',
  ).run(scope, title, at).lastInsertRowid)
}

function addMessage(db: DatabaseSync, input: {
  threadId: number
  scope: string
  content: string
  createdAt: number
  role?: 'user' | 'assistant'
  reuse?: number
  problemId?: string
  source?: string
  replyTo?: number
}) {
  return Number(db.prepare(`INSERT INTO coach_messages(
    thread_id,scope_key,role,content,created_at,problem_id,reuse,source,reply_to
  ) VALUES(?,?,?,?,?,?,?,?,?)`).run(
    input.threadId, input.scope, input.role ?? 'user', input.content, input.createdAt,
    input.problemId ?? null, input.reuse ?? 1, input.source ?? null, input.replyTo ?? null,
  ).lastInsertRowid)
}

function addExchange(db: DatabaseSync, scope: string, threadId: number, content: string, at: number, reply: string) {
  const userId = addMessage(db, { threadId, scope, content, createdAt: at })
  const assistantId = addMessage(db, {
    threadId, scope, role: 'assistant', content: reply, createdAt: at + 1, source: 'model', replyTo: userId,
  })
  return { userId, assistantId }
}

test('无精确分词器时保守估算 Token，截断不超出预算也不切断代理对', () => {
  assert.equal(defaultWindow, 32_768)
  assert.equal(tokenCost('中'), 2)
  assert.equal(tokenCost('中文'), 4)
  assert.equal(tokenCost('a'), 1)
  assert.equal(tokenCost('😀'), 3)
  assert.ok(tokenCost('中') > tokenCost('a'))
  assert.ok(tokenCost('二分查找') >= 7)
  assert.equal(replyReserve(100_000), 4096)
  assert.equal(toolReserve(100_000), 12_000)
  assert.equal(replyReserve(10_000), 1600)
  assert.equal(toolReserve(10_000), 2400)
  assert.ok(replyReserve(10_000) + toolReserve(10_000) < 10_000)
  assert.equal(fitExcerpt('短文本', 100), '短文本')
  assert.equal(fitExcerpt('abc', 3), '')
  const text = '中文😀abc'.repeat(120)
  for (const budget of [4, 7, 16, 40, 80, 160]) {
    const excerpt = fitExcerpt(text, budget)
    assert.ok(tokenCost(excerpt) <= budget, `budget ${budget}: ${tokenCost(excerpt)}`)
    assert.match(excerpt, /…$/)
    assert.ok(text.startsWith(excerpt.slice(0, -1)))
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(excerpt), false)
  }
})

test('相同 Token 预算充足时保留超过 12 条短消息，不按固定条数截断', async t => {
  const f = fixture(t)
  const { coach } = f
  const calls = simulate(f, async req =>
    req.system.includes('JSON 对象') ? '{"ops":[]}' : '收到')
  f.ctx.model.contextTokens = () => 32_768

  const first = await coach.chat({ text: 'FIRST_SHORT_MARKER' })
  const threadId = first.thread.id
  for (let i = 1; i <= 14; i++) {
    await coach.chat({ threadId, text: `短消息#${i}` })
  }
  const chatCalls = calls.filter(req => !req.system.includes('JSON 对象'))
  const last = chatCalls.at(-1)!
  const historyMessages = last.messages.slice(0, -1)
  assert.ok(historyMessages.length > 12, `expected >12 history messages, got ${historyMessages.length}`)
  assert.ok(historyMessages.some(message => message.content.includes('FIRST_SHORT_MARKER')))
  assert.equal(last.messages.at(-1)?.content, '短消息#14')
  assert.ok(last.tools?.some(tool => tool.name === 'search_history'))
  assert.match(last.system, /本地时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
})

test('相同 Token 预算不足时压缩旧历史，本轮原话、系统日期和工具空间仍在，旧细节可回查', async t => {
  const f = fixture(t)
  const { coach } = f
  let activeTokens = 100_000
  let finalReq: ModelRequest | undefined
  let contextSnapshot = ''
  let searchResult: unknown
  let readResult: unknown
  const calls = simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    if (req.messages.at(-1)?.content.startsWith('CURRENT_FULL_PROMPT')) {
      finalReq = req
      contextSnapshot = JSON.stringify({ system: req.system, messages: req.messages })
      searchResult = await invoke(req, 'search_history', { q: 'OLD_TAIL_DETAIL_5' })
      const hit = (searchResult as { items: { messageId: number }[] }).items[0]
      assert.ok(hit, 'truncated old detail should be searchable')
      readResult = await invoke(req, 'read_conversation', { messageId: hit.messageId, radius: 1 })
      return '已回查旧细节'
    }
    return '收到'
  })
  f.ctx.model.contextTokens = () => activeTokens

  const first = await coach.chat({ text: 'EARLY_START_MARKER 开始长对话' })
  for (let i = 0; i < 6; i++) {
    await coach.chat({
      threadId: first.thread.id,
      text: `OLD_${i} ` + '很长的旧历史消息内容。'.repeat(180) + ` OLD_TAIL_DETAIL_${i}`,
    })
  }
  coach.setHistoryAccess({ enabled: true, confirmed: true })
  activeTokens = 16_384
  const prompt = 'CURRENT_FULL_PROMPT ' + '本轮用户原话必须完整保留。'.repeat(40)
  const log = await coach.chat({ threadId: first.thread.id, text: prompt })
  assert.ok(finalReq)
  const req = finalReq!
  assert.ok(calls.some(call => call === req))
  assert.equal(req.messages.at(-1)?.content, prompt)
  assert.match(req.system, /你是用户的私人算法竞赛教练/)
  assert.match(req.system, /本地时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  const names = (req.tools ?? []).map(tool => tool.name)
  for (const name of ['search_history', 'read_conversation', 'search_memories']) {
    assert.ok(names.includes(name), `missing tool ${name}`)
  }
  const truncated = req.messages.find(message =>
    message.content.includes('消息#') && message.content.includes('已截断'))
  assert.ok(truncated, 'older history should be truncated under a small budget')
  assert.match(truncated!.content, /read_conversation/)
  assert.match(truncated!.content, /消息#\d+/)
  assert.doesNotMatch(contextSnapshot, /OLD_TAIL_DETAIL_5/)
  assert.match(JSON.stringify(searchResult), /OLD_TAIL_DETAIL_5/)
  assert.equal((searchResult as { items: { threadId: number; date: string }[] }).items[0].threadId, first.thread.id)
  assert.ok((searchResult as { items: { date: string }[] }).items[0].date)
  assert.ok((readResult as { items: { text: string }[] }).items.some(item => item.text.includes('OLD_TAIL_DETAIL_5')))
  assert.match(log.messages.at(-1)!.content, /已回查旧细节/)
})

test('search_history 按关键词、日期、题号、主题与分页查找，read_conversation 回读附近可用轮次', async t => {
  const f = fixture(t)
  const { coach, db, ctx } = f
  const scope = coachScope(ctx)
  const at = (month: string, day: string, time = '10:00:00') =>
    parseLocalDateTime(`2025-${month}-${day}T${time}`)!
  const ta = addThread(db, scope, '过去对话 A', at('01', '10'))
  const tb = addThread(db, scope, '过去对话 B', at('03', '20'))
  const tc = addThread(db, scope, '过去对话 C', at('02', '15'))
  const tp = addThread(db, scope, '分页对话', at('04', '01'))
  const a1 = addMessage(db, {
    threadId: ta, scope, content: 'ALPHA_二分边界 我总写错', createdAt: at('01', '10'),
    problemId: 'codeforces/4A',
  })
  const a1r = addMessage(db, {
    threadId: ta, scope, role: 'assistant', content: 'COACH_REPLY_ONE 可以这样想',
    createdAt: at('01', '10') + 1, source: 'model', replyTo: a1,
  })
  const a2 = addMessage(db, {
    threadId: ta, scope, content: 'ALPHA_目标 下个月学线段树', createdAt: at('01', '10') + 5,
  })
  const a2r = addMessage(db, {
    threadId: ta, scope, role: 'assistant', content: 'COACH_REPLY_TWO 记下了',
    createdAt: at('01', '10') + 6, source: 'model', replyTo: a2,
  })
  const b1 = addMessage(db, {
    threadId: tb, scope, content: 'BETA_二分查找 我练了 CF4A', createdAt: at('03', '20'),
  })
  const c1 = addMessage(db, {
    threadId: tc, scope, content: 'GAMMA_懒标记与区间更新 P1470', createdAt: at('02', '15'),
    problemId: 'luogu/P1470',
  })
  const pageIds = Array.from({ length: 5 }, (_, i) => addMessage(db, {
    threadId: tp, scope, content: `PAGINATE_KEY 第${i}条 二分边界`,
    createdAt: at('04', '01') + i,
  }))
  coach.setHistoryAccess({ enabled: true, confirmed: true })

  let checked = false
  simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    if (req.messages.at(-1)?.content !== '查一下旧记录') return '收到'
    const miss = await invoke(req, 'search_history', { q: '完全不命中的词' }) as { items: unknown[] }
    assert.equal(miss.items.length, 0)
    // 换词再查可命中同一句原话
    const reword = await invoke(req, 'search_history', { q: '总写错' }) as {
      items: { messageId: number; text: string; threadId: number; date: string }[]
    }
    const hit = reword.items.find(item => item.messageId === a1)
    assert.ok(hit, 'reworded query should find the old message')
    assert.match(hit.text, /ALPHA_二分边界/)
    assert.equal(hit.threadId, ta)
    assert.ok(hit.date.startsWith('2025-01-10'))
    assert.equal(hit.messageId, a1)
    const keywords = await invoke(req, 'search_history', { keywords: ['学线段树', '不存在'] }) as {
      items: { messageId: number }[]
    }
    assert.ok(keywords.items.some(item => item.messageId === a2))
    const byDate = await invoke(req, 'search_history', {
      q: '二分', start: '2025-01-01', end: '2025-01-31',
    }) as { items: { messageId: number }[] }
    assert.ok(byDate.items.some(item => item.messageId === a1))
    assert.equal(byDate.items.some(item => item.messageId === b1), false)
    const byProblem = await invoke(req, 'search_history', { problemId: 'P1470' }) as {
      items: { messageId: number }[]
    }
    assert.deepEqual(byProblem.items.map(item => item.messageId), [c1])
    const byTopic = await invoke(req, 'search_history', { topic: '线段树' }) as {
      items: { messageId: number }[]
    }
    assert.ok(byTopic.items.some(item => item.messageId === a2))
    assert.equal(byTopic.items.some(item => item.messageId === b1), false)

    const p1 = await invoke(req, 'search_history', { q: 'PAGINATE_KEY', limit: 2 }) as {
      items: { messageId: number }[]; nextOffset?: number
    }
    const p2 = await invoke(req, 'search_history', { q: 'PAGINATE_KEY', limit: 2, offset: 2 }) as {
      items: { messageId: number }[]; nextOffset?: number
    }
    const p3 = await invoke(req, 'search_history', { q: 'PAGINATE_KEY', limit: 2, offset: 4 }) as {
      items: { messageId: number }[]; nextOffset?: number
    }
    assert.equal(p1.items.length, 2)
    assert.equal(p1.nextOffset, 2)
    assert.equal(p2.items.length, 2)
    assert.equal(p2.nextOffset, 4)
    assert.equal(p3.items.length, 1)
    assert.equal(p3.nextOffset, undefined)
    const pageResult = [...p1.items, ...p2.items, ...p3.items].map(item => item.messageId).sort((x, y) => x - y)
    assert.deepEqual(pageResult, [...pageIds].sort((x, y) => x - y))

    const read = await invoke(req, 'read_conversation', { messageId: a2, radius: 1 }) as {
      items: { messageId: number; text: string; role: string }[]
    }
    const readIds = read.items.map(item => item.messageId)
    for (const id of [a1, a1r, a2, a2r]) assert.ok(readIds.includes(id), `read should include nearby ${id}`)
    assert.match(read.items.find(item => item.messageId === a1r)!.text, /COACH_REPLY_ONE/)
    assert.match(read.items.find(item => item.messageId === a2)!.text, /ALPHA_目标/)
    checked = true
    return '已查完旧记录'
  })
  await coach.chat({ text: '查一下旧记录' })
  assert.equal(checked, true)
})

test('search_history 过滤已撤销、拒绝记录及其他账号内容，read_conversation 不读取未暴露消息', async t => {
  const f = fixture(t)
  const { coach, db, ctx } = f
  const scope = coachScope(ctx)
  const at = parseLocalDateTime('2025-05-05T08:00:00')!
  const thread = addThread(db, scope, '隐私对话', at)
  const allowed = addMessage(db, { threadId: thread, scope, content: 'ALLOWED_SAFE 可以引用', createdAt: at })
  const reply = addMessage(db, {
    threadId: thread, scope, role: 'assistant', content: 'SAFE_COACH_REPLY', createdAt: at + 1,
    source: 'model', replyTo: allowed,
  })
  const revoked = addMessage(db, {
    threadId: thread, scope, content: 'SECRET_REVOKED 已撤销', createdAt: at + 2, reuse: -1,
  })
  const denied = addMessage(db, {
    threadId: thread, scope, content: '这次不要记，SECRET_DENIED', createdAt: at + 3, reuse: 1,
  })
  const otherScope = 'another-account-scope'
  const otherThread = addThread(db, otherScope, '其他账号对话', at)
  addMessage(db, { threadId: otherThread, scope: otherScope, content: 'SECRET_OTHER_ACCOUNT', createdAt: at })
  coach.setHistoryAccess({ enabled: true, confirmed: true })

  let checked = false
  let chatReq: ModelRequest | undefined
  simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    if (req.messages.at(-1)?.content !== '检索隐私边界') return '收到'
    chatReq = req
    for (const secret of ['SECRET_REVOKED', 'SECRET_DENIED', 'SECRET_OTHER_ACCOUNT']) {
      const result = await invoke(req, 'search_history', { q: secret }) as { items: unknown[] }
      assert.equal(result.items.length, 0, `${secret} must not be searchable`)
    }
    const found = await invoke(req, 'search_history', { q: 'ALLOWED_SAFE' }) as {
      items: { messageId: number }[]
    }
    assert.equal(found.items.some(item => item.messageId === allowed), true)
    for (const messageId of [revoked, denied]) {
      const result = await invoke(req, 'read_conversation', { messageId, radius: 1 }) as { error?: string }
      assert.ok(result.error, 'unexposed message must not be readable')
      assert.doesNotMatch(JSON.stringify(result), /SECRET_/)
    }
    const nearby = await invoke(req, 'read_conversation', { messageId: allowed, radius: 2 }) as {
      items: { messageId: number; text: string }[]
    }
    const ids = nearby.items.map(item => item.messageId)
    assert.ok(ids.includes(allowed))
    assert.ok(ids.includes(reply))
    assert.equal(ids.includes(revoked), false)
    assert.equal(ids.includes(denied), false)
    assert.doesNotMatch(JSON.stringify(nearby), /SECRET_/)
    checked = true
    return '已确认边界'
  })
  const log = await coach.chat({ text: '检索隐私边界' })
  assert.equal(checked, true)
  assert.ok(chatReq)
  assert.doesNotMatch(JSON.stringify(chatReq), /SECRET_REVOKED|SECRET_DENIED|SECRET_OTHER_ACCOUNT/)
  assert.match(log.messages.at(-1)!.content, /已确认边界/)
})

test('未开启跨窗口引用时 search_history 只查当前对话，开启后可查其他对话', async t => {
  const f = fixture(t)
  const { coach, db, ctx } = f
  const scope = coachScope(ctx)
  const at = parseLocalDateTime('2025-06-01T09:00:00')!
  const oldThread = addThread(db, scope, '旧对话', at)
  const oldId = addMessage(db, {
    threadId: oldThread, scope, content: 'CROSS_THREAD_SECRET 去年定下的目标', createdAt: at,
  })

  let disabledResult: unknown
  let enabledResult: unknown
  simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    const last = req.messages.at(-1)?.content
    if (last === '未开启跨窗口时查找') disabledResult = await invoke(req, 'search_history', { q: 'CROSS_THREAD_SECRET' })
    if (last === '开启跨窗口后再查找') enabledResult = await invoke(req, 'search_history', { q: 'CROSS_THREAD_SECRET' })
    return '收到'
  })
  await coach.chat({ text: '未开启跨窗口时查找' })
  assert.deepEqual((disabledResult as { items: unknown[] }).items, [])
  coach.setHistoryAccess({ enabled: true, confirmed: true })
  await coach.chat({ text: '开启跨窗口后再查找' })
  const items = (enabledResult as { items: { messageId: number }[] }).items
  assert.ok(items.some(item => item.messageId === oldId))
})

test('search_memories 按 limit/offset 分页并支持关键词过滤', async t => {
  const f = fixture(t)
  const { coach } = f
  for (let i = 0; i < 5; i++) coach.saveMemory({ content: `MEM_PAGE_${i} 长期记忆内容` })
  const pages: { items: { id: number; content: string }[]; total: number; nextOffset?: number }[] = []
  let filtered: { items: { id: number; content: string }[]; total: number } | undefined
  simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    pages.push(await invoke(req, 'search_memories', { limit: 2, offset: 0 }) as typeof pages[number])
    pages.push(await invoke(req, 'search_memories', { limit: 2, offset: 2 }) as typeof pages[number])
    pages.push(await invoke(req, 'search_memories', { limit: 2, offset: 4 }) as typeof pages[number])
    filtered = await invoke(req, 'search_memories', { q: 'MEM_PAGE_3' }) as typeof filtered
    return '读完了'
  })
  await coach.chat({ text: '翻一下记忆' })
  assert.equal(pages.length, 3)
  assert.equal(pages[0]!.total, 5)
  assert.equal(pages[0]!.items.length, 2)
  assert.equal(pages[0]!.nextOffset, 2)
  assert.equal(pages[1]!.items.length, 2)
  assert.equal(pages[1]!.nextOffset, 4)
  assert.equal(pages[2]!.items.length, 1)
  assert.equal(pages[2]!.nextOffset, undefined)
  const ids = pages.flatMap(page => page.items.map(item => item.id))
  assert.equal(new Set(ids).size, 5)
  assert.equal(filtered!.total, 1)
  assert.match(filtered!.items[0]!.content, /MEM_PAGE_3/)
})
