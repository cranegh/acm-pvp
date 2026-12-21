import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {backupDatabase,restoreDatabase} from '../../src/main/database'
import {join} from 'node:path'
test('自述可以独立记录，恢复备份会回滚后续补记',async t=>{
 const {db,coach,data,dir}=fixture(t)
 const log=await coach.chat({text:'CF4A 我看了题解才 AC，卡了半小时'})
 assert.ok(log.messages.at(-1)?.practiceId)
 const path=join(dir,'backup.sqlite')
 backupDatabase(db,path)
 data.savePractice({problemId:'P1001',text:'区间边界'})
 restoreDatabase(db,path)
 assert.equal(data.summary().seen,1)
 assert.equal(coach.threads().length,1)
})
test('未配置模型也能盲练并打开竞赛',async t=>{
 const {coach}=fixture(t)
 const pick=await coach.chat({text:'今天有45分钟，给我一道盲练题'})
 assert.equal(pick.messages.at(-1)?.session?.blind,true)
 const vp=await coach.chat({text:'挑一场ABC的VP'})
 assert.match(vp.messages.at(-1)?.contest?.url??'',/atcoder.com|atcoder.jp/)
})
