// SPDX-License-Identifier: GPL-3.0-only
import {useEffect,useState} from 'react'
import {ArrowRight,CalendarDays,Check,CheckCircle2,ChevronRight,Clock3,FileCode2,Flag,Layers3,Link2,MessageSquareText,NotebookPen,Plus,RefreshCw,Sparkles,Swords,Target,X} from 'lucide-react'
import {api,toast,useRevision,type PageProps,type SettingsView} from '../shared/ui'
import type {DataSummary} from '../data/api'
import type {VPRating} from '../vp/api'
import {ratingBand} from '../vp/rating'
import type {TrainingSet} from '../coach/api'
import {platformName} from '../shared/types'
import './home.css'

function Track(){
  return <svg className="track" viewBox="0 0 480 210" preserveAspectRatio="xMaxYMid slice" aria-hidden>
    <defs>
      <linearGradient id="road" x1="0" y1="1" x2=".95" y2=".15">
        <stop stopColor="#567cff" stopOpacity="0"/><stop offset=".52" stopColor="#699aff"/><stop offset="1" stopColor="#bbd2ff"/>
      </linearGradient>
      <linearGradient id="tail"><stop stopColor="#adcaff" stopOpacity="0"/><stop offset="1" stopColor="#e7f4ff" stopOpacity=".8"/></linearGradient>
      <linearGradient id="platform" x1="0" y1="0" x2="1" y2="0"><stop stopColor="#2e5de8"/><stop offset=".52" stopColor="#457ff7"/><stop offset=".53" stopColor="#173ec5"/><stop offset="1" stopColor="#1d46dc"/></linearGradient>
      <linearGradient id="pennant"><stop stopColor="#9bfade"/><stop offset=".45" stopColor="#64ebba"/><stop offset="1" stopColor="#aaffd2"/></linearGradient>
      <pattern id="mesh" width="58" height="34" patternUnits="userSpaceOnUse" patternTransform="translate(-4,4)">
        <path d="M0 0 58 34M58 0 0 34" stroke="#adc9ff" fill="none" strokeWidth=".75"/>
      </pattern>
      <linearGradient id="fade"><stop stopColor="#fff" stopOpacity="0"/><stop offset="1" stopColor="#fff" stopOpacity=".65"/></linearGradient>
      <mask id="show"><rect width="480" height="210" fill="url(#fade)"/></mask>
      <path id="lane" d="M-60 218 198 67Q229 49 253 64L348 119Q361 127 346 136L232 202Q201 221 231 238"/>
    </defs>
    <rect width="500" height="230" fill="url(#mesh)" mask="url(#show)" opacity=".55"/>
    <path d="M37 260 205 163Q226 151 240 159L281 183Q294 191 319 176L480 82V256Z" fill="#102fae" opacity=".26"/>
    <g stroke="url(#tail)" strokeWidth="1.2" fill="none" opacity=".75">
      {Array.from({length:9},(_,i)=><use href="#lane" key={i} y={i*10-22}/>)}
    </g>
    <g transform="translate(335 127)">
      <path d="M-88 2v72L0 126l88-52V2Z" fill="url(#platform)"/>
      <path d="M-88 2 0-49l88 51-88 51Z" fill="#6795ff" stroke="#98c6ff"/>
      <path d="M-67 2 0-37 67 2 0 41Z" stroke="#badbff" strokeWidth="1" fill="#4073ed"/>
      <path d="M-50 2 0-27 50 2 0 31Z" fill="#729fff"/>
      <ellipse cx="0" cy="1" rx="19" ry="10" fill="#173fc1"/>
      <ellipse cx="0" cy="-3" rx="19" ry="10" fill="#f0f5ff"/>
      <path d="M0-3V-102" stroke="#c9defe" strokeWidth="6" strokeLinecap="round"/>
      <path d="M-1.5-4V-102" stroke="white" strokeWidth="2" strokeLinecap="round"/>
      <path d="M2-98C34-117 55-75 88-93L71-68 88-43C55-25 35-68 2-49Z" fill="url(#pennant)"/>
      <path d="M2-98C34-117 55-75 88-93" stroke="#c4ffe0" strokeWidth="2" fill="none"/>
      <path d="m20-77 8 9 17-15" fill="none" stroke="#154acb" strokeLinecap="round" strokeLinejoin="round" strokeWidth="6"/>
    </g>
    <g transform="translate(191 156)">
      <path d="M-44 0v66L0 91l44-25V0Z" fill="url(#platform)"/>
      <path d="m-44 0 44-26L44 0 0 26Z" fill="#809fff" stroke="#b4d4ff"/>
      <path d="m-29 0 29-17L29 0 0 17Z" fill="#507ce9"/>
    </g>
    <path d="M-60 297 188 151Q198 145 208 150L233 165Q244 172 256 164L314 130" stroke="url(#road)" strokeWidth="9" fill="none" strokeLinecap="round"/>
    <path d="m303 128 14 1-2 9" fill="none" stroke="#d0e5ff" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round"/>
    <g fill="#9eface">{[[152,86],[251,35],[451,114],[285,93],[109,149]].map(([x,y],i)=><path key={i} transform={`translate(${x} ${y}) scale(${i%2?.6:1})`} d="M0-7 1.8-1.8 7 0 1.8 1.8 0 7-1.8 1.8-7 0-1.8-1.8Z"/>)}</g>
  </svg>
}
function Rating({rating,name}:{rating?:VPRating;name:'CF'|'ABC'}) {
  const platform=name==='CF'?'codeforces':'atcoder'
  const trainBand=ratingBand(platform,rating?.training)
  const offBand=ratingBand(platform,rating?.official)
  const points=rating?.points??[]
  const values=points.slice(-24).map(p=>p.rating)
  const lo=Math.min(...values), hi=Math.max(...values)
  return <div className="overview-rating">
    <div className="between">
      <span className="row"><span className={'platform-logo '+name}>{name}</span>{name==='CF'?'Codeforces':'AtCoder'}</span>
      <span className="row rating-head-right">
        {trainBand&&<span className={'badge rating-badge '+trainBand.className} title={trainBand.name}>{trainBand.shortName}</span>}
        <strong className={trainBand?.className}>{rating?.training??'—'}</strong>
      </span>
    </div>
    <div className="between"><small className="muted">{!rating?.account?'尚未连接':rating.provisional?'暂定起点 · 暂无官方分':<>官方分 <span className={offBand?.className}>{rating.official}</span></>}</small>
      {values.length>1?<svg width="72" height="21" viewBox="0 0 72 21" aria-label="训练分走势"><polyline fill="none" stroke={trainBand?.colorVar??'var(--accent)'} strokeWidth="2" points={values.map((r,i)=>[i*71/(values.length-1),18-15*(r-lo)/(hi-lo||1)].join(',')).join(' ')}/></svg>
      :<small className="subtle">{rating?.ratedCount??0} 场计分</small>}
    </div>
  </div>
}

function Heatmap({data}:{data:DataSummary}){
  const entries=data.calendar.slice(-(17*7+((new Date().getDay()+6)%7+1)))
  const peak=Math.max(4,...entries.map(e=>e.count))
  const tone=(count:number)=>count?Math.max(1,Math.ceil(Math.sqrt(count/peak)*4)):0
  return <div className="card overview-cal">
    <div className="between"><h2>训练日历</h2><small className="muted">近 18 周 · {entries.filter(e=>e.count).length} 天有练习</small></div>
    <div className="overview-grid">
      <div className="day-labels"><span>一</span><span>三</span><span>五</span><span>日</span></div>
      <div className="squares">{entries.map(e=><i key={e.day} data-level={tone(e.count)} title={`${e.day}　${e.count} 条提交或复盘`}/>)}</div>
    </div>
    <div className="legend"><small>少</small>{[0,1,2,3,4].map(level=><i key={level} data-level={level}/>)}<small>多</small></div>
  </div>
}

type Dashboard={settings:SettingsView;summary:DataSummary;ratings:VPRating[];due:number;active?:TrainingSet}
export default function Home({go}:PageProps) {
  const rev=useRevision('app','data','vp','coach')
  const [state,setState]=useState<Dashboard>()
  const [error,setError]=useState('')
  const [modal,setModal]=useState(false)
  const [id,setId]=useState('')
  useEffect(()=>{
    let live=true
    Promise.all([api.app.settings(),api.data.summary({days:126}),api.vp.getVPHistory({limit:1}),api.coach.reviewQueue(),api.coach.sessions({limit:10})])
      .then(([settings,summary,{ratings},{due},sessions])=>{
        if(live)setState({settings,summary,ratings,due,active:sessions.find(s=>s.status==='active')})
      }).catch(e=>{if(live)setError(e.message)})
    return ()=>{live=false}
  },[rev])
  if(!state)return <div className="empty-state">{error||'正在读取训练记录…'}</div>
  const {summary,ratings,settings,due,active}=state
  const start=[
    {key:'accounts',label:'连接刷题账号',done:!!settings.accounts.length,Icon:Link2,detail:'同步 CF、AtCoder 与洛谷'},
    {key:'storage',label:'关联代码目录',done:!!settings.roots.length,Icon:FileCode2,detail:'按题号匹配本地源码'},
    {key:'model',label:'连接 AI 模型',done:settings.model.configured,Icon:Sparkles,detail:'启用选题、对话和提示'},
  ]
  const name=settings.name||settings.accounts[0]?.handle
  return <>
    <div className="page-head"><h1>训练概览</h1>
      <div className="row"><span className="row overview-date"><CalendarDays size={15}/>{new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'})}</span>
        <button className="btn" onClick={()=>setModal(true)}><Plus size={16}/>补记练习</button></div>
    </div>
    <div className="overview">
      <section className="hero">
        <Track/>
        <div className="hero-content">
          <div className="hero-label"><span/> {name?name+' 的训练台':'个人训练台'}</div>
          <h2>{due?`今天有 ${due} 道题待复习`:'今天想练点什么？'}</h2>
          <p>{due?'重做之前的难题，看看上次的卡点解决了吗。':'从一道题开始，或按原赛时限挑战一场 VP。'}</p>
          <div className="row">
            {due || settings.model.configured ? (
              <button className="hero-primary" onClick={()=>due?go('train',{tab:'reviews'}):go('train')}><Target size={18}/>{due?'开始复习':'挑一道题'}<ArrowRight size={15}/></button>
            ) : (
              <button className="hero-primary" onClick={()=>go('settings',{section:'model'})}><Sparkles size={18}/>配置选题模型<ArrowRight size={15}/></button>
            )}
            <button className="hero-alt" onClick={()=>go('vp',{action:'recommend'})}><Swords size={17}/>推荐一场 VP</button>
          </div>
        </div>
      </section>
      <section className="card overview-stats">
        {([[CheckCircle2,'已解题目',summary.solved,'history'],[Layers3,'提交次数',summary.submissions,'history'],[NotebookPen,'复盘记录',summary.practices,'insights'],[CalendarDays,'训练天数',summary.activeDays,'history']] as const).map(([Icon,label,n,page])=>
          <button onClick={()=>go(page)} key={label}><span><Icon size={21}/></span><div><small>{label}</small><strong>{n.toLocaleString()}</strong></div></button>
        )}
      </section>
      {!settings.onboarded && start.some(step=>!step.done)&&<section className="card setup-box">
        <div className="between">
          <h2>设置你的训练台 <small className="subtle">{start.filter(s=>s.done).length} / 3</small></h2>
          <button className="btn ghost small" onClick={()=>void api.app.preferences({onboarded:true})}>先跳过 <X size={13}/></button>
        </div>
        <div className="setup-cards">{start.map(({key,label,done,Icon,detail})=>
          <button key={key} onClick={()=>go('settings',{section:key})}><span className={done?'done':''}>{done?<Check size={18}/>:<Icon size={18}/>}</span><span><b>{label}</b><small>{done?'已连接':detail}</small></span><ChevronRight size={15}/></button>)}</div>
      </section>}
      <div className="overview-body">
        <div className="stack">
          <section className="card overview-recent">
            <div className="between"><h2>最近练习</h2><button className="more-link" onClick={()=>go('history')}>全部记录 <ChevronRight size={15}/></button></div>
            {active&&<button className="active-set" onClick={()=>go('train',{id:String(active.id)})}><Flag size={16}/><strong>继续{active.blind?'盲练':'训练'}</strong> 第 {active.displayNo ?? active.id} 组 · {active.items.length} 题 <ArrowRight size={15}/></button>}
            {summary.recent.slice(0,5).map(p=><button className="recent-row" key={p.id} onClick={()=>go('problem',{id:p.id})}>
              <span className={'recent-verdict '+(p.solved?'ok':'')}>{p.solved?<Check size={16}/>:<Clock3 size={15}/>}</span>
              <span className="ellipsis"><strong>{p.key}</strong> {p.title===p.key?'':p.title}</span>
              <small>{platformName[p.platform]}</small><ChevronRight size={14}/>
            </button>)}
            {!summary.recent.length&&<div className="empty-state"><div className="blank-icon"><NotebookPen size={25}/></div>
              <strong>还没有练习记录</strong><span>连接账号后，你在原站提交的题会出现在这里。</span>
              <button className="btn small" onClick={()=>settings.accounts.length?void api.app.refresh().then(()=>toast('已完成刷新')):go('settings',{section:'accounts'})}>
                <RefreshCw size={14}/>{settings.accounts.length?'刷新记录':'连接账号'}</button>
            </div>}
          </section>
          <button className="card quick-coach" onClick={()=>go('coach',{prompt:'帮我总结最近常犯的错误'})}><MessageSquareText size={19}/>请教练总结最近的卡点<ArrowRight size={16}/></button>
        </div>
        <div className="stack">
          <section className="card overview-ratings">
            <div className="between"><h2>VP 训练分</h2><button className="more-link" onClick={()=>go('vp')}>查看详情 <ChevronRight size={15}/></button></div>
            <Rating name="CF" rating={ratings.find(r=>r.platform==='codeforces')}/>
            <Rating name="ABC" rating={ratings.find(r=>r.platform==='atcoder')}/>
          </section>
          <Heatmap data={summary}/>
        </div>
      </div>
    </div>
    {modal&&<div className="overlay"><form className="modal stack" onSubmit={async e=>{
      e.preventDefault()
      try{const detail=await api.data.getProblem({id});go('problem',{id:detail.problem.id,note:'1'})}catch(e){toast((e as Error).message,'error')}
    }}>
      <div className="between"><h2>补记练习</h2><button type="button" className="icon-btn" aria-label="关闭" onClick={()=>setModal(false)}><X size={18}/></button></div>
      <label className="field">题号或题目链接<input required autoFocus value={id} onChange={e=>setId(e.target.value)} placeholder="CF1921D、abc300_d、P1001 或原站网址"/></label>
      <p className="muted">没有提交也能记录。以后同步到同一道题时，你写的复盘会保留。</p>
      <button className="btn primary" disabled={!id.trim()}>填写复盘 <ArrowRight size={16}/></button>
    </form></div>}
  </>
}
