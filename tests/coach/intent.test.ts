// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {routeTurn} from '../../src/coach/intent'
import {declinesRecording,explicitProblems} from '../../src/coach/language'
import {fixture} from '../fixture'
import {asProblem,requireProblem} from '../../src/data/identity'
import type {ModelRequest} from '../../src/shared/core'

function connect({ctx,data,store}:ReturnType<typeof fixture>) {
  store.catalog([
    asProblem(requireProblem('CF4A'),'Watermelon',800,['数学']),
    asProblem(requireProblem('CF2020A'),'Another problem',1000,['数学']),
    asProblem(requireProblem('CF2021B'),'Binary search',1200,['二分查找']),
  ])
  const calls:ModelRequest[]=[]
  data.getStatement=async ({id})=>({problemId:id,url:'',text:'来自原站的题面 '+id,fetchedAt:1})
  ctx.model.isConfigured=()=>true
  ctx.model.run=async req=>{
    calls.push(req)
    if(req.json){
      const payload=JSON.parse(req.messages.at(-1)!.content)
      return JSON.stringify({items:payload.candidates.slice(0,payload.count).map(({id}:{id:string})=>
        ({id,reason:'同类题',focus:'复核',minutes:30}))})
    }
    if(req.system.includes('JSON 对象'))return '{"ops":[]}'
    return req.system.includes('用户明确要求讲解')?'模型讲解':'模型回复'
  }
  return calls
}

test('求提示、讲解和从提示切到讲解不建单、不补记且明确读取对应题面',async t=>{
  const f=fixture(t), calls=connect(f)
  const {coach,data}=f
  for(const [text,explain] of [
    ['CF4A 我卡在最后一步，给我一点提示，别直接给题解',false],
    ['我不会做这道原题，求个提示',false],
    ['给我讲解一下这道原题',true],
    ['这道题怎么做？',false],
    ['CF4A 我卡住了，能给个思路吗？',false],
    ['先不要讲解，只给我一个小提示',false],
    ['不用提示了，直接讲一下这道题的完整思路',true],
    ['别再提示我了，直接把这道题讲透吧',true],
  ] as const){
    calls.length=0
    const log=await coach.chat({problemId:'codeforces/4A',text})
    const msg=log.messages.at(-1)!
    assert.equal(msg.session,undefined,text)
    assert.equal(msg.practiceId,undefined,text)
    assert.equal(msg.source,'model',text)
    assert.match(calls[0].messages.at(-1)!.content,/来自原站的题面 codeforces\/4A/,text)
    assert.match(calls[0].system,explain?/用户明确要求讲解/:/防剧透提示模式/,text)
  }
  assert.equal(coach.sessions().length,0)
  assert.equal(data.snapshot().practices.length,0)
})

test('原题链接、耗时、卡点检索和总结只读，匹配新题号且离线也可查询',async t=>{
  const {coach,data}=fixture(t)
  data.savePractice({problemId:'CF4A',text:'奇偶特判',minutes:23})
  const first=await coach.chat({text:'帮我查一下 CF4A 原题链接',problemId:'luogu/P1001'})
  assert.match(first.messages.at(-1)!.content,/codeforces.com\/contest\/4\/problem\/A/)
  assert.equal(first.thread.problemId,'codeforces/4A')
  for(const [text,re] of [
    ['把原题的链接给我',/codeforces.com/],
    ['这道原题我上次做了多久？',/23\s*分钟/],
    ['帮我查查原题的耗时',/23\s*分钟/],
    ['能帮我找一下我之前做这道题记的笔记吗',/奇偶特判/],
    ['帮我看看我上次卡在哪，查一下之前的记录',/奇偶特判/],
    ['检索一下我写过的 CF4A 卡点',/奇偶特判/],
    ['给我总结一下最近做题的情况',/练过|提交/],
  ] as const) {
    const msg=(await coach.chat({text,threadId:first.thread.id})).messages.at(-1)!
    assert.equal(msg.session,undefined,text)
    assert.equal(msg.practiceId,undefined,text)
    assert.match(msg.content,re,text)
  }
  assert.equal(data.snapshot().practices.length,1)
  assert.equal(coach.sessions().length,0)
})

test('否定重做、问句和复盘不触发任何选题，明示的同类题走模型且排除源题',async t=>{
  const f=fixture(t), calls=connect(f)
  const {coach,data}=f
  for(const text of [
    '不要重做原题 CF4A','我不想再做这道原题','先别给我重做 CF4A','不要再给我安排重做这道题了',
    '我上次重做原题花了多长时间？','帮我总结一下这道题的卡点','这道原题需要重做吗？',
    '你选这道题的依据是什么？我先了解下，不用帮我记卡点。',
    '为什么这次会给我挑这几道题？说说理由，先别建训练单。',
    '今天不想回头重做，先别给我安排练习',
    '不要把这道题再考一次',
    '这道区间题能做出来但实现偏慢，你觉得推荐安排重做吗？',
    '为了巩固图遍历模板，把这类原题加进重做清单里合不合适？',
    '我想看看我以前写过的题目笔记','给我查一下原题链接','帮我复盘这道原题',
  ]) {
    const msg=(await coach.chat({text,problemId:'codeforces/4A'})).messages.at(-1)!
    assert.equal(msg.session,undefined,text)
    assert.equal(msg.practiceId,undefined,text)
  }
  assert.equal(coach.sessions().length,0)
  assert.equal(data.snapshot().practices.length,0)
  assert.equal(calls.some(req=>req.json),false)
  for(const text of ['不要重做原题，给我一道同类题','来道跟 CF4A 类似的题','换一道同类型的练练']){
    const msg=(await coach.chat({text,problemId:'codeforces/4A',blind:false})).messages.at(-1)!
    assert.equal(msg.session?.mode,'model',text)
    assert.equal(msg.session.items[0].id,'codeforces/2020A',text)
    assert.equal(msg.source,'model')
    assert.equal(msg.session.blind,false)
    const payload=JSON.parse(calls.at(-1)!.messages.at(-1)!.content)
    assert.ok(payload.candidates.every((p:{id:string})=>p.id!=='codeforces/4A'))
  }
})

test('本地按题号重做与再考一次可用，切换题号后不复用旧关联',async t=>{
  const {coach,data}=fixture(t)
  const first=await coach.chat({text:'重做原题 CF4A',problemId:'luogu/P1001',blind:false})
  assert.equal(first.messages.at(-1)?.session?.items[0].id,'codeforces/4A')
  for(const text of ['把这道题再考我一次','再考一次','再做一遍这个原题','重新做一下这题']){
    const msg=(await coach.chat({text,threadId:first.thread.id})).messages.at(-1)!
    assert.equal(msg.session?.mode,'local',text)
    assert.equal(msg.source,'local',text)
    assert.equal(msg.session.items[0].id,'codeforces/4A',text)
  }
  const next=await coach.chat({text:'P1001 我卡在输入输出',threadId:first.thread.id,problemId:'codeforces/4A',action:'note'})
  assert.equal(next.thread.problemId,'luogu/P1001')
  assert.equal(data.snapshot().practices[0]?.problemId,'luogu/P1001')
})

test('自然语言推荐 VP，退出或转单题后不沿用 VP 上下文',async t=>{
  const f=fixture(t)
  const {coach}=f
  for(const text of ['帮我推荐一场不超过120分钟的VP','能不能帮我找个VP','帮我推荐一场两小时以内的 CF VP','我想打场 ABC 虚拟参赛，帮我挑一个','来一场 AtCoder 的 VP 吧']){
    const msg=(await coach.chat({text})).messages.at(-1)!
    assert.ok(msg.contest,text)
    assert.equal(msg.session,undefined)
    assert.equal(msg.practiceId,undefined)
  }
  const start=await coach.chat({text:'挑一场 ABC 的 VP'})
  assert.ok(start.thread.vpId)
  const next=await coach.chat({text:'退出 VP，给我重做 CF4A',threadId:start.thread.id,vpId:start.thread.vpId})
  assert.equal(next.thread.vpId,undefined)
  assert.equal(next.messages.at(-1)?.session?.mode,'local')
  connect(f)
  const ordinary=await coach.chat({text:'先不打 VP 了，给我推荐一道数学题',vpId:'abc345'})
  assert.equal(ordinary.thread.vpId,undefined)
  assert.equal(ordinary.messages.at(-1)?.session?.mode,'model')
})

test('复合语句优先执行用户实际请求，区分已完成的经历和下一步指令',()=>{
  const examples=[
    ['给我推荐一道你觉得合适的题','recommend'],
    ['帮我找一场合适的 VP 可以吗','vp'],
    ['推荐我重做吗','summary'],
    ['重刷这题好吗','summary'],
    ['我推了好久还是卡在关键地方想不通，别直接讲完，先给点小提示吧。','hint'],
    ['别给提示了，我还是没头绪，直接把完整讲解给我吧。','explain'],
    ['我想把这道原题再考一次，先不看答案自己重做。','retest'],
    ['我刚做完这题，中间一直漏了边界特判，记一笔吧。','note'],
    ['暂时不想听完整解法，给我指个大方向就行。','hint'],
    ['我想打场模拟赛练手速，挑一套合适的套题给我吧。','vp'],
    ['这道原题不用再刷，排除掉它，推一道同类型题吧。','similar'],
    ['算了，这道题我先不重刷了，暂时也不用帮我推题。','decline'],
    ['这道题的切入点我有点找不准，能不能稍微提醒我一句。','hint'],
    ['这道题的正解和复杂度证明我都要听，展开说说吧。','explain'],
    ['做完了，给我做个简短的赛后复盘和易错点汇总。','summary'],
    ['换道和这题思路差不多的题给我做，别给我原题。','similar'],
    ['过段时间了，我想独立把那道原题再测验一次。','retest'],
    ['帮我拉一场带倒计时的虚拟参赛吧。','vp'],
    ['刚才的虚拟参赛我已经退出来了，帮我挑一道新题。','recommend'],
    ['这题不用你再安排练习了，我前几天其实已经独立写完并且 AC 过了。','note'],
    ['我还以为是我想练的图论题，这题我就先不选了。','decline'],
    ['听完提示更懵了，从头到尾给我详细拆解一下这题怎么做。','explain'],
    ['别急着出新提示，先检索一下我上次针对 CF 1600B 写过哪些避坑记录。','notes'],
    ['不用换新题，还是用当前这道题再测我一遍。','retest'],
    ['这道 P1001 我上周五晚上自己刷了四十分钟做出来过。','note'],
    ['这道题今天真不想碰它，直接取消吧。','decline'],
    ['我觉得不太合适，就不选这道题了。','decline'],
    ['有没有和 AtCoder ABC328D 差不多的题','similar'],
    ['我今天重写了一遍，终于顺利通过了，帮我记录一下。','note'],
  ]
  for(const [text,kind] of examples)assert.equal(routeTurn(text).intent,kind,text)
})

test('拒绝记忆的范围和算法讨论中的否定句可区分',()=>{
  for(const text of ['这次无须归档','这条先不记了','我不希望这段对话被记住','请勿将这次对话写入长期记忆','只聊不存','本轮不需要记录我的卡点']) {
    assert.equal(declinesRecording(text),true,text)
  }
  for(const text of ['我不记得上次的思路','不要忘记初始化','这里变量不存在','这段代码不用保存中间结果也能算','请记录我不会做这题','别忘了帮我提炼这个解题套路']) {
    assert.equal(declinesRecording(text),false,text)
  }
})

test('题号、短别名和完整链接按原题合并，保留用户指定的镜像', () => {
  const cases: [string[], string[]][] = [
    [['codeforces/4A', 'CF 4 A', 'https://codeforces.com/problemset/problem/4/A'], ['codeforces/4A']],
    [['luogu/CF4A', 'https://www.luogu.com.cn/problem/CF4A'], ['luogu/CF4A']],
    [['abc300_d', 'ABC300 D', 'https://atcoder.jp/contests/abc300/tasks/abc300_d'], ['atcoder/abc300_d']],
    [['AT_abc300_d', 'luogu/AT_abc300_d', 'https://www.luogu.com.cn/problem/AT_abc300_d'], ['luogu/AT_abc300_d']],
    [['atcoder/dp_a', 'dp_a', 'https://atcoder.jp/contests/dp/tasks/dp_a'], ['atcoder/dp_a']],
    [['P1001', '洛谷 P1001', 'https://www.luogu.com.cn/problem/P1001'], ['luogu/P1001']],
    [['codeforces/4A luogu/CF4A', 'luogu/CF4A codeforces/4A'], ['luogu/CF4A']],
    [['abc300_d luogu/AT_abc300_d', 'luogu/AT_abc300_d abc300_d'], ['luogu/AT_abc300_d']],
    [['2h', '30min', '1200 分'], []],
  ]
  for (const [inputs, expected] of cases) {
    for (const text of inputs) assert.deepStrictEqual(explicitProblems(text), expected, text)
  }
})

test('自然语言中的题数与题型、时长和难度分开识别',async t=>{
  const f=fixture(t)
  connect(f)
  for(const text of ['给我选两道数学题','推荐 2 道 CF 数学题','给我两道 900 左右的数学题']){
    const msg=(await f.coach.chat({text,blind:false})).messages.at(-1)!
    assert.equal(msg.session?.items.length,2,text)
  }
})

test('退出 VP 与否定时长、礼貌问句分开判定',()=>{
  for(const text of ['这把 VP 不打了，退吧','虚拟参赛别继续了','帮我把虚参退了，不想打','退出吧，我不想再 VP 了']){
    assert.equal(routeTurn(text).exitVP,true,text)
  }
  for(const text of ['帮我推荐一场不超过120分钟的VP','能不能帮我找个VP','别退，这场虚拟参赛我还没打完','虚参先别关，我不急着结束']){
    assert.equal(routeTurn(text).exitVP,false,text)
  }
})
