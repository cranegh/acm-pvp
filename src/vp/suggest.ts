// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core'
import type { DataApi } from '../data/api'
import { parseProblem } from '../data/identity'
import { contestUrl } from './domain'
import type {
  VPPlatform,
  VPRecommendInput,
  VPRecommendation,
  VPRating,
  VPSession,
} from './api'

type Contest = {
  platform: VPPlatform
  id: string
  name: string
  startedAt: number
  durationSeconds: number
  division: number | null
  educational: boolean
}

const TTL = 12 * 60 * 60 * 1000
const cache=new WeakMap<AppContext,Map<VPPlatform,{at:number;value:Promise<Contest[]>}>>()

// Hand-picked public historical rounds for first run without a network.
const offline:Contest[]=[
  ...[
    [1999,964,4,8700,1722954900],[1985,952,4,9000,1718116500],
    [1979,951,2,7200,1717684500],[1968,943,3,8100,1714661100],
    [1931,925,3,8100,1707834900],[1921,920,3,8100,1705329300],
    [1905,915,2,7200,1702737300],[1881,903,3,8100,1697121300],
  ].map(([id,n,division,durationSeconds,startedAt]):Contest=>({
    id:String(id),name:`Codeforces Round ${n} (Div. ${division})`,platform:'codeforces',
    division,durationSeconds,startedAt,educational:false
  })),
  ...[[280,1670068800],[300,1682769600],[310,1689422400],[350,1713614400],[400,1743854400]]
    .map(([n,startedAt]):Contest=>({id:'abc'+n,name:'AtCoder Beginner Contest '+n,platform:'atcoder',
      durationSeconds:6000,startedAt,educational:false,division:null}))
]

function obj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : null
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function parseCf(value: unknown, now: number): Contest[] {
  const root = obj(value)
  if (!root || root.status !== 'OK' || !Array.isArray(root.result)) return []
  const out: Contest[] = []
  for (const item of root.result) {
    const c = obj(item)
    if (!c || c.phase !== 'FINISHED' || !['CF','ICPC'].includes(String(c.type)) || c.frozen===true) continue
    if (!finite(c.id) || !finite(c.startTimeSeconds) || !finite(c.durationSeconds)) continue
    if (c.id <= 0 || c.id>=100000 || c.startTimeSeconds <= 0 || c.durationSeconds <= 0) continue
    if (c.startTimeSeconds + c.durationSeconds > now) continue
    if (typeof c.name !== 'string') continue
    const educational = /educational codeforces round/i.test(c.name)
    let division: number | null = null
    if (!educational) {
      if (!/\bcodeforces round\b/i.test(c.name) || /\bdiv\.?\s*[1-4]\s*\+/i.test(c.name)) continue
      const match = c.name.match(/\bdiv\.?\s*([1-4])\b/i)
      if (!match) continue
      division = Number(match[1])
    }
    out.push({
      platform: 'codeforces',
      id: String(c.id),
      name: c.name,
      startedAt: c.startTimeSeconds,
      durationSeconds: c.durationSeconds,
      division,
      educational,
    })
  }
  return out
}

function parseAt(value: unknown, now: number): Contest[] {
  if (!Array.isArray(value)) return []
  const out: Contest[] = []
  for (const item of value) {
    const c = obj(item)
    if (!c || typeof c.id !== 'string' || !/^abc\d{3,4}$/i.test(c.id) || Number(c.id.slice(3))<126) continue
    if (typeof c.title !== 'string' || !/\batcoder beginner contest\b/i.test(c.title)) continue
    if (!finite(c.start_epoch_second) || !finite(c.duration_second)) continue
    if (c.start_epoch_second <= 0 || c.duration_second <= 0 || c.duration_second > 8 * 3600) continue
    if (c.start_epoch_second + c.duration_second > now) continue
    out.push({
      platform: 'atcoder',
      id: c.id,
      name: c.title,
      startedAt: c.start_epoch_second,
      durationSeconds: c.duration_second,
      division: null,
      educational: false,
    })
  }
  return out
}

async function contests(ctx:AppContext,platform:VPPlatform):Promise<Contest[]> {
  const map=cache.get(ctx)??new Map()
  cache.set(ctx,map)
  const saved=map.get(platform)
  if(saved && Date.now()-saved.at<TTL)return saved.value
  const value=(async()=>{
    try {
      const cf=platform==='codeforces'
      const url=cf?'https://codeforces.com/api/contest.list?gym=false':'https://kenkoooo.com/atcoder/resources/contests.json'
      const res=await ctx.fetch(url)
      if(res.ok) {
        const rows=(cf?parseCf:parseAt)(await res.json(),Date.now()/1000)
        if(rows.length)return rows
      }
    } catch { /* Offline list still supports the ordinary filters. */ }
    map.delete(platform)
    return offline.filter(c=>c.platform===platform)
  })()
  map.set(platform,{value,at:Date.now()})
  return value
}

function median(values: number[]): number | null {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const m = Math.floor(values.length / 2)
  return values.length % 2 ? values[m] : (values[m - 1] + values[m]) / 2
}

export async function suggest(
  ctx: AppContext,
  data: DataApi,
  input: VPRecommendInput,
  ratings: VPRating[],
  history: VPSession[],
): Promise<VPRecommendation | null> {
  try {
    if (!input || (input.platform !== undefined &&
      input.platform !== 'codeforces' && input.platform !== 'atcoder')) return null
    if (input.minutes !== undefined &&
      (!finite(input.minutes) || input.minutes <= 0 || input.minutes > 1440)) return null
    if (input.level !== undefined &&
      (!finite(input.level) || input.level < 0 || input.level > 5000)) return null
    if (input.exclude !== undefined &&
      (!Array.isArray(input.exclude) || input.exclude.length > 1000 ||
        input.exclude.some(x => typeof x !== 'string' || x.length > 100))) return null

    const snapshot = data.snapshot({ includeCatalog: true })
    const problems = Array.isArray(snapshot.problems) ? snapshot.problems : []
    const touched = new Set<string>()
    const excludedContests = new Set<string>()
    const key = (platform: string, id: string) => `${platform}:${id.toLowerCase()}`
    const addCanonical = (value: unknown) => {
      const r = obj(value)
      if (typeof r?.canonicalId === 'string') touched.add(r.canonicalId)
    }
    for (const s of Array.isArray(snapshot.submissions) ? snapshot.submissions : []) addCanonical(s)
    for (const p of Array.isArray(snapshot.practices) ? snapshot.practices : []) addCanonical(p)
    for (const p of problems) {
      if (p.seen || p.solved || touched.has(p.canonicalId)) {
        if (p.contestId) excludedContests.add(key(p.platform, p.contestId))
      }
    }
    for (const s of history) excludedContests.add(key(s.platform, s.contestId))
    for(const r of snapshot.ratings)excludedContests.add(key(r.platform,r.contestId))
    for(const id of touched) {
      const p=parseProblem(id)
      if(p?.contestId)excludedContests.add(key(p.platform,p.contestId))
    }
    for (const id of input.exclude ?? []) {
      excludedContests.add(key(input.platform ?? 'codeforces', id))
      excludedContests.add(key(input.platform ?? 'atcoder', id))
    }

    const preferred=ratings.find(r=>r.account)?.platform
    const platform = input.platform ?? (input.minutes && input.minutes<120 ? 'atcoder' : preferred??'codeforces')
    const rating = ratings.find(r => r.platform === platform)
    let target: number | null = input.level ?? null
    let basis = input.level !== undefined ? '你指定的目标分' : ''
    if (target === null && rating && (rating.official!==null||rating.ratedCount>0)) {
      const value = finite(rating.training) ? rating.training : rating.official
      if (finite(value) && value >= 0) {
        target = value
        basis = rating.training === value ? '站内训练分' : '官方分'
      }
    }
    if (target === null) {
      target = median(problems
        .filter(p => p.platform === platform && p.solved && finite(p.difficulty) && p.difficulty > 0)
        .map(p => p.difficulty as number))
      if (target !== null) basis = '已解决题目的难度估计'
    }
    if (target === null) {
      target = platform === 'codeforces' ? 1200 : 400
      basis = '该平台的入门基准分'
    }
    target = Math.round(target / (platform === 'codeforces' ? 100 : 50)) *
      (platform === 'codeforces' ? 100 : 50)

    const all = await contests(ctx,platform)
    if (!all) return null
    const candidates = all.filter(c =>
      c.platform === platform &&
      (!input.minutes || c.durationSeconds <= input.minutes * 60) &&
      !excludedContests.has(key(c.platform, c.id)),
    )
    if (!candidates.length) {
      if(!input.platform)return suggest(ctx,data,{...input,platform:platform==='atcoder'?'codeforces':'atcoder'},ratings,history)
      return null
    }

    const ranked = candidates.map(c => {
      let fit = 0
      if (platform === 'codeforces' && c.division !== null) {
        const ranges: Record<number, [number, number]> = {
          1: [1900, 2800], 2: [1200, 2200], 3: [0, 1700], 4: [0, 1400],
        }
        const [lo, hi] = ranges[c.division]
        const distance = target! < lo ? lo - target! : target! > hi ? target! - hi : 0
        const center=[0,2350,1675,1250,800][c.division]
        fit = -distance / 40 - Math.abs(target!-center)/350
      } else if (platform === 'codeforces' && c.educational) {
        fit = -Math.max(0, Math.abs(target! - 1600) - 500) / 50
      }
      const desired = input.minutes ? input.minutes * 60 : 7200
      const durationFit = -Math.abs(c.durationSeconds - desired) / 1800
      const recency = Math.min(c.startedAt / 1e12, 1)
      return { contest: c, score: fit + durationFit + recency }
    }).sort((a, b) => b.score - a.score)

    const pool = ranked.filter(c=>c.score>=ranked[0].score-0.4).slice(0,8)
    const chosen = pool[Math.floor(Math.random() * pool.length)].contest
    const duration = Math.round(chosen.durationSeconds / 60)
    const match = chosen.platform === 'codeforces'
      ? chosen.educational ? 'Educational 原赛' : `Div. ${chosen.division} 原赛`
      : 'ABC 原赛'
    const reason = `参考${basis}（约 ${target} 分）选择${match}，完整时长 ${duration} 分钟。当前题史未发现本场练习记录。${chosen.platform==='atcoder'?'ABC 完整榜单需要登录或导入。':''}`
    return {
      platform: chosen.platform,
      contestId: chosen.id,
      name: chosen.name,
      url: contestUrl(chosen.platform, chosen.id),
      durationSeconds: chosen.durationSeconds,
      targetRating: target,
      reason,
    }
  } catch {
    return null
  }
}
