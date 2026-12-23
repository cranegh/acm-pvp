// SPDX-License-Identifier: GPL-3.0-only
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLoopbackHost, normalizedBase as endpoint, sameBase } from '../shared/endpoint'
export {endpoint}
import { z } from 'zod'
import { platforms, providers, type Account, type ModelConfig, type ModelUpdate, type Platform, type Preferences, type SettingsView } from '../shared/types'

const preferences = z.object({
  name:z.string().trim().max(40),
  theme:z.enum(['light','dark','system']),
  syncMinutes:z.union([z.literal(0),z.literal(15),z.literal(30),z.literal(60),z.literal(120)]),
  allowCode:z.boolean(),
  onboarded:z.boolean(),
})
const nonSecretModel = z.object({
  contextTokens:z.number().int().min(8192).max(2_000_000).optional(),
  provider:z.enum(['deepseek','openai','moonshot','custom']),
  url:z.string().trim().max(1024),
  model:z.string().trim().max(160),
})
const fileShape = preferences.extend({
  roots:z.array(z.string()),
  handles:z.record(z.string(),z.string()),
  encrypted:z.record(z.string(),z.string()),
  model:nonSecretModel,
  codex:z.boolean().default(false),
})
type State = z.infer<typeof fileShape>
const initialState = ():State=>({
  codex:false, theme:'light', name:'', syncMinutes:30, allowCode:false, onboarded:false,
  roots:[],handles:{},encrypted:{},
  model:{provider:'deepseek',url:providers.deepseek.url,model:providers.deepseek.model},
})
export interface Vault {
  encrypt(text:string):string
  decrypt(text:string):string
}
export interface ModelConnection extends ModelConfig { key:string }

const isLocal = (url:URL)=>isLoopbackHost(url.hostname)
function validateKey(value:unknown) {
  if(typeof value!=='string'||value.length>8192||/[^\x21-\x7E]/.test(value)) throw new Error('API Key 格式错误，请检查空格或换行。')
  return value
}
export function validateHandle(platform:Platform,handle:string) {
  if (platform==='luogu' && !/^[1-9]\d{0,12}$/.test(handle)) throw new Error('洛谷请填写个人主页中的数字 UID。')
  if(platform==='codeforces' && !/^[\w.-]{1,64}$/.test(handle)) throw new Error('请填写 Codeforces 用户名，不含网址。')
  if(platform==='atcoder' && !/^\w{1,64}$/.test(handle)) throw new Error('请填写 AtCoder 用户名，不含网址。')
}

export class SettingsStore {
  private state:State
  private file:string
  private session = new Map<string,string>()
  constructor(public readonly dir:string,private readonly vault:Vault|null) {
    this.file=join(dir,'preferences.json')
    this.state=initialState()
    if(existsSync(this.file)) {
      try {this.state=fileShape.parse(JSON.parse(readFileSync(this.file,'utf8')))}
      catch {throw new Error('无法读取应用设置。请把数据目录中的 preferences.json 另存后移走，再重新启动。')}
    }
  }
  private persist(next:State) {
    const temp=this.file+'.new'
    writeFileSync(temp,JSON.stringify(next,null,2),{mode:0o600})
    renameSync(temp,this.file)
    this.state=next
  }
  private getSecret(name:string):string {
    if(this.session.has(name)) return this.session.get(name) ?? ''
    const saved=this.state.encrypted[name]
    if (saved && this.vault) {
      try {return this.vault.decrypt(saved)} catch {return ''}
    }
    return ''
  }
  private persistWithSecret(next:State,name:string,newValue:string|undefined) {
    if(newValue===undefined) return this.persist(next)
    const encrypted={...next.encrypted}
    if(this.vault && newValue) encrypted[name]=this.vault.encrypt(newValue)
    else delete encrypted[name]
    this.persist({...next,encrypted})
    if(!this.vault && newValue) this.session.set(name,newValue)
    else this.session.delete(name)
  }
  get accounts():Account[] {
    return platforms.flatMap(platform=>{
      const handle=this.state.handles[platform]
      return handle?[{platform, handle,hasCookie:!!this.cookie(platform)}]:[]
    })
  }
  cookie(platform:Platform) {
    // Older versions accepted a pasted request header including its field name.
    return this.getSecret('cookie.'+platform).replace(/^cookie:\s*/i,'')
  }
  get roots() {return this.state.roots.slice()}
  get syncMinutes() {return this.state.syncMinutes}
  get allowCode() {return this.state.allowCode}
  preferences(input:Partial<Preferences>) {
    const parsed=preferences.partial().strict().safeParse(input)
    if(!parsed.success) throw new Error('设置无效，请检查显示名和同步间隔。')
    this.persist({...this.state,...parsed.data})
  }
  updateAccount(input:{platform:Platform;handle:string;cookie?:string}) {
    if(!input || !platforms.includes(input.platform) || typeof input.handle!=='string') throw new Error('账号配置无效。')
    const {platform}=input
    const handle=input.handle.trim()
    if(handle) validateHandle(platform,handle)
    let cookie=input.cookie?.trim().replace(/^cookie:\s*/i,'')
    if(input.cookie?.trim() && (!cookie||cookie.length>16_384||/[^\x20-\x7E]/.test(cookie)||!cookie.includes('='))) {
      throw new Error('Cookie 格式有误，请只填写本站 Cookie 的值。')
    }
    if(platform==='luogu' && handle && cookie) {
      const uid=cookie.match(/(?:^|;)\s*_uid=([^;]*)/)?.[1].trim()
      if(uid!==undefined && uid!==handle)
        throw new Error('洛谷 Cookie 中的 _uid 与填写的 UID 不一致，请确认登录的是同一个账号。')
    }
    const handles={...this.state.handles}
    if(!handle || platform==='codeforces' || (handles[platform]!==handle && !cookie)) cookie=''
    if(handle) handles[platform]=handle
    else delete handles[platform]
    this.persistWithSecret({...this.state,handles},'cookie.'+platform,cookie)
  }
  addRoot(root:string) {
    if(!this.state.roots.includes(root)) this.persist({...this.state,roots:[...this.state.roots,root]})
  }
  removeRoot(root:string) {
    this.persist({...this.state,roots:this.state.roots.filter(r=>r!==root)})
  }
  connection(input?:ModelUpdate):ModelConnection {
    const source=input??this.state.model
    const parsed=nonSecretModel.safeParse(source)
    if(!parsed.success) throw new Error('请检查模型配置。')
    const {provider,model}=parsed.data
    const url=endpoint(parsed.data.url)
    // Never reuse an existing credential with another endpoint, even on a matching host.
    const same=sameBase(url,this.state.model.url) && provider===this.state.model.provider
    const key=input?.key===undefined?(same?this.getSecret('model'):''):validateKey(input.key.trim())
    return {provider,url,model,key,...(parsed.data.contextTokens ? {contextTokens:parsed.data.contextTokens} : {})}
  }
  get contextTokens(){return this.state.model.contextTokens}
  get useCodex(){return this.state.codex}
  isConfigured() {
    if(this.useCodex)return true
    const {model,key,url,provider}=this.connection()
    return !!model && (!!key || (provider==='custom' && isLocal(new URL(url))))
  }
  saveModel(input:ModelUpdate) {
    if(input?.codex===true) {
      const model=nonSecretModel.safeParse({...this.state.model,contextTokens:input.contextTokens})
      if(!model.success)throw new Error('请检查上下文窗口大小。')
      return this.persist({...this.state,model:model.data,codex:true})
    }
    const {key,...model}=this.connection(input)
    if(!model.model) throw new Error('请选择模型或输入模型 ID。')
    this.persistWithSecret({...this.state,model,codex:false},'model',key)
  }
  view(version:string,mcp:SettingsView['mcp']):SettingsView {
    const {name,theme,syncMinutes,allowCode,onboarded,model}=this.state
    return {
      name,theme,syncMinutes,allowCode,onboarded,model:{...model,codex:this.useCodex,hasKey:!!this.getSecret('model'),configured:this.isConfigured()},
      accounts:this.accounts,roots:this.roots,vault:this.vault?'system':'session',dataPath:this.dir,version,mcp
    }
  }
}

