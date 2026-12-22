// SPDX-License-Identifier: GPL-3.0-only
import {DatabaseSync} from 'node:sqlite'
import {chmodSync,existsSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import type { Services } from '../shared/types'

const VERSION=1
const APPLICATION_ID=0x41435056 // ACPV
export function openDatabase(filename:string) {
  const db=new DatabaseSync(filename)
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;')
  const version=Number(db.prepare('PRAGMA user_version').get()?.user_version)
  const owner=Number(db.prepare('PRAGMA application_id').get()?.application_id)
  if((owner!==0 && owner!==APPLICATION_ID)||version>VERSION) {
    db.close()
    throw new Error('数据库来自其他程序或更新的版本，请检查文件并更新应用。')
  }
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
  if(!version)db.exec(`PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=${VERSION};`)
  return db
}

export function atomicFile(dest:string,write:(file:string)=>void) {
  const temp=dest+'.'+randomUUID()+'.tmp'
  try {
    write(temp)
    chmodSync(temp,0o600)
    renameSync(temp,dest)
  } finally {
    if(existsSync(temp))unlinkSync(temp)
  }
}

export function backupDatabase(db:DatabaseSync,destination:string) {
  if(resolve(destination)===db.location())throw new Error('备份不能覆盖当前数据库。')
  atomicFile(destination,file=>db.prepare('VACUUM INTO ?').run(file))
}

interface SchemaObject {
  type: string
  name: string
  tbl_name: string
  sql: string | null
}

function schema(db:DatabaseSync, database:'main'|'saved'):SchemaObject[] {
  return db.prepare(`SELECT type,name,tbl_name,sql FROM ${database}.sqlite_schema ORDER BY type,name`)
    .all() as unknown as SchemaObject[]
}

// SQLite puts ADD COLUMN on the preceding line. Accept only that formatting
// difference and the two known v1 additions, never DDL from the attached file.
function restorePlan(db:DatabaseSync) {
  const saved=schema(db,'saved')
  const current=schema(db,'main')
  const tables=saved.filter(row=>row.type==='table').map(row=>row.name)
  const legacy=!tables.includes('coach_memories')
  const hasCatalog=tables.includes('data_catalog')
  const expected=current.filter(row=>
    (!legacy || row.tbl_name!=='coach_memories') && (hasCatalog || row.tbl_name!=='data_catalog'))
  const normalize=(row:SchemaObject,omitMemory=false)=>{
    if(row.name!=='coach_messages'||!row.sql)return row
    const sql=row.sql.replace(/,\s+memory_updates_json TEXT,/,omitMemory?',':', memory_updates_json TEXT,')
    return {...row,sql}
  }
  if(saved.length!==expected.length || saved.some((row,i)=>
    JSON.stringify(normalize(row))!==JSON.stringify(normalize(expected[i],legacy))))throw new Error()

  // Parents precede their children on insertion, deletion reverses this order.
  const order=['data_problems','coach_threads','source_file','data_catalog','data_submissions','data_practices','coach_messages','source_snapshot']
  const ordered=current.filter(row=>row.type==='table' && row.name!=='sqlite_sequence')
    .map(row=>row.name).sort((a,b)=>order.indexOf(a)-order.indexOf(b))
  return {ordered,tables,legacy}
}

export function restoreDatabase(db:DatabaseSync,source:string) {
  if(!existsSync(source)||resolve(source)===db.location())throw new Error('请另选一份有效的本地备份。')
  let attached=false
  try {
    db.prepare('ATTACH DATABASE ? AS saved').run(source)
    attached=true
    // Check and copy the same read snapshot. Only insert values into local tables.
    db.exec('BEGIN')
    if(db.prepare('PRAGMA saved.application_id').get()?.application_id!==APPLICATION_ID ||
       db.prepare('PRAGMA saved.user_version').get()?.user_version!==VERSION)throw new Error()
    const {ordered,tables,legacy}=restorePlan(db)
    const dataVersion=(schema:'main'|'saved')=>db.prepare(
      `SELECT value FROM ${schema}.data_meta WHERE key='schema_version'`).get()?.value
    if(dataVersion('saved')!==dataVersion('main') ||
       db.prepare('PRAGMA saved.integrity_check').get()?.integrity_check!=='ok' ||
       db.prepare('PRAGMA saved.foreign_key_check').get())throw new Error()
    for(const name of ordered.toReversed()){
      if(!/^[a-z_]+$/.test(name))throw new Error()
      db.exec(`DELETE FROM main."${name}"`)
    }
    for(const name of ordered) {
      if(!tables.includes(name))continue
      const extra=legacy && name==='coach_messages'?', NULL':''
      db.exec(`INSERT INTO main."${name}" SELECT *${extra} FROM saved."${name}"`)
    }
    db.exec('DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM saved.sqlite_sequence')
    if(db.prepare('PRAGMA main.foreign_key_check').get())throw new Error()
    db.exec('COMMIT')
  } catch {
    if(attached && db.isTransaction)db.exec('ROLLBACK')
    throw new Error('恢复失败。请使用兼容版本导出的完整数据库备份，当前数据已保留。')
  } finally {
    if(attached)db.exec('DETACH DATABASE saved')
  }
}

export function exportData(services:Pick<Services,'data'|'vp'|'coach'>,dest:string) {
  const {data,vp,coach}=services
  const contests=vp.getVPHistory({limit:200})
  for(let i=200;i<contests.total;i+=200)contests.sessions.push(...vp.getVPHistory({limit:200,offset:i}).sessions)
  const training=coach.sessions({limit:200})
  while(training.length && training.length%200===0) {
    const next=coach.sessions({limit:200,offset:training.length})
    if(!next.length)break
    training.push(...next)
  }
  const exported={
    format:'ACM-PvP',version:VERSION,exportedAt:new Date().toISOString(),
    ...data.snapshot(),vp:contests,training,review:coach.reviewQueue(),
    conversations:coach.threads().map(({id})=>coach.messages({id})),
    coachMemories:coach.memories(),
  }
  atomicFile(dest,file=>writeFileSync(file,JSON.stringify(exported,null,2),{mode:0o600}))
}
