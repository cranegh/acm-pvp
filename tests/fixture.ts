// SPDX-License-Identifier: GPL-3.0-only
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import type {TestContext} from 'node:test'
import type {AppContext} from '../src/shared/core'
import type {Account} from '../src/shared/types'
import {openDatabase} from '../src/main/database'
import {createData} from '../src/data/service'
import {createCoach} from '../src/coach/service'
import {createVP} from '../src/vp/service'
import {Store} from '../src/data/store'

export function fixture(t:TestContext,accounts:Account[]=[]) {
  const dir=mkdtempSync(join(tmpdir(),'acm-test-'))
  const db=openDatabase(join(dir,'training.sqlite'))
  const roots:string[]=[]
  const events:string[]=[]
  const ctx:AppContext={db,accounts:()=>accounts,roots:()=>roots,cookie:()=>'',allowCode:()=>false,
    changed:topic=>{events.push(topic)},
    model:{isConfigured:()=>false,run:async()=>{throw new Error('未设置模型')}},
    fetch:async()=>{throw new Error('离线测试')}
  }
  const data=createData(ctx),vp=createVP(ctx,data),coach=createCoach(ctx,data,vp)
  const store=new Store(ctx)
  t.after(()=>{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true})})
  return {dir,db,ctx,accounts,roots,events,data,vp,coach,store}
}
export const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})

