// SPDX-License-Identifier: GPL-3.0-only
import {invoke,simulate,turnId} from './modelFixture'
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {backupDatabase,restoreDatabase} from '../../src/main/database'
import {asProblem,requireProblem} from '../../src/data/identity'
import {join} from 'node:path'
test('自述可以独立记录，恢复备份会回滚后续补记',async t=>{
 const {db,coach,data,dir}=fixture(t)
 const text='CF4A 我看了题解才 AC，卡了半小时'
 const log=await coach.chat({text})
 assert.equal(log.messages.at(-1)?.practiceId,undefined)
 data.savePractice({problemId:'CF4A',text,minutes:30,assistance:'editorial',outcome:'solved'})
 const path=join(dir,'backup.sqlite')
 backupDatabase(db,path)
 data.savePractice({problemId:'P1001',text:'区间边界'})
 restoreDatabase(db,path)
 assert.equal(data.summary().seen,1)
 assert.equal(coach.threads().length,1)
})
test('未配置模型时对话仅提示配置，独立的虚拟参赛仍可用',async t=>{
 const {coach,vp}=fixture(t)
 const pick=await coach.chat({text:'今天有45分钟，给我一道盲练题'})
 assert.equal(pick.messages.at(-1)?.session,undefined)
 assert.match(pick.messages.at(-1)?.content??'',/连接模型/)
 const log=await coach.chat({text:'挑一场ABC的VP'})
 assert.equal(log.messages.at(-1)?.contest,undefined)
 assert.match((await vp.recommendVP({platform:'atcoder'}))?.url??'',/atcoder.com|atcoder.jp/)
})
test('训练单 displayNo 按当前范围从 1 连续编号且删除后重排',async t=>{
 const {coach,ctx,store}=fixture(t)
 store.catalog([
  asProblem(requireProblem('CF1900A'),'Cover in Water',800,['贪心']),
  asProblem(requireProblem('CF1901A'),'Line Trip',800,['模拟']),
  asProblem(requireProblem('CF1902A'),'Binary Imbalance',800,['字符串']),
 ])
 ctx.model.isConfigured=()=>true
 ctx.model.run=async req=>{
  const payload=JSON.parse(req.messages.at(-1)?.content??'{}') as {count:number;totalMinutes:number;candidates:{id:string}[]}
  const picked=payload.candidates.slice(0,payload.count)
  return JSON.stringify({
   items:picked.map(c=>({id:c.id,reason:'匹配当前水平',focus:'检查边界条件',minutes:payload.totalMinutes})),
  })
 }
 const s1=await coach.recommend({})
 const s2=await coach.recommend({})
 const s3=await coach.recommend({})
 assert.deepEqual([s1.id,s2.id,s3.id],[1,2,3])
 assert.deepEqual([s1.displayNo,s2.displayNo,s3.displayNo],[1,2,3])
 assert.equal(s1.mode,'model')
 assert.deepEqual(coach.sessions().map(s=>[s.id,s.displayNo]),[[3,3],[2,2],[1,1]])

 coach.updateSession({id:s1.id,action:'delete'})
 assert.deepEqual(coach.sessions().map(s=>[s.id,s.displayNo]),[[3,2],[2,1]])
 assert.equal(coach.sessions({id:s2.id})[0]?.displayNo,1)
 assert.equal(coach.sessions({id:s3.id})[0]?.displayNo,2)

 const s4=await coach.recommend({})
 assert.equal(s4.id,4)
 assert.equal(s4.displayNo,3)
 assert.deepEqual(coach.sessions().map(s=>[s.id,s.displayNo]),[[4,3],[3,2],[2,1]])
 assert.equal(coach.sessions({id:s4.id})[0]?.displayNo,3)
})
test('一个窗口里的方向、待做题与卡点都由模型自由组织，支持长段落、批量写入与去重',async t=>{
 const f=fixture(t)
 const {coach,data}=f
 const topics=['SPFA','二分图','DAG-DP','Tarjan','LCA','博弈','几何']
 const todo=['P1470','K-Team Formation','GCD Xor MEX']
 const text='这些我还没学过，帮我挑题时逐渐带我学完。'+topics.join('、')+'\n还想做'+todo.join('、')+'。我总把二分边界写反。'
 const chunks=['以后逐步学习'+topics.join('、'),'待做题 '+todo.join('、'),'卡点是二分边界']
 const calls=simulate(f,async req=>{
   const items=chunks.map(content=>({content,sourceMessageIds:[turnId(req)]}))
   await invoke(req,'catalog_search',{q:'没有的题目'})
   await invoke(req,'save_memory',{items})
   await invoke(req,'save_memory',{items})
   return '先聊聊你的目标'
 })
 const log=await coach.chat({text,problemId:'luogu/P1470'})
 assert.equal(calls.length,1)
 assert.equal(calls[0].messages.at(-1)?.content,text)
 assert.equal(log.messages.at(-1)?.memoryUpdates?.length,3)
 assert.equal(coach.sessions().length,0)
 assert.equal(data.snapshot().practices.length,0)
 assert.equal(coach.memories().length,3)
 for (const value of [...topics,...todo]) assert.ok(coach.memories().some(m=>m.content.includes(value)))
 assert.ok(coach.memories().every(m=>m.sources[0].messageId===log.messages[0].id))
 const long='聊着聊着，想起来一个学习目标。'.repeat(9)
 const list=Array.from({length:24},(_,i)=>long+i)
 simulate(f,async req=>{
   await invoke(req,'save_memory',{items:list.map(content=>({content,sourceMessageIds:[turnId(req)]}))})
   return '下次接着聊'
 })
 await coach.chat({text:list.join('\n')})
 assert.equal(coach.memories().length,27)
 assert.equal(coach.memories()[0].content,list.at(-1))
 const original=coach.memories()[0]
 coach.saveMemory({id:original.id,content:long+'手动更正'})
 assert.equal(coach.memories().find(m=>m.id===original.id)?.content,long+'手动更正')
})

test('模型自己查记忆、看练习记录，修改记录不会从新文本猜用时或帮助方式', async t=>{
 const f=fixture(t)
 const {coach,data}=f
 const note=data.savePractice({problemId:'CF4A',text:'奇偶边界原话',minutes:14,assistance:'independent'})
 const memory=coach.saveMemory({content:'喜欢先手推小样例'})
 const calls=simulate(f,async req=>{
   const notes=await invoke(req,'problem_history',{id:'CF4A'})
   const memory=await invoke(req,'search_memories',{q:'手推'})
   return JSON.stringify({notes,memory})
 })
 const result=await coach.chat({text:'看看以前的笔记'})
 assert.doesNotMatch(calls[0].system,/奇偶边界原话/)
 assert.match(result.messages.at(-1)!.content,/奇偶边界原话/)
 assert.match(result.messages.at(-1)!.content,/先手推/)
 const updated=coach.revise({id:note.id,text:'半小时，看题解'})
 assert.equal(updated?.minutes,14)
 assert.equal(updated?.assistance,'independent')
 coach.deleteMemory({id:memory.id})
 const next=await coach.chat({threadId:result.thread.id,text:'现在呢'})
 assert.doesNotMatch(JSON.stringify(calls[1]),/先手推|奇偶边界原话/)
 assert.doesNotMatch(next.messages.at(-1)!.content,/先手推|奇偶边界原话/)
})
