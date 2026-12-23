// SPDX-License-Identifier: GPL-3.0-only
import {app,BrowserWindow,Menu,dialog,shell,ipcMain,safeStorage,session,clipboard} from 'electron'
import {mkdirSync,realpathSync} from 'node:fs'
import {resolve,join,parse} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createData} from '../data/service'
import {createVP} from '../vp/service'
import {createCoach} from '../coach/service'
import {coachTools} from '../coach/tools'
import {blindProblems} from '../coach/blind'
import type {AppContext} from '../shared/core'
import type {AppApi,Services} from '../shared/types'
import {permitted} from '../shared/bridge'
import {SettingsStore,type Vault} from './settings'
import {LocalMCP} from './mcp'
import {ModelClient} from './model'
import {externalLink,ojRequests,type Fetcher} from './network'
import {openDatabase,backupDatabase,restoreDatabase,exportData} from './database'

const root=join(__dirname,'..')
const renderer=join(__dirname,'renderer','index.html')
const devUrl=!app.isPackaged && process.env.ACM_DEV_URL==='http://127.0.0.1:5181'?'http://127.0.0.1:5181/':null
const uiUrl=devUrl??pathToFileURL(renderer).href
const shutdown=new AbortController()
let win:BrowserWindow|undefined
let closing=false

function storage():Vault|null {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'))return null
  return {encrypt:s=>safeStorage.encryptString(s).toString('base64'),decrypt:s=>safeStorage.decryptString(Buffer.from(s,'base64'))}
}

function launch() {
  const dir=app.getPath('userData')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const database=join(dir,'training.sqlite')
  const db=openDatabase(database)
  const settings=new SettingsStore(dir,storage())
  const remote=session.fromPartition('acm-remote',{cache:false})
  const transport:Fetcher=(url,opts)=>remote.fetch(url,{...opts,bypassCustomProtocolHandlers:true})
  const model=new ModelClient(settings,transport)
  let current:Services
  let work=0
  let restoring=false
  let revision=0
  let interval:ReturnType<typeof setInterval>|undefined
  const resources=app.isPackaged?process.resourcesPath:root
  function changed(topic:string) {
    if(topic==='data')revision++
    if(win&&!win.isDestroyed())win.webContents.send('acm:changed',topic)
  }
  const ctx:AppContext={
    db,accounts:()=>settings.accounts,cookie:p=>settings.cookie(p),roots:()=>settings.roots,
    allowCode:()=>settings.allowCode,model,changed,revision:()=>revision,
    fetch:ojRequests(transport,shutdown.signal)
  }
  function services():Services {
    const data=createData(ctx)
    const vp=createVP(ctx,data)
    const coach=createCoach(ctx,data,vp)
    return {app:application,data,vp,coach}
  }
  const mcp=new LocalMCP(()=>coachTools(current.data,current.vp,current.coach.profile,()=>blindProblems(ctx)),app.getVersion())
  const view=()=>settings.view(app.getVersion(),mcp.state())
  const updated=()=>{changed('app');return view()}
  function schedule() {
    clearInterval(interval)
    if(settings.syncMinutes>0)interval=setInterval(()=>void refresh(),settings.syncMinutes*60_000)
  }
  let refreshing:Promise<void>|undefined
  function refresh() {
    if(refreshing)return refreshing
    if(closing||restoring)return Promise.resolve()
    work++
    refreshing=(async()=>{
      const {data,vp}=current
      const accounts=settings.accounts
      const scan=settings.roots.length?data.scanCode():Promise.resolve()
      const sync=async()=>{
        if(!accounts.length)return
        await data.sync()
        if(closing)return
        await vp.syncVP({auto:true})
      }
      const catalog=async()=>{
        const stale=Date.now()/1000-86400
        for (const s of data.status()){
          if(closing)break
          if(s.account && s.platform!=='luogu' && (s.catalogAt??0)<stale)
            await data.syncCatalog({platform:s.platform})
        }
      }
      await Promise.allSettled([scan,sync(),catalog()])
    })().finally(()=>{work--;refreshing=undefined;changed('data')})
    return refreshing
  }
  async function destination(kind:'backup'|'export'){
    const isBackup=kind==='backup'
    const extension=isBackup?'sqlite':'json'
    const result=await dialog.showSaveDialog(win!,{
      title:isBackup?'备份训练数据':'导出当前训练记录',
      defaultPath:'acm-pvp-'+new Date().toISOString().slice(0,10)+'.'+extension,
      filters:[{name:isBackup?'ACM PvP 数据库':'JSON',extensions:[extension]}]
    })
    if(result.canceled||!result.filePath)return null
    const path=resolve(result.filePath)
    if(path===database||path===join(dir,'preferences.json') || !path.toLowerCase().endsWith('.'+extension))
      throw new Error('请指定其他文件名，保留 .'+extension+' 后缀。')
    if(isBackup)backupDatabase(db,path)
    else exportData(current,path)
    return path
  }

  const application:AppApi={
    settings:view,
    preferences(input){
      if(input.allowCode===false && settings.allowCode)current.coach.cancel()
      settings.preferences(input);schedule();return updated()
    },
    updateAccount(input) {
      current.coach.cancel()
      settings.updateAccount(input)
      changed('data')
      return updated()
    },
    saveModel(input){current.coach.cancel();settings.saveModel(input);return updated()},
    testModel:input=>model.test(input),
    listModels:input=>model.listModels(input),
    async addRoot() {
      const choice=await dialog.showOpenDialog(win!,{properties:['openDirectory'],title:'选择保存竞赛源码的目录'})
      if(choice.canceled||!choice.filePaths[0])return view()
      const directory=realpathSync(choice.filePaths[0])
      if(directory===parse(directory).root)throw new Error('请选择保存竞赛源码的子目录。')
      settings.addRoot(directory)
      await current.data.scanCode()
      return updated()
    },
    removeRoot({root}){settings.removeRoot(root);changed('data');return updated()},
    async openLink({url}){await shell.openExternal(externalLink(url))},
    async openDataFolder(){if(await shell.openPath(dir))throw new Error('无法打开数据目录。')},
    async showLicense(){if(await shell.openPath(join(resources,app.isPackaged?'ACM-PvP-LICENSE.txt':'LICENSE')))throw new Error('无法打开许可证。')},
    backup:()=>destination('backup'),
    exportData:()=>destination('export'),
    async restore() {
      const choice=await dialog.showOpenDialog(win!,{
        properties:['openFile'],title:'选择 ACM PvP 数据库备份',filters:[{name:'ACM PvP',extensions:['sqlite']}]
      })
      if(choice.canceled||!choice.filePaths[0])return false
      const ok=await dialog.showMessageBox(win!,{type:'warning',title:'恢复本地训练数据',
        message:'将用备份替换当前训练记录。',detail:'恢复前会在应用数据目录自动备份。当前账号设置、模型密钥和授权目录保持不变。',
        buttons:['取消','恢复'],defaultId:0,cancelId:0})
      if(ok.response!==1)return false
      if(work>1)throw new Error('仍有同步或对话正在进行。请稍候再恢复备份。')
      restoring=true
      try {
        backupDatabase(db,join(dir,'before-restore-'+Date.now()+'.sqlite'))
        restoreDatabase(db,choice.filePaths[0])
        mcp.stop()
        current=services()
        for(const topic of ['data','coach','vp','app'])changed(topic)
        return true
      } finally { restoring=false }
    },
    async toggleMCP({enabled}) {
      if(enabled===true)await mcp.start()
      else mcp.stop()
      return updated()
    },
    copyMCP(){clipboard.writeText(mcp.connection())},
    refresh
  }
  current=services()
  schedule()
  ipcMain.handle('acm:call',async(e,group:string,method:string,input:unknown)=>{
    if(!win || e.sender!==win.webContents || e.senderFrame!==e.sender.mainFrame ||
       e.senderFrame.url!==uiUrl || !permitted(group,method))return {ok:false,error:'未授权的请求。'}
    if(restoring||closing)return {ok:false,error:'正在恢复或关闭，请稍候。'}
    work++
    try {
      const action=Reflect.get(current[group],method)
      const result=await Reflect.apply(action,current[group],[input])
      return {ok:true,result}
    } catch(err) {
      const text=err instanceof Error?err.message:''
      return {ok:false,error:/[\u3400-\u9fff]/.test(text)?text.slice(0,420):'未能完成操作，请检查输入和网络后重试。'}
    } finally {work--}
  })
  function createWindow(){
    const window=new BrowserWindow({
      title:'ACM PvP',width:1344,height:888,minWidth:1060,minHeight:720,show:false,
      backgroundColor:'#f5f7fb',autoHideMenuBar:true,
      icon:join(resources,'resources','icon.png'),
      webPreferences:{preload:join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,
        sandbox:true,webSecurity:true,webviewTag:false,devTools:!app.isPackaged}
    })
    win=window
    Menu.setApplicationMenu(null)
    window.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    window.webContents.on('will-navigate',event=>event.preventDefault())
    window.webContents.on('will-attach-webview',event=>event.preventDefault())
    window.webContents.session.setPermissionRequestHandler((_,__,cb)=>cb(false))
    window.webContents.session.setPermissionCheckHandler(()=>false)
    window.on('closed',()=>{win=undefined})
    window.once('ready-to-show',()=>window.show())
    void window.loadURL(uiUrl)
  }
  createWindow()
  app.on('activate',()=>{if(!win)createWindow()})
  app.on('before-quit',()=>{
    closing=true
    clearInterval(interval)
    current.coach.cancel()
    shutdown.abort()
    mcp.stop()
  })
  app.on('will-quit',()=>{if(db.isOpen)db.close()})
  if(settings.syncMinutes>0)void refresh()
}

if(!app.requestSingleInstanceLock())app.quit()
else {
  app.on('second-instance',()=>{if(win?.isMinimized())win.restore();win?.focus()})
  app.on('window-all-closed',()=>app.quit())
  app.whenReady().then(launch).catch(err=>{
    const message=err instanceof Error?err.message:''
    dialog.showErrorBox('无法启动 ACM PvP',/[\u3400-\u9fff]/.test(message)?message:'请检查本地数据目录是否可用。')
    app.quit()
  })
}
