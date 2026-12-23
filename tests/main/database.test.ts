// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {fixture} from '../fixture'
import {backupDatabase, exportData, restoreDatabase} from '../../src/main/database'
import {createCoach} from '../../src/coach/service'
import {createData} from '../../src/data/service'
import {asProblem, requireProblem} from '../../src/data/identity'

function legacy(db: DatabaseSync) {
  db.exec(`
    DROP INDEX IF EXISTS coach_messages_recall_idx;
    DROP INDEX IF EXISTS coach_messages_reply_idx;
    DROP TABLE IF EXISTS coach_privacy;
    DROP TABLE IF EXISTS coach_exclusions;
    ALTER TABLE coach_messages DROP COLUMN proposal_json;
    ALTER TABLE coach_messages DROP COLUMN citations_json;
    ALTER TABLE coach_messages DROP COLUMN reply_to;
    ALTER TABLE coach_messages DROP COLUMN reuse;
    ALTER TABLE coach_messages DROP COLUMN memory_updates_json;
    ALTER TABLE data_practices DROP COLUMN coach_allowed;
    DROP TABLE IF EXISTS data_catalog;
    DROP TABLE IF EXISTS coach_memories;
    PRAGMA user_version=1;
  `)
}

test('旧版备份可恢复到新库，旧消息、序号与自述保留，新增字段和记忆为空', async t=>{
  const old=fixture(t)
  old.data.savePractice({problemId:'CF4A',text:'CF4A 卡在特判'})
  const {thread}=await old.coach.chat({text:'CF4A 卡在特判'})
  old.db.exec('UPDATE sqlite_sequence SET seq = 42 WHERE name = \'coach_threads\'')
  legacy(old.db)
  const path=join(old.dir,'legacy.sqlite')
  backupDatabase(old.db,path)
  const {db,coach,data,store}=fixture(t)
  coach.saveMemory({content:'恢复前'})
  store.catalog([asProblem(requireProblem('CF2000A'))])
  restoreDatabase(db,path)
  assert.equal(coach.messages({id:thread.id}).messages[1].memoryUpdates,undefined)
  assert.equal(data.snapshot().practices[0].text,'CF4A 卡在特判')
  assert.deepEqual(coach.memories(),[])
  assert.equal((await coach.chat({text:'查看笔记'})).thread.id,43)
  assert.equal(coach.saveMemory({content:'新记忆'}).id,1)
  const source=new DatabaseSync(path,{readOnly:true})
  try { assert.ok(!source.prepare("SELECT 1 FROM sqlite_schema WHERE name='coach_memories'").get()) }
  finally { source.close() }
})

test('升级库与新装库可以互相恢复，保留消息中的记忆更新和原始主键',async t=>{
  const up=fixture(t)
  legacy(up.db)
  const upgraded=createCoach(up.ctx,createData(up.ctx),up.vp)
  up.db.exec('PRAGMA user_version=2')
  const fresh=fixture(t)
  for(const [src,dest] of [[{...up,coach:upgraded},fresh],[fresh,{...up,coach:upgraded}]]) {
    const {thread}=await src.coach.chat({text:'查看笔记'})
    const memory=src.coach.saveMemory({content:'测试'+thread.id})
    const updates=[{id:memory.id,action:'add',content:memory.content}]
    src.db.prepare("UPDATE coach_messages SET memory_updates_json=? WHERE thread_id=? AND role='assistant'").run(JSON.stringify(updates),thread.id)
    const path=join(src.dir,'snapshot.sqlite')
    backupDatabase(src.db,path)
    restoreDatabase(dest.db,path)
    assert.deepEqual(dest.coach.memories(),src.coach.memories())
    assert.deepEqual(dest.coach.messages({id:thread.id}).messages.at(-1)?.memoryUpdates,updates)
    restoreDatabase(dest.db,path)
    assert.equal(dest.coach.threads().length,thread.id)
  }
})

test('无效应用、结构变更、伪造旧版和外键损坏均拒绝，失败后数据、序号和连接保持可用',async t=>{
  const {db,coach,dir}=fixture(t)
  const {thread}=await coach.chat({text:'CF4A 卡在特判'})
  const path=join(dir,'tamper.sqlite')
  const before=coach.messages({id:thread.id})
  for(const sql of [
    'PRAGMA application_id=1','PRAGMA user_version=99',
    "UPDATE data_meta SET value='99' WHERE key='schema_version'",
    "DELETE FROM data_meta WHERE key='schema_version'",
    'CREATE VIEW leak AS SELECT * FROM coach_messages',
    'CREATE TRIGGER bad AFTER INSERT ON coach_messages BEGIN DELETE FROM coach_threads; END',
    'ALTER TABLE coach_messages ADD COLUMN new_col TEXT',
    'ALTER TABLE coach_messages DROP COLUMN source',
    'DROP TABLE coach_memories',
    'DROP INDEX coach_messages_thread_idx',
    'CREATE TABLE extra (id TEXT)',
    'PRAGMA foreign_keys=OFF; UPDATE coach_messages SET thread_id=1234',
  ]) {
    backupDatabase(db,path)
    const other=new DatabaseSync(path)
    try { other.exec(sql) } finally { other.close() }
    assert.throws(()=>restoreDatabase(db,path),/恢复失败/,sql)
    assert.equal(db.isTransaction,false)
    assert.deepEqual(coach.messages({id:thread.id}),before)
  }
  writeFileSync(path,'invalid database')
  assert.throws(()=>restoreDatabase(db,path),/恢复失败/)
  assert.deepEqual(coach.messages({id:thread.id}),before)
  assert.throws(()=>restoreDatabase(db,db.location()!))
  assert.equal((await coach.chat({text:'再查一次笔记'})).thread.id,thread.id+1)
})

test('恢复中途写入失败会回滚数据和自增序号，连接仍能继续恢复',t=>{
  const {dir,db,coach}=fixture(t)
  const path=join(dir,'backup.sqlite')
  const sequence=()=>db.prepare('SELECT name,seq FROM sqlite_sequence ORDER BY name').all()
  backupDatabase(db,path)
  coach.saveMemory({content:'当前数据'})
  const before=coach.memories(), beforeSeq=sequence()
  db.exec("CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON main.data_problems BEGIN SELECT RAISE(ABORT,'injected'); END")
  assert.throws(()=>restoreDatabase(db,path),/恢复失败/)
  assert.equal(db.isTransaction,false)
  assert.deepEqual(coach.memories(),before)
  assert.deepEqual(sequence(),beforeSeq)
  db.exec('DROP TRIGGER temp.fail_restore')
  restoreDatabase(db,path)
  assert.deepEqual(coach.memories(),[])
})

test('卡点与长期记忆独立删除，原对话及已有导出和备份仍保留',async t=>{
  const f=fixture(t)
  const {db,dir,coach}=f
  const text='CF4A 卡在特判'
  const practiceId=f.data.savePractice({problemId:'CF4A',text}).id
  await coach.chat({text})
  const memory=coach.saveMemory({content:'检查边界'})
  const archive=join(dir,'before.sqlite'), original=join(dir,'before.json')
  backupDatabase(db,archive)
  exportData(f,original)
  const before=readFileSync(original,'utf8')
  assert.equal(JSON.parse(before).practices[0].id,practiceId)
  assert.equal(JSON.parse(before).coachMemories[0].id,memory.id)
  coach.revise({id:practiceId,remove:true})
  assert.equal(coach.memories()[0].id,memory.id)
  coach.deleteMemory({id:memory.id})
  const current=join(dir,'after.json')
  exportData(f,current)
  const after=JSON.parse(readFileSync(current,'utf8'))
  assert.deepEqual(after.practices,[])
  assert.deepEqual(after.coachMemories,[])
  assert.equal(after.conversations[0].messages[0].content,text)
  assert.equal(readFileSync(original,'utf8'),before)
  restoreDatabase(db,archive)
  assert.equal(f.data.snapshot().practices[0].id,practiceId)
  assert.deepEqual(f.data.snapshot({forCoach:true}).practices,[])
  assert.deepEqual(coach.memories(),[])
})
