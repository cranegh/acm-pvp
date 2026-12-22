import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {backupDatabase,restoreDatabase} from '../../src/main/database'
import {asProblem,requireProblem} from '../../src/data/identity'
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
test('未配置模型时对话选题提示配置模型且仍可打开竞赛',async t=>{
 const {coach}=fixture(t)
 const pick=await coach.chat({text:'今天有45分钟，给我一道盲练题'})
 assert.equal(pick.messages.at(-1)?.session,undefined)
 assert.match(pick.messages.at(-1)?.content??'',/配置模型/)
 const vp=await coach.chat({text:'挑一场ABC的VP'})
 assert.match(vp.messages.at(-1)?.contest?.url??'',/atcoder.com|atcoder.jp/)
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
test('跨对话记忆（L2/L3）在新建对话中可见且删除即时生效',async t=>{
 const {coach}=fixture(t)
 const savedLog=await coach.chat({text:'CF4A 卡在奇偶特判',action:'note'})
 const practiceId=savedLog.messages.at(-1)?.practiceId
 assert.ok(practiceId)
 assert.equal(coach.profile().memories.length,1)

 const second=await coach.chat({text:'查看最近的练习笔记'})
 assert.notEqual(second.thread.id,savedLog.thread.id)
 assert.match(second.messages.at(-1)?.content??'',/CF4A/)
 assert.match(second.messages.at(-1)?.content??'',/奇偶特判/)

 coach.revise({id:practiceId!,remove:true})
 assert.equal(coach.profile().memories.length,0)
 const after=await coach.chat({text:'查看最近的练习笔记'})
 assert.doesNotMatch(after.messages.at(-1)?.content??'',/奇偶特判/)
})
test('L2 主动召回会优先命中同标签与同类卡点且不泄露未揭示盲练题',async t=>{
 const {coach,data}=fixture(t)
 data.savePractice({problemId:'CF4A',text:'奇偶边界特判漏掉 n=2 的情况'})
 data.savePractice({problemId:'P1001',text:'二分边界最后只剩两个数时死循环'})
 const recalled=await coach.chat({text:'查一下之前二分边界的卡点笔记'})
 const content=recalled.messages.at(-1)?.content??''
 assert.match(content,/P1001/)
 assert.match(content,/二分边界/)

 const blindSession=await coach.recommend({blind:true,sourceId:'luogu/P1423',count:1})
 const blindId=blindSession.items[0].id
 data.savePractice({problemId:blindId,text:'这是盲练题的私有卡点记录 XYZ_SECRET'})
 const other=await coach.chat({text:'查一下最近的卡点笔记'})
 assert.doesNotMatch(other.messages.at(-1)?.content??'',/XYZ_SECRET/)
})
test('L3 coach_memories 支持方案 A 自动提炼、去重、60 字/20 条上限、编辑删除与盲练隔离',async t=>{
 const {coach,ctx,data,db,dir}=fixture(t)
 assert.throws(()=>coach.saveMemory({content:'x'.repeat(61)}),/60/)
 for(let i=1;i<=21;i++){
  coach.saveMemory({content:`规则编号 ${i}：注意检查边界条件`,tags:['边界']})
 }
 assert.equal(coach.memories().length,20)
 const kept=coach.memories()
 assert.equal(kept.some(m=>m.content.includes('规则编号 1：')),false)
 assert.equal(kept.some(m=>m.content.includes('规则编号 21：')),true)

 // 清空后测试自动提炼
 for(const m of coach.memories()) coach.deleteMemory({id:m.id})
 assert.equal(coach.memories().length,0)

 const calls:{system:string;user:string}[]=[]
 ctx.model.isConfigured=()=>true
 ctx.model.run=async req=>{
  calls.push({system:req.system,user:req.messages.at(-1)?.content??''})
  if(req.system.includes('JSON 对象')){
   const existingMatch=req.messages.at(-1)?.content??''
   if(existingMatch.includes('二分写完先检查只剩两元素')){
    const target=coach.memories().find(m=>m.content.includes('二分写完先检查'))
    return JSON.stringify({ops:[
     {action:'add',content:'二分写完先检查只剩两元素'},
     {action:'skip',content:'跳过此条'},
     {action:'update',id:target?.id,content:'二分结束前务必手推只剩两元素的边界',tags:['二分查找']},
    ]})
   }
   return JSON.stringify({ops:[
    {action:'add',content:'二分写完先检查只剩两元素',tags:['二分查找']},
    {action:'add',content:'多测题每组前先清空全局数组',tags:['初始化']},
    {action:'add',content:'第三条应被截断不入库'},
   ]})
  }
  return '建议下次先用两个相邻元素模拟收缩区间。'
 }

 const turn1=await coach.chat({text:'CF4A 复盘：二分边界死循环了，每次都忘记检查只剩两个数'})
 const reply1=turn1.messages.at(-1)!
 assert.equal(reply1.source,'model')
 assert.equal(reply1.memoryUpdates?.length,2)
 assert.equal(coach.memories().length,2)
 assert.equal(coach.memories().some(m=>m.content.includes('第三条')),false)

 // 第二轮：应该在 system prompt 中看到 L3_coachMemories 与 L2_recalledSelfReports，并执行 update 与去重
 data.savePractice({problemId:'P1001',text:'二分边界死循环，剩两个数卡住'})
 const turn2=await coach.chat({text:'P1001 复盘：又是二分边界问题'})
 const mainCall2=calls.filter(c=>!c.system.includes('JSON 对象')).at(-1)!
 assert.match(mainCall2.system,/L2_recalledSelfReports/)
 assert.match(mainCall2.system,/L3_coachMemories/)
 assert.match(mainCall2.system,/二分写完先检查只剩两元素/)
 assert.equal(turn2.messages.at(-1)?.memoryUpdates?.length,1)
 assert.equal(turn2.messages.at(-1)?.memoryUpdates?.[0].action,'update')
 assert.equal(coach.memories().some(m=>m.content==='二分结束前务必手推只剩两元素的边界'),true)

 // 盲练回合不触发自动提炼
 const blindSession=await coach.recommend({blind:true,sourceId:'luogu/P1423',count:1})
 const blindCallsBefore=calls.length
 await coach.chat({text:'给我一点提示',problemId:blindSession.items[0].id,blind:true,action:'hint'})
 assert.equal(calls.length,blindCallsBefore)

 // 删除长期记忆后，下次对话不再注入
 const toDelete=coach.memories().find(m=>m.content.includes('多测题'))!
 coach.deleteMemory({id:toDelete.id})
 const turn3=await coach.chat({text:'随便聊聊训练计划'})
 assert.doesNotMatch(calls.filter(c=>!c.system.includes('JSON 对象')).at(-1)!.system,/多测题/)

 // 备份恢复保留 coach_memories
 const backupPath=join(dir,'mem-backup.sqlite')
 backupDatabase(db,backupPath)
 coach.saveMemory({content:'备份后新增的记忆'})
 restoreDatabase(db,backupPath)
 assert.equal(coach.memories().some(m=>m.content==='备份后新增的记忆'),false)
 assert.equal(coach.memories().length,1)
})
