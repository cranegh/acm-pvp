// SPDX-License-Identifier: GPL-3.0-only
import {sameBase} from '../shared/endpoint'
import {useEffect,useRef,useState,type ReactNode} from 'react'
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
const cookieNote:Partial<Record<Platform,string>>={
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
        {cookieNote[p]&&<small>{cookieNote[p]} 请勿分享此值。</small>}
        <div className="row pref-account-row">
          <input autoComplete="new-password" type="password" value={cookie} onChange={e=>setCookie(e.target.value)} placeholder={account?.hasCookie?'留空保留已有凭据':p==='luogu'?'_uid=; __client_id=':'粘贴本站的 Cookie 值'} aria-label={platformName[p]+' Cookie'}/>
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
function ModelSettings({settings,onOpenMcp,historyAccess,onHistoryChange}:{settings:SettingsView;onOpenMcp:()=>void;historyAccess:boolean;onHistoryChange:(enabled:boolean)=>void}){
  const [codex,setCodex]=useState(!!settings.model.codex)
  const revision=useRef(0)
  const [provider,setProvider]=useState<Provider>(settings.model.provider)
  const [url,setUrl]=useState(settings.model.url)
  const [model,setModel]=useState(settings.model.model)
  const [contextTokens,setContextTokens]=useState(String(settings.model.contextTokens ?? ''))
  const [token,setToken]=useState('')
  const [models,setModels]=useState<string[]>([])
  const [notice,setNotice]=useState('')
  const [clear,setClear]=useState(false)
  const retained=settings.model.hasKey&&provider===settings.model.provider&&sameBase(url,settings.model.url)
  const input:ModelUpdate={provider,url,model,codex,contextTokens:contextTokens?Number(contextTokens):undefined,key:codex?undefined:token||undefined}
  function resetList(){
    revision.current++
    setModels([]);setNotice('');setClear(false)
  }
  async function fetchList(){
    resetList()
    const current=revision.current
    try {
      const list=await api.app.listModels(input)
      if(current!==revision.current)return
      setModels(list)
      if(list.length===1)setModel(list[0])
      setNotice('读取到 '+list.length+' 个模型。可从下方列表选择，也可手动填写模型 ID。')
    }catch(error){if(current===revision.current)setNotice(friendly(error))}
  }
  const choose=(key:Provider)=>{
    if(key===provider)return
    setProvider(key);setToken('');resetList()
    setUrl(providers[key].url);setModel(providers[key].model)
  }
  return <>
    <section className="card stack">
      <div className="between"><h2>教练使用的模型</h2><span className={'badge '+(settings.model.configured?'green':'')}>{settings.model.codex?'当前使用 Codex':settings.model.configured?'当前使用 API':'本地模式'}</span></div>
      <div className="segmented" aria-label="教练接入方式">
        <button className={!codex?'active':''} onClick={()=>{setCodex(false);resetList()}}>API / 中转站</button>
        <button className={codex?'active':''} onClick={()=>{setCodex(true);resetList()}}>Codex 官方账号</button>
      </div>
      {codex?<div className="pref-guide">
        <strong>使用本机 Codex CLI</strong>
        <p>在终端运行 <code>codex login</code>，用 ChatGPT 账号登录。请使用支持隔离工具会话的新版 Codex CLI，并确保应用能找到 codex 命令。</p>
        <small>测试和对话会使用账号额度。应用只提供教练查询工具，无需开启外部 MCP。切换后保留已保存的 API 配置。</small>
      </div>:<>
      <div className="pref-providers">{(Object.keys(providers) as Provider[]).map(key=>
        <button key={key} className={key===provider?'selected':''} onClick={()=>choose(key)}>{providers[key].label}{key===provider&&<Check size={14}/>}</button>)}</div>
      <label className="field">服务地址<input spellCheck={false} placeholder="https://example.com/v1" value={url} onChange={e=>{if(url.trim()&&!sameBase(url,e.target.value))setToken('');setUrl(e.target.value);resetList()}}/></label>
      <label className="field">API Key<input type="password" autoComplete="new-password" value={token} placeholder={retained?'已保存，留空保持不变':'粘贴 API Key，本地兼容服务可留空'} onChange={e=>{setToken(e.target.value.trim());resetList()}}/></label>
      <div className="field"><label htmlFor="model">模型 ID</label><div className="row pref-account-row">
        <input id="model" spellCheck={false} value={model} onChange={e=>setModel(e.target.value)} placeholder="输入模型名或从列表选择"/>
        <Action disabled={!url} run={fetchList}>获取列表</Action>
      </div></div>
      {models.length>0&&<label className="field">可用模型（{models.length}）
        <select value={models.includes(model)?model:''} onChange={e=>{setModel(e.target.value);setNotice('')}}>
          <option value="" disabled>请选择模型</option>
          {models.map(id=><option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
      </>}
      <label className="field">上下文窗口（Token，可选）<input type="number" min={8192} max={2000000} value={contextTokens}
        placeholder={codex?'默认按 65536 估算':'默认按 32768 估算'} onChange={e=>setContextTokens(e.target.value)}/></label>
      <small>可填写当前模型支持的总长度。教练会为工具和回复留出空间，优先保留本轮原话。</small>
      <div className="row">
        <Action className="btn primary" disabled={!codex&&(!url||!model)} run={async()=>{await api.app.saveModel(input);setToken('');resetList();toast('模型已保存','success')}}><Save size={16}/>保存配置</Action>
        <Action disabled={!codex&&(!url||!model)} run={async()=>{const current=++revision.current;setNotice('');try{const test=await api.app.testModel(input);if(current===revision.current)setNotice(test.message+' 用时 '+(test.elapsed/1000).toFixed(1)+' 秒。')}catch(err){if(current===revision.current)setNotice(friendly(err))}}}>测试对话与工具</Action>
        {!codex&&retained&&<button className="btn ghost danger" onClick={()=>setClear(true)}>清除密钥</button>}
      </div>
      {notice&&<div className="pref-message">{notice}</div>}
      {clear&&<div className="pref-delete"><span>清除已保存的 API Key？</span><button className="btn small" onClick={()=>setClear(false)}>取消</button><Action className="btn small danger" run={async()=>{await api.app.saveModel({...settings.model,codex:false,key:''});setToken('');setClear(false)}}>确认清除</Action></div>}
      {!codex&&provider==='openai'&&<div className="pref-guide">
        <div className="pref-guide-head"><strong>使用 ChatGPT Plus / Pro 订阅？</strong></div>
        <p>ChatGPT Plus / Pro 订阅不含 OpenAI API 额度。使用 OpenAI API 需要单独配置密钥。使用已登录的 Codex 请切换上方「Codex 官方账号」。也可以让 Codex CLI 等外部助手通过本地 MCP 服务只读查询训练数据。</p>
        <div className="pref-guide-actions">
          <button className="btn small" onClick={onOpenMcp}>前往本地 MCP 设置<ChevronRight size={14}/></button>
        </div>
      </div>}
      {!codex&&<small>使用兼容 Chat Completions 的接口。测试会发送简短指令，服务商可能收费。{provider!=='openai'&&'订阅和 API 额度由服务商分别管理。'}</small>}
      <small>只开启本地 MCP 服务无法启用应用内的 AI 选题、提示或讲解。请在这里填写并保存模型配置。</small>
    </section>
    <section className="card stack">
      <h2>模型能看到什么</h2>
      <p>在线对话、讲解、选题和自动提炼长期记忆时，应用会把所需的题目、提交概况、复盘、记忆和对话内容发往你配置的服务。同步、浏览题史、使用「记卡点」模式和按题号重做原题不调用模型。</p>
      <label className="row"><input type="checkbox" checked={settings.allowCode} onChange={e=>void api.app.preferences({allowCode:e.target.checked})}/>允许在对话中选择发送关联源码</label>
      <small>开启后，每次发送前仍需确认文件。系统不会自动上传目录、快照或登录信息。</small>
      <div className="stack">
        <label className="row"><input type="checkbox" checked={historyAccess} onChange={e=>onHistoryChange(e.target.checked)}/>允许跨对话引用原话并自动整理长期记忆</label>
        <small>按当前账号保存在本机。开启后，发送给模型服务的内容包括本轮输入、获准的相关片段和工具结果；自动整理请求也可能包含获准的过往原话。源码须逐次预览授权，且不进入自动整理；附带源码的对话和标记为「本轮不记」的消息始终排除。每轮最多多一次整理请求，可能产生费用。关闭后停止跨对话查原话和整理，已保存的长期记忆仍可使用。</small>
      </div>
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
  const codexToml=settings.mcp.url?`[mcp_servers.acm-pvp]\nurl = "${settings.mcp.url}"\nbearer_token_env_var = "ACM_PVP_MCP_TOKEN"`:''
  const copyCodex=async()=>{
    try{
      await navigator.clipboard.writeText(codexToml)
      toast('已复制 Codex CLI 配置示例。','success')
    }catch(err){
      toast(friendly(err),'error')
    }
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
      <small>删除卡点或长期记忆后，旧对话中的原话和当时的记忆更新仍可能随对话导出。需要移除时请另行删除相应对话。已有备份和导出文件不会自动修改。</small>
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
      <p>本地 MCP 仅供外部助手只读查询提交、题库、画像、复盘和 VP。外部助手可能把查询内容发给其模型服务。应用内 AI 功能需另行<button type="button" className="more-link" onClick={()=>go('settings',{section:'model'})}>配置模型服务</button>。</p>
      <small>服务仅监听本机地址。关闭服务或退出应用后连接失效。每次重启服务，地址可能改变，访问令牌也会重新生成。请重新复制连接配置，并在客户端核对地址和令牌。</small>
      {settings.mcp.running&&<>
        <div className="between"><code className="pref-mcp-url">{settings.mcp.url}</code>
          <Action className="btn small" run={async()=>{await api.app.copyMCP();toast('已复制包含本次访问令牌的配置，请勿分享。','success')}}><Copy size={14}/>复制连接配置</Action></div>
        <small>配置中含访问令牌，仅粘贴给受信任的本机客户端。</small>
        {settings.mcp.url&&<details className="pref-guide">
          <summary className="pref-guide-head"><strong>Codex CLI / MCP 接入示例</strong><ChevronRight size={14} className="pref-guide-chevron"/></summary>
          <div className="stack pref-guide-body">
            <small>「复制 TOML」只包含本次地址和令牌环境变量名。请从「复制连接配置」中获取本次访问令牌。</small>
            <div className="pref-guide-head">
              <small>Codex CLI（<code>~/.codex/config.toml</code>）</small>
              <button type="button" className="btn small" onClick={copyCodex}><Copy size={14}/>复制 TOML</button>
            </div>
            <pre className="pref-code"><code>{codexToml}</code></pre>
            <small>支持 Streamable HTTP 的桌面 MCP 客户端可使用复制的 JSON。使用 Codex CLI 时，请将 JSON 中 <code>Authorization</code> 里 <code>Bearer </code> 后的令牌设为环境变量 <code>ACM_PVP_MCP_TOKEN</code>。重启服务后，记得同时更新 TOML 中的地址和环境变量中的令牌。</small>
            <small>请勿将包含令牌的配置或环境变量提交到仓库或分享给他人。</small>
          </div>
        </details>}
      </>}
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

type HistoryAccessInput={enabled:boolean;confirmed?:boolean}
const setCoachHistoryAccess=(input:HistoryAccessInput)=>
  (api.coach.setHistoryAccess as (input:HistoryAccessInput)=>Promise<void>)(input)

export default function Settings({params,go}:PageProps) {
  const [section,setSection]=useState(sections.find(s=>s.id===params.section)?.id??'accounts')
  const [settings,setSettings]=useState<SettingsView>()
  const [status,setStatus]=useState<SyncStatus[]>([])
  const [historyAccess,setHistoryAccess]=useState(false)
  const [historyDialog,setHistoryDialog]=useState(false)
  const [historySaving,setHistorySaving]=useState(false)
  const rev=useRevision('app','data','coach')
  useEffect(()=>{
    let live=true
    Promise.all([api.app.settings(),api.data.status(),api.coach.historyAccess()])
      .then(([s,st,history])=>{if(live){setSettings(s);setStatus(st);setHistoryAccess(history)}})
      .catch(e=>toast(e.message,'error'))
    return ()=>{live=false}
  },[rev])
  async function changeHistory(enabled:boolean){
    if(enabled){setHistoryDialog(true);return}
    setHistorySaving(true)
    try{
      await setCoachHistoryAccess({enabled:false})
      setHistoryAccess(false)
      toast('已关闭跨对话引用。','success')
    }catch(e){toast(friendly(e),'error')}
    finally{setHistorySaving(false)}
  }
  async function confirmHistory(){
    setHistorySaving(true)
    try{
      await setCoachHistoryAccess({enabled:true,confirmed:true})
      setHistoryAccess(true)
      setHistoryDialog(false)
      toast('已开启跨对话引用。','success')
    }catch(e){toast(friendly(e),'error')}
    finally{setHistorySaving(false)}
  }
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
        {section==='model'&&<ModelSettings settings={settings} onOpenMcp={()=>setSection('storage')} historyAccess={historyAccess} onHistoryChange={enabled=>void changeHistory(enabled)}/>}
        {section==='storage'&&<Storage settings={settings} go={go}/>}
        {section==='general'&&<General settings={settings}/>}
      </div>
    </div>
    {historyDialog&&<div className="overlay" role="presentation" onMouseDown={e=>{
      if(e.target===e.currentTarget&&!historySaving)setHistoryDialog(false)
    }}>
      <section className="modal stack" role="dialog" aria-modal="true" aria-labelledby="pref-history-title">
        <div className="between">
          <h2 id="pref-history-title">首次开启跨对话引用</h2>
          <button type="button" className="icon-btn" disabled={historySaving} aria-label="关闭" onClick={()=>setHistoryDialog(false)}><X size={17}/></button>
        </div>
        <p>开启后，教练可以在当前账号的其他对话中查找获准引用的原话。发送给模型服务的内容包括本轮输入、获准的相关片段和工具结果；自动整理请求也可能包含获准的过往原话。</p>
        <p>源码须逐次预览授权，且不进入自动整理；附带源码的对话和标记为「本轮不记」的消息始终排除。登录凭据和整库不会随请求发送。</p>
        <p>每轮最多多一次整理请求，可能产生额外费用。关闭后停止跨对话查原话和整理，已保存的长期记忆仍可使用。该开关按当前账号保存在本机。</p>
        <div className="row">
          <button type="button" className="btn ghost" disabled={historySaving} onClick={()=>setHistoryDialog(false)}>取消</button>
          <button type="button" className="btn primary" disabled={historySaving} onClick={()=>void confirmHistory()}>{historySaving?'开启中…':'确认开启'}</button>
        </div>
      </section>
    </div>}
  </div>
}
