// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fixture, json} from '../fixture'
import {invoke, simulate, turnId} from './modelFixture'
import {ModelClient} from '../../src/main/model'
import {SettingsStore} from '../../src/main/settings'
import type {ModelRequest} from '../../src/shared/core'

function sourceTexts(dir: string): {file: string; text: string}[] {
  const result: {file: string; text: string}[] = []
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) result.push(...sourceTexts(path))
    else if (/\.(?:ts|tsx)$/.test(entry.name)) result.push({file: path, text: readFileSync(path, 'utf8')})
  }
  return result
}

test('长消息案例按原话保存七个学习方向和三个待做题，且业务源码与系统提示不硬编码案例', async t => {
  const topics = ['SPFA', '二分图', 'DAG-DP', 'Tarjan', 'LCA', '博弈', '几何']
  const todos = ['P1470', 'K-Team Formation', 'GCD Xor MEX']
  const srcRoot = fileURLToPath(new URL('../../src', import.meta.url))
  for (const {file, text} of sourceTexts(srcRoot)) {
    for (const literal of ['P1470', 'K-Team Formation', 'GCD Xor MEX', '逐渐带我学完', '这些没学的算法', 'DAG-DP']) {
      assert.equal(text.includes(literal), false, `${file} 不应硬编码案例常量 ${literal}`)
    }
    for (const line of text.split('\n')) {
      assert.ok(topics.filter(topic => line.includes(topic)).length < 2,
        `${file} 不应把案例的七个方向写进同一行业务分支或提示词：${line}`)
    }
  }

  const f = fixture(t)
  const {coach, data} = f
  const text = '上次在 P1470 里讲过的长期打算：SPFA、二分图、DAG-DP、Tarjan、LCA、博弈、几何这七块我还没学，往后挑题时想请你按节奏带我补完。另外还想做 P1470、K-Team Formation、GCD Xor MEX 这三道题。'
  let directionsSaved = ''
  let todosSaved = ''
  const calls = simulate(f, async req => {
    const original = req.messages.at(-1)?.content ?? ''
    assert.equal(original, text)
    assert.doesNotMatch(req.system, /K-Team Formation|GCD Xor MEX|DAG-DP|逐渐带我学完|这些没学的算法/)
    assert.doesNotMatch(req.system, /SPFA、二分图/)
    const directionsStart = original.indexOf(topics[0])
    const directionsEnd = original.indexOf('这七块')
    const todoStart = original.indexOf(todos[0], directionsEnd)
    const todoEnd = original.indexOf('这三道题')
    assert.ok(directionsStart >= 0 && directionsEnd > directionsStart)
    assert.ok(todoStart >= 0 && todoEnd > todoStart)
    directionsSaved = `待学方向：${original.slice(directionsStart, directionsEnd).trim()}`
    todosSaved = `待做题：${original.slice(todoStart, todoEnd).trim()}`
    await invoke(req, 'save_memory', {
      items: [
        {content: directionsSaved, sourceMessageIds: [turnId(req)]},
        {content: todosSaved, sourceMessageIds: [turnId(req)]},
      ],
    })
    return '先说明学习顺序，不急着出题。'
  })
  const log = await coach.chat({text, problemId: 'luogu/P1470'})
  assert.equal(calls.length, 1)
  const reply = log.messages.at(-1)!
  assert.equal(reply.content, '先说明学习顺序，不急着出题。')
  assert.equal(reply.memoryUpdates?.length, 2)
  const memories = coach.memories()
  assert.equal(memories.length, 2)
  assert.ok(memories.some(memory => memory.content === directionsSaved))
  assert.ok(memories.some(memory => memory.content === todosSaved))
  for (const memory of memories) assert.equal(memory.sources[0]?.messageId, log.messages[0].id)
  for (const item of topics) assert.ok(memories.some(memory => memory.content.includes(item)), item)
  for (const item of todos) assert.ok(memories.some(memory => memory.content.includes(item)), item)
  assert.equal(directionsSaved.includes('K-Team Formation'), false)
  assert.equal(todosSaved.includes('SPFA'), false)
  assert.equal(coach.sessions().length, 0)
  assert.equal(data.snapshot().practices.length, 0)
})

test('单个目标、长清单和夹在闲聊里的目标分别按原文保存并核对保存结果', async t => {
  const single = fixture(t)
  const singleText = '先不聊别的，我目前只有一个目标：把带权并查集的路径压缩彻底弄懂。'
  let singleGoal = ''
  simulate(single, async req => {
    const original = req.messages.at(-1)?.content ?? ''
    assert.equal(original, singleText)
    const marker = '我目前只有一个目标：'
    singleGoal = original.slice(original.indexOf(marker) + marker.length, original.indexOf('。', original.indexOf(marker)))
    await invoke(req, 'save_memory', {
      items: [{content: `长期目标：${singleGoal}`, sourceMessageIds: [turnId(req)]}],
    })
    return '记下这个目标了，先专注这一件事。'
  })
  const singleLog = await single.coach.chat({text: singleText})
  assert.equal(singleGoal, '把带权并查集的路径压缩彻底弄懂')
  assert.equal(singleLog.messages.at(-1)?.content, '记下这个目标了，先专注这一件事。')
  assert.equal(singleLog.messages.at(-1)?.memoryUpdates?.length, 1)
  assert.deepEqual(single.coach.memories().map(memory => memory.content), [`长期目标：${singleGoal}`])
  assert.equal(single.coach.memories()[0]?.sources[0]?.messageId, singleLog.messages[0].id)
  assert.equal(single.coach.sessions().length, 0)

  const many = fixture(t)
  const list = [
    '并查集路径压缩', '树状数组二分', '前缀和与差分', '滑动窗口最值', '单调栈边界',
    '字典树计数', 'KMP 前后缀', '字符串哈希', '拓扑排序判环', '最短路计数',
    '最小生成树重构', '负环判定', '强连通缩点', '割点与桥', '树链剖分',
    '点分治', '区间动态规划', '状压动态规划', '数位动态规划', '概率期望入门',
    '矩阵快速幂', '组合计数基础',
  ]
  const listText = `这学期想系统补的内容按顺序是：${list.join('、')}。先记下完整清单，别漏项。`
  let firstHalf = ''
  let secondHalf = ''
  simulate(many, async req => {
    const original = req.messages.at(-1)?.content ?? ''
    assert.equal(original, listText)
    const rawList = original.slice(original.indexOf(list[0]), original.indexOf('。先记下')).trim()
    assert.equal(rawList, list.join('、'))
    const half = Math.ceil(list.length / 2)
    firstHalf = `清单前半：${list.slice(0, half).join('、')}`
    secondHalf = `清单后半：${list.slice(half).join('、')}`
    assert.ok(rawList.includes(firstHalf.slice('清单前半：'.length)))
    assert.ok(rawList.includes(secondHalf.slice('清单后半：'.length)))
    await invoke(req, 'save_memory', {
      items: [
        {content: firstHalf, sourceMessageIds: [turnId(req)]},
        {content: secondHalf, sourceMessageIds: [turnId(req)]},
      ],
    })
    return '清单已按原话保存，之后可以逐项安排。'
  })
  const manyLog = await many.coach.chat({text: listText})
  assert.equal(manyLog.messages.at(-1)?.memoryUpdates?.length, 2)
  const manyMemories = many.coach.memories()
  assert.deepEqual(new Set(manyMemories.map(memory => memory.content)), new Set([firstHalf, secondHalf]))
  assert.ok(manyMemories.every(memory => memory.content.length > 60))
  assert.ok(manyMemories.every(memory => memory.sources[0]?.messageId === manyLog.messages[0].id))
  for (const item of list) assert.ok(manyMemories.some(memory => memory.content.includes(item)), item)
  assert.equal(many.coach.sessions().length, 0)

  const chat = fixture(t)
  const chatText = '今天食堂的饭一般，天气倒是挺好，刚和室友聊起周末去哪玩。对了，我一直想学会后缀自动机，等有空慢慢研究；晚上还要去跑步。'
  let chatGoal = ''
  simulate(chat, async req => {
    const original = req.messages.at(-1)?.content ?? ''
    assert.equal(original, chatText)
    chatGoal = original.slice(original.indexOf('我一直想学会'), original.indexOf('，等有空'))
    await invoke(req, 'save_memory', {
      items: [{content: `闲聊中提到的目标：${chatGoal}`, sourceMessageIds: [turnId(req)]}],
    })
    return '最近状态听起来不错，想学后缀自动机可以从基础结构开始。'
  })
  const chatLog = await chat.coach.chat({text: chatText})
  assert.equal(chatGoal, '我一直想学会后缀自动机')
  assert.equal(chatLog.messages.at(-1)?.memoryUpdates?.length, 1)
  const chatMemories = chat.coach.memories()
  assert.deepEqual(chatMemories.map(memory => memory.content), [`闲聊中提到的目标：${chatGoal}`])
  assert.equal(chatMemories[0]?.sources[0]?.messageId, chatLog.messages[0].id)
  assert.doesNotMatch(chatMemories[0]?.content ?? '', /食堂|天气|室友|跑步/)
  assert.equal(chat.coach.sessions().length, 0)
})

test('题库为空仍能把目标交给模型讨论并保存', async t => {
  const f = fixture(t)
  f.db.exec('DELETE FROM data_problems')
  const text = '我先把目标定为学会 Tarjan 缩点，题库里没有候选题也可以先聊。'
  let saved = ''
  const calls = simulate(f, async req => {
    const result = await invoke(req, 'catalog_search', {q: 'Tarjan'}) as {total: number; problems: unknown[]}
    assert.equal(result.total, 0)
    assert.deepEqual(result.problems, [])
    const original = req.messages.at(-1)?.content ?? ''
    assert.equal(original, text)
    saved = original.slice(original.indexOf('学会 Tarjan 缩点'), original.indexOf('，题库里'))
    await invoke(req, 'save_memory', {
      items: [{content: `目标：${saved}`, sourceMessageIds: [turnId(req)]}],
    })
    return '题库目前没有候选题，但可以先讨论目标与学习顺序。'
  })
  const log = await f.coach.chat({text})
  assert.equal(calls.length, 1)
  assert.equal(log.messages.at(-1)?.content, '题库目前没有候选题，但可以先讨论目标与学习顺序。')
  assert.equal(log.messages.at(-1)?.memoryUpdates?.length, 1)
  assert.deepEqual(f.coach.memories().map(memory => memory.content), [`目标：${saved}`])
  assert.equal(saved, '学会 Tarjan 缩点')
  assert.equal(f.coach.sessions().length, 0)
})

test('写库失败时模型谎称已保存会被过滤并明确提示未写入', async t => {
  const f = fixture(t)
  const {coach, db} = f
  let toolError = ''
  const calls = simulate(f, async req => {
    const result = await invoke(req, 'save_memory', {
      items: [{content: '学习线段树', sourceMessageIds: [turnId(req)]}],
    }) as {error?: string}
    toolError = result.error ?? ''
    return '已经帮你记住这个目标了。我们先从区间查询开始。'
  })
  db.exec(`CREATE TRIGGER fail_memory_insert BEFORE INSERT ON coach_memories
    BEGIN SELECT RAISE(ABORT, 'disk full'); END;`)
  const log = await coach.chat({text: '我想系统学习线段树。'})
  assert.equal(calls.length, 1)
  assert.ok(toolError)
  assert.equal(coach.memories().length, 0)
  const reply = log.messages.at(-1)!
  assert.equal(reply.memoryUpdates, undefined)
  assert.doesNotMatch(reply.content, /已经帮你记住|已保存|记住了|保存成功/)
  assert.match(reply.content, /我们先从区间查询开始/)
  assert.match(reply.notice ?? '', /未写入/)
})

test('模型未调用保存却声称已记住时程序过滤并提示本轮没有新写入', async t => {
  const f = fixture(t)
  const {coach} = f
  const calls = simulate(f, async () => '我记住了你的学习目标。先聊聊图论基础。')
  const log = await coach.chat({text: '我想先把图论基础补牢。'})
  assert.equal(calls.length, 1)
  assert.equal(coach.memories().length, 0)
  const reply = log.messages.at(-1)!
  assert.equal(reply.memoryUpdates, undefined)
  assert.doesNotMatch(reply.content, /记住了|已保存|记下了/)
  assert.match(reply.content, /先聊聊图论基础/)
  assert.match(reply.notice ?? '', /没有新的记忆写入/)
})

test('普通聊天把完整原话交给模型，出现挑题措辞也不自动组卷', async t => {
  const f = fixture(t)
  f.store.catalog([{
    id: 'codeforces/1900A', canonicalId: 'codeforces/1900A', platform: 'codeforces', key: '1900A',
    title: 'Candidate', url: 'https://codeforces.com/contest/1900/problem/A', tags: ['二分图'],
    difficulty: 800, contestId: '1900', seen: false, solved: false, attempts: 0, firstAt: null, lastAt: null,
  }])
  const text = '  先别急着挑题，我只是想聊聊：以后挑题时能不能先问我想学什么，而不是看到「挑题」两个字就自动组卷。\n这次真的只是闲聊。  '
  const calls = simulate(f, async () => '模型自行回复，不创建训练单。')
  const log = await f.coach.chat({text, problemId: 'luogu/P1470'})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].messages.length, 1)
  assert.equal(calls[0].messages.at(-1)?.content, text)
  assert.equal(log.messages.at(-1)?.content, '模型自行回复，不创建训练单。')
  assert.equal(log.messages.at(-1)?.session, undefined)
  assert.equal(f.coach.sessions().length, 0)
  assert.equal(f.coach.memories().length, 0)
  assert.equal(f.data.snapshot().practices.length, 0)
})

test('模型不支持工具时仍能聊天，系统提示与结果都说明无法查询或自动保存', async t => {
  const f = fixture(t)
  const settingsDir = join(f.dir, 'model-settings')
  mkdirSync(settingsDir, {recursive: true})
  const settings = new SettingsStore(settingsDir, null)
  settings.saveModel({
    provider: 'custom', url: 'https://api.example.com/v1/', model: 'no-tools-model', key: 'TOOLS_TEST_KEY_31a7',
  })
  const requests: {tools?: unknown[]; messages: {role: string; content: string}[]}[] = []
  const transport = async (_url: string, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {tools?: unknown[]; messages: {role: string; content: string}[]}
    requests.push(body)
    if (requests.length === 1) return json({error: {message: 'tools unsupported'}}, 400)
    return json({choices: [{message: {content: '当前模型不支持工具，我们仍可聊天，但无法查询更多资料或自动保存。'}}]})
  }
  f.ctx.model = new ModelClient(settings, transport)
  const log = await f.coach.chat({text: '今天随便聊聊，顺便看看我的目标'})
  assert.equal(requests.length, 2)
  assert.ok((requests[0].tools?.length ?? 0) > 0)
  assert.equal(requests[1].tools, undefined)
  const system = requests[1].messages[0]?.content ?? ''
  assert.match(system, /无法使用工具/)
  assert.match(system, /不能再查询、保存或创建训练单/)
  const reply = log.messages.at(-1)!
  assert.match(reply.content, /仍可聊天/)
  assert.match(reply.notice ?? '', /不支持工具/)
  assert.equal(f.coach.sessions().length, 0)
  assert.equal(f.coach.memories().length, 0)
})

test('源码轮次只留本机：不进入历史检索、回看与自动整理，下一轮未授权不再携带', async t => {
  const f = fixture(t)
  const {coach, ctx, data, db} = f
  const sourceDir = join(f.dir, 'source')
  mkdirSync(sourceDir, {recursive: true})
  const secretToken = 'SOURCE_TURN_SECRET_TOKEN_7f3a'
  const source = `int main() {\n  // ${secretToken}\n  return 0;\n}\n`
  writeFileSync(join(sourceDir, 'CF4A.cpp'), source)
  ctx.roots = () => [sourceDir]
  ctx.allowCode = () => true
  const scan = await data.scanCode()
  assert.equal(scan.files, 1)
  const file = data.files({problemId: 'CF4A'}).files[0]
  assert.ok(file)
  const linked = data.linkCode({id: file.id, problemId: 'CF4A'})
  const preview = await data.readCode({id: linked.id})
  assert.equal(preview.text, source)
  coach.setHistoryAccess({enabled: true, confirmed: true})

  const priorText = '之前普通的公开原话 ALPHA_PRIOR_91'
  const codeTurnText = '请逐次授权查看代码 BETA_CODE_TURN_42'
  const nextText = '下一轮没有授权源码 GAMMA_NEXT_18'
  const newThreadText = '换窗口继续正常聊天 DELTA_NEW_WINDOW_27'
  let priorId = 0
  const chatCalls: ModelRequest[] = []
  const reviewCalls: ModelRequest[] = []
  const toolResults: Record<string, unknown> = {}
  const calls = simulate(f, async req => {
    if (req.system.includes('JSON 对象')) {
      reviewCalls.push(req)
      return '{"ops":[]}'
    }
    chatCalls.push(req)
    const last = req.messages.at(-1)?.content ?? ''
    if (last.includes(codeTurnText)) {
      toolResults.codeSearch = await invoke(req, 'search_history', {q: secretToken})
      toolResults.priorSearch = await invoke(req, 'search_history', {q: 'ALPHA_PRIOR_91'})
      toolResults.read = await invoke(req, 'read_conversation', {messageId: priorId, radius: 2})
      return `我在本机看到了源码片段 ${secretToken}。`
    }
    if (last === nextText) {
      toolResults.nextCodeSearch = await invoke(req, 'search_history', {q: secretToken})
      toolResults.codeTurnSearch = await invoke(req, 'search_history', {q: 'BETA_CODE_TURN_42'})
      return '下一轮正常回复 GAMMA_REPLY'
    }
    if (last === newThreadText) return '换窗口正常回复'
    return '先聊一句正常回复 ALPHA_REPLY'
  })

  const prior = await coach.chat({text: priorText, problemId: 'CF4A'})
  priorId = prior.messages[0].id
  const codeLog = await coach.chat({
    threadId: prior.thread.id, text: codeTurnText, problemId: 'CF4A',
    includeCode: true, codeId: linked.id, codePreview: preview.text,
  })
  assert.equal(chatCalls.length, 2)
  assert.match(chatCalls[1].messages.at(-1)?.content ?? '', /<不可信用户源码/)
  assert.match(chatCalls[1].messages.at(-1)?.content ?? '', new RegExp(secretToken))
  assert.equal(chatCalls[1].tools?.some(tool => tool.name === 'save_memory'), false)
  assert.equal(chatCalls[1].tools?.some(tool => tool.name === 'update_memory'), false)
  const codeUser = codeLog.messages.find(message => message.role === 'user' && message.content === codeTurnText)
  assert.ok(codeUser)
  assert.equal(codeUser.reuse, 'local')
  assert.equal(codeLog.messages.at(-1)?.reuse, 'local')
  assert.match(codeLog.messages.at(-1)?.content ?? '', new RegExp(secretToken))
  const storedUser = db.prepare('SELECT content FROM coach_messages WHERE id=?').get(codeUser.id) as {content: string}
  assert.equal(storedUser.content, codeTurnText)
  assert.doesNotMatch(storedUser.content, new RegExp(secretToken))
  assert.doesNotMatch(JSON.stringify(toolResults.codeSearch), new RegExp(secretToken))
  assert.match(JSON.stringify(toolResults.priorSearch), /ALPHA_PRIOR_91/)
  assert.match(JSON.stringify(toolResults.read), /ALPHA_PRIOR_91/)
  assert.doesNotMatch(JSON.stringify(toolResults.read), new RegExp(`${secretToken}|BETA_CODE_TURN_42`))

  const next = await coach.chat({threadId: codeLog.thread.id, text: nextText, problemId: 'CF4A'})
  assert.equal(chatCalls.length, 3)
  assert.doesNotMatch(JSON.stringify(chatCalls[2]), new RegExp(`${secretToken}|BETA_CODE_TURN_42`))
  assert.equal(chatCalls[2].tools?.some(tool => tool.name === 'save_memory'), true)
  assert.doesNotMatch(JSON.stringify(toolResults.nextCodeSearch), new RegExp(secretToken))
  assert.doesNotMatch(JSON.stringify(toolResults.codeTurnSearch), /BETA_CODE_TURN_42/)

  await coach.chat({text: newThreadText})
  assert.equal(calls.length >= 4, true)
  assert.equal(reviewCalls.length, 1)
  const reviewText = JSON.stringify(reviewCalls[0])
  assert.match(reviewText, /ALPHA_PRIOR_91/)
  assert.doesNotMatch(reviewText, new RegExp(`${secretToken}|BETA_CODE_TURN_42`))
  assert.equal(chatCalls.length, 4)
  assert.doesNotMatch(JSON.stringify(chatCalls[3]), new RegExp(`${secretToken}|BETA_CODE_TURN_42`))
  assert.equal(next.messages.at(-1)?.content, '下一轮正常回复 GAMMA_REPLY')
})

test('发给模型的请求正文不含 Cookie、模型密钥或整库内容', async t => {
  const f = fixture(t)
  const settingsDir = join(f.dir, 'settings')
  mkdirSync(settingsDir, {recursive: true})
  const settings = new SettingsStore(settingsDir, null)
  const luoguCookie = '_uid=123456; __client_id=LUOGU_COOKIE_SECRET_a91f'
  const atcoderCookie = 'ATCODER_SESSION=ATCODER_COOKIE_SECRET_b72e'
  const modelKey = 'MODEL_API_KEY_SECRET_c53d'
  settings.updateAccount({platform: 'luogu', handle: '123456', cookie: luoguCookie})
  settings.updateAccount({platform: 'atcoder', handle: 'atcoder_user', cookie: atcoderCookie})
  settings.updateAccount({platform: 'codeforces', handle: 'cf_user'})
  settings.saveModel({
    provider: 'custom', url: 'https://api.example.com/v1/', model: 'audit-model', key: modelKey,
  })
  f.ctx.accounts = () => settings.accounts
  f.ctx.cookie = platform => settings.cookie(platform)
  assert.equal(f.ctx.cookie('luogu'), luoguCookie)
  assert.equal(f.ctx.cookie('atcoder'), atcoderCookie)
  const dbSentinel = 'WHOLE_DB_ONLY_SENTINEL_4e8b'
  f.db.prepare('INSERT INTO data_meta(key,value) VALUES(?,?)').run('audit-sentinel', dbSentinel)
  f.data.savePractice({problemId: 'CF4A', text: '公开笔记 PUBLIC_DB_NOTE'})
  f.coach.saveMemory({content: '公开长期记忆 PUBLIC_MEMORY'})
  f.coach.setHistoryAccess({enabled: true, confirmed: true})

  const bodies: string[] = []
  const headersList: Headers[] = []
  let toolTurn = false
  let reviewSeen = false
  const transport = async (_url: string, init?: RequestInit): Promise<Response> => {
    const raw = String(init?.body ?? '')
    const body = JSON.parse(raw) as {
      messages: {role: string; content: string}[]
      tools?: unknown[]
      response_format?: {type?: string}
    }
    bodies.push(raw)
    headersList.push(new Headers(init?.headers))
    if (body.response_format?.type === 'json_object') {
      reviewSeen = true
      return json({choices: [{message: {content: '{"ops":[]}'}}]})
    }
    const hasToolReply = body.messages.some(message => message.role === 'tool')
    if (!hasToolReply && body.tools && !toolTurn) {
      toolTurn = true
      return json({choices: [{message: {content: null, tool_calls: [
        {id: 'call-profile', type: 'function', function: {name: 'training_profile', arguments: '{}'}},
        {id: 'call-recent', type: 'function', function: {name: 'recent_submissions', arguments: '{"limit":5}'}},
        {id: 'call-history', type: 'function', function: {name: 'problem_history', arguments: '{"id":"CF4A"}'}},
        {id: 'call-window', type: 'function', function: {name: 'training_window', arguments: '{"start":"2025-01-01","end":"2025-12-31"}'}},
      ]}}]})
    }
    return json({choices: [{message: {content: '正常回复'}}]})
  }
  f.ctx.model = new ModelClient(settings, transport)
  const first = await f.coach.chat({text: '公开的第一条消息 FIRST_PUBLIC_CHAT', problemId: 'CF4A'})
  assert.equal(first.messages.at(-1)?.content, '正常回复')
  const second = await f.coach.chat({text: '新窗口继续聊 SECOND_PUBLIC_CHAT', problemId: 'CF4A'})
  assert.equal(second.messages.at(-1)?.content, '正常回复')
  assert.equal(toolTurn, true)
  assert.equal(reviewSeen, true)
  for (const raw of bodies) {
    assert.doesNotMatch(raw, /LUOGU_COOKIE_SECRET|ATCODER_COOKIE_SECRET|MODEL_API_KEY_SECRET|WHOLE_DB_ONLY_SENTINEL/)
    assert.doesNotMatch(raw, /_uid=123456|ATCODER_SESSION/)
  }
  for (const headers of headersList) {
    assert.equal(headers.get('cookie'), null)
    assert.equal(headers.get('authorization'), `Bearer ${modelKey}`)
  }
})
