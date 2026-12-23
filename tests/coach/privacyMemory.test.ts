// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {createCoach} from '../../src/coach/service'
import {invoke,simulate,turnId} from './modelFixture'
import type {ModelRequest} from '../../src/shared/core'

test('手动更正保留原出处、来源题号与发生时间，原话仍可回看，之后忘记仍会停用', async t => {
  const f = fixture(t)
  const {coach} = f
  simulate(f, async req => {
    if (req.system.includes('JSON 对象')) return '{"ops":[]}'
    await invoke(req, 'save_memory', {
      items: [{content: '原始记忆：二分边界总写反', sourceMessageIds: [turnId(req)]}],
    })
    return '已记下'
  })
  const log = await coach.chat({text: 'CF4A 我总把二分边界写反', problemId: 'CF4A'})
  const source = log.messages[0]
  const original = coach.memories()[0]
  assert.equal(original.sources.length, 1)
  assert.equal(original.sources[0].messageId, source.id)
  assert.equal(original.sourceProblemId, 'CF4A')
  assert.equal(original.observedAt, source.createdAt)

  const edited = coach.saveMemory({id: original.id, content: '手工更正：统一左闭右开', tags: ['边界']})
  assert.equal(edited.content, '手工更正：统一左闭右开')
  assert.deepEqual(edited.tags, ['边界'])
  assert.deepEqual(edited.sources, original.sources)
  assert.equal(edited.sourceProblemId, 'CF4A')
  assert.equal(edited.observedAt, original.observedAt)
  assert.equal(edited.createdAt, original.createdAt)
  assert.ok(edited.updatedAt >= original.updatedAt)
  assert.equal(coach.messages({id: log.thread.id}).messages[0].reuse, 'allowed')

  coach.setMessageAccess({messageId: source.id, allowed: false})
  assert.equal(coach.memories().some(memory => memory.id === original.id), false)
})

test('人工更正后同来源的延迟整理不能覆盖内容', async t => {
  const f = fixture(t)
  const {coach} = f
  f.ctx.model.isConfigured = () => true
  coach.setHistoryAccess({enabled: true, confirmed: true})
  let sourceId = 0
  let memoryId = 0
  let saved = false
  let reviewCalls = 0
  f.ctx.model.run = async req => {
    if (req.system.includes('JSON 对象')) {
      reviewCalls++
      return JSON.stringify({ops: [{
        action: 'update', id: memoryId, content: '旧话整理结果', sourceMessageIds: [sourceId],
      }]})
    }
    if (!saved) {
      saved = true
      await invoke(req, 'save_memory', {items: [{content: '初始结论', sourceMessageIds: [turnId(req)]}]})
    }
    return '回复'
  }
  const first = await coach.chat({text: '先聊第一句'})
  sourceId = first.messages[0].id
  memoryId = coach.memories()[0].id
  coach.saveMemory({id: memoryId, content: '人工更正结论'})

  await coach.chat({text: '换个新窗口继续聊'})
  assert.equal(reviewCalls, 1)
  assert.equal(coach.memories().length, 1)
  assert.equal(coach.memories()[0].content, '人工更正结论')
})

test('混合来源记忆停用后下次整理只用仍获准原话重建，被忘记来源不再出现且不重复重建', async t => {
  const f = fixture(t)
  const {coach} = f
  f.ctx.model.isConfigured = () => true
  coach.setHistoryAccess({enabled: true, confirmed: true})
  let stage = 'a'
  let firstId = 0
  let rebuildSourceId = 0
  const reviewRequests: ModelRequest[] = []
  const chatRequests: ModelRequest[] = []
  f.ctx.model.run = async req => {
    if (req.system.includes('JSON 对象')) {
      reviewRequests.push(req)
      return JSON.stringify({ops: [{
        action: 'add', content: '只来自BETA的结论', sourceMessageIds: [rebuildSourceId],
      }]})
    }
    chatRequests.push(req)
    if (stage === 'a') return '回复A'
    if (stage === 'b') {
      await invoke(req, 'search_history', {q: 'ALPHA'})
      await invoke(req, 'save_memory', {items: [{
        content: 'ALPHA+BETA混合结论', sourceMessageIds: [firstId, turnId(req)],
      }]})
      return '回复B'
    }
    return '回复C'
  }
  const logA = await coach.chat({text: 'ALPHA 我还没学线段树'})
  firstId = logA.messages[0].id
  stage = 'b'
  const logB = await coach.chat({threadId: logA.thread.id, text: 'BETA 普通线段树会了'})
  const bId = logB.messages.find(message => message.role === 'user' && message.content.includes('BETA'))!.id
  rebuildSourceId = bId
  const mixed = coach.memories()[0]
  assert.deepEqual(mixed.sources.map(source => source.messageId).sort((a, b) => a - b), [firstId, bId].sort((a, b) => a - b))
  assert.equal(mixed.content, 'ALPHA+BETA混合结论')

  coach.setMessageAccess({messageId: firstId, allowed: false})
  assert.deepEqual(coach.memories(), [])
  assert.equal(coach.messages({id: logB.thread.id}).messages
    .find(message => message.role === 'user' && message.content.includes('BETA'))!.reuse, 'allowed')

  stage = 'c'
  const logC = await coach.chat({threadId: logA.thread.id, text: '继续聊'})
  assert.equal(reviewRequests.length, 1)
  const reviewText = JSON.stringify(reviewRequests[0])
  assert.match(reviewText, /BETA/)
  assert.doesNotMatch(reviewText, /ALPHA|混合结论/)
  assert.deepEqual(coach.memories().map(memory => memory.content), ['只来自BETA的结论'])
  assert.equal(coach.memories()[0].sources[0].messageId, bId)
  assert.doesNotMatch(JSON.stringify(chatRequests.at(-1)), /ALPHA|混合结论/)

  await coach.chat({threadId: logA.thread.id, text: '再聊一句'})
  assert.equal(reviewRequests.length, 1)
})

test('跨窗口引用首次开启需确认标记，按账号隔离并持久化，恢复后重新要求确认', async t => {
  const f = fixture(t)
  const {coach, accounts, db, ctx, data, vp} = f
  assert.equal(coach.historyAccess(), false)
  assert.throws(() => coach.setHistoryAccess({enabled: true}), /确认/)
  assert.equal(coach.historyAccess(), false)
  coach.setHistoryAccess({enabled: true, confirmed: true})
  assert.equal(coach.historyAccess(), true)
  assert.equal(createCoach(ctx, data, vp).historyAccess(), true)

  coach.setHistoryAccess({enabled: false})
  assert.equal(coach.historyAccess(), false)
  coach.setHistoryAccess({enabled: true})
  assert.equal(coach.historyAccess(), true)

  accounts.push({platform: 'codeforces', handle: 'other', hasCookie: false})
  assert.equal(coach.historyAccess(), false)
  assert.throws(() => coach.setHistoryAccess({enabled: true}), /确认/)
  coach.setHistoryAccess({enabled: true, confirmed: true})
  assert.equal(coach.historyAccess(), true)
  accounts.pop()
  assert.equal(coach.historyAccess(), true)

  db.prepare('UPDATE coach_privacy SET history_enabled=0').run()
  assert.equal(coach.historyAccess(), false)
  assert.throws(() => coach.setHistoryAccess({enabled: true}), /确认/)
})

test('忘记或删除后旧结论与拒绝内容不进入整理、检索、画像和选题', async t => {
  const f = fixture(t)
  const {coach, data, db} = f
  f.ctx.model.isConfigured = () => true
  coach.setHistoryAccess({enabled: true, confirmed: true})
  let stage = 'a'
  const reviewRequests: ModelRequest[] = []
  const toolResults: Record<string, unknown> = {}
  let forgottenId = 0
  f.ctx.model.run = async req => {
    if (req.system.includes('JSON 对象')) {
      reviewRequests.push(req)
      return '{"ops":[]}'
    }
    if (stage === 'a') {
      await invoke(req, 'save_memory', {items: [{
        content: 'OLD_CONCLUSION_ALPHA', sourceMessageIds: [turnId(req)],
      }]})
      return '回复A'
    }
    if (stage === 'c') {
      toolResults.history = await invoke(req, 'search_history', {q: 'FORGOTTEN_ALPHA'})
      toolResults.memories = await invoke(req, 'search_memories', {q: 'OLD_CONCLUSION_ALPHA'})
      toolResults.profile = await invoke(req, 'training_profile', {})
    }
    return stage === 'b' ? '回复B' : '回复C'
  }
  const logA = await coach.chat({text: 'FORGOTTEN_ALPHA 旧结论原话'})
  forgottenId = logA.messages[0].id
  const practice = data.savePractice({problemId: 'CF4A', text: 'FORGOTTEN_PRACTICE_BETA'})
  db.prepare('UPDATE coach_messages SET practice_id=? WHERE id=?').run(practice.id, forgottenId)
  const memory = coach.memories()[0]
  coach.deleteMemory({id: memory.id})
  assert.deepEqual(coach.memories(), [])
  assert.doesNotMatch(JSON.stringify(coach.profile()), /FORGOTTEN|OLD_CONCLUSION/)
  assert.doesNotMatch(JSON.stringify(data.snapshot({forCoach: true})), /FORGOTTEN/)

  stage = 'b'
  await coach.chat({text: 'NORMAL_BETA 新话题'})
  stage = 'c'
  await coach.chat({text: '继续整理'})
  assert.equal(reviewRequests.length, 1)
  const reviewText = JSON.stringify(reviewRequests[0])
  assert.match(reviewText, /NORMAL_BETA/)
  assert.doesNotMatch(reviewText, /FORGOTTEN|OLD_CONCLUSION/)
  assert.doesNotMatch(JSON.stringify(toolResults), /FORGOTTEN|OLD_CONCLUSION/)
  assert.match(JSON.stringify(toolResults.profile), /CF4A|summary/)
})
