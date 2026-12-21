// SPDX-License-Identifier: GPL-3.0-only
import {setTimeout as delay} from 'node:timers/promises'
import pkg from '../../package.json' with {type:'json'}

export type Fetcher=(url:string, init?:RequestInit)=>Promise<Response>
const limits:Record<string,number>={
  'codeforces.com':2100,'kenkoooo.com':1100,'atcoder.jp':1500,'www.luogu.com.cn':3600
}
const allowedLinks=new Set(['codeforces.com','atcoder.jp','www.luogu.com.cn','luogu.com.cn'])
export function externalLink(raw:string) {
  let url:URL
  try {url=new URL(raw)} catch { throw new Error('题目或比赛链接无效。') }
  if(url.protocol!=='https:' || !allowedLinks.has(url.hostname) || url.port || url.username || url.password ||
      !/^\/(?:contest[s]?|gym|problemset|problem|record|user[s]?|profile|blog|submissions?)(?:\/|$)/.test(url.pathname))
    throw new Error('仅允许打开已支持的 OJ 页面。')
  return url.href
}

function redirectError(host:string) {
  if(host==='www.luogu.com.cn')
    return new Error('洛谷要求页面跳转，已停止请求。请在浏览器确认已登录且能查看提交记录，再更新 Cookie。')
  if(host==='atcoder.jp')return new Error('AtCoder 要求页面跳转，请检查登录状态或更新 Cookie。')
  return new Error(host+' 要求页面跳转，请稍后再试。')
}

// Sync errors are persisted. Only expose known network codes, never raw messages.
function connectionError(host:string,err:unknown) {
  const message=err instanceof Error?err.message:''
  const code=message.match(/\bnet::(ERR_[A-Z0-9_]+)\b/)?.[1]
  switch(code) {
    case 'ERR_PROXY_CONNECTION_FAILED': case 'ERR_TUNNEL_CONNECTION_FAILED':
    case 'ERR_NO_SUPPORTED_PROXIES':
      return new Error(`无法通过系统代理连接 ${host}（${code}），请检查代理是否可用。`)
    case 'ERR_NAME_NOT_RESOLVED': case 'ERR_DNS_TIMED_OUT':
      return new Error(`无法解析 ${host}（${code}），请检查 DNS 设置。`)
    case 'ERR_CERT_AUTHORITY_INVALID': case 'ERR_CERT_COMMON_NAME_INVALID':
    case 'ERR_CERT_DATE_INVALID': case 'ERR_SSL_PROTOCOL_ERROR':
      return new Error(`与 ${host} 的安全连接失败（${code}），请检查系统时间和证书。`)
    case 'ERR_CONNECTION_TIMED_OUT': case 'ERR_TIMED_OUT':
      return new Error(`连接 ${host} 超时（${code}），请稍后再试。`)
    case 'ERR_CONNECTION_RESET': case 'ERR_CONNECTION_REFUSED': case 'ERR_INTERNET_DISCONNECTED':
      return new Error(`无法连接 ${host}（${code}），请检查网络或代理设置。`)
    default:
      return new Error('暂时无法连接 '+host+'，请检查网络或代理设置。')
  }
}

// Bounded, per-site throttling. Never share browser cookies, follow login redirects
// with a manually supplied cookie, or log the URL or response body.
export function ojRequests(transport:Fetcher,signal?:AbortSignal,intervals=limits):Fetcher {
  const next = new Map<string,number>()
  return async (raw,init)=>{
    const url=new URL(raw)
    const host=url.hostname
    if(url.protocol!=='https:'||url.username||url.password||url.port||!Object.hasOwn(limits,host)||
      (init?.method??'GET')!=='GET') throw new Error('已拒绝不支持的 OJ 请求。')
    const headers=new Headers(init?.headers)
    if(headers.has('authorization') || headers.has('proxy-authorization') ||
       (headers.has('cookie') && host!=='atcoder.jp' && host!=='www.luogu.com.cn'))
      throw new Error('无法向该站点发送登录信息。')
    // Luogu can redirect Electron's default browser UA back to the same record URL.
    if(host==='www.luogu.com.cn')headers.set('User-Agent','ACM-PvP/'+pkg.version)
    const stop=AbortSignal.any([signal,init?.signal].filter((s):s is AbortSignal=>!!s))
    for(let attempt=0;;attempt++){
      if(stop.aborted)throw new Error('请求已取消。')
      const slot=Math.max(next.get(host)??0,Date.now())
      next.set(host,slot+(intervals[host]??0))
      if(slot>Date.now()) await delay(slot-Date.now(),undefined,{signal:stop})
        .catch(()=>{throw new Error('请求已取消。')})
      const timeout=AbortSignal.timeout(45_000)
      let response:Response
      try {
        response=await transport(url.href,{
          method:'GET',headers,redirect:'manual',credentials:'omit',cache:'no-store',signal:AbortSignal.any([stop,timeout])
        })
      } catch(err) {
        if(stop.aborted)throw new Error('请求已取消。')
        if(timeout.aborted)throw new Error('原站请求超时，请稍后再试。')
        // Electron rejects manual redirects, whereas other fetch implementations return 3xx.
        if(err instanceof Error && err.message==='Redirect was cancelled')throw redirectError(host)
        if(attempt)throw connectionError(host,err)
        continue
      }
      const redirect=response.status>=300 && response.status<400
      const retry=!attempt && [502,503,504].includes(response.status)
      if(!redirect && !retry && response.status!==429)return response
      await response.body?.cancel().catch(()=>{})
      if(redirect)throw redirectError(host)
      if(response.status===429) {
        next.set(host,Math.max(next.get(host)??0,Date.now()+60_000))
        throw new Error('原站请求过于频繁，请稍后再试。')
      }
    }
  }
}
