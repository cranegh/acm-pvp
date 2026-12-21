// SPDX-License-Identifier: GPL-3.0-only
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatLog } from './api'
import {
  AlertCircle,
  BookOpen,
  Bot,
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
  NotebookPen,
  Pencil,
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
import type { Assistance, Practice, ProblemDetails, SourceFile } from '../data/api'
import type {
  ChatInput,
  ChatMessage,
  CoachAction,
  CoachThread,
  TrainingSet,
} from './api'
import './coach.css'

type ComposerAction = CoachAction | 'chat'
type Go = PageProps['go']

const ACTION_LABELS: Record<ComposerAction, string> = {
  chat: '自由交流',
  hint: '给我提示',
  explain: '讲解思路',
  review: '复盘题目',
  note: '补记 / 卡点',
  vp: '赛后复盘',
  analyse: '分析近况',
}

const ACTION_HELP: Record<ComposerAction, string> = {
  chat: '可以让我选题、查笔记或看简报。开放式问答需要连接模型。',
  hint: '让模型逐步给出提示，先不揭晓完整解法。',
  explain: '让模型讲清解题思路和为什么这样做是对的。',
  review: '关联一道题，让模型结合提交和补记复盘。未连接模型时显示整体简报。',
  note: '写下题号、卡在哪里、用了多久或是否看过题解。没有提交也能保存。',
  vp: '结合本场虚拟参赛记录回顾比赛。',
  analyse: '汇总多道题的练习情况、常见卡点和待复习题目。',
}

const PENDING_LABELS: Record<ComposerAction, string> = {
  chat: '教练正在思考…',
  hint: '正在生成分级提示…',
  explain: '正在整理讲解…',
  review: '正在整理复盘…',
  note: '正在保存补记…',
  vp: '正在复盘 VP…',
  analyse: '正在分析训练记录…',
}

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

function parseAction(value: string | undefined): ComposerAction {
  if (value === 'hint' || value === 'explain' || value === 'review' || value === 'note' || value === 'vp' || value === 'analyse') return value
  return 'chat'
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
  blind: boolean
  openingLink: string | null
  go: Go
  onOpenLink: (url: string,id:string) => void
}

function SessionCard({ session, blind, openingLink, go, onOpenLink }: SessionCardProps) {
  const concealed = blind && session.blind && !session.revealedAt
  return (
    <div className="dlg-session">
      <div className="between">
        <div className="row">
          <Flag size={15} />
          <strong>训练单 #{session.id}</strong>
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
  | { kind: 'memory'; id: number }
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
  const [log, setLog] = useState<ChatLog | null>(null)
  const [problem, setProblem] = useState(params.id ?? '')
  const [vp, setVp] = useState(params.vpId ?? '')
  const [text, setText] = useState(params.prompt ?? '')
  const [action, setAction] = useState<ComposerAction>(() => parseAction(params.action))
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
  const [removed, setRemoved] = useState<number[]>([])
  const [refresh, setRefresh] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const locked = useRef(false)
  const cancelled = useRef(false)
  const disabled = busy || !!pending
  const canCode = model.configured && model.allowCode && !!problem
  const messages = log?.messages ?? []
  const actions = useMemo(() => (Object.keys(ACTION_LABELS) as ComposerAction[]).filter(a => a !== 'vp' || vp), [vp])

  useEffect(() => {
    let live = true
    api.coach.threads().then(t => { if (live) setThreads(t) }).catch(reportError)
    api.app.settings().then(s => { if (live) setModel({configured:s.model.configured,allowCode:s.allowCode}) }).catch(reportError)
    return () => { live = false }
  }, [revision, refresh])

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
    setText(''); setAction('chat'); setFailure(''); setDialog(null); setBlind(true)
    requestAnimationFrame(() => input.current?.focus())
  }

  async function send(mode = action, words = text, id = problem, code?: Extract<CoachDialog, { kind: 'code' }>) {
    if (locked.current) return
    if (!words.trim() && (mode === 'chat' || mode === 'note')) {
      toast(mode === 'note' ? '请写下想记录的卡点' : '请输入消息', 'info'); input.current?.focus(); return
    }
    if (code && (!canCode || !files.some(f => f.id === code.file.id && f.problemId === id))) {
      setDialog(null); toast('源码权限或文件关联已变化，请重新选择', 'error'); return
    }
    const request: ChatInput = {
      text: words.trim() ? words : ACTION_LABELS[mode], threadId: log?.thread.id,
      problemId: id || undefined, vpId: vp || undefined, blind, action: mode === 'chat' ? undefined : mode,
      ...(code ? { includeCode: true, codeId: code.file.id, codePreview: code.preview } : {}),
    }
    locked.current = true; cancelled.current = false
    setDialog(null); setFailure(''); setPending({ ...request, codePreview: undefined }); setText('')
    try {
      const next = await api.coach.chat(request)
      setLog(next); setProblem(id || next.thread.problemId || ''); setVp(vp || next.thread.vpId || '')
      setAction('chat')
    } catch (e) {
      setText(words); setAction(mode); setProblem(id)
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

  function confirmDelete() {
    if (!dialog || (dialog.kind !== 'thread' && dialog.kind !== 'memory')) return
    void run(async () => {
      if (dialog.kind === 'thread') {
        await api.coach.deleteThread({ id: dialog.thread.id })
        if (log?.thread.id === dialog.thread.id) reset()
      } else {
        await api.coach.revise({ id: dialog.id, remove: true })
        setRemoved(ids => [...ids, dialog.id])
      }
      setDialog(null); setRefresh(n => n + 1); toast('已删除', 'success')
    })
  }

  function renderMessage(m: ChatMessage, index: number) {
    const user = m.role === 'user'
    const original = m.choices?.length ? messages.slice(0, index).reverse().find(x => x.role === 'user') : undefined
    const pid = m.problemId ?? original?.problemId
    return <article key={m.id} className={`dlg-message ${user ? 'dlg-user' : 'dlg-assistant'}`}>
      <div className="dlg-avatar">{user ? <User size={16} /> : <Bot size={17} />}</div>
      <div className="dlg-bubble">
        <div className="dlg-message-meta row muted">
          <strong>{user ? '我' : '教练'}</strong><time>{formatTime(m.createdAt)}</time>
          {m.source && <span className="badge">{m.source === 'local' ? '本地' : '模型'}</span>}
          {m.tools?.length ? <span className="row"><Wrench size={12} />{m.tools.join(' · ')}</span> : null}
        </div>
        {m.content && <Markdown>{m.content}</Markdown>}
        {m.notice && <div className="dlg-notice">{m.notice}</div>}
        {m.session && <SessionCard session={m.session} blind={blind} openingLink={opening} go={go}
          onOpenLink={(url, id) => void openLink(url, m.session?.id, id)} />}
        <div className="dlg-message-actions row">
          {pid && <button className="btn small ghost" onClick={() => go('problem', { id: pid })}><BookOpen size={13} />{pid}</button>}
          {m.vpId && <button className="btn small ghost" onClick={() => go('vp', { id: m.vpId! })}><Swords size={13} />查看 VP</button>}
          {m.contest && <button className="btn small ghost" disabled={!!opening} onClick={() => void openLink(m.contest!.url)}><ExternalLink size={13} />{m.contest.name}</button>}
          {original && m.choices?.map(c => <button key={c.id} className="btn small" disabled={disabled}
            onClick={() => void send('note', original.content, c.id)}><Check size={13} />{c.label}</button>)}
          {!user && pid && !m.choices?.length && <button className="btn small ghost" disabled={disabled}
            onClick={() => void send('explain', '', pid)}><Lightbulb size={13} />讲解</button>}
          {m.practiceId && (removed.includes(m.practiceId) ? <span className="muted">记忆已删除</span> : <>
            {pid && <button className="btn small ghost" onClick={() => go('problem', { id: pid })}><Pencil size={13} />编辑记忆</button>}
            <button className="btn small ghost danger" disabled={disabled} onClick={() => setDialog({ kind: 'memory', id: m.practiceId! })}><Trash2 size={13} />删除记忆</button>
          </>)}
        </div>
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
      </aside>
      <main className="dlg-chat card">
        <div className="dlg-toolbar between">
          <div className="row">
            <button className="btn small" disabled={disabled} onClick={() => { setQuery(''); setResults([]); setDialog({ kind: 'problem' }) }}><Link size={14} />{problem || '关联题目'}</button>
            {problem && <><button className="icon-btn" title="题目详情" onClick={() => go('problem', { id: problem })}><ExternalLink size={14} /></button>
              <button className="icon-btn" title="取消关联" disabled={disabled} onClick={() => setProblem('')}><X size={14} /></button></>}
            {vp && <button className="btn small ghost" onClick={() => go('vp', { id: vp })}><Swords size={14} />VP {vp}</button>}
          </div>
          <div className="segmented">
            <button className={blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(true)}><EyeOff size={14} />盲练</button>
            <button className={!blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(false)}><Eye size={14} />明示</button>
          </div>
        </div>
        <div className="dlg-messages" ref={scroll} role="log" aria-live="polite">
          {!messages.length && !pending && <div className="dlg-welcome">
            <Bot size={34} /><h2>今天想练什么？</h2>
            <p className="muted">{model.configured ? '关联题目，获取提示、讲解或复盘。' : '无需 API Key 即可记卡点、看简报。推荐训练会根据你的题史和卡点，从本地题库选题。'}</p>
            <div className="row">
              <button className="btn" disabled={disabled} onClick={() => { setAction('note'); input.current?.focus() }}><NotebookPen size={15} />记卡点</button>
              <button className="btn" disabled={disabled} onClick={() => void send('chat', '推荐一组训练题')}><Flag size={15} />推荐训练</button>
              <button className="btn" disabled={disabled} onClick={() => void send('analyse', '查看训练简报')}><Sparkles size={15} />训练简报</button>
            </div>
          </div>}
          {messages.map(renderMessage)}
          {pending && <div className="dlg-pending"><p>{pending.text}</p><span className="spinner" /> {PENDING_LABELS[pending.action ?? 'chat']}</div>}
          {failure && <div className="dlg-error row"><AlertCircle size={15} />{failure}
            <button className="btn small ghost" disabled={disabled} onClick={() => void send()}><RotateCcw size={13} />重试（不附源码）</button>
            <button className="icon-btn" title="继续编辑" onClick={() => { setFailure(''); input.current?.focus() }}><Undo2 size={14} /></button>
          </div>}
        </div>
        <div className="dlg-composer">
          <div className="dlg-actions row">{actions.map(a => <button key={a} disabled={disabled} title={ACTION_HELP[a]}
            className={`btn small ${action === a ? 'primary' : 'ghost'}`} onClick={() => { setAction(a); input.current?.focus() }}>{ACTION_LABELS[a]}</button>)}</div>
          <textarea ref={input} className="dlg-input field" rows={3} disabled={disabled} value={text}
            placeholder={action === 'note' ? '写下原话，例如：没想到用前缀和…' : `${ACTION_LABELS[action]} · Enter 发送，Shift + Enter 换行`}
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
        <div className="between"><h2>{dialog.kind === 'problem' ? '关联题目' : dialog.kind === 'code' ? '确认发送源码' : dialog.kind === 'thread' ? '删除对话？' : '删除记忆？'}</h2>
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
            <p className="muted">仅本次向模型发送以下源码（最多前 12000 字符）。请检查是否包含敏感信息。</p>
            <pre className="dlg-code-preview">{dialog.preview}</pre>
          </> : <p>{dialog.kind === 'thread' ? `将永久删除「${dialog.thread.title}」及其消息。` : '将删除这条练习记忆，不影响原站提交记录。此操作不可撤销。'}</p>}
          <div className="dlg-modal-actions row">
            <button className="btn" disabled={busy} onClick={() => setDialog(null)}>取消</button>
            {dialog.kind === 'code' ? <button className="btn primary" disabled={busy || !canCode || !dialog.preview || (!text.trim() && (action === 'chat' || action === 'note'))}
              onClick={() => void send(action, text, problem, dialog)}>仅本次附带源码发送</button>
              : <button className="btn danger" disabled={busy} onClick={confirmDelete}>确认删除</button>}
          </div>
        </>}
      </section>
    </div>}
  </div>
}
