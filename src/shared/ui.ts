// SPDX-License-Identifier: GPL-3.0-only
import {useSyncExternalStore} from 'react'
import type {Bridge,Client,PageId} from './types'
export type {PageId,SettingsView} from './types'
declare global { interface Window { acm: Bridge } }

function service(group:string) {
  return new Proxy({}, {get(_target,key){
    if(typeof key !== 'string' || key==='then') return
    return (input?:unknown) => window.acm.call(group,key,input)
  }})
}
export const api = Object.freeze({app:service('app'), data:service('data'), vp:service('vp'), coach:service('coach')}) as Client
export function navigate(page:PageId,params:Record<string,string>={}) {
  window.dispatchEvent(new CustomEvent('app:navigate',{detail:{page,params}}))
}
export interface PageProps {
  page:PageId
  params:Record<string,string>
  go:typeof navigate
}
export function toast(message:string,tone:'success'|'error'|'info'='info') {
  window.dispatchEvent(new CustomEvent('app:toast',{detail:{message,tone}}))
}

const revisions=new Map<string,number>()
const listeners=new Set<()=>void>()
const release=window.acm.subscribe(topic=>{
  revisions.set(topic,(revisions.get(topic)??0)+1)
  listeners.forEach(listener=>listener())
})
if(import.meta.hot) import.meta.hot.dispose(()=>release())
function subscribe(listener:()=>void) {
  listeners.add(listener)
  return ()=>{listeners.delete(listener)}
}
export function useRevision(...topics:string[]) {
  return useSyncExternalStore(subscribe,()=> (topics.length?topics:[...revisions.keys()]).reduce((n,t)=>n+(revisions.get(t)??0),0))
}
