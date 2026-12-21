// SPDX-License-Identifier: GPL-3.0-only
import {Component, useEffect,useRef,useState,type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {ArrowLeft,ArrowRight,BarChart3,BookMarked,CheckCircle2,CircleAlert,Clock3,Database,
  House,Info,MessageSquareText,Moon,RefreshCw,Settings2,Sun,Swords,Target,X} from 'lucide-react'
import {api,navigate,toast,useRevision,type PageId,type PageProps,type SettingsView} from '../shared/ui'
import type {SyncStatus} from '../data/api'
import './base.css'
import History from '../data/History'
import Problem from '../data/Problem'
import VP from '../vp/Page'
import Train from '../coach/Train'
import Insights from '../coach/Insights'
import Coach from '../coach/Coach'
import Settings from './Settings'
import Home from './Home'
import mark from '../../resources/icon.svg'
import './app.css'

const pages={home:Home,train:Train,coach:Coach,vp:VP,history:History,library:History,problem:Problem,insights:Insights,settings:Settings}
type Route={page:PageId;params:Record<string,string>}
type Popup={message:string;tone:string;id:number}
const sections=[
  {label:'训练',entries:[['home','训练概览',House],['train','智能训练',Target],['vp','虚拟参赛',Swords],['coach','AI 教练',MessageSquareText]]},
  {label:'积累',entries:[['history','刷题记录',Clock3],['library','题库',BookMarked],['insights','个人画像',BarChart3]]}
] as const
class ErrorBoundary extends Component<{children:ReactNode},{failed:boolean}>{
  override state={failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  override render(){
    return this.state.failed?<div className="card empty-state"><CircleAlert/><h2>页面暂时无法显示</h2><button className="btn" onClick={()=>navigate('home')}>回到概览</button></div>:this.props.children
  }
}
function Shell(){
  const [history,setHistory]=useState<{items:Route[];index:number}>({items:[{page:'home',params:{}}],index:0})
  const route=history.items[history.index]
  const Page=pages[route.page]
  const [prefs,setPrefs]=useState<SettingsView>()
  const [status,setStatus]=useState<SyncStatus[]>([])
  const [busy,setBusy]=useState(false)
  const [popup,setPopup]=useState<Popup>()
  const [dark,setDark]=useState(false)
  const [error,setError]=useState('')
  const area=useRef<HTMLDivElement>(null)
  const appRev=useRevision('app')
  const dataRev=useRevision('data')
  function back(by:number) {
    setHistory(h=>({...h,index:Math.max(0,Math.min(h.index+by,h.items.length-1))}))
  }
  useEffect(()=>{
    function routeTo(e:Event){
      const item=(e as CustomEvent<Route>).detail
      if(!Object.hasOwn(pages,item.page))return
      setHistory(h=>{
        const items=[...h.items.slice(0,h.index+1).slice(-48),item]
        return {items,index:items.length-1}
      })
    }
    function show(e:Event){setPopup({...((e as CustomEvent<Popup>).detail),id:Date.now()})}
    function shortcut(e:KeyboardEvent){
      if(e.defaultPrevented||document.querySelector('.overlay'))return
      if(e.altKey && (e.key==='ArrowLeft'||e.key==='ArrowRight')){e.preventDefault();back(e.key==='ArrowLeft'?-1:1)}
      if(e.ctrlKey && e.key===','){e.preventDefault();navigate('settings')}
    }
    window.addEventListener('app:navigate',routeTo)
    window.addEventListener('app:toast',show)
    window.addEventListener('keydown',shortcut)
    return ()=>{
      window.removeEventListener('app:navigate',routeTo)
      window.removeEventListener('app:toast',show)
      window.removeEventListener('keydown',shortcut)
    }
  },[])
  useEffect(()=>{area.current?.scrollTo(0,0)},[route])
  useEffect(()=>{
    if(!popup)return
    const timer=setTimeout(()=>setPopup(undefined),popup.tone==='error'?6500:3200)
    return ()=>clearTimeout(timer)
  },[popup])
  useEffect(()=>{void api.app.settings().then(setPrefs).catch(e=>setError(e.message))},[appRev])
  useEffect(()=>{void api.data.status().then(setStatus).catch(()=>{})},[appRev,dataRev])
  useEffect(()=>{
    const media=matchMedia('(prefers-color-scheme: dark)')
    const change=()=>{
      const on=prefs?.theme==='dark'||(prefs?.theme==='system'&&media.matches)
      setDark(on)
      document.documentElement.dataset.theme=on?'dark':'light'
    }
    change()
    media.addEventListener('change',change)
    return ()=>media.removeEventListener('change',change)
  },[prefs?.theme])
  // Let native-looking modal panels share keyboard and focus behavior.
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      const modals=document.querySelectorAll<HTMLElement>('.overlay')
      const modal=modals[modals.length-1]
      if(!modal)return
      if(e.key==='Escape'&&!e.defaultPrevented){
        const close=modal.querySelector<HTMLButtonElement>('button[aria-label="关闭"],button[data-close]')
        if(close)close.click()
      }
      if(e.key!=='Tab')return
      const elements=Array.from(modal.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea,select,a[href]')).filter(c=>c.offsetWidth)
      const first=elements[0],last=elements.at(-1)
      if(!first||!last)return
      if(!modal.contains(document.activeElement)||(e.shiftKey&&document.activeElement===first)||(!e.shiftKey&&document.activeElement===last)){
        e.preventDefault()
        ;(e.shiftKey?last:first).focus()
      }
    }
    document.addEventListener('keydown',key)
    return ()=>document.removeEventListener('keydown',key)
  },[])
  const errors=status.filter(s=>s.account&&s.error)
  const syncing=busy||status.some(s=>s.running||s.catalogRunning)
  async function sync(){
    if(!prefs?.accounts.length){navigate('settings',{section:'accounts'});return}
    setBusy(true)
    try {
      await api.app.refresh()
      const s=await api.data.status()
      const failed=s.filter(i=>i.account&&i.error)
      toast(failed.length?failed.map(i=>i.error).join(' '):'提交记录已刷新',failed.length?'error':'success')
    }catch(e){toast((e as Error).message,'error')}finally{setBusy(false)}
  }
  const props:PageProps={...route,go:navigate}
  const PopupIcon=popup?.tone==='success'?CheckCircle2:popup?.tone==='error'?CircleAlert:Info
  if (error)return <div className="empty-state">{error}</div>
  return <div className="app-shell">
    <aside className="side">
      <div className="wordmark"><img src={mark} width="34" alt=""/><strong>ACM <span>PvP</span></strong></div>
      <div className="side-nav">
        {sections.map(section=><nav key={section.label} aria-label={section.label}>
          <h4>{section.label}</h4>
          {section.entries.map(([id,name,Icon])=>{
            const selected=route.page===id||(id==='history'&&route.page==='problem')
            return <button key={id} aria-current={selected?'page':undefined} onClick={()=>navigate(id)}><Icon size={18}/>{name}</button>
          })}
        </nav>)}
      </div>
      <div className="side-base">
        <button className="side-sync" onClick={sync} disabled={syncing} title={errors.map(e=>e.error).join('\n')||'同步已绑定账号'}>
          <RefreshCw size={16} className={syncing?'spinner':''}/>{syncing?'正在同步':errors.length?'同步需处理':prefs?.accounts.length?'同步记录':'连接账号'}
          {!!errors.length&&<i/>}
        </button>
        <div className="side-tools">
          <button title="后退 (Alt + ←)" className="icon-btn" disabled={history.index===0} onClick={()=>back(-1)}><ArrowLeft size={16}/></button>
          <button title="前进 (Alt + →)" className="icon-btn" disabled={history.index===history.items.length-1} onClick={()=>back(1)}><ArrowRight size={16}/></button>
          <button title={dark?'浅色模式':'深色模式'} className="icon-btn" onClick={()=>void api.app.preferences({theme:dark?'light':'dark'})}>{dark?<Sun size={17}/>:<Moon size={17}/>}</button>
        </div>
        <button className="profile-link" aria-label="设置" aria-current={route.page==='settings'?'page':undefined} onClick={()=>navigate('settings')}>
          <span className="avatar">{(prefs?.name||prefs?.accounts[0]?.handle||'').slice(0,1).toUpperCase()||<Database size={16}/>}</span>
          <span><strong className="ellipsis">{prefs?.name||prefs?.accounts[0]?.handle||'本地选手'}</strong><small>设置与数据</small></span>
          <Settings2 size={17}/>
        </button>
      </div>
    </aside>
    <main className="main-scroll" ref={area}><div className="page-wrap">
      <ErrorBoundary key={history.index+route.page+JSON.stringify(route.params)}><Page {...props}/></ErrorBoundary>
    </div></main>
    {popup&&<div className={'popup '+popup.tone} role="status"><PopupIcon size={18}/><span>{popup.message}</span><button onClick={()=>setPopup(undefined)} aria-label="关闭"><X size={15}/></button></div>}
  </div>
}

createRoot(document.getElementById('root')!).render(<Shell/>)

