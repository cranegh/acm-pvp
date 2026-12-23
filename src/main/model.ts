// SPDX-License-Identifier: GPL-3.0-only
import { isLoopbackHost } from '../shared/endpoint'
import type { Model, ModelRequest, Tool } from '../shared/core'
import type { ModelUpdate } from '../shared/types'
import type { Fetcher } from './network'
import type { ModelConnection, SettingsStore } from './settings'

import { defaultWindow, replyReserve, tokenCost } from '../shared/modelBudget'
import { runCodex } from './codex'

type Message = Record<string, unknown>
const MAX_CALLS=10
const MAX_STEPS=6
const asObject=(value:unknown):Message=>value && typeof value==='object' && !Array.isArray(value) ? value as Message : {}
function failure(status:number) {
  if([401,403].includes(status))return '服务拒绝认证，请核对 API Key、模型权限和地址。'
  if(status===429 || status===402)return '已达到服务限额，请检查模型额度或稍后重试。'
  if(status===404)return '接口或模型不存在，请核对服务地址和模型 ID。'
  if(status===400 || status===422)return '模型不接受当前请求，请检查模型 ID 及工具调用和 JSON 支持。'
  if(status>=300 && status<400)return '为保护 API Key，已拦截服务重定向。请填写最终接口地址。'
  return '模型服务暂不可用（HTTP '+status+'）。'
}

export class ModelClient implements Model {
  constructor(private readonly settings:SettingsStore, private readonly transport:Fetcher) {}
  isConfigured(){return this.settings.isConfigured()}
  contextTokens(){return this.settings.contextTokens ?? (this.settings.useCodex ? 65_536 : defaultWindow)}
  private async request(connection:ModelConnection,route:string,signal:AbortSignal,body?:Message) {
    const {url,key}=connection
    let response:Response
    try {
      response=await this.transport(url+route,{
        method:body?'POST':'GET',redirect:'manual',credentials:'omit',signal,
        headers:{Accept:'application/json',...(key?{Authorization:'Bearer '+key}:{}),...(body?{'Content-Type':'application/json'}:{})},
        body:body?JSON.stringify(body):undefined,
      })
    } catch (error) {
      if(signal.aborted)throw new Error(signal.reason?.name==='TimeoutError'?'模型请求超时。':'已取消生成。')
      const code=error instanceof Error ? error.message.match(/net::(ERR_[A-Z0-9_]+)/)?.[1] : ''
      throw new Error('不能连接模型服务，请检查地址、网络和代理。'+(code?'（'+code+'）':''))
    }
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{})
      if(route==='/models' && response.status===404)throw new Error('模型列表返回 HTTP 404，请核对服务地址和密钥。也可以直接填写模型 ID 测试对话。')
      throw new Error(failure(response.status))
    }
    try {return asObject(await response.json())}catch{throw new Error('响应不是有效的 JSON，请核对模型服务地址。')}
  }
  async listModels(input:ModelUpdate) {
    const config=this.settings.connection(input)
    if(!config.key && !isLoopbackHost(new URL(config.url).hostname))
      throw new Error('请填写 API Key 后获取模型列表。修改服务地址后需要重新填写密钥。')
    const reply=await this.request(config,'/models',AbortSignal.timeout(20_000))
    if(!Array.isArray(reply.data))throw new Error('这个服务不提供模型列表，可以手动输入模型 ID。')
    const ids=reply.data.map(v=>asObject(v).id).filter((id):id is string=>typeof id==='string'&&id.length>0&&id.length<=160)
    if (!ids.length) throw new Error('模型列表为空，请核对密钥权限，或手动输入模型 ID。')
    return Array.from(new Set(ids)).sort().slice(0,2000)
  }
  async test(input:ModelUpdate) {
    const start=Date.now()
    let used=false
    const tool:Tool={name:'ping',description:'用于验证工具调用，返回 pong。',parameters:{type:'object',properties:{},additionalProperties:false},
      invoke:()=>{used=true;return {result:'pong'}}}
    const request={system:'This is a connectivity test. Call ping once, then answer only OK.',
      messages:[{role:'user' as const,content:'Please call ping.'}],tools:[tool]}
    if(input.codex){
      await runCodex(request)
      return {elapsed:Date.now()-start,tools:used,message:used?'Codex 官方账号对话和工具调用均已验证。':'Codex 对话可用，本次未完成工具调用。'}
    }
    const config=this.settings.connection(input)
    if(!config.model)throw new Error('请先填写模型 ID。')
    try {
      await this.complete(config,request)
    } catch(err) {
      if(used || !(err instanceof Error) || !err.message.includes('不接受当前请求'))throw err
      await this.complete(config,{system:'Reply OK.',messages:[{role:'user',content:'Test'}]})
    }
    return {elapsed:Date.now()-start,tools:used,message:used?'对话和工具调用均已验证。':'对话可用，本次未完成工具调用。'}
  }
  async run(request:ModelRequest) {
    if(!this.isConfigured())throw new Error('请先在设置中连接模型。')
    if(this.settings.useCodex)return runCodex(request)
    return this.complete(this.settings.connection(),request)
  }
  private async complete(config:ModelConnection,request:ModelRequest):Promise<string> {
    const signal=AbortSignal.any([AbortSignal.timeout(150_000),...(request.signal?[request.signal]:[])])
    const tools=request.tools??[]
    const messages:Message[]=[{role:'system',content:request.system},...request.messages.map(m=>({role:m.role,content:m.content}))]
    let definitions=tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
    let calls=0
    const window=this.contextTokens()
    const trimTools=()=>{
      let over=tokenCost(JSON.stringify([messages,definitions]))+replyReserve(window)-window
      for (const message of messages) {
        if (over<=0) return
        if (message.role!=='tool'||typeof message.content!=='string') continue
        const size=tokenCost(message.content)
        if (size<60)continue
        message.content='{"error":"上下文空间不足，请缩小查询范围或分页。"}'
        over-=size-50
      }
    }
    for(let step=0;step<MAX_STEPS;step++) {
      signal.throwIfAborted()
      if (step) trimTools()
      request.beforeStep?.()
      const options:Message={messages,model:config.model,stream:false}
      if(definitions.length)options.tools=definitions
      if(request.json)options.response_format={type:'json_object'}
      let reply:Message
      try {
        reply=await this.request(config,'/chat/completions',signal,options)
      } catch (error) {
        // Retry only an initial schema rejection. Never replay a tool write.
        if(step || !definitions.length || !request.onToolsUnavailable ||
          !(error instanceof Error && error.message.includes('不接受当前请求')))throw error
        request.beforeStep?.()
        signal.throwIfAborted()
        request.onToolsUnavailable()
        definitions=[]
        delete options.tools
        messages[0]={role:'system',content:request.system+'\n本次无法使用工具，不能再查询、保存或创建训练单。请明确说明限制。'}
        reply=await this.request(config,'/chat/completions',signal,options)
      }
      signal.throwIfAborted()
      request.beforeStep?.()
      const choice=asObject(Array.isArray(reply.choices)?reply.choices[0]:null)
      const message=asObject(choice.message)
      const actions=Array.isArray(message.tool_calls)?message.tool_calls:[]
      if(!actions.length) {
        const content=typeof message.content==='string'?message.content.trim():''
        if(!content)throw new Error('没有收到模型的有效答复。')
        return content
      }
      calls+=actions.length
      if(calls>MAX_CALLS||!definitions.length) throw new Error('模型请求了未启用的工具或超过了调用上限。')
      // Some providers require this opaque field on the next turn of a tool loop.
      // It stays in this function and is never stored in logs or sent to the UI.
      messages.push({role:'assistant',content:message.content??null,tool_calls:actions,
        ...(typeof message.reasoning_content==='string'?{reasoning_content:message.reasoning_content}:{})})
      for (const action of actions) {
        signal.throwIfAborted()
        request.beforeStep?.()
        const call=asObject(action), fn=asObject(call.function)
        const tool=tools.find(t=>t.name===fn.name)
        if(typeof call.id!=='string'||!tool)throw new Error('模型尝试调用未授权的工具。')
        let output:string
        try {
          if(typeof fn.arguments!=='string'||fn.arguments.length>8000)throw new Error('invalid input')
          const args:unknown=JSON.parse(fn.arguments)
          if(!args||typeof args!=='object'||Array.isArray(args))throw new Error('工具参数必须是 JSON 对象')
          const result=await tool.invoke(args as Message)
          output=(JSON.stringify(result)??'null')
          if(output.length>30_000)output=JSON.stringify({error:'返回内容过长，请缩小查询范围。'})
        } catch {
          output=JSON.stringify({error:'没有取得所需数据，请检查参数或更换查询范围。'})
        }
        messages.push({role:'tool',tool_call_id:call.id,content:output})
      }
    }
    throw new Error('本次工具查询过多，请缩小问题范围。')
  }
}
