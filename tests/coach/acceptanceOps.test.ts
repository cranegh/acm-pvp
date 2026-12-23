// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../fixture'
import { invoke, simulate, turnId } from './modelFixture'
import { trainingWindow } from '../../src/coach/trainingWindow'
import { coachTools } from '../../src/coach/tools'
import { blindProblems } from '../../src/coach/blind'
import { asProblem, requireProblem } from '../../src/data/identity'
import { parseLocalDateTime } from '../../src/shared/time'
import type { ModelRequest } from '../../src/shared/core'
import type { RecordRow } from '../../src/data/ojparse'
import type { Platform } from '../../src/shared/types'

const at = (value: string) => parseLocalDateTime(value)!

function recordRow(
  platform: Platform,
  key: string,
  contestId: string | null,
  externalId: string,
  verdict: string,
  submittedAt: number,
): RecordRow {
  return {
    platform,
    externalId,
    key,
    contestId,
    title: `题目 ${key}`,
    url: `https://example.test/${platform}/${externalId}`,
    tags: ['模拟'],
    difficulty: 800,
    verdict,
    language: 'C++',
    submittedAt,
    participantType: 'PRACTICE',
    startTimeSeconds: null,
    relativeTimeSeconds: null,
  }
}

test('三站训练窗口按平台与日期汇总全部记录，标明同步缺口、缺失月份与补录状态', async t => {
  const f = fixture(t, [
    { platform: 'codeforces', handle: 'cf_alice', hasCookie: false },
    { platform: 'atcoder', handle: 'at_alice', hasCookie: false },
    { platform: 'luogu', handle: '123456', hasCookie: true },
  ])
  const { data, db, coach } = f

  const cfRows: RecordRow[] = Array.from({ length: 24 }, (_, rowIndex) => {
    const pid = rowIndex < 21 ? rowIndex : rowIndex - 21
    const month = rowIndex < 12 ? '2025-01' : '2025-02'
    const day = String((rowIndex % 6) + 1).padStart(2, '0')
    const verdict = pid % 2 === 0 && (pid !== 0 || rowIndex >= 21) ? 'OK' : 'WRONG_ANSWER'
    return recordRow('codeforces', `${1000 + pid}A`, String(1000 + pid), `cf-${rowIndex}`, verdict,
      at(`${month}-${day}T10:00:00`))
  })
  f.store.ingest('cf_alice', cfRows)

  const atRows: RecordRow[] = Array.from({ length: 22 }, (_, rowIndex) => {
    const pid = rowIndex < 20 ? rowIndex : rowIndex - 20
    const month = rowIndex < 11 ? '2025-01' : '2025-03'
    const day = String(((rowIndex < 11 ? rowIndex : rowIndex - 11) % (rowIndex < 11 ? 5 : 6)) + 1).padStart(2, '0')
    const verdict = pid % 2 === 0 && (pid !== 0 || rowIndex >= 20) ? 'AC' : 'WRONG_ANSWER'
    return recordRow('atcoder', `abc${300 + pid}_a`, `abc${300 + pid}`, `at-${rowIndex}`, verdict,
      at(`${month}-${day}T11:00:00`))
  })
  f.store.ingest('at_alice', atRows)

  const lgRows: RecordRow[] = Array.from({ length: 21 }, (_, rowIndex) => {
    const pid = rowIndex < 18 ? rowIndex : rowIndex - 18
    const month = rowIndex < 7 ? '2025-01' : '2025-02'
    const day = String((((rowIndex < 7 ? rowIndex : rowIndex - 7) % 7) + 1)).padStart(2, '0')
    const verdict = pid % 2 === 0 && (pid !== 0 || rowIndex >= 18) ? 'AC' : 'WA'
    return recordRow('luogu', `P${2000 + pid}`, null, `lg-${rowIndex}`, verdict,
      at(`${month}-${day}T12:00:00`))
  })
  f.store.ingest('123456', lgRows)

  data.savePractice({ problemId: 'CF1000A', text: 'CF 补录', outcome: 'solved',
    occurredAt: at('2025-03-15T10:00:00') })
  data.savePractice({ problemId: 'abc001_a', text: '范围外补录', outcome: 'stuck',
    occurredAt: at('2024-12-15T10:00:00') })
  data.savePractice({ problemId: 'P1001', text: '洛谷补录', outcome: 'solved',
    occurredAt: at('2025-02-20T10:00:00') })

  const setSync = (platform: Platform, account: string, lastSuccess: number, hasMore = 0) => {
    db.prepare(`INSERT INTO sync_account(platform,account,cursor,has_more,last_success,error,warning)
      VALUES(?,?,?,?,?,NULL,NULL)`).run(platform, account, 1, hasMore, lastSuccess)
  }
  setSync('codeforces', 'cf_alice', at('2025-04-20T12:00:00'))
  setSync('atcoder', 'at_alice', at('2025-06-30T23:59:59'), 1)
  setSync('luogu', '123456', at('2025-06-30T23:59:59'))

  const result = trainingWindow(data, new Set(), { start: '2025-01-01', end: '2025-06-30' } as never)
  assert.equal(result.start, '2025-01-01')
  assert.equal(result.end, '2025-06-30')
  const byPlatform = new Map(result.platforms.map(platform => [platform.platform, platform]))

  const cf = byPlatform.get('codeforces')!
  assert.equal(cf.submissions, 24)
  assert.deepEqual(cf.synced, {
    submissions: 24, distinctProblems: 21, acProblems: 11, activeDays: 12,
  })
  assert.equal(cf.manual.records, 1)
  assert.equal(cf.manual.distinctProblems, 1)
  assert.equal(cf.manual.solvedProblems, 1)
  assert.equal(cf.manual.acProblems, 1)
  assert.equal(cf.manual.standalone, 1)
  assert.equal(cf.manual.status, 'recorded')
  assert.deepEqual(cf.manual.months, ['2025-03'])
  assert.deepEqual(cf.combined, { records: 25, distinctProblems: 21, solvedProblems: 11, activeDays: 13 })
  assert.equal(cf.coverage.sync.status, 'stale')
  assert.equal(cf.coverage.sync.incomplete, true)
  assert.equal(cf.coverage.sync.lastSuccess, '2025-04-20 12:00:00')
  assert.equal(cf.coverage.manual.status, 'recorded')
  assert.ok(cf.coverage.manual.backfilledMonths.includes('2025-03'))
  assert.ok(cf.coverage.missingMonths.includes('2025-04'))
  assert.equal(cf.coverage.missingMonths.includes('2025-03'), false)
  assert.ok(cf.coverage.unsyncedMonths.includes('2025-05'))
  const cfMonths = new Map(cf.months.map(month => [month.month, month]))
  assert.equal(cfMonths.get('2025-01')!.submissions, 12)
  assert.equal(cfMonths.get('2025-01')!.status, 'synced')
  assert.equal(cfMonths.get('2025-03')!.manual.records, 1)
  assert.equal(cfMonths.get('2025-03')!.backfilled, true)
  assert.equal(cfMonths.get('2025-03')!.missing, false)
  assert.equal(cfMonths.get('2025-03')!.status, 'manual')
  assert.equal(cfMonths.get('2025-04')!.missing, true)
  assert.equal(cfMonths.get('2025-04')!.unsynced, true)

  const atcoder = byPlatform.get('atcoder')!
  assert.deepEqual(atcoder.synced, {
    submissions: 22, distinctProblems: 20, acProblems: 10, activeDays: 11,
  })
  assert.equal(atcoder.manual.records, 0)
  assert.equal(atcoder.manual.totalRecords, 1)
  assert.equal(atcoder.manual.status, 'outside-range')
  assert.deepEqual(atcoder.manual.months, [])
  assert.equal(atcoder.coverage.sync.status, 'partial')
  assert.equal(atcoder.coverage.sync.incomplete, true)
  assert.equal(atcoder.coverage.sync.hasMore, true)
  assert.equal(atcoder.coverage.sync.lastSuccess, '2025-06-30 23:59:59')
  assert.ok(atcoder.coverage.unsyncedMonths.includes('2025-01'))
  assert.ok(atcoder.coverage.missingMonths.includes('2025-02'))
  const atMonths = new Map(atcoder.months.map(month => [month.month, month]))
  assert.equal(atMonths.get('2025-01')!.submissions, 11)
  assert.equal(atMonths.get('2025-01')!.status, 'partial')
  assert.equal(atMonths.get('2025-02')!.missing, true)
  assert.equal(atMonths.get('2025-02')!.unsynced, false)
  assert.equal(atMonths.get('2025-03')!.status, 'synced')

  const luogu = byPlatform.get('luogu')!
  assert.deepEqual(luogu.synced, {
    submissions: 21, distinctProblems: 18, acProblems: 9, activeDays: 14,
  })
  assert.equal(luogu.manual.records, 1)
  assert.equal(luogu.manual.distinctProblems, 1)
  assert.equal(luogu.manual.status, 'recorded')
  assert.deepEqual(luogu.combined, { records: 22, distinctProblems: 19, solvedProblems: 10, activeDays: 15 })
  assert.equal(luogu.coverage.sync.status, 'complete')
  assert.equal(luogu.coverage.sync.incomplete, false)
  assert.equal(luogu.coverage.sync.lastSuccess, '2025-06-30 23:59:59')
  assert.deepEqual(luogu.coverage.unsyncedMonths, [])
  assert.equal(luogu.coverage.missingMonths.includes('2025-02'), false)
  assert.ok(luogu.coverage.missingMonths.includes('2025-03'))
  const lgMonths = new Map(luogu.months.map(month => [month.month, month]))
  assert.equal(lgMonths.get('2025-02')!.synced.submissions, 14)
  assert.equal(lgMonths.get('2025-02')!.manual.records, 1)
  assert.equal(lgMonths.get('2025-02')!.status, 'mixed')
  assert.equal(lgMonths.get('2025-02')!.backfilled, false)
  assert.equal(lgMonths.get('2025-03')!.missing, true)
  assert.equal(lgMonths.get('2025-03')!.unsynced, false)

  let recent: unknown[] = []
  let toolWindow: ReturnType<typeof trainingWindow> | undefined
  simulate(f, async req => {
    recent = await invoke(req, 'recent_submissions', { limit: 20 }) as unknown[]
    toolWindow = await invoke(req, 'training_window', {
      start: '2025-01-01', end: '2025-06-30',
    }) as ReturnType<typeof trainingWindow>
    return '分析完成'
  })
  const log = await coach.chat({ text: '分析一下这半年三站的训练' })
  assert.equal(log.messages.at(-1)?.content, '分析完成')
  assert.equal(recent.length, 20)
  const toolCf = toolWindow!.platforms.find(platform => platform.platform === 'codeforces')!
  assert.equal(toolCf.submissions, 24)
  assert.equal(toolCf.combined.records, 25)
  assert.match(toolWindow!.note, /最近 20 条只用于查看近况/)
})

test('不记跳过整理与写记忆工具，后续请求不回传被拒绝的内容', async t => {
  const f = fixture(t)
  const { coach, ctx } = f
  ctx.model.isConfigured = () => true
  const calls: ModelRequest[] = []
  ctx.model.run = async req => {
    calls.push(req)
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    return '收到'
  }
  coach.setHistoryAccess({ enabled: true, confirmed: true })
  await coach.chat({ text: 'ALLOWED_OLD 普通旧话' })

  const before = calls.length
  const privateLog = await coach.chat({ text: 'PRIVATE_TURN 这次不要记，我卡在边界' })
  const privateCalls = calls.slice(before)
  assert.equal(privateCalls.length, 1)
  assert.equal(privateCalls[0]!.system.includes('JSON 对象'), false)
  const toolNames = (privateCalls[0]!.tools ?? []).map(tool => tool.name)
  assert.equal(toolNames.includes('save_memory'), false)
  assert.equal(toolNames.includes('update_memory'), false)
  assert.equal(privateLog.messages.at(-1)?.content, '收到')
  assert.equal(coach.memories().length, 0)

  const afterPrivate = calls.length
  await coach.chat({ text: 'NORMAL_TURN 继续聊' })
  const later = calls.slice(afterPrivate)
  assert.ok(later.length >= 1)
  for (const req of later) assert.doesNotMatch(JSON.stringify(req), /PRIVATE_TURN/)
  assert.equal(coach.memories().length, 0)
})

test('更正只引用当前原话并停用旧来源，忘记后旧内容不再进入模型或工具', async t => {
  const f = fixture(t)
  const { coach, ctx, db } = f
  ctx.model.isConfigured = () => true
  let stage = 'first'
  let memoryId = 0
  let firstUserId = 0
  let newUserId = 0
  let wrongResult: unknown
  let verifyResult: unknown
  const requestTexts: string[] = []

  ctx.model.run = async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    requestTexts.push(JSON.stringify(req))
    if (stage === 'first') {
      await invoke(req, 'save_memory', {
        items: [{ content: 'OLD_CORRECTION 旧结论', sourceMessageIds: [turnId(req)] }],
      })
      return '记下了旧结论'
    }
    if (stage === 'wrong') {
      wrongResult = await invoke(req, 'update_memory', {
        items: [{
          id: memoryId, content: 'BAD_CORRECTION', sourceMessageIds: [firstUserId], correction: true,
        }],
      })
      return '已记住这个错误更正'
    }
    if (stage === 'correct') {
      await invoke(req, 'update_memory', {
        items: [{
          id: memoryId, content: 'NEW_CORRECTION 新结论',
          sourceMessageIds: [turnId(req)], correction: true,
        }],
      })
      return '已更新'
    }
    verifyResult = {
      history: await invoke(req, 'search_history', { q: 'CORRECTION' }),
      memories: await invoke(req, 'search_memories', {}),
    }
    return '回复'
  }

  const first = await coach.chat({ text: 'OLD_SOURCE_TEXT 我原本卡在边界' })
  firstUserId = first.messages[0]!.id
  memoryId = coach.memories().find(memory => memory.content.includes('OLD_CORRECTION'))!.id
  const temporary = coach.saveMemory({ content: 'TEMP_FORGET 忘记这条' })
  coach.deleteMemory({ id: temporary.id })
  assert.equal(coach.memories().some(memory => memory.content.includes('TEMP_FORGET')), false)

  stage = 'wrong'
  const wrong = await coach.chat({ text: 'WRONG_CORRECTION 更正但引用旧来源' })
  assert.match(JSON.stringify(wrongResult), /本次记忆写入失败/)
  assert.doesNotMatch(wrong.messages.at(-1)?.content ?? '', /已记住/)
  assert.match(wrong.messages.at(-1)?.notice ?? '', /未写入/)
  assert.equal(coach.memories().find(memory => memory.id === memoryId)?.content, 'OLD_CORRECTION 旧结论')

  stage = 'correct'
  const corrected = await coach.chat({ text: 'NEW_SOURCE_TEXT 我后来更正为左闭右开' })
  newUserId = corrected.messages.find(message => message.role === 'user')!.id
  const updated = coach.memories().find(memory => memory.id === memoryId)!
  assert.equal(updated.content, 'NEW_CORRECTION 新结论')
  assert.deepEqual(updated.sources.map(source => source.messageId), [newUserId])
  const oldMessage = db.prepare('SELECT reuse FROM coach_messages WHERE id=?').get(firstUserId) as { reuse: number }
  assert.equal(oldMessage.reuse, -1)

  coach.setMessageAccess({ messageId: newUserId, allowed: false })
  assert.equal(coach.memories().some(memory => memory.id === memoryId), false)
  stage = 'verify'
  const verifyStart = requestTexts.length
  await coach.chat({ text: 'VERIFY_TURN 再看一眼' })
  const verifyText = requestTexts.slice(verifyStart).join('\n')
  assert.doesNotMatch(verifyText, /OLD_CORRECTION|OLD_SOURCE_TEXT|BAD_CORRECTION|NEW_CORRECTION|NEW_SOURCE_TEXT/)
  assert.doesNotMatch(JSON.stringify(verifyResult), /OLD_CORRECTION|BAD_CORRECTION|NEW_CORRECTION/)
  assert.match(JSON.stringify(verifyResult), /"items":\[\]/)
})

test('取消进行中的工具调用后停止后续调用和写入，已成功操作保留可见结果', async t => {
  const f = fixture(t)
  const { coach, data } = f
  let startedResolve!: () => void
  const started = new Promise<void>(resolve => { startedResolve = resolve })
  let release!: () => void
  data.getStatement = async ({ id }) => {
    startedResolve()
    await new Promise<void>(resolve => { release = resolve })
    return { problemId: id, text: 'LATE_STATEMENT', url: '', fetchedAt: 1 }
  }
  let calls = 0
  let beforeStepError: unknown
  let secondWriteError: unknown
  let pendingOutcome: { ok: boolean; error?: unknown } | undefined
  let runDoneResolve!: () => void
  const runDone = new Promise<void>(resolve => { runDoneResolve = resolve })
  f.ctx.model = {
    isConfigured: () => true,
    run: async req => {
      calls++
      await invoke(req, 'save_memory', {
        items: [{ content: 'CANCEL_KEEP', sourceMessageIds: [turnId(req)] }],
      })
      const pending = invoke(req, 'problem_statement', { id: 'CF4A' })
        .then(value => ({ ok: true, value }), error => ({ ok: false, error }))
      await started
      coach.cancel()
      try { req.beforeStep?.() } catch (error) { beforeStepError = error }
      try {
        await invoke(req, 'save_memory', {
          items: [{ content: 'CANCEL_DROP', sourceMessageIds: [turnId(req)] }],
        })
      } catch (error) {
        secondWriteError = error
      }
      release()
      pendingOutcome = await pending
      runDoneResolve()
      return '不应完成'
    },
  }

  await assert.rejects(coach.chat({ text: 'CANCEL_TURN 测试取消' }), /取消/)
  await runDone
  assert.equal(calls, 1)
  assert.match(String(beforeStepError), /取消/)
  assert.match(String(secondWriteError), /取消/)
  assert.equal(pendingOutcome?.ok, false)
  assert.match(String(pendingOutcome?.error), /取消/)
  assert.deepEqual(coach.memories().map(memory => memory.content), ['CANCEL_KEEP'])
  const log = coach.messages({ id: coach.threads()[0]!.id })
  const user = log.messages.find(message => message.role === 'user')!
  assert.ok(user.memoryUpdates?.some(update => update.content === 'CANCEL_KEEP'))
  assert.equal(log.messages.some(message => message.role === 'assistant'), false)
})

test('取消进行中的模型回复不写入助手消息但保留用户原话', async t => {
  const f = fixture(t)
  const { coach, ctx } = f
  let startedResolve!: () => void
  const started = new Promise<void>(resolve => { startedResolve = resolve })
  let release!: () => void
  ctx.model = {
    isConfigured: () => true,
    run: async () => {
      startedResolve()
      await new Promise<void>(resolve => { release = resolve })
      return '不应保存的回复'
    },
  }
  const pending = coach.chat({ text: 'CANCEL_MODEL_TURN 取消模型回复' })
  await started
  coach.cancel()
  release()
  await assert.rejects(pending, /取消/)
  const log = coach.messages({ id: coach.threads()[0]!.id })
  assert.equal(log.messages.length, 1)
  assert.equal(log.messages[0]!.role, 'user')
  assert.match(log.messages[0]!.content, /CANCEL_MODEL_TURN/)
})

test('盲练预览隐藏题目细节，重复确认同一草案只创建一张训练单', async t => {
  const f = fixture(t)
  const { coach, db } = f
  f.store.catalog([asProblem(requireProblem('CF4A'), 'SECRET_TITLE', 800, ['SECRET_TAG'])])
  let toolPreview: unknown
  simulate(f, async req => {
    await invoke(req, 'catalog_search', { q: 'SECRET_TITLE' })
    toolPreview = await invoke(req, 'propose_training', {
      items: [{ id: 'codeforces/4A', minutes: 30 }],
    })
    return '题号 codeforces/4A，标题 SECRET_TITLE，标签 SECRET_TAG'
  })
  const log = await coach.chat({ text: '给我一道盲练题', blind: true })
  const assistant = log.messages.at(-1)!
  assert.ok(assistant.preview)
  assert.equal(assistant.preview!.blind, true)
  assert.equal(assistant.preview!.count, 1)
  assert.equal(assistant.preview!.minutes, 30)
  assert.equal('items' in assistant.preview!, false)
  assert.match(assistant.content, /题目细节已隐藏/)
  assert.doesNotMatch(JSON.stringify(assistant), /SECRET_TITLE|SECRET_TAG|codeforces\/4A/)
  assert.match(JSON.stringify(toolPreview), /awaitingConfirmation/)

  const first = coach.confirmTraining({ messageId: assistant.id })
  const second = coach.confirmTraining({ messageId: assistant.id })
  const firstSession = first.messages.at(-1)!.session!
  const secondSession = second.messages.at(-1)!.session!
  assert.equal(firstSession.id, secondSession.id)
  assert.equal(coach.sessions().length, 1)
  const count = db.prepare('SELECT count(*) AS count FROM coach_sets').get() as { count: number }
  assert.equal(Number(count.count), 1)
  const stored = coach.sessions()[0]!
  assert.equal(stored.blind, true)
  assert.equal(stored.items[0]!.title, '练习 1')
  assert.doesNotMatch(JSON.stringify(stored), /SECRET_TITLE|SECRET_TAG/)
  const revealed = coach.updateSession({ id: firstSession.id, action: 'reveal' })
  assert.equal(revealed?.items[0]?.title, 'SECRET_TITLE')
})

test('对话进行中切换账号后停止后续调用和写入，已成功操作留在原账号', async t => {
  const f = fixture(t, [{ platform: 'codeforces', handle: 'alice', hasCookie: false }])
  const { coach, accounts, ctx } = f
  const bob = { platform: 'codeforces' as const, handle: 'bob', hasCookie: false }
  const alice = { platform: 'codeforces' as const, handle: 'alice', hasCookie: false }
  let firstSaved = false
  let beforeStepError: unknown
  let secondWriteError: unknown
  ctx.model = {
    isConfigured: () => true,
    run: async req => {
      await invoke(req, 'save_memory', {
        items: [{ content: 'ALICE_KEEP', sourceMessageIds: [turnId(req)] }],
      })
      firstSaved = true
      accounts.push(bob)
      try { req.beforeStep?.() } catch (error) { beforeStepError = error }
      try {
        await invoke(req, 'save_memory', {
          items: [{ content: 'SHOULD_NOT_WRITE', sourceMessageIds: [turnId(req)] }],
        })
      } catch (error) {
        secondWriteError = error
      }
      return '不应完成'
    },
  }
  await assert.rejects(coach.chat({ text: 'ALICE_TURN 先保存再切号' }), /账号已切换/)
  assert.equal(firstSaved, true)
  assert.match(String(beforeStepError), /账号已切换/)
  assert.match(String(secondWriteError), /账号已切换/)

  accounts.length = 0
  accounts.push(alice)
  assert.deepEqual(coach.memories().map(memory => memory.content), ['ALICE_KEEP'])
  const log = coach.messages({ id: coach.threads()[0]!.id })
  assert.ok(log.messages.some(message =>
    message.role === 'user' && message.memoryUpdates?.some(update => update.content === 'ALICE_KEEP')))
  assert.equal(log.messages.some(message => message.role === 'assistant'), false)

  accounts.length = 0
  accounts.push(bob)
  assert.deepEqual(coach.memories(), [])
  assert.deepEqual(coach.threads(), [])
})

test('对话进行中权限变化后停止后续调用和写入', async t => {
  const f = fixture(t)
  const { coach, ctx } = f
  coach.setHistoryAccess({ enabled: true, confirmed: true })
  let beforeStepError: unknown
  let secondToolError: unknown
  let calls = 0
  ctx.model = {
    isConfigured: () => true,
    run: async req => {
      calls++
      if (req.system.includes('JSON 对象')) return '{"ops":[]}'
      await invoke(req, 'save_memory', {
        items: [{ content: 'PERM_KEEP', sourceMessageIds: [turnId(req)] }],
      })
      coach.setHistoryAccess({ enabled: false })
      try { req.beforeStep?.() } catch (error) { beforeStepError = error }
      try {
        await invoke(req, 'search_history', { q: 'PERM' })
      } catch (error) {
        secondToolError = error
      }
      return '已记住并保存'
    },
  }
  const log = await coach.chat({ text: 'PERM_TURN 改权限' })
  const reply = log.messages.at(-1)!
  assert.equal(calls, 1)
  assert.ok(beforeStepError instanceof Error)
  assert.ok(secondToolError instanceof Error)
  assert.match(reply.content, /之前的回复已丢弃/)
  assert.doesNotMatch(reply.content, /已记住并保存/)
  assert.deepEqual(coach.memories().map(memory => memory.content), ['PERM_KEEP'])
  assert.ok(log.messages.some(message =>
    message.memoryUpdates?.some(update => update.content === 'PERM_KEEP')))
})

test('空消息或无用户消息不调用模型，闲聊不强制选题', async t => {
  const f = fixture(t)
  const { coach, data } = f
  f.store.catalog([asProblem(requireProblem('CF4A'), 'Watermelon', 800, ['模拟'])])
  let calls = 0
  f.ctx.model = {
    isConfigured: () => true,
    run: async req => {
      calls++
      assert.equal(req.messages.at(-1)?.content, '今天有点累，随便聊聊，先不做题')
      return '那先休息一下'
    },
  }
  await assert.rejects(Promise.resolve().then(() => coach.chat({ text: '' })), /请输入/)
  await assert.rejects(Promise.resolve().then(() => coach.chat({ text: '  \n\t ' })), /请输入/)
  await assert.rejects(Promise.resolve().then(() => coach.chat({} as never)), /请输入/)
  await assert.rejects(Promise.resolve().then(() => coach.chat({ threadId: 1 } as never)), /请输入/)
  assert.equal(calls, 0)
  assert.equal(coach.threads().length, 0)

  const log = await coach.chat({ text: '今天有点累，随便聊聊，先不做题' })
  assert.equal(calls, 1)
  assert.equal(log.messages.at(-1)?.content, '那先休息一下')
  assert.equal(coach.sessions().length, 0)
  assert.equal(data.snapshot().practices.length, 0)
  assert.equal(coach.memories().length, 0)
})

test('外部 MCP 只暴露原六个只读工具，内部个人工具按当前账号隔离', async t => {
  const f = fixture(t, [{ platform: 'codeforces', handle: 'alice', hasCookie: false }])
  const { coach, data, vp, store, accounts, ctx } = f
  const external = coachTools(data, vp, () => coach.profile(), () => blindProblems(ctx))
  const externalNames = external.map(tool => tool.name).sort()
  assert.deepEqual(externalNames, [
    'catalog_search', 'problem_history', 'recent_submissions',
    'review_patterns', 'training_profile', 'vp_history',
  ])
  const personalNames = [
    'training_window', 'problem_statement', 'recommend_vp', 'search_history',
    'read_conversation', 'search_memories', 'propose_training', 'save_memory', 'update_memory',
  ]
  for (const name of personalNames) assert.equal(externalNames.includes(name), false, name)

  store.catalog([asProblem(requireProblem('CF4A'), 'Watermelon', 800, ['模拟'])])
  store.ingest('alice', [recordRow('codeforces', '4A', '4', 'alice-sub-1', 'OK', at('2025-02-01T10:00:00'))])
  data.savePractice({ problemId: 'CF4A', text: 'ALICE_NOTE', insight: 'ALICE_INSIGHT' })
  const aliceMemory = coach.saveMemory({ content: 'ALICE_MEMORY' })
  coach.setHistoryAccess({ enabled: true, confirmed: true })

  let aliceTools: string[] = []
  ctx.model = {
    isConfigured: () => true,
    run: async req => {
      if (req.system.includes('JSON 对象')) return '{"ops":[]}'
      if (!aliceTools.length) aliceTools = (req.tools ?? []).map(tool => tool.name)
      return 'alice reply'
    },
  }
  const aliceLog = await coach.chat({ text: 'ALICE_HISTORY 原话' })
  for (const name of personalNames) assert.ok(aliceTools.includes(name), name)
  assert.ok(aliceTools.includes('training_profile'))

  accounts.length = 0
  accounts.push({ platform: 'codeforces', handle: 'bob', hasCookie: false })
  assert.equal(coach.historyAccess(), false)
  coach.setHistoryAccess({ enabled: true, confirmed: true })
  const bobResults: Record<string, unknown> = {}
  let bobTools: string[] = []
  ctx.model = {
    isConfigured: () => true,
    run: async req => {
      if (req.system.includes('JSON 对象')) return '{"ops":[]}'
      bobTools = (req.tools ?? []).map(tool => tool.name)
      bobResults.profile = await invoke(req, 'training_profile')
      bobResults.recent = await invoke(req, 'recent_submissions', { limit: 20 })
      bobResults.problem = await invoke(req, 'problem_history', { id: 'CF4A' })
      bobResults.window = await invoke(req, 'training_window', {
        start: '2025-01-01', end: '2025-12-31',
      })
      bobResults.history = await invoke(req, 'search_history', { q: 'ALICE' })
      bobResults.memories = await invoke(req, 'search_memories', {})
      return 'bob reply'
    },
  }
  const bobLog = await coach.chat({ text: 'BOB_TURN 查看资料' })
  for (const name of ['training_window', 'search_history', 'search_memories', 'problem_history']) {
    assert.ok(bobTools.includes(name), name)
  }
  assert.doesNotMatch(JSON.stringify(bobResults), /ALICE_NOTE|ALICE_INSIGHT|ALICE_MEMORY|ALICE_HISTORY/)
  assert.doesNotMatch(JSON.stringify(bobLog), /ALICE_NOTE|ALICE_INSIGHT|ALICE_MEMORY|ALICE_HISTORY/)
  const bobRecent = bobResults.recent as unknown[]
  assert.deepEqual(bobRecent, [])
  const bobWindow = bobResults.window as ReturnType<typeof trainingWindow>
  const bobCf = bobWindow.platforms.find(platform => platform.platform === 'codeforces')!
  assert.equal(bobCf.submissions, 0)
  assert.equal(bobCf.manual.records, 0)
  assert.throws(() => coach.messages({ id: aliceLog.thread.id }), /不属于当前账号/)
  assert.throws(() => coach.deleteMemory({ id: aliceMemory.id }), /不属于当前账号/)

  accounts.length = 0
  accounts.push({ platform: 'codeforces', handle: 'alice', hasCookie: false })
  assert.deepEqual(coach.memories().map(memory => memory.content), ['ALICE_MEMORY'])
  assert.equal(coach.messages({ id: aliceLog.thread.id }).messages[0]!.content, 'ALICE_HISTORY 原话')
})
