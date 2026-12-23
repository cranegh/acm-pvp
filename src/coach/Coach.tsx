// SPDX-License-Identifier: GPL-3.0-only
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatLog } from './api'
import {
  AlertCircle,
  BookOpen,
  Bot,
  Brain,
  Check,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode,
  Flag,
  Lightbulb,
  Link,
  MessageSquare,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Square,
  Swords,
  Trash2,
  Undo2,
  User,
  Wrench,
  X,
} from 'lucide-react'
import type { PageProps } from '../shared/ui'
import { api, toast, useRevision } from '../shared/ui'
import { Markdown } from '../shared/Markdown'
import type { Platform } from '../shared/types'
import { platformName } from '../shared/types'
import type { ProblemDetails, SourceFile } from '../data/api'
import type {
  ChatInput,
  ChatMessage,
  CoachAction,
  CoachThread,
  TrainingSet,
} from './api'
import { SourceLink } from './SourceLink'
import './coach.css'

type Go = PageProps['go']

const SESSION_STATUS: Record<TrainingSet['status'], string> = {
  active: '进行中',
  finished: '已完成',
  skipped: '已跳过',
}

const SESSION_MODE: Record<TrainingSet['mode'], string> = {
  model: '模型选题',
  local: '本地选题',
  manual: '手动组题',
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

function formatTime(seconds: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(seconds * 1000))
}

function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

function platformLabel(platform: Platform): string {
  return platformName[platform] ?? platform
}

interface SessionCardProps {
  session: TrainingSet
  openingLink: string | null
  go: Go
  onOpenLink: (url: string,id:string) => void
}

function SessionCard({ session, openingLink, go, onOpenLink }: SessionCardProps) {
  const concealed = session.blind && !session.revealedAt
  return (
    <div className="dlg-session">
      <div className="between">
        <div className="row">
          <Flag size={15} />
          <strong>训练单 #{session.displayNo ?? session.id}</strong>
          <span className="badge blue">{SESSION_STATUS[session.status]}</span>
        </div>
        <button type="button" className="btn small ghost" onClick={() => go('train', { id: String(session.id) })}>
          打开训练单 <ChevronRight size={14} />
        </button>
      </div>
      <div className="dlg-session-meta muted">
        <span>{session.minutes} 分钟</span>
        <span>{session.items.length} 题</span>
        <span>{SESSION_MODE[session.mode]}</span>
        <span>{concealed ? '线索已隐藏' : session.blind ? '已明示' : '明示训练'}</span>
      </div>
      {session.items.length > 0 ? (
        <div className="dlg-session-items">
          {session.items.map((item, index) => (
            <div className="dlg-session-item" key={item.id}>
              <div className="dlg-session-item-main">
                <div className="row">
                  <span className="dlg-item-index">{index + 1}</span>
                  <span className="dlg-item-title">{concealed ? `练习 ${index + 1}` : item.title}</span>
                  {item.solved && <span className="badge green"><Check size={11} /> 已解决</span>}
                  {!item.solved && item.submitted && <span className="badge orange">已提交</span>}
                </div>
                <div className="dlg-session-item-meta muted">
                  <span><Clock size={12} /> {item.minutes} 分钟</span>
                  {!concealed && <span>{platformLabel(item.platform)}</span>}
                  {!concealed && item.difficulty != null && <span>难度 {item.difficulty}</span>}
                  {!concealed && item.verified && <span>已核验</span>}
                </div>
                {!concealed && (item.reason || item.focus) && (
                  <p className="dlg-item-reason muted">{item.focus ?? item.reason}</p>
                )}
              </div>
              {item.url && (
                <button
                  type="button"
                  className="icon-btn"
                  title="打开原站题目"
                  aria-label="打开原站题目"
                  disabled={openingLink !== null}
                  onClick={() => onOpenLink(item.url,item.id)}
                >
                  {openingLink === item.url ? <span className="spinner" /> : <ExternalLink size={15} />}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="dlg-session-empty muted">训练单暂无题目，可打开训练单重新安排。</div>
      )}
      {!concealed && session.notice && <div className="dlg-notice">{session.notice}</div>}
    </div>
  )
}
type CoachDialog =
  | { kind: 'thread'; thread: CoachThread }
  | { kind: 'access'; message: ChatMessage }
  | { kind: 'history' }
  | { kind: 'problem' }
  | { kind: 'code'; file: SourceFile; preview: string }

function reportError(error: unknown) {
  toast(errorText(error, '操作失败，请稍后重试'), 'error')
}

export default function Page({ params, go }: PageProps) {
  return <CoachPage page="coach" key={JSON.stringify([params.id, params.vpId, params.prompt, params.action])} params={params} go={go} />
}

function CoachPage({ params, go }: PageProps) {
  const revision = useRevision('coach', 'data', 'app')
  const [threads, setThreads] = useState<CoachThread[]>([])
  const [history, setHistory] = useState(false)
  const [noMemory, setNoMemory] = useState(false)
  const [log, setLog] = useState<ChatLog | null>(null)
  const [problem, setProblem] = useState(params.id ?? '')
  const [vp, setVp] = useState(params.vpId ?? '')
  const [text, setText] = useState(params.prompt ?? '')
  const [blind, setBlind] = useState(true)
  const [model, setModel] = useState({ configured: false, allowCode: false })
  const [pending, setPending] = useState<ChatInput | null>(null)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<CoachDialog | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ProblemDetails['problem'][]>([])
  const [files, setFiles] = useState<SourceFile[]>([])
  const [opening, setOpening] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const locked = useRef(false)
  const cancelled = useRef(false)
  const disabled = busy || !!pending
  const canCode = model.configured && model.allowCode && !!problem
  const messages = log?.messages ?? []

  useEffect(() => {
    let live = true
    api.coach.threads().then(t => { if (live) setThreads(t) }).catch(reportError)
    api.app.settings().then(s => { if (live) setModel({configured:s.model.configured,allowCode:s.allowCode}) }).catch(reportError)
    api.coach.historyAccess().then(value => { if (live) setHistory(value) }).catch(reportError)
    return () => { live = false }
  }, [revision, refresh])

  useEffect(() => {
    if (!log || pending) return
    let live = true
    const id = log.thread.id
    api.coach.messages({ id }).then(next => {
      if (live && !locked.current) setLog(previous => previous?.thread.id === id ? next : previous)
    }).catch(reportError)
    return () => { live = false }
  }, [revision, log?.thread.id, pending])

  useEffect(() => {
    let live = true
    setFiles([])
    if (canCode) api.data.files({ problemId: problem }).then(r => {
      if (live) setFiles(r.files.filter(f => !f.missing && f.problemId === problem && (f.link === 'auto' || f.link === 'manual')))
    }).catch(reportError)
    return () => { live = false }
  }, [problem, canCode, revision])

  useEffect(() => {
    if (dialog?.kind !== 'problem') return
    let live = true
    const timer = setTimeout(() => {
      api.data.search({ q: query.trim(), limit: 20, sort: 'recent' }).then(r => {
        if (live) setResults(r.problems)
      }).catch(reportError)
    }, 180)
    return () => { live = false; clearTimeout(timer) }
  }, [query, dialog])

  useEffect(() => {
    const el = scroll.current
    if (el) el.scrollTop = el.scrollHeight
  }, [log, pending, failure])

  const run = useCallback(async (task: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    try { await task() } catch (e) { reportError(e) }
    finally { locked.current = false; setBusy(false) }
  }, [])

  function reset(next: ChatLog | null = null) {
    setLog(next); setProblem(next?.thread.problemId ?? ''); setVp(next?.thread.vpId ?? '')
    setText(''); setNoMemory(false); setFailure(''); setDialog(null); setBlind(true)
    requestAnimationFrame(() => input.current?.focus())
  }

  async function send(action?: CoachAction, words = text, code?: Extract<CoachDialog, { kind: 'code' }>) {
    if (locked.current) return
    if (!words.trim()) {
      toast('请输入消息', 'info'); input.current?.focus(); return
    }
    if (code && (!canCode || !files.some(f => f.id === code.file.id && f.problemId === problem))) {
      setDialog(null); toast('源码权限或文件关联已变化，请重新选择', 'error'); return
    }
    const request: ChatInput = {
      text: words, threadId: log?.thread.id, problemId: problem || null, vpId: vp || null, blind, action, noMemory,
      ...(code ? { includeCode: true, codeId: code.file.id, codePreview: code.preview } : {}),
    }
    locked.current = true; cancelled.current = false
    setDialog(null); setFailure(''); setPending({ ...request, codePreview: undefined }); setText('')
    try {
      const next = await api.coach.chat(request)
      setLog(next); setProblem(next.thread.problemId ?? ''); setVp(next.thread.vpId ?? '')
      setNoMemory(false)
    } catch (e) {
      setText(words)
      setFailure(cancelled.current ? '已取消，输入已恢复。' : errorText(e, '发送失败，请重试'))
    } finally {
      locked.current = false; setPending(null); setRefresh(n => n + 1)
      requestAnimationFrame(() => input.current?.focus())
    }
  }

  async function openLink(url: string, sessionId?: number, problemId?: string) {
    if (opening) return
    setOpening(url)
    try {
      await api.app.openLink({ url })
      if (sessionId && problemId) await api.coach.updateSession({ id: sessionId, action: 'open', problemId })
    } catch (e) { reportError(e) } finally { setOpening(null) }
  }

  type HistoryAccessInput = { enabled: boolean; confirmed?: boolean }
  async function changeHistory(enabled: boolean, confirmed = false) {
    await (api.coach.setHistoryAccess as (input: HistoryAccessInput) => Promise<void>)({
      enabled,
      ...(confirmed ? { confirmed: true } : {}),
    })
    setHistory(enabled)
    setDialog(null)
  }

  function confirmChange() {
    if (!dialog) return
    void run(async () => {
      if (dialog.kind === 'thread') {
        await api.coach.deleteThread({id: dialog.thread.id})
        if (log?.thread.id === dialog.thread.id) reset()
      } else if (dialog.kind === 'access') {
        await api.coach.setMessageAccess({messageId: dialog.message.id, allowed: dialog.message.reuse === 'unreviewed'})
        if (log) setLog(await api.coach.messages({id: log.thread.id}))
      } else if (dialog.kind === 'history') await changeHistory(true, true)
      setDialog(null)
    })
  }

  function renderMessage(m: ChatMessage) {
    const user = m.role === 'user'
    const pid = m.problemId
    return <article key={m.id} className={`dlg-message ${user ? 'dlg-user' : 'dlg-assistant'}`}>
      <div className="dlg-avatar">{user ? <User size={16} /> : <Bot size={17} />}</div>
      <div className="dlg-bubble">
        <div className="dlg-message-meta row muted">
          <strong>{user ? '我' : '教练'}</strong><time>{formatTime(m.createdAt)}</time>
          {user && (m.reuse === 'local' ? <span className="badge">仅本机回看</span> :
            <button className="btn small ghost" disabled={disabled} onClick={() => setDialog({kind:'access', message:m})}>
              {m.reuse === 'unreviewed' ? '旧消息 · 允许引用' : '不再引用'}
            </button>)}
          {m.source && <span className="badge">{m.source === 'local' ? '本地' : '模型'}</span>}
          {m.tools?.length ? <span className="row"><Wrench size={12} />{m.tools.join(' · ')}</span> : null}
        </div>
        {m.content && <Markdown>{m.content}</Markdown>}
        {m.notice && <div className="dlg-notice">{m.notice}</div>}
        {m.preview && <div className="dlg-session stack">
          <strong>{m.preview.blind ? '盲练' : '训练'}预览 · {m.preview.count} 题 · {m.preview.minutes} 分钟</strong>
          {m.preview.items?.map(item => <div key={item.id}>{item.id} · {item.title} · {item.minutes} 分钟</div>)}
          <button className="btn primary small" disabled={disabled} onClick={() => void run(async () => {
            setLog(await api.coach.confirmTraining({messageId:m.id}))
          })}>确认创建训练单</button>
        </div>}
        {m.sessionDeleted && <div className="dlg-session muted">训练单（已删除）</div>}
        {m.session && <SessionCard session={m.session} openingLink={opening} go={go}
          onOpenLink={(url, id) => void openLink(url, m.session?.id, id)} />}
        <div className="dlg-message-actions row">
          {pid && <button className="btn small ghost" onClick={() => go('problem', { id: pid })}><BookOpen size={13} />{pid}</button>}
          {m.vpId && <button className="btn small ghost" onClick={() => go('vp', { id: m.vpId! })}><Swords size={13} />查看场次</button>}
          {m.contest && <button className="btn small ghost" disabled={!!opening} onClick={() => void openLink(m.contest!.url)}><ExternalLink size={13} />{m.contest.name}</button>}
          {m.citations?.map(source => <SourceLink key={source.messageId} source={source}/>)}
        </div>
        {m.memoryUpdates && m.memoryUpdates.length > 0 && (
          <button
            type="button"
            className="dlg-memory-updated"
            onClick={() => go('insights', { tab: 'coachMemories' })}
            title="查看、编辑或删除已保存的长期记忆"
          >
            <Brain size={13} />
            <span>当时更新了 {m.memoryUpdates.length} 条长期记忆</span>
            <ChevronRight size={13} />
          </button>
        )}
      </div>
    </article>
  }

  return <div className="dlg-page">
    <header className="page-head between">
      <h1>训练教练</h1>
      <button className="btn small ghost" onClick={() => go('settings', { section: 'model' })}><Sparkles size={15} />{model.configured ? '模型设置' : '配置模型'}</button>
    </header>
    <div className="dlg-layout">
      <aside className="dlg-sidebar card">
        <button className="btn primary" disabled={disabled} onClick={() => reset()}><Plus size={16} />新建对话</button>
        <div className="dlg-history">
          {threads.map(t => <div key={t.id} className={`dlg-thread${t.id === log?.thread.id ? ' active' : ''}`}>
            <button className="dlg-thread-main" disabled={disabled} onClick={() => void run(async () => reset(await api.coach.messages({ id: t.id })))}>
              <MessageSquare size={15} /><span>{t.title || '未命名对话'}<small className="muted">{formatTime(t.updatedAt)}</small></span>
            </button>
            <button className="icon-btn" title="删除对话" disabled={disabled} onClick={() => setDialog({ kind: 'thread', thread: t })}><Trash2 size={14} /></button>
          </div>)}
          {!threads.length && <p className="muted">暂无历史对话</p>}
        </div>
        <label className="row dlg-privacy" title="允许模型查询其他对话的原话，并在你发消息时整理长期记忆">
          <input type="checkbox" checked={history} disabled={disabled} onChange={e => {
            if (e.target.checked) setDialog({kind:'history'})
            else void run(() => changeHistory(false))
          }}/>跨对话引用
        </label>
        <button type="button" className="dlg-memory-bar" onClick={() => go('insights', {tab:'coachMemories'})}>
          <Brain size={14}/>长期记忆<ChevronRight size={14}/>
        </button>
      </aside>
      <main className="dlg-chat card">
        <div className="dlg-toolbar between">
          <div className="row">
            <button className="btn small" disabled={disabled} onClick={() => { setQuery(''); setResults([]); setDialog({ kind: 'problem' }) }}><Link size={14} />{problem || '关联题目'}</button>
            {problem && <><button className="icon-btn" title="题目详情" onClick={() => go('problem', { id: problem })}><ExternalLink size={14} /></button>
              <button className="icon-btn" title="取消关联" disabled={disabled} onClick={() => setProblem('')}><X size={14} /></button></>}
            {vp && <><button className="btn small ghost" onClick={() => go('vp', { id: vp })}><Swords size={14} />{vp.startsWith('official:') ? '正式赛' : 'VP'} {vp}</button>
              <button className="icon-btn" title="退出赛后复盘" disabled={disabled} onClick={() => setVp('')}><X size={14} /></button></>}
          </div>
          <div className="segmented" title="设置下一次选题模式，已有盲练题需在训练单中揭晓">
            <button className={blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(true)}><EyeOff size={14} />盲练</button>
            <button className={!blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(false)}><Eye size={14} />明示</button>
          </div>
        </div>
        <div className="dlg-messages" ref={scroll} role="log" aria-live="polite">
          {!messages.length && !pending && <div className="dlg-welcome">
            <Bot size={34} /><h2>今天想练什么？</h2>
            {model.configured ? <>
              <p className="muted">聊聊最近的练习、卡点或目标。教练会把值得记住的内容整理到长期记忆里。</p>
              <div className="row">
                {['今天练什么？', '我最近常犯哪些错？', '帮我总结近期训练'].map(prompt =>
                  <button key={prompt} className="btn" disabled={disabled} onClick={() => {
                    setText(prompt); input.current?.focus()
                  }}>{prompt}</button>)}
              </div>
            </> : <p className="muted">请先在设置中连接模型。聊天、记录卡点和回顾训练都由模型完成。</p>}
          </div>}
          {messages.map(renderMessage)}
          {pending && <div className="dlg-pending"><p>{pending.text}</p><span className="spinner" /> 教练正在思考…</div>}
          {failure && <div className="dlg-error row"><AlertCircle size={15} />{failure}
            <button className="btn small ghost" disabled={disabled} onClick={() => void send()}><RotateCcw size={13} />重试（不附源码）</button>
            <button className="icon-btn" title="继续编辑" onClick={() => { setFailure(''); input.current?.focus() }}><Undo2 size={14} /></button>
          </div>}
        </div>
        <div className="dlg-composer">
          <div className="dlg-actions between">
            <label className="row dlg-privacy" title="当前输入仍发给模型，本轮不整理记忆，之后仅在本机回看">
              <input type="checkbox" disabled={disabled} checked={noMemory} onChange={e => setNoMemory(e.target.checked)}/>本轮不记
            </label>
            {problem && <div className="row">
              <button className="btn small ghost" disabled={disabled} onClick={() => void send('hint', text.trim() ? text : '给我一个提示')}>
                <Lightbulb size={13}/>提示
              </button>
              <button className="btn small ghost" disabled={disabled} onClick={() => void send('explain', text.trim() ? text : '请讲解这道题')}>
                <BookOpen size={13}/>讲解
              </button>
            </div>}
          </div>
          <textarea ref={input} className="dlg-input field" rows={3} disabled={disabled} value={text}
            placeholder="和教练聊聊 · Enter 发送，Shift + Enter 换行"
            onChange={e => { setText(e.target.value); setFailure('') }}
            onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault(); void send()
              }
            }} />
          <div className="between dlg-sendbar">
            <div className="row muted">
              {model.configured && model.allowCode && <><FileCode size={15} />
                <select className="field dlg-files" value="" disabled={disabled || !canCode || !files.length} onChange={e => {
                  const file = files.find(f => f.id === Number(e.target.value))
                  if (file) void run(async () => {
                    const source = await api.data.readCode({ id: file.id })
                    setDialog({ kind: 'code', file, preview: source.text.slice(0, 12000) })
                  })
                }}>
                  <option value="">{!problem ? '关联题目后可附源码' : files.length ? '选择源码并预览' : '暂无关联源码'}</option>
                  {files.map(f => <option key={f.id} value={f.id}>{f.relativePath}</option>)}
                </select></>}
            </div>
            {pending ? <button className="btn danger" onClick={() => {
              cancelled.current = true
              api.coach.cancel().catch(e => { cancelled.current = false; reportError(e) })
            }}><Square size={15} />取消</button> : <button className="btn primary" disabled={busy} onClick={() => void send()}><Send size={15} />发送</button>}
          </div>
        </div>
      </main>
    </div>
    {dialog && <div className="overlay" onKeyDown={e => { if (e.key === 'Escape' && !busy) setDialog(null) }}>
      <section className="modal stack dlg-modal" role="dialog" aria-modal="true">
        <div className="between"><h2>{dialog.kind === 'problem' ? '关联题目' : dialog.kind === 'code' ? '确认发送源码' : dialog.kind === 'thread' ? '删除对话？' : dialog.kind === 'history' ? '开启跨对话引用？' :
          dialog.message.reuse === 'unreviewed' ? '允许引用旧消息？' : '停止引用这条消息？'}</h2>
          <button className="icon-btn" disabled={busy} title="关闭" onClick={() => setDialog(null)}><X size={17} /></button></div>
        {dialog.kind === 'problem' ? <>
          <div className="row"><Search size={16} /><input autoFocus className="field" placeholder="搜索题号或标题" value={query} onChange={e => setQuery(e.target.value)} /></div>
          <div className="dlg-results">{results.map(p => <button className="dlg-result" key={p.id} onClick={() => {
            setProblem(p.id); setDialog(null); input.current?.focus()
          }}><span className="badge">{p.id}</span> {p.title}</button>)}
            {!results.length && <p className="muted">暂无匹配题目</p>}</div>
        </> : <>
          {dialog.kind === 'code' ? <>
            <strong>{problem} · {fileName(dialog.file.relativePath)}</strong>
            <p className="muted">仅本次向模型发送以下源码（最多前 12000 字符）。请检查是否包含敏感信息。附带源码的整轮对话不会再被引用。</p>
            <pre className="dlg-code-preview">{dialog.preview}</pre>
          </> : dialog.kind === 'history' ? <>
            <p>开启后，发送给模型服务的内容包括本轮输入、获准的相关片段和工具结果；自动整理请求也可能包含获准的过往原话。每轮最多多一次整理请求，可能产生费用。</p>
            <p>源码须逐次预览授权，且不进入自动整理；附带源码的对话和标记为「本轮不记」的消息始终排除。关闭后停止跨对话查原话和整理，已保存的长期记忆仍可使用。</p>
          </> : dialog.kind === 'thread' ? <p>将删除「{dialog.thread.title}」及全部消息，同时停用由这些消息整理的记忆。已有备份和导出不变。</p> :
            <p>{dialog.message.reuse === 'unreviewed'
              ? '该原话以后可发送给模型。开启跨对话引用后，其他窗口也能查询这条消息并据此整理记忆。'
              : '这条原话将仅供本机回看，依赖它的记忆和旧回复会停止引用。此操作无法撤销。'}</p>}
          <div className="dlg-modal-actions row">
            <button className="btn" disabled={busy} onClick={() => setDialog(null)}>取消</button>
            {dialog.kind === 'code' ? <button className="btn primary" disabled={busy || !canCode || !dialog.preview || !text.trim()}
              onClick={() => void send(undefined, text, dialog)}>仅本次附带源码发送</button>
              : <button className={dialog.kind === 'thread' ? 'btn danger' : 'btn primary'} disabled={busy} onClick={confirmChange}>
                {dialog.kind === 'history' ? '开启' : dialog.kind === 'thread' ? '确认删除' : dialog.message.reuse === 'unreviewed' ? '允许引用' : '停止引用'}
              </button>}
          </div>
        </>}
      </section>
    </div>}
  </div>
}
