// SPDX-License-Identifier: GPL-3.0-only
import type {AppContext} from '../shared/core'
import type {Submission} from '../data/api'
import type {VPPlatform} from './api'
import {atOwnRow,parseAtBoard} from './atcoder'
import {cfOwnRow,parseCFBoard,reconstructCF} from './codeforces'
import {contestOf,normalize,object,parseJson, type Board,type Personal} from './domain'
export {suggest} from './suggest'

async function json(ctx:AppContext,url:string,auth=false):Promise<unknown> {
  const cookie = auth ? ctx.cookie('atcoder') : ''
  const res = await ctx.fetch(url,cookie ? {headers:{Cookie:cookie}} : undefined)
  if (auth && (res.status>=300 && res.status<=403 || res.headers.get('content-type')?.includes('text/html'))) {
    throw new Error('AtCoder 榜单需要登录。请在设置中更新 Cookie，或导入登录后下载的榜单。')
  }
  if(!res.ok) throw new Error(`原站榜单请求失败（HTTP ${res.status}）。`)
  return parseJson(await res.text())
}

export async function fetchBoard(ctx:AppContext, platform:VPPlatform,contestId:string,account:string,duration:number):Promise<Board> {
  const id=contestOf(platform,contestId)
  if (platform==='codeforces') {
    // Regular rounds only accept anonymous contestId. Never send unofficial flags.
    const url='https://codeforces.com/api/contest.'
    const input = await json(ctx,url+'standings?contestId='+id)
    const ratings = await json(ctx,url+'ratingChanges?contestId='+id)
    return parseCFBoard(input,ratings,id,account)
  }
  const url='https://atcoder.jp/contests/'+id
  const board = await json(ctx,url+'/standings/json',true)
  const results = await json(ctx,url+'/results/json').catch(()=>undefined)
  const first = Array.isArray(results) && results[0]?.EndTime
  const end = first ? Date.parse(first)/1000 : NaN
  // Use an independent contest duration, if available, to check the user's entry.
  const meta = await atContest(ctx,id)
  const parsed=parseAtBoard(board,id,account,meta?.duration ?? duration,meta?.start ?? (Number.isFinite(end)?end-duration:0),results)
  if(parsed.ownOfficial)parsed.officialResult=atOwnRow(board,parsed,account)??undefined
  return parsed
}

const atMeta=new Map<string,{duration:number;start:number}>()
async function atContest(ctx:AppContext,id:string) {
  if (!atMeta.size) {
    try {
      const rows=await json(ctx,'https://kenkoooo.com/atcoder/resources/contests.json')
      if(Array.isArray(rows))for(const r of rows) if(/^abc\d+$/.test(r?.id) &&
        Number.isInteger(r.duration_second)&&Number.isInteger(r.start_epoch_second)) {
        atMeta.set(r.id,{duration:r.duration_second,start:r.start_epoch_second})
      }
    } catch { /* Fall back to the recorded original duration. */ }
  }
  return atMeta.get(id)
}

export function importBoard(text:string, platform:VPPlatform, contestId:string, account:string, duration:number):Board {
  const input=object(parseJson(text))
  if(platform==='codeforces') {
    return parseCFBoard(input.standings??input,input.ratingChanges??[],contestId,account)
  }
  return parseAtBoard(input.standings??input,contestId,account,duration,0,input.results)
}

export async function ownResult(ctx:AppContext,board:Board,account:string,start:number,submissions:Submission[],virtualJson?:string):Promise<Personal|null> {
  if (virtualJson) {
    const input=parseJson(virtualJson)
    const result=board.platform==='atcoder' ? atOwnRow(input,board,account) : cfOwnRow(input,board,account,start)
    if(!result) throw new Error('导入的虚拟榜中没有找到本账号的最终结果，请检查场次和开始时间。')
    return result
  }
  if (board.platform==='atcoder') {
    const id=contestOf('atcoder',board.contestId)
    if(ctx.accounts().find(a=>a.platform==='atcoder')?.handle!==account) return null
    const remote=await json(ctx,`https://atcoder.jp/contests/${id}/standings/virtual/json`,true)
    return atOwnRow(remote,board,account)
  }
  const attempts=submissions.filter(s=>s.platform==='codeforces'&&normalize(s.account)===normalize(account)&&
    s.contestId===board.contestId&&s.participantType==='VIRTUAL'&&s.startTimeSeconds===start&&s.submittedAt<start+board.durationSeconds)
  if (!attempts.length) return null
  return reconstructCF(board,attempts.map(s=>{
    const elapsed=s.submittedAt-start
    if(s.relativeTimeSeconds!==null && Math.abs(s.relativeTimeSeconds-elapsed)>1)throw new Error('提交时间与虚拟赛的计时冲突，请导入原站成绩。')
    return {id:s.externalId,index:s.key.slice(board.contestId.length),elapsed,verdict:s.verdict}
  }))
}

