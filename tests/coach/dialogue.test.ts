// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../fixture'
import {declinesRecording, explicitProblems} from '../../src/coach/language'
import {invoke,simulate} from './modelFixture'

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

test('任何聊天都把原文交给模型，没有关键词动作或本地简报',async t=>{
  const f=fixture(t)
  const {coach,data}=f
  const calls=simulate(f,async ()=>'模型自行决定')
  const examples=['帮我记卡点，我这次在二分边界卡了半个小时','查笔记','看训练简报','重做 CF4A',
    '再考一次','给我提示','讲解题面','推荐 VP','  我只是说下次再挑题，别现在出题\n这次先聊聊。  ']
  for (const text of examples) {
    const log=await coach.chat({text,problemId:'luogu/P1470'})
    assert.equal(log.messages.at(-1)?.content,'模型自行决定')
    assert.equal(calls.at(-1)?.messages.at(-1)?.content,text)
    assert.equal(calls.at(-1)?.messages.length,1)
  }
  assert.equal(calls.length,examples.length)
  assert.equal(coach.sessions().length,0)
  assert.equal(data.snapshot().practices.length,0)
  assert.equal(coach.memories().length,0)
  f.ctx.model.run=async()=>{throw new Error('provider error')}
  const result=(await coach.chat({text:'看简报'})).messages.at(-1)!
  assert.match(result.content,/模型未能/)
  assert.doesNotMatch(result.content,/简报|共.*次提交/)
})

test('明确点击提示和讲解时附加题面，普通聊天由模型选择题面工具', async t=>{
  const f=fixture(t)
  let fetched=0
  f.data.getStatement=async({id})=>({problemId:id,text:'手工模拟题面'+ ++fetched,url:'',fetchedAt:1})
  const answers:unknown[]=[]
  const calls=simulate(f,async req=>{
    if(req.messages.at(-1)?.content==='这题怎么做') answers.push(await invoke(req,'problem_statement',{id:'CF4A'}))
    return '讨论一下'
  })
  for (const action of ['hint','explain'] as const) {
    await f.coach.chat({text:'帮我看看',action,problemId:'CF4A'})
    assert.match(calls.at(-1)!.messages.at(-1)!.content,/手工模拟题面/)
  }
  await f.coach.chat({text:'这题怎么做',problemId:'CF4A'})
  assert.equal(fetched,3)
  assert.match(JSON.stringify(answers),/手工模拟题面3/)
  assert.equal(f.coach.sessions().length,0)
})
