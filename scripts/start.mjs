import {spawn} from 'node:child_process'
import electron from 'electron'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

export function start(extra={}){
  const env={...process.env,...extra}
  delete env.ELECTRON_RUN_AS_NODE
  const proc=spawn(electron,['.',...process.argv.slice(2)],{env,stdio:'inherit'})
  return new Promise((resolve,reject)=>{
    proc.on('error',reject)
    proc.on('exit',code=>{process.exitCode=code??0;resolve()})
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(!existsSync('dist/renderer/index.html')) throw new Error('请先运行 npm run build。')
  await start()
}
