// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core'
import type { DataApi } from './api'
import {Store} from './store'
import {CodeStore} from './codeStore'
import {SyncEngine} from './sync'
import {starterProblems} from './starter'
import {statement} from './statement'

export function createData(ctx:AppContext):DataApi {
  const store = new Store(ctx)
  if (!ctx.db.prepare("SELECT value FROM data_meta WHERE key='starter-v1'").get()) {
    store.catalog(starterProblems, 'starter')
    ctx.db.prepare("INSERT INTO data_meta(key,value) VALUES('starter-v1','1')").run()
  }
  const code = new CodeStore(ctx,id=>store.getProblem({id}))
  const sync = new SyncEngine(ctx,store)
  const cache = new Map<string,Awaited<ReturnType<DataApi['getStatement']>>>()
  return {
    snapshot: input=>store.snapshot(input),
    summary: input=>store.summary(input),
    search: input=>store.search(input),
    tags: input=>store.tags(input),
    status: ()=>sync.status(),
    sync: input=>sync.sync(input),
    syncCatalog: input=>sync.syncCatalog(input),
    getProblem(input) {
      const detail=store.getProblem(input)
      return {...detail, files:code.files({problemId:detail.problem.id,limit:100}).files}
    },
    async getStatement({id,refresh}) {
      const problem=store.getProblem({id}).problem
      const cached=cache.get(problem.id)
      if(!refresh && cached && cached.fetchedAt+3600>Date.now()/1000) return cached
      const result=await statement(ctx,problem)
      if(cache.size>=16)cache.delete(cache.keys().next().value!)
      cache.set(problem.id,result)
      return result
    },
    savePractice:input=>store.savePractice(input),
    deletePractice:input=>store.deletePractice(input),
    scanCode:()=>code.scanCode(),
    files:input=>code.files(input),
    linkCode:input=>code.linkCode(input),
    readCode:input=>code.readCode(input),
    snapshotCode:input=>code.snapshotCode(input),
    deleteCodeSnapshot:input=>code.deleteCodeSnapshot(input)
  }
}

