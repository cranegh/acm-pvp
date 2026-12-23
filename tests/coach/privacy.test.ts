// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {asProblem, requireProblem} from '../../src/data/identity'
import {blindProblems} from '../../src/coach/blind'
import type {ModelRequest} from '../../src/shared/core'

function padSessions({db}: ReturnType<typeof fixture>, count: number) {
  db.prepare(`WITH RECURSIVE n(x) AS (VALUES (1) UNION ALL SELECT x+1 FROM n WHERE x<?)
    INSERT INTO coach_sets(scope,data)
    SELECT scope,json_set(data,'$.blind',json('false'),'$.items',json('[]')) FROM n,coach_sets WHERE id=1`).run(count)
}

test('盲练按账号与原题隔离，覆盖 200 条以外、已跳过、多张重叠训练单和镜像',async t=>{
  const f=fixture(t)
  const {ctx,accounts,coach,data,store}=f
  store.catalog([asProblem(requireProblem('CF4A'),'SECRET_TITLE',800,['SECRET_TAG'])])
  data.savePractice({problemId:'CF4A',text:'二分边界 SECRET_NOTE'})
  const first=await coach.recommend({sourceId:'luogu/CF4A',blind:true})
  coach.updateSession({id:first.id,action:'skip'})
  const second=await coach.recommend({sourceId:'CF4A',blind:true})
  padSessions(f,200)
  assert.equal(coach.sessions({limit:200}).length,200)
  assert.equal(coach.sessions({limit:200}).some(s=>s.id===second.id),false)
  assert.deepEqual([...blindProblems(ctx)],['codeforces/4A'])
  assert.doesNotMatch(JSON.stringify(coach.profile()),/SECRET/)
  assert.doesNotMatch((await coach.chat({text:'列出最近的卡点笔记'})).messages.at(-1)!.content,/SECRET/)
  assert.match((await coach.chat({text:'看看这题的笔记',problemId:'CF4A'})).messages.at(-1)!.content,/盲练/)
  accounts.push({platform:'codeforces',handle:'other',hasCookie:false})
  assert.equal(blindProblems(ctx).size,0)
  assert.match(JSON.stringify(coach.profile()),/SECRET_NOTE/)
  accounts.pop()
  coach.updateSession({id:second.id,action:'finish'})
  assert.doesNotMatch(JSON.stringify(coach.profile()),/SECRET/)
  coach.updateSession({id:first.id,action:'reveal'})
  assert.match((await coach.chat({text:'列出最近的卡点笔记'})).messages.at(-1)!.content,/SECRET_NOTE/)
})

test('对话、同题提示、工具、提炼和选题请求均隔离未揭晓题目的信息，揭晓后恢复',async t=>{
  const {ctx,coach,data,store,db}=fixture(t)
  store.catalog([
    asProblem(requireProblem('CF4A'),'SECRET_TITLE',800,['SECRET_TAG']),
    asProblem(requireProblem('luogu/CF4A'),'SECRET_MIRROR',2,['SECRET_TAG']),
    asProblem(requireProblem('CF2020F'),'Visible',1500,['数学']),
    asProblem(requireProblem('CF2021F'),'SECRET_CANDIDATE',1500,['数学']),
  ])
  data.savePractice({problemId:'luogu/CF4A',text:'二分边界 SECRET_NOTE',insight:'SECRET_INSIGHT'})
  data.savePractice({problemId:'P1001',text:'PUBLIC_NOTE'})
  const memory=coach.saveMemory({content:'SECRET_MEMORY',tags:['二分查找']})
  db.prepare('UPDATE coach_memories SET source_problem_id=? WHERE id=?').run('luogu/CF4A',memory.id)
  coach.saveMemory({content:'CF4A 的 SECRET_REFERENCE'})
  coach.saveMemory({content:'PUBLIC_MEMORY'})
  ctx.model.isConfigured=()=>true
  ctx.model.run=async()=> '早先公开回复'
  await coach.chat({text:'早先的公开对话'})
  coach.setHistoryAccess({enabled:true,confirmed:true})
  ctx.model.run=async()=> 'SECRET_OLD_ANSWER'
  const old=await coach.chat({text:'闲聊一下',problemId:'codeforces/4A'})
  const set=await coach.recommend({sourceId:'CF4A',blind:true})
  await coach.recommend({sourceId:'CF2021F',blind:true})
  data.getStatement=async ({id})=>({problemId:id,text:'中性题面内容，给定两个整数并比较它们的大小。',url:'',fetchedAt:1})
  const requests:ModelRequest[]=[]
  const tools: Record<string, unknown>={}
  ctx.model.run=async req=>{
    requests.push(req)
    for(const tool of req.tools??[]) {
      const args=tool.name==='problem_history'?{id:'luogu/CF4A'}:
        tool.name==='problem_statement'?{id:'CF4A'}:
        tool.name==='read_conversation'?{messageId:old.messages[0].id}:
        tool.name==='save_memory'||tool.name==='update_memory'||tool.name==='propose_training'?undefined:
        {}
      if(!args)continue
      try { tools[tool.name]=await tool.invoke(args) }
      catch(error) { tools[tool.name]={error:String(error)} }
      if(tool.name==='catalog_search')tools.seen=await tool.invoke({seen:true})
    }
    if(req.json)return JSON.stringify({items:[{id:'codeforces/2020F',reason:'数学练习',focus:'检查',minutes:30}]})
    if(req.system.includes('JSON 对象'))return JSON.stringify({ops:[{action:'update',id:memory.id,content:'不应覆盖'}]})
    return '回复'
  }
  const brief=await coach.chat({text:'总结近期训练',action:'review'})
  assert.equal(brief.messages.at(-1)?.source,'model')
  assert.equal(requests.length,2)
  for(const name of ['training_profile','problem_history','catalog_search','search_history','search_memories']) {
    assert.ok(name in tools,name)
  }
  assert.match(JSON.stringify(tools.training_profile),/PUBLIC_NOTE/)
  assert.match(JSON.stringify(tools.problem_history),/盲练/)
  assert.doesNotMatch(JSON.stringify(tools),/SECRET|不应覆盖/)
  await coach.chat({text:'给我提示',threadId:old.thread.id,problemId:'luogu/CF4A',action:'hint'})
  assert.equal(requests.length,3)
  assert.match(requests.at(-1)!.messages.at(-1)!.content,/中性题面/)
  assert.equal(requests.at(-1)!.tools,undefined)
  await coach.recommend({blind:false})
  assert.equal(requests.length,4)
  for(const req of requests) {
    assert.doesNotMatch(JSON.stringify(req),/SECRET|不应覆盖/)
    assert.match(JSON.stringify(req),/PUBLIC_MEMORY/)
  }
  coach.updateSession({id:set.id,action:'reveal'})
  assert.ok(coach.memories().some(m=>m.content==='SECRET_MEMORY'))
  requests.length=0
  await coach.chat({text:'总结近期训练',action:'review'})
  assert.match(requests[0].system,/SECRET_NOTE/)
  assert.match(requests[0].system,/SECRET_MEMORY/)
  assert.match(JSON.stringify(tools.problem_history),/SECRET_NOTE/)
})

test('拒绝记录同时阻止补记和自动提炼，后续对话不回传被拒绝的内容',async t=>{
  const {coach,ctx,data}=fixture(t)
  ctx.model.isConfigured=()=>true
  const calls:ModelRequest[]=[]
  ctx.model.run=async req=>{calls.push(req);return '{"ops":[{"action":"add","content":"不该保存"}]}'}
  for(const phrase of ['别记','不要保存','不需要记录','不要把这次复盘写入长期记忆','请勿提炼','不用帮我记卡点','不要存入记忆']) {
    const log=await coach.chat({text:'CF4A 复盘：二分边界卡住了 PRIVATE，这次'+phrase})
    assert.equal(log.messages.at(-1)?.practiceId,undefined)
    assert.equal(log.messages.at(-1)?.memoryUpdates,undefined)
    await coach.chat({threadId:log.thread.id,text:'我们聊聊天'})
    assert.doesNotMatch(JSON.stringify(calls.at(-1)),/PRIVATE/)
  }
  await coach.chat({text:'CF4A 不要记录我卡在特判'})
  assert.equal(data.snapshot().practices.length,0)
  assert.equal(coach.memories().length,0)
  assert.equal(calls.some(req=>req.messages.some(m=>m.content.includes('长期记忆提炼器'))),false)
})

test('自动提炼途中发生的手动编辑和删除优先，包括同一秒内的修改与尝试重新添加',async t=>{
  const {coach,ctx}=fixture(t)
  const memory=coach.saveMemory({content:'原始记忆'})
  ctx.model.isConfigured=()=>true
  coach.setHistoryAccess({enabled:true,confirmed:true})
  for(const mode of ['edit','delete']){
    ctx.model.run=async()=> '早先回复'
    const prior=await coach.chat({text:'先聊一句'})
    const sourceId=prior.messages[0].id
    let changed=false
    ctx.model.run=async req=>{
      if(!req.system.includes('JSON 对象'))return '模型复盘'
      if(mode==='edit')coach.saveMemory({id:memory.id,content:'手工修改'})
      else coach.deleteMemory({id:memory.id})
      changed=true
      return JSON.stringify({ops:[
        {action:'update',id:memory.id,content:'过期结果',sourceMessageIds:[sourceId]},
        {action:'add',content:'原始记忆',sourceMessageIds:[sourceId]},
      ]})
    }
    const result=await coach.chat({text:'总结近期训练',action:'review'})
    assert.ok(changed)
    assert.equal(result.messages.at(-1)?.memoryUpdates,undefined)
    assert.deepEqual(coach.memories().map(m=>m.content),mode==='edit'?['手工修改']:[])
  }
})

test('同批提炼 update、add 和多个更新之间去重，不覆盖另一个条目',async t=>{
  const {coach,ctx}=fixture(t)
  const a=coach.saveMemory({content:'第一条'}), b=coach.saveMemory({content:'第二条'})
  coach.setHistoryAccess({enabled:true,confirmed:true})
  ctx.model.isConfigured=()=>true
  ctx.model.run=async()=> '早先回复'
  const prior=await coach.chat({text:'早先的公开对话'})
  const sourceId=prior.messages[0].id
  ctx.model.run=async req=>req.system.includes('JSON 对象') ? JSON.stringify({ops:[
    {action:'update',id:a.id,content:'第二条',sourceMessageIds:[sourceId]},
    {action:'update',id:a.id,content:'二分时手动推演相邻边界',sourceMessageIds:[sourceId]},
    {action:'add',content:'二分时手动推演相邻边界。',sourceMessageIds:[sourceId]},
    {action:'update',id:b.id,content:'二分时手动推演相邻边界',sourceMessageIds:[sourceId]},
    {action:'update',id:a.id,content:'重复更新',sourceMessageIds:[sourceId]},
  ]}) : '模型复盘'
  const log=await coach.chat({text:'总结近期训练',action:'review'})
  assert.equal(log.messages.at(-1)?.memoryUpdates?.length,1)
  assert.equal(coach.memories().find(m=>m.id===a.id)?.content,'二分时手动推演相邻边界')
  assert.equal(coach.memories().find(m=>m.id===b.id)?.content,'第二条')
})

test('盲练创建竞态下丢弃旧复盘回复且不写长期记忆', async (t) => {
  const { ctx, coach, data } = fixture(t)
  data.savePractice({ problemId: 'CF4A', text: 'OLD_MARKER' })

  const beforeMemories = structuredClone(coach.memories())
  let calls = 0

  ctx.model.isConfigured = () => true
  ctx.model.run = async () => {
    calls += 1
    if (calls === 1) {
      await coach.recommend({ sourceId: 'CF4A', blind: true })
    }
    return 'OLD_MARKER'
  }

  const res = await coach.chat({ text: '分析最近训练', action: 'review' })
  const last = res.messages.at(-1)

  assert.equal(calls, 1)
  assert.deepEqual(coach.memories(), beforeMemories)
  assert.ok(last)
  const text = `${last.content}\n${last.notice ?? ''}`
  assert.doesNotMatch(text, /OLD_MARKER/)
  assert.match(text, /重试|盲练/)
})

test('盲练屏蔽创建前未绑定题号的旧模型回复，聊天原文保留，揭晓后可继续使用',async t=>{
  const {coach,ctx,data}=fixture(t)
  data.savePractice({problemId:'CF4A',text:'TEMP_PRIVATE'})
  const requests:ModelRequest[]=[]
  ctx.model.isConfigured=()=>true
  ctx.model.run=async req=>{
    if(req.system.includes('JSON 对象'))return '{"ops":[]}'
    requests.push(req)
    return requests.length===1?'复盘曾经引用过 TEMP_PRIVATE':'新的回复'
  }
  const {thread}=await coach.chat({text:'总结近期训练',action:'review'})
  const set=await coach.recommend({sourceId:'luogu/CF4A',blind:true})
  const log=await coach.chat({threadId:thread.id,text:'接着聊聊'})
  assert.equal(requests.length,2)
  assert.match(log.messages[1].content,/TEMP_PRIVATE/)
  assert.doesNotMatch(JSON.stringify(requests[1].messages),/TEMP_PRIVATE/)
  coach.updateSession({id:set.id,action:'reveal'})
  await coach.chat({threadId:thread.id,text:'继续聊聊'})
  assert.match(JSON.stringify(requests[2].messages),/TEMP_PRIVATE/)
})

for (const remove of [false, true]) {
  test(`${remove ? '删除' : '修改'}原始卡点后，旧版复盘内容不再写入长期记忆`, async (t) => {
    const { data, coach, ctx, events } = fixture(t)
    ctx.revision = () => events.filter((x) => x === 'data').length
    const note = data.savePractice({ problemId: 'CF4A', text: '原文' })
    let revised = false
    ctx.model.isConfigured = () => true
    coach.setHistoryAccess({ enabled: true, confirmed: true })
    ctx.model.run = async () => '先聊一句'
    const prior = await coach.chat({ text: '先聊一句' })
    const sourceId = prior.messages[0].id
    ctx.model.run = async (req) => {
      if (!req.system.includes('JSON 对象')) return '复盘内容'
      coach.revise(remove ? {id:note.id, remove:true} : {id:note.id, text:'已更正'})
      revised = true
      return JSON.stringify({ops:[{action:'add',content:'旧版本的卡点',sourceMessageIds:[sourceId]}]})
    }
    const log = await coach.chat({ text: '总结近期训练', action: 'review' })
    assert.equal(revised, true)
    assert.equal(data.snapshot().practices[0]?.text, remove ? undefined : '已更正')
    assert.deepEqual(coach.memories(), [])
    assert.equal(log.messages.at(-1)?.memoryUpdates, undefined)
  })
}
