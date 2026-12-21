// SPDX-License-Identifier: GPL-3.0-only
// The distinct-problem accounting and explicitly reported assistance weighting
// draw on ICPC Workbench 5e126d1, server/src/{analysis/practiceEvidence,today/ability}.ts.
import type { Platform } from '../shared/types'
import { platforms } from '../shared/types'
import type { DataSnapshot, Practice, Problem, Submission } from '../data/api'
import type { VPHistory } from '../vp/api'
import type { CoachProfile, Mistake, ReviewFeedback, Topic } from './api'
import { inferPatterns, mentionedTopics } from './language'
import { canonicalTag } from './tags'

export const epoch = () => Math.floor(Date.now()/1000)
export interface Evidence {
  problem: Problem
  tags: string[]
  recent: number
  notes: Practice[]
  submissions: Submission[]
  solved: boolean
  assisted: boolean
  independent: boolean
  review?: { feedback?: ReviewFeedback; reviewedAt?: number }
  /** Count only final failed attempts before the earliest accepted run. */
  failures: number
}
export interface EvidenceBundle {
  facts: Map<string, Evidence>
  profile: CoachProfile
}

export function isAC(s: Submission) { return ['AC','OK','ACCEPTED'].includes(s.verdict.toUpperCase()) }
export function isFinal(s: Submission) { return !/^(?:TESTING|PENDING|RUNNING|JUDGING|COMPILING|QUEUED|SKIPPED|WAITING|UNKNOWN|-)$/i.test(s.verdict) }

const unique = <T>(values: T[]) => [...new Set(values)]
const noising = /^(?:\*special|[12]\d{3}|[0-9]+|[NS]OI[P]?[ -]?\d+|[aA][bB][cC][0-9]*|暂无|无标签|unknown)$/i
export const cleanTags = (tags: string[]) => unique(tags.map(canonicalTag).filter(t => t && !noising.test(t)))
export const median = (values: number[]) => {
  if (!values.length) return null
  const ordered = values.slice().sort((a,b)=>a-b)
  const i = ordered.length >> 1
  return ordered.length%2 ? ordered[i] : Math.round((ordered[i-1]+ordered[i])/2)
}

function collectFacts(snapshot: DataSnapshot, reviews: Map<string, Evidence['review']>) {
  const groups = new Map<string, Evidence>()
  const problems = new Map<string, Problem>()
  for (const p of snapshot.problems) {
    const other = problems.get(p.canonicalId)
    if (!other || p.id === p.canonicalId || (!other.tags.length && p.tags.length)) problems.set(p.canonicalId,p)
  }
  const ensure = (id: string) => {
    const existing = groups.get(id)
    if (existing) return existing
    const problem = problems.get(id)
    if (!problem) return null
    const fact: Evidence = {problem,tags:cleanTags(problem.tags),recent:0,notes:[],submissions:[],
      solved:false,assisted:false,independent:false,review:reviews.get(id),failures:0}
    groups.set(id, fact)
    return fact
  }
  for (const s of snapshot.submissions) if (isFinal(s)) ensure(s.canonicalId)?.submissions.push(s)
  for (const note of snapshot.practices) if (note.outcome !== 'seen') ensure(note.canonicalId)?.notes.push(note)
  for (const fact of groups.values()) {
    fact.submissions.sort((a,b)=>a.submittedAt-b.submittedAt || a.id-b.id)
    fact.notes.sort((a,b)=>b.occurredAt-a.occurredAt || b.id-a.id)
    const firstAC = fact.submissions.findIndex(isAC)
    fact.failures = firstAC >= 0 ? firstAC : fact.submissions.length
    fact.solved = firstAC >= 0 || fact.notes.some(n=>n.outcome === 'solved')
    const report = fact.notes.find(n=>n.assistance !== 'unknown')
    fact.assisted = report?.assistance === 'hint' || report?.assistance === 'editorial'
    fact.independent = fact.solved && report?.assistance === 'independent' && report.outcome !== 'stuck'
    fact.recent = Math.max(fact.notes[0]?.occurredAt ?? 0, fact.submissions.at(-1)?.submittedAt ?? 0)
    // Mentions in a note can be blind alleys. Never assert that a wrong idea is the official tag.
  }
  return groups
}

function estimateLevels(facts: Evidence[], snapshot: DataSnapshot, vp?: VPHistory) {
  const levels: CoachProfile['levels'] = {}
  for (const platform of platforms) {
    const rating = vp?.ratings.find(r=>r.platform === platform)
    if (rating && rating.training !== null && rating.ratedCount > 0) {
      levels[platform] = {value: rating.training, basis: '本站训练分'}
      continue
    }
    const official = rating?.official ?? snapshot.ratings.filter(r=>r.platform === platform)
      .sort((a,b)=>b.ratedAt-a.ratedAt)[0]?.newRating
    if (official !== undefined && official > 0 && platform !== 'luogu') {
      levels[platform] = {value:official,basis:'本站官方分'}
      continue
    }
    const solved = facts.filter(f=>f.problem.platform === platform && f.solved && !f.assisted && f.problem.difficulty !== null)
      .sort((a,b)=>b.recent-a.recent).slice(0,40)
    if (!solved.length) continue
    // Repeated independently confirmed successes carry more weight than an AC of unknown provenance.
    const value = median(solved.flatMap(f => Array(f.independent ? 2 : 1).fill(f.problem.difficulty!)))!
    levels[platform] = {value, basis:'本站近期 ' + solved.length + ' 道通过题的难度中位数（独立完成权重较高）'}
  }
  return levels
}

function topicEvidence(facts: Evidence[], now: number) {
  const groups = new Map<string,Evidence[]>()
  for (const fact of facts) for (const tag of fact.tags) {
    if (!groups.has(tag)) groups.set(tag,[])
    groups.get(tag)!.push(fact)
  }
  const baseline = facts.length ? facts.filter(f=>f.solved).length/facts.length : 0
  const topics: Topic[] = []
  for (const [tag,items] of groups) {
    const attempted = items.length
    const solved = items.filter(f=>f.solved).length
    const assisted = items.filter(f=>f.assisted).length
    const independent = items.filter(f=>f.independent).length
    const weighted = items.map(f=>{
      const latest = f.notes[0]
      const reviewed = f.review?.feedback && (f.review.reviewedAt || 0) >= (latest?.occurredAt || 0)
      const weight = Math.max(.15, Math.pow(.5, Math.max(0,now-f.recent)/(90*86400)))
      let concern = !f.solved ? .6 : f.assisted ? .55 : f.independent ? 0 : Math.min(.24,f.failures*.06)
      if (latest?.outcome === 'stuck') concern = Math.max(.75,concern)
      if (reviewed) concern = f.review!.feedback === 'hard' ? Math.max(.68,concern) : concern*.35
      return {fact:f,weight,concern}
    })
    const gap = Math.max(0,baseline - solved/attempted)
    const observed = weighted.reduce((n,row)=>n+row.concern*row.weight,0)
    const priority = Math.round(100 * Math.min(1,observed/(2+weighted.reduce((n,row)=>n+row.weight,0)) + .25*gap*attempted/(attempted+4)))
    const state = attempted < 3 ? 'collecting' : priority >= 24 ? 'revisit' : independent >= 2 && priority < 12 ? 'stable' : 'building'
    topics.push({tag, attempted,solved,independent,assisted,priority,state,
      evidence:weighted.sort((a,b)=>b.concern*b.weight-a.concern*a.weight || b.fact.recent-a.fact.recent)
        .slice(0,8).map(row=>row.fact.problem.id)})
  }
  return topics.sort((a,b)=>b.priority-a.priority || b.attempted-a.attempted || a.tag.localeCompare(b.tag))
}

function observedMistakes(facts: Map<string, Evidence>, practices: Practice[]) {
  const groups = new Map<string,Mistake>()
  const tagsByMistake = new Map<string,Set<string>>()
  for (const note of practices) {
    const tags = facts.get(note.canonicalId)?.tags ?? []
    const explicit = note.mistakes.map(name=>({name,advice:'用一道陌生题检验这次总结的方法。',inferred:false}))
    const inferred = inferPatterns(note.text).map(p=>({name:p.name,advice:p.advice,inferred:true}))
    for (const pattern of [...explicit,...inferred]) {
      if (!pattern.name.trim()) continue
      let group = groups.get(pattern.name)
      if (!group) {
        group = {name:pattern.name,count:0,recentAt:note.occurredAt,advice:pattern.advice,evidence:[],subsequent:[]}
        groups.set(pattern.name,group)
        tagsByMistake.set(pattern.name,new Set())
      }
      if (group.evidence.some(e=>e.practiceId===note.id)) continue
      group.evidence.push({id:note.problemId,practiceId:note.id,quote:note.text || note.insight,at:note.occurredAt,inferred:pattern.inferred})
      const explicitTopics = mentionedTopics(note.text)
      for (const tag of tags) if (!explicitTopics.length || explicitTopics.includes(tag) || tags.length===1) tagsByMistake.get(pattern.name)!.add(tag)
    }
  }
  const canonicalByNote = new Map(practices.map(p=>[p.id,p.canonicalId]))
  for (const group of groups.values()) {
    const sources = new Set(group.evidence.map(e=>canonicalByNote.get(e.practiceId)!))
    group.count = sources.size
    const topics = tagsByMistake.get(group.name)!
    // Only unseen problems with explicit independent-success evidence count as transfer.
    for (const [id,fact] of facts) {
      if (sources.has(id) || !fact.independent || !fact.tags.some(t=>topics.has(t))) continue
      const times = [fact.submissions[0]?.submittedAt,fact.notes.at(-1)?.occurredAt].filter((t): t is number=>t!==undefined)
      if (Math.min(...times) > group.recentAt && group.subsequent.length < 6) group.subsequent.push(fact.problem.id)
    }
  }
  return [...groups.values()].sort((a,b)=>b.count-a.count || b.recentAt-a.recentAt)
}

export function analyze(snapshot: DataSnapshot, vp?: VPHistory, reviews: Map<string, Evidence['review']> = new Map(), due = 0, now = epoch()): EvidenceBundle {
  const facts = collectFacts(snapshot,reviews)
  const all = [...facts.values()].sort((a,b)=>b.recent-a.recent)
  const memories = snapshot.practices.filter(n=>n.text || n.insight || n.mistakes.length || n.assistance !== 'unknown' || n.minutes !== null)
    .sort((a,b)=>b.occurredAt-a.occurredAt || b.id-a.id)
  const times = memories.map(n=>n.minutes).filter((x): x is number => x!==null && x>0)
  const summary = {
    practiced:all.length, solved:all.filter(f=>f.solved).length, independent:all.filter(f=>f.independent).length,
    assisted:all.filter(f=>f.assisted).length, reportedTimes:times.length, medianMinutes:median(times), due, noted:memories.length,
  }
  const topics = topicEvidence(all,now)
  const mistakes = observedMistakes(facts,memories)
  const levels = estimateLevels(all,snapshot,vp)
  const evidence = all.map(({problem,tags,solved})=>({id:problem.id,title:problem.title,url:problem.url,tags,solved}))
  return { facts, profile:{summary,topics,mistakes,memories,evidence,levels} }
}

/** Compact context for online coaching. Never include file paths, cookies or full chat histories. */
export function profileContext(profile: CoachProfile) {
  return {
    summary:profile.summary, levels:profile.levels,
    topics:profile.topics.slice(0,8).map(({tag,attempted,solved,independent,assisted,state})=>({tag,attempted,solved,independent,assisted,state})),
    hypotheses:profile.mistakes.slice(0,6).map(({name,count,evidence,subsequent})=>({name,count,examples:evidence.slice(0,2).map(e=>e.id),subsequent})),
    latestNotes:profile.memories.slice(0,6).map(n=>({id:n.problemId,note:n.text.slice(0,280),insight:n.insight.slice(0,150),assistance:n.assistance,minutes:n.minutes})),
  }
}
