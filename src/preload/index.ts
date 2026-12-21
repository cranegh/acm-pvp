// SPDX-License-Identifier: GPL-3.0-only
import {contextBridge,ipcRenderer} from 'electron'
import {permitted} from '../shared/bridge'
import type {Bridge} from '../shared/types'

const bridge:Bridge={
  async call(group,method,input){
    if(!permitted(group,method))throw new Error('不支持的操作。')
    const reply=await ipcRenderer.invoke('acm:call',group,method,input)
    if(!reply.ok)throw new Error(reply.error)
    return reply.result
  },
  subscribe(callback) {
    const handle=(_:Electron.IpcRendererEvent,topic:string)=>callback(topic)
    ipcRenderer.on('acm:changed',handle)
    return ()=>ipcRenderer.removeListener('acm:changed',handle)
  }
}
contextBridge.exposeInMainWorld('acm',bridge)

