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
import type { ProblemDetails, SourceFile } from '../data/api'
import type {
  ChatInput,
  ChatMessage,
  CoachAction,
  CoachThread,
  TrainingSet,
} from './api'
import './coach.css'

type ComposerMode = 'chat' | 'note'
type PresetAction = 'vp' | 'review' | 'analyse'
type Go = PageProps['go']

const MODE_LABELS: Record<ComposerMode, string> = {
  chat: '对话',
  note: '记卡点',
}

const MODE_HELP: Record<ComposerMode, string> = {
  chat: '自由问答、选题、推荐 VP、复盘或分析近况，自动识别意图。',
  note: '本地直存自述原话到 L2 跨对话记忆，无需模型。',
}

const PRESET_LABELS: Record<PresetAction, string> = {
  vp: '赛后复盘',
  review: '复盘题目',
  analyse: '分析近况',
}

const PENDING_LABELS: Record<CoachAction | 'chat', string> = {
  chat: '教练正在思考…',
  hint: '正在生成分级提示…',
  explain: '正在整理讲解…',
  review: '正在整理复盘…',
  note: '正在保存卡点…',
  vp: '正在赛后复盘…',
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

function parseInitialParams(value: string | undefined): {
  mode: ComposerMode
  preset: PresetAction | null
} {
  if (value === 'note') return { mode: 'note', preset: null }
  if (value === 'vp' || value === 'review' || value === 'analyse') return { mode: 'chat', preset: value }
  return { mode: 'chat', preset: null }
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
  const [initial] = useState(() => parseInitialParams(params.action))
  const [threads, setThreads] = useState<CoachThread[]>([])
  const [memoryStats, setMemoryStats] = useState<{ notes: number; coachMemories: number; mistakes: number; due: number } | null>(null)
  const [log, setLog] = useState<ChatLog | null>(null)
  const [problem, setProblem] = useState(params.id ?? '')
  const [vp, setVp] = useState(params.vpId ?? '')
  const [text, setText] = useState(params.prompt ?? '')
  const [mode, setMode] = useState<ComposerMode>(initial.mode)
  const [pendingPreset, setPendingPreset] = useState<PresetAction | null>(initial.preset)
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

  useEffect(() => {
    let live = true
    api.coach.threads().then(t => { if (live) setThreads(t) }).catch(reportError)
    api.app.settings().then(s => { if (live) setModel({configured:s.model.configured,allowCode:s.allowCode}) }).catch(reportError)
    Promise.all([api.coach.profile({}), api.coach.memories()]).then(([p, mems]) => {
      if (!live) return
      setMemoryStats({ notes: p.memories.length, coachMemories: mems.length, mistakes: p.mistakes.length, due: p.summary.due })
    }).catch(() => {})
    return () => { live = false }
  }, [revision, refresh])

  useEffect(() => {
    if (!log || pending || !log.messages.some(message => message.session)) return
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
    setText(''); setMode('chat'); setPendingPreset(null); setFailure(''); setDialog(null); setBlind(true)
    requestAnimationFrame(() => input.current?.focus())
  }

  function resolveOutgoingAction(targetMode: ComposerMode | CoachAction): { apiAction?: CoachAction; fallbackText: string } {
    if (targetMode === 'note') return { apiAction: 'note', fallbackText: MODE_LABELS.note }
    if (targetMode === 'chat') {
      if (pendingPreset) return { apiAction: pendingPreset, fallbackText: PRESET_LABELS[pendingPreset] }
      return { apiAction: undefined, fallbackText: MODE_LABELS.chat }
    }
    return { apiAction: targetMode, fallbackText: PENDING_LABELS[targetMode] }
  }

  async function send(targetMode: ComposerMode | CoachAction = mode, words = text, id = problem, code?: Extract<CoachDialog, { kind: 'code' }>) {
    if (locked.current) return
    const { apiAction, fallbackText } = resolveOutgoingAction(targetMode)
    if (!words.trim() && (targetMode === 'chat' || targetMode === 'note') && !apiAction) {
      toast('请输入消息', 'info'); input.current?.focus(); return
    }
    if (!words.trim() && targetMode === 'note') {
      toast('请写下想记录的卡点', 'info'); input.current?.focus(); return
    }
    if (code && (!canCode || !files.some(f => f.id === code.file.id && f.problemId === id))) {
      setDialog(null); toast('源码权限或文件关联已变化，请重新选择', 'error'); return
    }
    const previousPreset = pendingPreset
    const request: ChatInput = {
      text: words.trim() ? words : fallbackText, threadId: log?.thread.id,
      problemId: id || null, vpId: vp || null, blind, action: apiAction,
      ...(code ? { includeCode: true, codeId: code.file.id, codePreview: code.preview } : {}),
    }
    locked.current = true; cancelled.current = false
    setDialog(null); setFailure(''); setPending({ ...request, codePreview: undefined }); setText('')
    try {
      const next = await api.coach.chat(request)
      setLog(next); setProblem(next.thread.problemId ?? ''); setVp(next.thread.vpId ?? '')
      setMode('chat')
      setPendingPreset(null)
    } catch (e) {
      setText(words)
      if (targetMode === 'chat' || targetMode === 'note') setMode(targetMode)
      setPendingPreset(previousPreset)
      setProblem(id)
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
        {m.sessionDeleted && <div className="dlg-session muted">训练单（已删除）</div>}
        {m.session && <SessionCard session={m.session} openingLink={opening} go={go}
          onOpenLink={(url, id) => void openLink(url, m.session?.id, id)} />}
        <div className="dlg-message-actions row">
          {pid && <button className="btn small ghost" onClick={() => go('problem', { id: pid })}><BookOpen size={13} />{pid}</button>}
          {m.vpId && <button className="btn small ghost" onClick={() => go('vp', { id: m.vpId! })}><Swords size={13} />查看场次</button>}
          {m.contest && <button className="btn small ghost" disabled={!!opening} onClick={() => void openLink(m.contest!.url)}><ExternalLink size={13} />{m.contest.name}</button>}
          {original && m.choices?.map(c => <button key={c.id} className="btn small" disabled={disabled}
            onClick={() => void send(c.action ?? (/提示或讲解/.test(m.content) ? 'hint' : 'note'), original.content, c.id)}><Check size={13} />{c.label}</button>)}
          {!user && pid && !m.choices?.length && <button className="btn small ghost" disabled={disabled}
            onClick={() => void send('hint', '', pid)}><Lightbulb size={13} />提示</button>}
          {m.practiceId && (removed.includes(m.practiceId) ? <span className="muted">记忆已删除</span> : <>
            {pid && <button className="btn small ghost" onClick={() => go('problem', { id: pid })}><Pencil size={13} />编辑记忆</button>}
            <button className="btn small ghost danger" disabled={disabled} onClick={() => setDialog({ kind: 'memory', id: m.practiceId! })}><Trash2 size={13} />删除记忆</button>
          </>)}
        </div>
        {m.memoryUpdates && m.memoryUpdates.length > 0 && (
          <button
            type="button"
            className="dlg-memory-updated"
            onClick={() => go('insights', { tab: 'coachMemories' })}
            title="查看、编辑或删除已保存的长期记忆"
          >
            <Brain size={13} />
            <span>当时更新的记忆（{m.memoryUpdates.length} 条）：{m.memoryUpdates.map(item => item.content).join('；')}</span>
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
        {memoryStats && (
          <button
            type="button"
            className="dlg-memory-bar"
            title="L1 当前对话（临时上下文）｜L2 卡点笔记（跨对话原话记忆，删改即时生效）｜L3 长期记忆与教练画像（跨对话沉淀规律、统计状态与待复习，用户可删改）"
            onClick={() => go('insights')}
          >
            <Brain size={14} />
            <span>
              跨对话记忆：{memoryStats.notes} 条卡点 · {memoryStats.coachMemories} 条长期记忆 · {memoryStats.mistakes} 类规律
              {memoryStats.due > 0 ? ` · ${memoryStats.due} 待复习` : ''}
            </span>
          </button>
        )}
      </aside>
      <main className="dlg-chat card">
        <div className="dlg-toolbar between">
          <div className="row">
            <button className="btn small" disabled={disabled} onClick={() => { setQuery(''); setResults([]); setDialog({ kind: 'problem' }) }}><Link size={14} />{problem || '关联题目'}</button>
            {problem && <><button className="icon-btn" title="题目详情" onClick={() => go('problem', { id: problem })}><ExternalLink size={14} /></button>
              <button className="icon-btn" title="取消关联" disabled={disabled} onClick={() => setProblem('')}><X size={14} /></button></>}
            {vp && <><button className="btn small ghost" onClick={() => go('vp', { id: vp })}><Swords size={14} />{vp.startsWith('official:') ? '正式赛' : 'VP'} {vp}</button>
              <button className="icon-btn" title="退出赛后复盘" disabled={disabled} onClick={() => { setVp(''); if (pendingPreset === 'vp') setPendingPreset(null) }}><X size={14} /></button></>}
          </div>
          <div className="segmented" title="设置下一次选题模式，已有盲练题需在训练单中揭晓">
            <button className={blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(true)}><EyeOff size={14} />盲练</button>
            <button className={!blind ? 'active' : ''} disabled={disabled} onClick={() => setBlind(false)}><Eye size={14} />明示</button>
          </div>
        </div>
        <div className="dlg-messages" ref={scroll} role="log" aria-live="polite">
          {!messages.length && !pending && <div className="dlg-welcome">
            <Bot size={34} /><h2>今天想练什么？</h2>
            <p className="muted">{model.configured ? '直接提问即可自动识别意图：选题、VP、提示、讲解或复盘。' : '无需 API Key 即可记卡点、看简报、推荐 VP 或按题号重做原题；个性化 AI 选题、提示与讲解请先配置模型。'}</p>
            <div className="row">
              <button className="btn" disabled={disabled} onClick={() => { setMode('note'); setPendingPreset(null); input.current?.focus() }}><NotebookPen size={15} />记卡点</button>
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
          <div className="dlg-actions between">
            <div className="dlg-mode-row row">
              <div className="segmented">
                {(['chat', 'note'] as ComposerMode[]).map(m => (
                  <button
                    key={m}
                    type="button"
                    className={mode === m ? 'active' : ''}
                    disabled={disabled}
                    title={MODE_HELP[m]}
                    onClick={() => { setMode(m); setPendingPreset(null); input.current?.focus() }}
                  >
                    {m === 'chat' ? <MessageSquare size={14} /> : <NotebookPen size={14} />}
                    {MODE_LABELS[m]}
                  </button>
                ))}
              </div>
              {mode === 'chat' && pendingPreset && (
                <span className="badge blue dlg-preset-chip">
                  {PRESET_LABELS[pendingPreset]}
                  <button type="button" className="dlg-preset-clear" title="清除预设动作" onClick={() => setPendingPreset(null)}><X size={11} /></button>
                </span>
              )}
            </div>
          </div>
          <textarea ref={input} className="dlg-input field" rows={3} disabled={disabled} value={text}
            placeholder={mode === 'note' ? '写下原话，例如：CF4A 没想到奇偶特判…（本地直存 L2 记忆）' : `${pendingPreset ? PRESET_LABELS[pendingPreset] : '自由对话（直接提问即可，需要讲解请直说）'} · Enter 发送，Shift + Enter 换行`}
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
          </> : <p>{dialog.kind === 'thread' ? `将永久删除「${dialog.thread.title}」及其消息。` : '删除后，教练不再召回这条卡点。原站提交、长期记忆、旧聊天及已生成的导出和备份仍会保留。'}</p>}
          <div className="dlg-modal-actions row">
            <button className="btn" disabled={busy} onClick={() => setDialog(null)}>取消</button>
            {dialog.kind === 'code' ? <button className="btn primary" disabled={busy || !canCode || !dialog.preview || (!text.trim() && (mode === 'note' || !pendingPreset))}
              onClick={() => void send(mode, text, problem, dialog)}>仅本次附带源码发送</button>
              : <button className="btn danger" disabled={busy} onClick={confirmDelete}>确认删除</button>}
          </div>
        </>}
      </section>
    </div>}
  </div>
}
