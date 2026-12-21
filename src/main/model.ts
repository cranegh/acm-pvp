// SPDX-License-Identifier: GPL-3.0-only
import type { Model, ModelRequest, Tool } from '../shared/core'
import type { ModelUpdate } from '../shared/types'
import type { Fetcher } from './network'
import type { ModelConnection, SettingsStore } from './settings'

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
  private async request(connection:ModelConnection,route:string,signal:AbortSignal,body?:Message) {
    const {url,key}=connection
    let response:Response
    try {
      response=await this.transport(url+route,{
        method:body?'POST':'GET',redirect:'manual',credentials:'omit',signal,
        headers:{Accept:'application/json',...(key?{Authorization:'Bearer '+key}:{}),...(body?{'Content-Type':'application/json'}:{})},
        body:body?JSON.stringify(body):undefined,
      })
    } catch {
      if(signal.aborted)throw new Error(signal.reason?.name==='TimeoutError'?'模型请求超时。':'已取消生成。')
      throw new Error('不能连接模型服务，请检查地址和网络。')
    }
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{})
      throw new Error(failure(response.status))
    }
    try {return asObject(await response.json())}catch{throw new Error('响应不是有效的 JSON，请核对模型服务地址。')}
  }
  async listModels(input:ModelUpdate) {
    const reply=await this.request(this.settings.connection(input),'/models',AbortSignal.timeout(20_000))
    if(!Array.isArray(reply.data))throw new Error('这个服务不提供模型列表，可以手动输入模型 ID。')
    const ids=reply.data.map(v=>asObject(v).id).filter((id):id is string=>typeof id==='string'&&id.length>0&&id.length<=160)
    return Array.from(new Set(ids)).sort().slice(0,2000)
  }
  async test(input:ModelUpdate) {
    const start=Date.now()
    let used=false
    const tool:Tool={name:'ping',description:'用于验证工具调用，返回 pong。',parameters:{type:'object',properties:{},additionalProperties:false},
      invoke:()=>{used=true;return {result:'pong'}}}
    const config=this.settings.connection(input)
    if(!config.model)throw new Error('请先填写模型 ID。')
    const request={system:'This is a connectivity test. Call ping once, then answer only OK.',
      messages:[{role:'user' as const,content:'Please call ping.'}],tools:[tool]}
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
    return this.complete(this.settings.connection(),request)
  }
  private async complete(config:ModelConnection,request:ModelRequest):Promise<string> {
    const signal=AbortSignal.any([AbortSignal.timeout(150_000),...(request.signal?[request.signal]:[])])
    const tools=request.tools??[]
    const messages:Message[]=[{role:'system',content:request.system},...request.messages.map(m=>({role:m.role,content:m.content}))]
    const definitions=tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}))
    let calls=0
    for(let step=0;step<MAX_STEPS;step++) {
      signal.throwIfAborted()
      const options:Message={messages,model:config.model,stream:false}
      if(definitions.length)options.tools=definitions
      if(request.json)options.response_format={type:'json_object'}
      const reply=await this.request(config,'/chat/completions',signal,options)
      const choice=asObject(Array.isArray(reply.choices)?reply.choices[0]:null)
      const message=asObject(choice.message)
      const actions=Array.isArray(message.tool_calls)?message.tool_calls:[]
      if(!actions.length) {
        const content=typeof message.content==='string'?message.content.trim():''
        if(!content)throw new Error('没有收到模型的有效答复。')
        return content
      }
      calls+=actions.length
      if(calls>MAX_CALLS||!tools.length) throw new Error('模型请求了未启用的工具或超过了调用上限。')
      // Some providers require this opaque field on the next turn of a tool loop.
      // It stays in this function and is never stored in logs or sent to the UI.
      messages.push({role:'assistant',content:message.content??null,tool_calls:actions,
        ...(typeof message.reasoning_content==='string'?{reasoning_content:message.reasoning_content}:{})})
      for (const action of actions) {
        signal.throwIfAborted()
        const call=asObject(action), fn=asObject(call.function)
        const tool=tools.find(t=>t.name===fn.name)
        if(typeof call.id!=='string'||!tool)throw new Error('模型尝试调用未授权的工具。')
        let output:string
        try {
          if(typeof fn.arguments!=='string'||fn.arguments.length>8000)throw new Error('invalid input')
          const result=await tool.invoke(asObject(JSON.parse(fn.arguments)))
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
