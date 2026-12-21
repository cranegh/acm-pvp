// SPDX-License-Identifier: GPL-3.0-only
import {load} from 'cheerio'
import type {AppContext} from '../shared/core'
import type {Problem, Statement} from './api'
import {problemRef} from './identity'

export function problemText(input:string,platform:Problem['platform']) {
  if (platform==='luogu') {
    const data=JSON.parse(input)
    const problem=data?.data?.problem ?? data?.currentData?.problem
    const content=problem?.content ?? problem?.contenu
    const samples=Array.isArray(problem?.samples) ? problem.samples.slice(0,8).filter(Array.isArray)
      .map(([a,b]:[string,string])=>`输入\n${a}\n输出\n${b}`) : []
    return [content?.background,content?.description,content?.formatI,content?.formatO,...samples,content?.hint]
      .filter(p=>typeof p==='string'&&p.trim()).join('\n\n').trim()
  }
  const $=load(input)
  $('script,style,iframe,button,.copy,.input-output-copier,.lang-ja + .lang-en ~ .lang-ja').remove()
  const root=platform==='codeforces' ? $('.problem-statement').first() :
    ($('#task-statement .lang-en').length ? $('#task-statement .lang-en') : $('#task-statement')).first()
  root.find('br').replaceWith('\n')
  root.find('img').each((_,n)=>{$(n).replaceWith($('<span>').text('['+($(n).attr('alt')||'图示见原站')+']'))})
  root.find('var').each((_,n)=>{$(n).replaceWith($('<span>').text('$'+$(n).text()+'$'))})
  root.find('p,div,li,pre,h2,h3,section,tr').after('\n')
  return root.text().replaceAll('$$$',()=>'$').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
}

export async function statement(ctx:AppContext,p:Problem):Promise<Statement> {
  // Reconstruct the OJ link even for data restored from a backup.
  const ref=problemRef(p.platform,p.key,p.contestId??undefined)
  if(!ref) throw new Error('无法识别题目编号。')
  const headers:Record<string,string>=p.platform==='luogu' ? {'x-lentille-request':'content-only'} : {}
  const res=await ctx.fetch(ref.url, {headers})
  if(!res.ok)throw new Error(`原站未能提供题面（HTTP ${res.status}），可以直接粘贴题面。`)
  const input=await res.text()
  let text=''
  try {text=problemText(input,p.platform)} catch { /* No supported statement in the response. */ }
  if(text.length<15)throw new Error('原站未返回可识别的题面，请打开原题或把题面粘贴给教练。')
  if(text.length>80_000)text=text.slice(0,80_000)+'\n[后续内容请查看原题]'
  return {problemId:p.id,url:ref.url,text,fetchedAt:Math.floor(Date.now()/1000)}
}

