// SPDX-License-Identifier: GPL-3.0-only
import type { DataApi } from '../data/api'
import type { VPApi } from '../vp/api'
import type { CoachApi } from '../coach/api'

export type Platform = 'codeforces' | 'atcoder' | 'luogu'
export const platforms: Platform[] = ['codeforces', 'atcoder', 'luogu']
export const platformName = {codeforces: 'Codeforces', atcoder: 'AtCoder', luogu: '洛谷'} as const
export interface Account {
  platform: Platform
  handle: string
  hasCookie: boolean
}

export type Theme = 'light' | 'dark' | 'system'
export type Provider = 'deepseek' | 'moonshot' | 'openai' | 'custom'
export const providers: Record<Provider, {label: string; url: string; model: string}> = {
  deepseek: {label: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-flash'},
  moonshot: {label: 'Kimi', url: 'https://api.moonshot.cn/v1', model: 'kimi-k3.1-pro'},
  openai: {label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-5-mini'},
  custom: {label: '自定义兼容接口', url: '', model: ''}
}
export interface ModelConfig {codex?:boolean; contextTokens?:number; provider: Provider; url: string; model: string}
export type ModelUpdate = ModelConfig & {key?: string}
export interface Preferences {
  theme: Theme
  onboarded: boolean
  syncMinutes: number
  allowCode: boolean
  name: string
}
export interface SettingsView extends Preferences {
  accounts: Account[]
  roots: string[]
  model: ModelConfig & {hasKey:boolean; configured:boolean}
  vault: 'system' | 'session'
  version: string
  dataPath: string
  mcp: {running:boolean; url?: string}
}
export interface AppApi {
  settings(): SettingsView
  preferences(input:Partial<Preferences>): SettingsView
  updateAccount(input:{platform: Platform; handle:string; cookie?:string}): SettingsView
  saveModel(input: ModelUpdate): SettingsView
  testModel(input: ModelUpdate): Promise<{elapsed:number;tools:boolean;message:string}>
  listModels(input: ModelUpdate): Promise<string[]>
  addRoot(): Promise<SettingsView>
  removeRoot(input:{root:string}): SettingsView
  openLink(input:{url:string}): Promise<void>
  openDataFolder(): Promise<void>
  backup(): Promise<string | null>
  exportData(): Promise<string | null>
  restore(): Promise<boolean>
  toggleMCP(input:{enabled:boolean}): Promise<SettingsView>
  copyMCP(): void
  showLicense(): Promise<void>
  refresh(): Promise<void>
}
export interface Services {app:AppApi;data:DataApi;vp:VPApi;coach:CoachApi}
export type AsyncService<T> = {[M in keyof T]: T[M] extends (...args:infer A)=>infer R ? (...args:A)=>Promise<Awaited<R>> : never}
export type Client = {[G in keyof Services]: AsyncService<Services[G]>}
export type PageId = 'home'|'settings'|'history'|'library'|'problem'|'vp'|'coach'|'train'|'insights'
export interface Bridge {
  call(group:string,method:string,input?:unknown):Promise<unknown>
  subscribe(callback:(topic:string)=>void): ()=>void
}

// The privacy setting can carry the explicit first-enable acknowledgement
// without changing the persisted preference shape.
declare module '../coach/api' {
  interface CoachApi {
    setHistoryAccess(input: {
      enabled: boolean
      confirmed?: boolean
      confirm?: boolean
      acknowledged?: boolean
    }): void
  }
}
