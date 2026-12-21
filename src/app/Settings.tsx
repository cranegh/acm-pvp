// SPDX-License-Identifier: GPL-3.0-only
import {useEffect,useState,type ReactNode} from 'react'
import {AlertCircle,ArrowUpRight,Check,ChevronRight,CloudDownload,Copy,Database,Download,FileCode2,FolderOpen,KeyRound,Link2,LockKeyhole,Monitor,Plus,RefreshCw,Save,Server,Sparkles,Trash2,Upload,X} from 'lucide-react'
import {api,toast,useRevision,type SettingsView,type PageProps} from '../shared/ui'
import {platforms,platformName,providers,type Platform,type Provider,type Theme,type ModelUpdate} from '../shared/types'
import type {SyncStatus} from '../data/api'
import './settings.css'

const sections=[
  {id:'accounts',label:'刷题账号',Icon:Link2},
  {id:'storage',label:'代码与数据',Icon:Database},
  {id:'model',label:'模型服务',Icon:Sparkles},
  {id:'general',label:'偏好设置',Icon:Monitor},
] as const
const friendly=(err:unknown)=>err instanceof Error?err.message:'操作失败，请重试。'
function Action({run,className='btn',children,disabled}:{run:()=>Promise<unknown>;className?:string;children:ReactNode;disabled?:boolean}){
  const [loading,setLoading]=useState(false)
  return <button className={className} disabled={loading||disabled} onClick={async()=>{
    setLoading(true)
    try{await run()}catch(err){toast(friendly(err),'error')}finally{setLoading(false)}
  }}>{loading?<span className="spinner"/>:null}{children}</button>
}
const cookieNote={
  luogu:'Cookie 是登录凭证。登录洛谷并打开提交记录页，按 F12 → 网络，刷新后选中 record/list 请求。在「标头 → 请求标头 → Cookie」里找到两项，按 _uid=你的数字UID; __client_id=对应值 的格式粘贴。',
  atcoder:'公开提交只需用户名。同步需要登录的 VP 榜单时，登录 AtCoder 并打开榜单，按 F12 → 网络，刷新并选中榜单请求。在「标头 → 请求标头 → Cookie」里复制 REVEL_SESSION=对应值。',
}
function AccountSettings({p,settings,status}:{p:Platform;settings:SettingsView;status?:SyncStatus}) {
  const account=settings.accounts.find(a=>a.platform===p)
  const [handle,setHandle]=useState(account?.handle??'')
  const [cookie,setCookie]=useState('')
  const [advanced,setAdvanced]=useState(false)
  const [unlink,setUnlink]=useState(false)
  const isCF=p==='codeforces'
  const busy=status?.running
  const logout=async()=>{
    await api.app.updateAccount({platform:p,handle:''})
    setUnlink(false)
    toast('已解除绑定，原账号的本地记录仍保留。','success')
  }
  const sync=async(full=false)=>{
    const result=(await api.data.sync({platform:p,full})).find(a=>a.platform===p)
    if(result?.error)throw new Error(result.error)
    toast(`${platformName[p]} 已同步，共 ${result?.submissions??0} 条提交。`,'success')
    if(isCF)void api.vp.syncVP({platform:p,auto:true}).catch(()=>{})
  }
  const save=async()=>{
    await api.app.updateAccount({platform:p,handle,cookie:cookie.trim()||undefined})
    setCookie('')
    toast('账号已保存，正在同步…','success')
    await sync()
    if(!status?.catalogAt && p!=='luogu')void api.data.syncCatalog({platform:p}).catch(()=>{})
  }
  return <section className="card stack pref-account">
    <div className="between"><h2 className="row"><span className={'platform-logo '+(isCF?'CF':'ABC')}>{isCF?'CF':p==='atcoder'?'ABC':'洛'}</span>{platformName[p]}</h2>
      {account?<span className={'badge '+(status?.error?'orange':'green')}>{busy?'同步中':status?.error?'需要处理':'已绑定'}</span>:<span className="badge">未连接</span>}
    </div>
    <div className="row pref-account-row">
      <input aria-label={platformName[p]+(p==='luogu'?' UID':' 用户名')} autoComplete="off" spellCheck={false} value={handle} onChange={e=>setHandle(e.target.value)} placeholder={p==='luogu'?'洛谷数字 UID':'请输入 '+platformName[p]+' 用户名'}/>
      <Action className="btn primary" run={save} disabled={busy||!handle.trim()}>{account?'保存并同步':'连接并同步'}</Action>
      {account&&<button className="btn ghost" onClick={()=>setUnlink(true)}>解除绑定</button>}
    </div>
    {isCF&&<small>通过 Codeforces 公开接口同步提交，只需用户名。</small>}
    {p!=='codeforces'&&<div className="stack pref-cookie">
      <button className="more-link" onClick={()=>setAdvanced(!advanced)}><KeyRound size={14}/>登录 Cookie {account?.hasCookie?'（已配置）':p==='luogu'?'（同步必填）':'（仅 VP 榜单需要）'}<ChevronRight size={14} style={{transform:advanced?'rotate(90deg)':''}}/></button>
      {(advanced||(p==='luogu'&&!account?.hasCookie))&&<>
        <small>{cookieNote[p]} 请勿分享此值。</small>
        <div className="row pref-account-row">
          <input autoComplete="new-password" type="password" value={cookie} onChange={e=>setCookie(e.target.value)} placeholder={account?.hasCookie?'留空保留已有凭据':'粘贴本站的 Cookie 值'} aria-label={platformName[p]+' Cookie'}/>
          {account?.hasCookie&&<Action run={async()=>{await api.app.updateAccount({platform:p,handle:account.handle,cookie:''});setCookie('')}}>清除 Cookie</Action>}
        </div>
      </>}
    </div>}
    {account&&<>
      <div className="between">
        <small>共 {status?.submissions??0} 条提交 · {status?.lastSuccess?'上次同步 '+new Date(status.lastSuccess*1000).toLocaleString('zh-CN'):'等待首次同步'}{status?.hasMore?' · 仍有历史待补齐':''}</small>
        <Action className="btn small" disabled={busy} run={()=>sync(true)}><CloudDownload size={14}/>重新拉取历史</Action>
      </div>
      {(status?.error||status?.warning)&&<p className="pref-alert"><AlertCircle size={15}/>{status.error||status.warning}</p>}
    </>}
    {p==='atcoder'&&<small>通过 AtCoder Problems 获取提交，历史记录可能有延迟。官方分取自 AtCoder。</small>}
    {unlink&&<div className="pref-delete"><span>解除与 {account?.handle} 的绑定并清除登录信息？本机题史会保留。</span><button className="btn small" onClick={()=>setUnlink(false)}>取消</button><Action className="btn danger small" run={logout}>解除</Action></div>}
  </section>
}
function ModelSettings({settings}:{settings:SettingsView}){
  const [provider,setProvider]=useState<Provider>(settings.model.provider)
  const [url,setUrl]=useState(settings.model.url)
  const [model,setModel]=useState(settings.model.model)
  const [token,setToken]=useState('')
  const [models,setModels]=useState<string[]>([])
  const [notice,setNotice]=useState('')
  const [clear,setClear]=useState(false)
  const retained=settings.model.hasKey&&provider===settings.model.provider&&url===settings.model.url
  const input:ModelUpdate={provider,url,model,key:token||undefined}
  const choose=(key:Provider)=>{
    setProvider(key);setToken('');setModels([]);setNotice('')
    setUrl(providers[key].url);setModel(providers[key].model)
  }
  return <>
    <section className="card stack">
      <div className="between"><h2>教练使用的模型</h2><span className={'badge '+(settings.model.configured?'green':'')}>{settings.model.configured?'已配置':'本地模式'}</span></div>
      <div className="pref-providers">{(Object.keys(providers) as Provider[]).map(key=>
        <button key={key} className={key===provider?'selected':''} onClick={()=>choose(key)}>{providers[key].label}{key===provider&&<Check size={14}/>}</button>)}</div>
      <label className="field">服务地址<input spellCheck={false} placeholder="https://example.com/v1" value={url} onChange={e=>{setUrl(e.target.value);setToken('');setModels([]);setNotice('')}}/></label>
      <label className="field">API Key<input type="password" autoComplete="new-password" value={token} placeholder={retained?'已保存，留空保持不变':'粘贴 API Key，本地兼容服务可留空'} onChange={e=>setToken(e.target.value.trim())}/></label>
      <div className="field"><label htmlFor="model">模型 ID</label><div className="row pref-account-row">
        <input id="model" spellCheck={false} value={model} onChange={e=>setModel(e.target.value)} list="model-list" placeholder="输入模型名或从列表选择"/>
        <datalist id="model-list">{models.map(id=><option key={id} value={id}/>)}</datalist>
        <Action disabled={!url} run={async()=>{const list=await api.app.listModels(input);setModels(list);setNotice('读取到 '+list.length+' 个模型，在输入框选择或直接填写。')}}>获取列表</Action>
      </div></div>
      <div className="row">
        <Action className="btn primary" disabled={!url||!model} run={async()=>{await api.app.saveModel(input);setToken('');toast('模型已保存','success')}}><Save size={16}/>保存配置</Action>
        <Action disabled={!url||!model} run={async()=>{setNotice('');try{const test=await api.app.testModel(input);setNotice(test.message+' 用时 '+(test.elapsed/1000).toFixed(1)+' 秒。')}catch(err){setNotice(friendly(err))}}}>测试对话与工具</Action>
        {retained&&<button className="btn ghost danger" onClick={()=>setClear(true)}>清除密钥</button>}
      </div>
      {notice&&<div className="pref-message">{notice}</div>}
      {clear&&<div className="pref-delete"><span>清除已保存的 API Key？</span><button className="btn small" onClick={()=>setClear(false)}>取消</button><Action className="btn small danger" run={async()=>{await api.app.saveModel({...settings.model,key:''});setToken('');setClear(false)}}>确认清除</Action></div>}
      <small>使用兼容 Chat Completions 的接口。测试会发送简短指令，服务商可能收费。{provider==='openai'?'ChatGPT Plus 不含 OpenAI API 额度，请使用 API 平台的密钥。':'订阅和 API 额度由服务商分别管理。'}</small>
    </section>
    <section className="card stack">
      <h2>模型能看到什么</h2>
      <p>发起在线对话、请求讲解或让模型选题时，会把所需的题目、提交概况、复盘和对话内容发往你配置的服务。同步、浏览题史和本地规则选题不调用模型。</p>
      <label className="row"><input type="checkbox" checked={settings.allowCode} onChange={e=>void api.app.preferences({allowCode:e.target.checked})}/>允许在对话中选择发送关联源码</label>
      <small>开启后，每次发送前仍需确认文件。系统不会自动上传目录、快照或登录信息。</small>
    </section>
  </>
}
function Storage({settings,go}:{settings:SettingsView;go:PageProps['go']}) {
  const [notice,setNotice]=useState('')
  const [removing,setRemoving]=useState('')
  const [report,setReport]=useState('')
  async function save(kind:'backup'|'exportData'){
    const file=await api.app[kind]()
    if(file)setReport((kind==='backup'?'备份已写入 ':'训练记录已导出到 ')+file)
  }
  return <>
    <section className="card stack">
      <div className="between"><h2>本地代码目录</h2><Action className="btn primary" run={()=>api.app.addRoot()}><Plus size={15}/>添加目录</Action></div>
      <p>只读扫描你选择的目录。文件名包含题号时会尝试关联，例如 <code>CF1921D.cpp</code>、<code>abc300_d.py</code> 或 <code>P1001.cpp</code>。也可在题目详情里手动关联文件、保存快照和比较版本。</p>
      {settings.roots.map(dir=><div className="between pref-file" key={dir}><FileCode2 size={17}/><span>{dir}</span>
        {removing===dir?<><button className="btn small" onClick={()=>setRemoving('')}>取消</button><Action className="btn small danger" run={async()=>{await api.app.removeRoot({root:dir});setNotice('');setRemoving('')}}>撤销授权</Action></>:
          <button className="icon-btn" aria-label="移除目录授权" onClick={()=>setRemoving(dir)}><Trash2 size={15}/></button>}
      </div>)}
      {settings.roots.length>0&&<div className="row">
        <Action run={async()=>{const stats=await api.data.scanCode();setNotice(`发现 ${stats.files} 个文件，已关联 ${stats.linked} 个，${stats.ambiguous} 个待确认。`)}}><RefreshCw size={15}/>重新扫描</Action>
        <small>{notice||'撤销授权不会修改原文件。'}</small>
      </div>}
    </section>
    <section className="card stack">
      <h2>备份与导出</h2>
      <p>数据库备份包含本机所有账号的训练数据、对话和已保存的代码快照。JSON 仅导出当前账号视图，适合阅读。两者均不导出凭据，文件本身未加密，请妥善保存。</p>
      <div className="row">
        <Action className="btn primary" run={()=>save('backup')}><Download size={15}/>备份数据库</Action>
        <Action run={async()=>{if(await api.app.restore()){toast('备份已恢复','success');go('home')}}}><Upload size={15}/>恢复备份</Action>
        <Action run={()=>save('exportData')}>导出 JSON</Action>
      </div>
      {report&&<small>{report}</small>}
      <div className="between"><small className="ellipsis" title={settings.dataPath}>{settings.dataPath}</small>
        <Action className="btn small" run={()=>api.app.openDataFolder()}><FolderOpen size={14}/>打开数据目录</Action></div>
    </section>
    <section className="card stack">
      <div className="between"><h2 className="row"><Server size={18}/>本地 MCP 服务</h2>
        <Action run={()=>api.app.toggleMCP({enabled:!settings.mcp.running})}>{settings.mcp.running?'关闭服务':'本次启动'}</Action></div>
      <p>让兼容 MCP 的桌面助手只读查询提交、题库、画像、复盘和 VP。仅监听本机地址，外部助手可能把查询内容发给其模型服务。关闭或退出应用后，连接信息失效。</p>
      {settings.mcp.running&&<><div className="between"><code>{settings.mcp.url}</code>
        <Action className="btn small" run={async()=>{await api.app.copyMCP();toast('已复制包含本次访问令牌的配置，请勿分享。','success')}}><Copy size={14}/>复制连接配置</Action></div><small>配置中含访问令牌，仅粘贴给受信任的本机客户端。</small></>}
    </section>
  </>
}
function General({settings}:{settings:SettingsView}){
  const [name,setName]=useState(settings.name)
  return <>
    <section className="card stack">
      <h2>个人偏好</h2>
      <label className="field">显示名称<div className="row pref-account-row"><input value={name} maxLength={40} placeholder="不填写时显示已绑定的账号名" onChange={e=>setName(e.target.value)}/>
        <Action run={async()=>{await api.app.preferences({name});toast('显示名称已更新','success')}}><Save size={14}/>保存</Action></div></label>
      <div className="between"><span>外观</span><div className="segmented">{(['light','dark','system'] as Theme[]).map(theme=>
        <button key={theme} className={settings.theme===theme?'active':''} onClick={()=>void api.app.preferences({theme})}>{{light:'浅色',dark:'深色',system:'跟随系统'}[theme]}</button>)}</div></div>
      <label className="between">自动同步<select value={settings.syncMinutes} onChange={e=>void api.app.preferences({syncMinutes:Number(e.target.value)})}>
        {[15,30,60,120,0].map(t=><option key={t} value={t}>{t?'启动时及每 '+t+' 分钟':'仅手动刷新'}</option>)}
      </select></label>
      <div className="between"><span>首页设置向导</span><Action className="btn small" run={()=>api.app.preferences({onboarded:!settings.onboarded})}>{settings.onboarded?'恢复显示':'隐藏向导'}</Action></div>
    </section>
    <section className="card stack">
      <div className="between"><h2>ACM PvP</h2><span className="badge">v{settings.version}</span></div>
      <p>本地算法竞赛训练工具。感谢 ICPC Workbench、CF Compass、Carrot 和 AtCoder Problems。</p>
      <div><Action run={()=>api.app.showLicense()}>GPL-3.0-only <ArrowUpRight size={14}/></Action></div>
    </section>
  </>
}

export default function Settings({params,go}:PageProps) {
  const [section,setSection]=useState(sections.find(s=>s.id===params.section)?.id??'accounts')
  const [settings,setSettings]=useState<SettingsView>()
  const [status,setStatus]=useState<SyncStatus[]>([])
  const rev=useRevision('app','data')
  useEffect(()=>{
    let live=true
    Promise.all([api.app.settings(),api.data.status()]).then(([s,st])=>{if(live){setSettings(s);setStatus(st)}}).catch(e=>toast(e.message,'error'))
    return ()=>{live=false}
  },[rev])
  if(!settings)return <div className="empty-state">读取设置中…</div>
  return <div className="pref">
    <div className="page-head"><h1>设置</h1><button className="btn" onClick={()=>go('home')}>回到概览</button></div>
    <div className="pref-layout">
      <div className="card pref-sections">
        {sections.map(({id,label,Icon})=><button key={id} className={section===id?'active':''} onClick={()=>setSection(id)}><Icon size={17}/>{label}</button>)}
      </div>
      <div className="stack">
        {['model','accounts'].includes(section)&&<div className="pref-privacy"><LockKeyhole size={16}/>{settings.vault==='system'?'凭据通过系统密钥服务加密保存在这台电脑。':'系统密钥服务不可用。本次填写的凭据仅在应用退出前有效。'}</div>}
        {section==='accounts'&&platforms.map(p=><AccountSettings key={p+settings.accounts.find(a=>a.platform===p)?.handle} p={p} settings={settings} status={status.find(s=>s.platform===p)}/>)}
        {section==='model'&&<ModelSettings settings={settings}/>}
        {section==='storage'&&<Storage settings={settings} go={go}/>}
        {section==='general'&&<General settings={settings}/>}
      </div>
    </div>
  </div>
}
