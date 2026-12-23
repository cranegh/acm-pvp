// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {exportData} from '../../src/main/database'
import {fixture} from '../fixture'
import {asProblem, requireProblem} from '../../src/data/identity'
import {invoke,simulate} from './modelFixture'

async function createFromChat(f: ReturnType<typeof fixture>, id: string) {
  const problem = asProblem(requireProblem(id), '真实标题 ' + id)
  f.store.catalog([problem])
  simulate(f, async req => {
    await invoke(req, 'catalog_search', {q: id})
    await invoke(req, 'propose_training', {items: [{id:problem.id,minutes:30}]})
    return '请确认'
  })
  const log = await f.coach.chat({text:'选一道题',blind:true})
  const reply = log.messages.at(-1)!
  assert.ok(reply.preview, reply.content)
  return f.coach.confirmTraining({messageId: reply.id})
}

test('删除首单重排后旧聊天仍能刷新第二单最新编号、完成状态与真实标题', async t => {
  const f = fixture(t)
  const {coach, db} = f
  const first = await createFromChat(f, 'CF4A')
  const second = await createFromChat(f, 'P1001')
  const firstSession = first.messages.at(-1)!.session!
  const secondMsg = second.messages.at(-1)!
  const secondSession = secondMsg.session!

  assert.deepEqual(JSON.parse(String(db.prepare('SELECT session_json FROM coach_messages WHERE id=?').get(secondMsg.id)?.session_json)), {id: secondSession.id})
  const fake = {...secondSession, displayNo: 999, status: 'active'}
  db.prepare('UPDATE coach_messages SET session_json=? WHERE id=?')
    .run(JSON.stringify(fake), secondMsg.id)

  const copySet = db.prepare(
    'INSERT INTO coach_sets(scope,data) SELECT scope,data FROM coach_sets WHERE id=?'
  )
  for (let i = 0; i < 201; i++) copySet.run(firstSession.id)

  coach.updateSession({id: firstSession.id, action: 'delete'})
  coach.updateSession({id: secondSession.id, action: 'finish'})

  assert.equal(coach.sessions({limit:200}).some(s => s.id === secondSession.id), false)
  const older = coach.sessions({offset: 200, limit: 50})
  assert.equal(older.length, 2)
  assert.equal(older.at(-1)?.id, secondSession.id)
  const file = join(f.dir, 'history.json')
  exportData(f, file)
  const {training} = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(training.length, 202)
  assert.equal(training.at(-1).id, secondSession.id)
  const reloaded = coach.messages({id: second.thread.id}).messages
    .find(m => m.id === secondMsg.id)!.session!
  assert.equal(reloaded.id, secondSession.id)
  assert.equal(reloaded.displayNo, 1)
  assert.equal(reloaded.status, 'finished')
  assert.ok(reloaded.items[0]?.title && !reloaded.items[0].title.startsWith('练习'))

  const followUp = await coach.chat({text: '继续聊聊', threadId: second.thread.id})
  const afterChat = followUp.messages.find(m => m.id === secondMsg.id)!.session!
  assert.equal(afterChat.id, secondSession.id)
  assert.equal(afterChat.displayNo, 1)
  assert.equal(afterChat.status, 'finished')
  assert.ok(afterChat.items[0]?.title && !afterChat.items[0].title.startsWith('练习'))
})

test('满200条删首单并补单后旧聊天标记已删除且主键不复用', async t => {
  const f = fixture(t)
  const {coach, db} = f
  const first = await createFromChat(f, 'CF4A')
  const second = await createFromChat(f, 'P1001')
  const firstMsg = first.messages.at(-1)!
  const firstSession = firstMsg.session!
  const secondSession = second.messages.at(-1)!.session!

  const copySet = db.prepare(
    'INSERT INTO coach_sets(scope,data) SELECT scope,data FROM coach_sets WHERE id=?'
  )
  for (let i = 0; i < 198; i++) copySet.run(secondSession.id)

  coach.updateSession({id: firstSession.id, action: 'delete'})
  const added = await createFromChat(f, 'P2001')
  const addedSession = added.messages.at(-1)!.session!

  assert.equal(coach.sessions({limit:200}).length,200)
  const deletedMsg = coach.messages({id: first.thread.id}).messages
    .find(m => m.id === firstMsg.id)!
  assert.ok(!deletedMsg.session)
  assert.equal(deletedMsg.sessionDeleted, true)
  assert.notEqual(addedSession.id, firstSession.id)
  assert.ok(addedSession.id > secondSession.id)
})
