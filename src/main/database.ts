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

export function restoreDatabase(db:DatabaseSync,source:string) {
  if(!existsSync(source)||resolve(source)===db.location())throw new Error('请另选一份有效的本地备份。')
  // Only import row values into our own tables, never install executable schema
  // objects from a backup. Restore is a single transaction including sequences.
  const current=db.prepare("SELECT name,sql FROM main.sqlite_schema WHERE type='table' ORDER BY name").all()
  db.prepare('ATTACH DATABASE ? AS saved').run(source)
  try {
    if(db.prepare('PRAGMA saved.application_id').get()?.application_id!==APPLICATION_ID ||
      db.prepare('PRAGMA saved.user_version').get()?.user_version!==VERSION ||
      db.prepare("SELECT 1 FROM saved.sqlite_schema WHERE type IN ('view','trigger')").get() ||
      db.prepare('PRAGMA saved.quick_check').get()?.quick_check!=='ok') throw new Error()
    const tables=db.prepare("SELECT name,sql FROM saved.sqlite_schema WHERE type='table' ORDER BY name").all()
    if(JSON.stringify(current)!==JSON.stringify(tables)) throw new Error()
    // Insert parents first. Rebuild the special sequence table last, since
    // SQLite also updates its rows while inserting explicit AUTOINCREMENT IDs.
    const order=['data_problems','coach_threads','source_file','data_submissions','data_practices','coach_messages','source_snapshot']
    const rank=(n:unknown)=>order.indexOf(String(n))
    const ordered=current.filter(r=>r.name!=='sqlite_sequence').sort((a,b)=>rank(a.name)-rank(b.name))
    db.exec('BEGIN')
    try {
      for(const {name} of ordered.toReversed()){
        if(typeof name!=='string'||!/^[a-z_]+$/.test(name))throw new Error()
        db.exec(`DELETE FROM main."${name}"`)
      }
      for (const {name} of ordered)db.exec(`INSERT INTO main."${name}" SELECT * FROM saved."${name}"`)
      db.exec('DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM saved.sqlite_sequence')
      if(db.prepare('PRAGMA main.foreign_key_check').get())throw new Error()
      db.exec('COMMIT')
    } catch(error) {
      if(db.isTransaction)db.exec('ROLLBACK')
      throw error
    }
  } catch {
    throw new Error('恢复失败。请使用相同版本导出的完整数据库备份，当前数据已保留。')
  } finally {
    db.exec('DETACH DATABASE saved')
  }
}

export function exportData(services:Pick<Services,'data'|'vp'|'coach'>,dest:string) {
  const {data,vp,coach}=services
  const contests=vp.getVPHistory({limit:200})
  for(let i=200;i<contests.total;i+=200)contests.sessions.push(...vp.getVPHistory({limit:200,offset:i}).sessions)
  const exported={
    format:'ACM-PvP',version:VERSION,exportedAt:new Date().toISOString(),
    ...data.snapshot(),vp:contests,training:coach.sessions({limit:200}),review:coach.reviewQueue(),
    conversations:coach.threads().map(({id})=>coach.messages({id})),
  }
  atomicFile(dest,file=>writeFileSync(file,JSON.stringify(exported,null,2),{mode:0o600}))
}
