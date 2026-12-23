// SPDX-License-Identifier: GPL-3.0-only
import {createHash} from 'node:crypto'
import {parseProblem} from '../data/identity'
import type {DataSnapshot, Practice} from '../data/api'
import type {AppContext} from '../shared/core'
import type {CoachMemory} from './api'
import {explicitProblems} from './language'

export function coachScope(ctx: AppContext): string {
  const accounts = ctx.accounts().map(a => a.platform + '/' + a.handle.toLowerCase()).sort()
  return createHash('sha256').update(JSON.stringify(accounts)).digest('hex')
}

// A skipped set is still blind. Only revealing, finishing or deleting it removes
// its protection, and another unrevealed set may still contain the same problem.
export function blindContext(ctx: AppContext) {
  const rows = ctx.db.prepare(`
    SELECT item.value ->> 'id' AS id,
           max(coalesce(s.data ->> 'createdAt', 0)) AS created
    FROM coach_sets AS s, json_each(s.data, '$.items') AS item
    WHERE s.scope = ? AND s.data ->> 'blind' = 1 AND NOT coalesce(s.data ->> 'revealedAt', 0)
    GROUP BY 1
  `).all(coachScope(ctx))
  const ids = new Set<string>()
  let latestCreation = 0
  for (const {id, created} of rows) {
    if (typeof id === 'string') ids.add(parseProblem(id)?.canonicalId ?? id)
    latestCreation = Math.max(latestCreation, typeof created === 'number' && created > 0 ? created : Infinity)
  }
  return {ids, latestCreation}
}

export function blindProblems(ctx: AppContext): Set<string> {
  return blindContext(ctx).ids
}

/** A reply using older facts is no longer safe if another problem became blind. */
export function privacyGuard(ctx: AppContext, initial: ReadonlySet<string>): () => boolean {
  let current = true
  return () => {
    if (current) {
      for (const id of blindProblems(ctx)) if (!initial.has(id)) current = false
    }
    return current
  }
}

export function isHidden(ids: ReadonlySet<string>, id?: string): boolean {
  return !!id && ids.size > 0 && (ids.has(id) || ids.has(parseProblem(id)?.canonicalId ?? id))
}

export function mentionsHidden(ids: ReadonlySet<string>, text: string): boolean {
  return ids.size > 0 && explicitProblems(text).some(id => isHidden(ids, id))
}

export function visibleMemory(ids: ReadonlySet<string>, memory: CoachMemory): boolean {
  return !isHidden(ids, memory.sourceProblemId)
    && !memory.sources.some(source => isHidden(ids, source.problemId) || source.relatedIds?.some(id => isHidden(ids, id)))
    && !mentionsHidden(ids, [memory.content, ...memory.tags].join(' '))
}

export function visiblePractice(ids: ReadonlySet<string>, note: Practice): boolean {
  return !ids.has(note.canonicalId) && !mentionsHidden(ids, [note.text, note.insight, ...note.mistakes].join(' '))
}

// Filter the source records before deriving topics, evidence, examples or stats.
export function visibleSnapshot(snapshot: DataSnapshot, ids: ReadonlySet<string>): DataSnapshot {
  if (!ids.size) return snapshot
  return {
    ...snapshot,
    problems: snapshot.problems.filter(p => !ids.has(p.canonicalId)),
    submissions: snapshot.submissions.filter(s => !ids.has(s.canonicalId)),
    practices: snapshot.practices.filter(n => visiblePractice(ids, n)),
  }
}
