// SPDX-License-Identifier: GPL-3.0-only
// CF numeric-index split and Luogu mirror rules adapted from ICPC Workbench,
// 5e126d1 (server/src/adapters/problemKey.ts and server/src/problems/identity.ts).
import type { Platform } from '../shared/types'
import type { Problem } from './api'

export type ProblemRef = Pick<Problem, 'id' | 'platform' | 'key' | 'url' | 'canonicalId' | 'contestId'>
export const PLATFORMS: Platform[] = ['codeforces', 'atcoder', 'luogu']
export const PLATFORM_NAMES: Record<Platform, string> = {codeforces: 'Codeforces', atcoder: 'AtCoder', luogu: '洛谷'}

function cfRef(contest: string, index: string): ProblemRef | null {
  if (!/^[1-9]\d{0,8}$/.test(contest) || !/^[a-z\d]{1,10}$/i.test(index)) return null
  const key = contest + index.toUpperCase()
  const id = 'codeforces/' + key
  const source = Number(contest) >= 100000 ? 'gym' : 'contest'
  return {
    id, key, platform: 'codeforces', canonicalId: id, contestId: contest,
    url: 'https://codeforces.com/' + source + '/' + contest + '/problem/' + index.toUpperCase(),
  }
}

export function cfProblem(raw: string, contest?: string): ProblemRef | null {
  const key = raw.replace(/^(?:cf|codeforces)\s*/i, '').trim()
  if (contest && /^\d+$/.test(contest) && key.startsWith(contest)) return cfRef(contest, key.slice(contest.length))
  // E.g. 92101 denotes contest 921, problem 01. Most indices start with a letter.
  const m = /^(\d{1,9})[ _./-]?([a-z][\da-z]{0,9})$/i.exec(key)
    ?? /^(\d{1,9})[ _./-]?(\d{2})$/.exec(key)
  return m ? cfRef(m[1], m[2]) : null
}

export function atProblem(raw: string, contest?: string): ProblemRef | null {
  let key = raw.trim().toLowerCase()
  const short = /^(a(?:bc|rc|gc|hc))\s*[-_/ ]?(\d{1,4})[ ._/-]?([a-z]{1,2}\d?|\d{1,2})$/i.exec(key)
  if (short) key = short[1] + short[2].padStart(3, '0') + '_' + short[3]
  if (!/^[a-z0-9][a-z0-9_-]{1,99}$/.test(key)) return null
  const prefix = key.includes('_') ? key.slice(0, key.lastIndexOf('_')) : key.match(/^(joi\d+ho)\d+$/)?.[1]
  const contestId = (contest || prefix)?.toLowerCase()
  if (!contestId || !/^[a-z0-9][a-z0-9_-]{0,99}$/.test(contestId)) return null
  const id = 'atcoder/' + key
  return {
    id, key, platform: 'atcoder', canonicalId: id, contestId,
    url: 'https://atcoder.jp/contests/' + contestId + '/tasks/' + key,
  }
}

export function luoguProblem(raw: string): ProblemRef | null {
  let key = raw.trim().toUpperCase()
  if (!/^(?:(?:P|B|T|U|G|AT|SP|UVA|LOJ|QOJ|GYM)\d{1,10}[A-Z0-9_-]{0,12}|CF\d{1,9}[A-Z\d]{1,10}|AT_[A-Z\d_-]{2,96})$/.test(key)) return null
  let main: ProblemRef | null = null
  if (key.startsWith('CF')) main = cfProblem(key)
  if (key.startsWith('AT_')) {
    main = atProblem(key.slice(3))
    key = 'AT_' + (main?.key || key.slice(3).toLowerCase())
  }
  const id = 'luogu/' + key
  return {id, key, platform:'luogu', canonicalId: main?.id ?? id, contestId: null, url:'https://www.luogu.com.cn/problem/' + key}
}

export function problemRef(platform: Platform, key: string, contestId?: string): ProblemRef | null {
  if (platform === 'codeforces') return cfProblem(key, contestId)
  if (platform === 'atcoder') return atProblem(key, contestId)
  if (platform === 'luogu') return luoguProblem(key)
  return null
}

/** Parse only an exact reference, never a free-text fragment or arbitrary network URL. */
export function parseProblem(input: string): ProblemRef | null {
  if (typeof input !== 'string' || input.length > 2048) return null
  const value = input.trim()
  if (/^https?:\/\//i.test(value)) {
    let url: URL
    try { url = new URL(value) } catch { return null }
    if (url.port || url.username || url.password) return null
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const path = url.pathname.replace(/\/+$/, '')
    if (host === 'codeforces.com') {
      const m = /^\/(?:contest|gym)\/(\d+)\/problem\/([a-z\d]+)$/i.exec(path)
        ?? /^\/problemset\/problem\/(\d+)\/([a-z\d]+)$/i.exec(path)
      return m ? cfRef(m[1], m[2]) : null
    }
    if (host === 'atcoder.jp') {
      const m = /^\/contests\/([a-z\d_-]+)\/tasks\/([a-z\d_-]+)$/i.exec(path)
      return m ? atProblem(m[2], m[1]) : null
    }
    if (host === 'luogu.com.cn' || host === 'luogu.com') {
      const m = /^\/problem\/(?:new\/show\/)?([a-z\d_-]+)$/i.exec(path)
      return m ? luoguProblem(m[1]) : null
    }
    return null
  }
  const prefixed = /^(codeforces|atcoder|luogu)[\s/:]+(.+)$/i.exec(value)
  if (prefixed) return problemRef(prefixed[1].toLowerCase() as Platform, prefixed[2])
  if (/^(?:cf|\d)[\d\sa-z_./-]+$/i.test(value) && !/^\d+$/.test(value)) return cfProblem(value)
  if (/^a(?:bc|rc|gc|hc)[\s\d/-]/i.test(value) || /^(?:dp_|typical90_|practice_|joi\d+ho)/i.test(value)) return atProblem(value)
  return luoguProblem(value.replace(/^(?:洛谷|lg)\s*/i, ''))
}

export function requireProblem(input: string): ProblemRef {
  const ref = parseProblem(input)
  if (!ref) throw new Error('无法识别题号，请填写原题链接、CF 1921D、ABC300 D 或 P1001。')
  return ref
}

export function asProblem(ref: ProblemRef, title?: string, difficulty: number | null = null, tags: string[] = []): Problem {
  return {...ref, title: title?.trim() || ref.key, difficulty, tags, seen: false, solved: false, attempts: 0, firstAt:null, lastAt:null}
}

/** Match unambiguous file names first, then known contest/folder layouts. */
export function fileProblem(relativePath: string): ProblemRef | null {
  const parts = relativePath.replace(/\\/g, '/').split('/')
  const file = (parts.pop() || '').replace(/\.[^.]+$/, '').replace(/\.(?:ac|wa|tle|v\d+)$/i, '')
  const dirs = parts.slice(-4)
  const parent = dirs.at(-1) || ''
  const stem = file.toLowerCase() === 'main' ? parent : file
  const fromPath = (s: string): ProblemRef | null => {
    const exact = parseProblem(s)
    if (exact) return exact
    const prefix = /^((?:cf)?\d{1,7}[a-z]\d?|a(?:bc|rc|gc|hc)\d{1,4}[_-]?[a-z]{1,2}\d?|[pbtu]\d{3,8})(?=[\s._-])/i.exec(s)
    return prefix ? parseProblem(prefix[1]) : null
  }
  const direct = fromPath(stem)
  if (direct) {
    if (/^cf/i.test(stem) && dirs.some(d => /^(?:luogu|洛谷|lg)$/i.test(d))) return luoguProblem(stem) ?? direct
    return direct
  }
  if (!/^[a-z]{1,2}\d?$/i.test(file)) return null
  const prev = dirs.at(-2) || ''
  if (/^(?:cf|codeforces)$/i.test(prev) && /^\d+$/.test(parent)) return cfRef(parent, file)
  if (/^cf\s*\d+$/i.test(parent)) return cfProblem(parent + file)
  if (/^a(?:bc|rc|gc|hc)\d+$/i.test(parent)) return atProblem(parent + '_' + file)
  if (/^a(?:bc|rc|gc|hc)$/i.test(prev) && /^\d+$/.test(parent)) return atProblem(prev + parent + '_' + file)
  if (/^(?:dp|typical90)$/i.test(parent)) return atProblem(parent + '_' + file)
  return null
}
