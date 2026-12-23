// SPDX-License-Identifier: GPL-3.0-only
import type {DatabaseSync} from 'node:sqlite'
import type {Platform, Account} from './types'

export interface Tool {
  name:string
  description:string
  parameters:Record<string,unknown>
  invoke:(input:Record<string,unknown>)=>unknown | Promise<unknown>
}
export interface ModelRequest {
  system:string
  messages:{role:'user'|'assistant';content:string}[]
  tools?:Tool[]
  json?:boolean
  signal?:AbortSignal
  /** Validate current permissions before every send and tool continuation. */
  beforeStep?():void
  onToolsUnavailable?():void
}
export interface Model {
  isConfigured(): boolean
  contextTokens?(): number
  run(request:ModelRequest): Promise<string>
}
export interface AppContext {
  db: DatabaseSync
  accounts(): Account[]
  cookie(platform:Platform):string
  roots():string[]
  allowCode():boolean
  fetch(url:string,init?:RequestInit):Promise<Response>
  changed(topic:string):void
  revision?():number
  model:Model
}
