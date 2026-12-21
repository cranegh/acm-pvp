// SPDX-License-Identifier: GPL-3.0-only
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock3,
  Code2,
  ExternalLink,
  FileCode2,
  FileText,
  FolderCog,
  GitCompare,
  History,
  Link2,
  MessageCircle,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { PageProps } from '../shared/ui'
import { api, toast, useRevision } from '../shared/ui'
import type { Platform } from '../shared/types'
import { platformName } from '../shared/types'
import type {
  Assistance,
  Practice,
  PracticeInput,
  PracticeOutcome,
  ProblemDetails,
  SourceFile,
  Statement,
  Submission,
} from './api'
import './problem.css'

type Tab = 'training' | 'code' | 'statement'
type DiffKind = 'same' | 'add' | 'del' | 'gap'

interface DiffLine {
  kind: DiffKind
  text: string
  oldLine: number | null
  newLine: number | null
}

interface DiffResult {
  lines: DiffLine[]
  coarse: boolean
  oldLabel: string
  newLabel: string
}

interface CodeView {
  open: boolean
  loading: boolean
  error: string | null
  name: string
  text: string
  snapshotId: number | null
  diffA: string
  diffB: string
  diffLoading: boolean
  diffError: string | null
  diff: DiffResult | null
}

interface PracticeFormState {
  text: string
  insight: string
  mistakes: string
  assistance: Assistance
  outcome: PracticeOutcome
  minutes: string
  occurredAt: string
  submissionId: string
}

interface PracticeEditor {
  practiceId: number | null
  form: PracticeFormState
  saving: boolean
  error: string | null
}

const assistanceText: Record<Assistance, string> = {
  unknown: '未标注',
  independent: '独立完成',
  hint: '看过提示',
  editorial: '看过题解',
}

const outcomeText: Record<PracticeOutcome, string> = {
  unknown: '未标注',
  solved: '已解决',
  stuck: '仍卡住',
  attempted: '做过尝试',
  seen: '看过题目',
}

const linkText: Record<SourceFile['link'], string> = {
  manual: '手动关联',
  auto: '自动关联',
  ambiguous: '待确认',
  none: '未关联',
}

const dateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function platformLabel(platform: Platform) {
  return platformName[platform] || platform
}

function formatDateTime(seconds: number) {
  if (!Number.isFinite(seconds)) return '时间未知'
  return dateTimeFormatter.format(new Date(seconds * 1000))
}

function toDateInput(seconds: number) {
  const date = new Date(seconds * 1000)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatSize(size: number) {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function errorMessage(error: unknown, fallback: string) {
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return detail.trim() ? `${fallback}：${detail.trim()}` : fallback
}

function emptyPracticeForm(): PracticeFormState {
  return {
    text: '',
    insight: '',
    mistakes: '',
    assistance: 'unknown',
    outcome: 'unknown',
    minutes: '',
    occurredAt: toDateInput(Date.now() / 1000),
    submissionId: '',
  }
}

function orderedSnapshots(file: SourceFile) {
  return [...file.snapshots].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
}

function blankCodeView(): CodeView {
  return {
    open: false,
    loading: false,
    error: null,
    name: '',
    text: '',
    snapshotId: null,
    diffA: 'current',
    diffB: 'current',
    diffLoading: false,
    diffError: null,
    diff: null,
  }
}

function createCodeView(file: SourceFile): CodeView {
  const latest = orderedSnapshots(file)[0]
  return { ...blankCodeView(), diffA: latest ? String(latest.id) : 'current' }
}

function splitLines(text: string) {
  return text ? text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n') : []
}

function diffLines(before: string, after: string): { lines: DiffLine[]; coarse: boolean } {
  const a = splitLines(before)
  const b = splitLines(after)
  const raw: { kind: Exclude<DiffKind, 'gap'>; text: string }[] = []
  const width = b.length + 1
  const coarse = (a.length + 1) * width > 4_000_000

  if (coarse) {
    for (const line of a) raw.push({ kind: 'del', text: line })
    for (const line of b) raw.push({ kind: 'add', text: line })
  } else {
    const table = new Uint32Array((a.length + 1) * width)
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[i] === b[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        raw.push({ kind: 'same', text: a[i] })
        i += 1
        j += 1
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        raw.push({ kind: 'del', text: a[i] })
        i += 1
      } else {
        raw.push({ kind: 'add', text: b[j] })
        j += 1
      }
    }
    while (i < a.length) {
      raw.push({ kind: 'del', text: a[i] })
      i += 1
    }
    while (j < b.length) {
      raw.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }

  let oldLine = 1
  let newLine = 1
  const lines = raw.map((line) => {
    if (line.kind === 'same') {
      return { ...line, oldLine: oldLine++, newLine: newLine++ }
    }
    if (line.kind === 'del') return { ...line, oldLine: oldLine++, newLine: null }
    return { ...line, oldLine: null, newLine: newLine++ }
  })
  return { lines, coarse }
}

function compactDiff(lines: DiffLine[]) {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, index) => {
    if (line.kind === 'same') return
    for (let i = Math.max(0, index - 2); i <= Math.min(lines.length - 1, index + 2); i += 1) {
      keep[i] = true
    }
  })
  const result: DiffLine[] = []
  let hidden = 0
  const flushHidden = () => {
    if (hidden > 0) {
      result.push({ kind: 'gap', text: `${hidden} 行相同代码已折叠`, oldLine: null, newLine: null })
      hidden = 0
    }
  }
  lines.forEach((line, index) => {
    if (keep[index]) {
      flushHidden()
      result.push(line)
    } else {
      hidden += 1
    }
  })
  flushHidden()
  return result
}

export default function Page({ page, params, go }: PageProps) {
  void page
  const problemId = (params.id || '').trim()
  const revision = useRevision('data', 'coach', 'vp', 'app')
  const [details, setDetails] = useState<ProblemDetails | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('training')
  const [openingLink, setOpeningLink] = useState<string | null>(null)
  const [schedulePending, setSchedulePending] = useState(false)
  const [showAllSubmissions, setShowAllSubmissions] = useState(false)
  const requestId = useRef(0)

  const [practiceEditor, setPracticeEditor] = useState<PracticeEditor | null>(() =>
    params.note === '1'
      ? { practiceId: null, form: emptyPracticeForm(), saving: false, error: null }
      : null,
  )
  const [practiceToDelete, setPracticeToDelete] = useState<number | null>(null)
  const [practiceDeleting, setPracticeDeleting] = useState(false)
  const [practiceActionError, setPracticeActionError] = useState<string | null>(null)

  const [statement, setStatement] = useState<Statement | null>(null)
  const [statementLoading, setStatementLoading] = useState(false)
  const [statementError, setStatementError] = useState<string | null>(null)

  const [fileQuery, setFileQuery] = useState('')
  const [fileResults, setFileResults] = useState<SourceFile[]>([])
  const [fileTotal, setFileTotal] = useState(0)
  const [hasSearched, setHasSearched] = useState(false)
  const [fileSearching, setFileSearching] = useState(false)
  const [fileSearchError, setFileSearchError] = useState<string | null>(null)
  const [linkingFile, setLinkingFile] = useState<number | null>(null)
  const [scanning, setScanning] = useState(false)
  const [codeActionError, setCodeActionError] = useState<string | null>(null)
  const [codeViews, setCodeViews] = useState<Record<number, CodeView>>({})
  const [snapshotSaving, setSnapshotSaving] = useState<number | null>(null)
  const [snapshotToDelete, setSnapshotToDelete] = useState<number | null>(null)
  const [snapshotDeleting, setSnapshotDeleting] = useState<number | null>(null)

  const problem = details?.problem || null

  const loadDetails = useCallback(async (quiet = false): Promise<ProblemDetails | null> => {
    const currentRequest = ++requestId.current
    if (!problemId) {
      setLoading(false)
      setLoadError('缺少题号或题目链接，请返回题库重新选择。')
      return null
    }
    if (!quiet) setLoading(true)
    setLoadError(null)
    try {
      const next = await api.data.getProblem({ id: problemId })
      if (currentRequest === requestId.current) setDetails(next)
      return next
    } catch (error) {
      if (currentRequest === requestId.current) {
        setLoadError(errorMessage(error, '读取题目详情失败'))
      }
      return null
    } finally {
      if (currentRequest === requestId.current) setLoading(false)
    }
  }, [problemId])

  useEffect(() => {
    void loadDetails()
    return () => {
      requestId.current += 1
    }
  }, [loadDetails, revision])

  const submissions = useMemo(
    () => details ? [...details.submissions].sort((a, b) => b.submittedAt - a.submittedAt || b.id - a.id) : [],
    [details],
  )
  const practices = useMemo(
    () => details ? [...details.practices].sort((a, b) => b.occurredAt - a.occurredAt || b.id - a.id) : [],
    [details],
  )
  const submissionById = useMemo(
    () => new Map(submissions.map((submission) => [submission.id, submission])),
    [submissions],
  )

  function patchPracticeEditor(patch: Partial<PracticeEditor>) {
    setPracticeEditor((current) => current ? { ...current, ...patch } : current)
  }

  function patchPracticeForm(patch: Partial<PracticeFormState>) {
    setPracticeEditor((current) => current
      ? { ...current, form: { ...current.form, ...patch }, error: null }
      : current)
  }

  function openNewPractice() {
    setPracticeActionError(null)
    setPracticeEditor({ practiceId: null, form: emptyPracticeForm(), saving: false, error: null })
  }

  function openEditPractice(practice: Practice) {
    setPracticeActionError(null)
    setPracticeEditor({
      practiceId: practice.id,
      saving: false,
      error: null,
      form: {
        text: practice.text,
        insight: practice.insight,
        mistakes: practice.mistakes.join('，'),
        assistance: practice.assistance,
        outcome: practice.outcome,
        minutes: practice.minutes === null ? '' : String(practice.minutes),
        occurredAt: toDateInput(practice.occurredAt),
        submissionId: practice.submissionId === null ? '' : String(practice.submissionId),
      },
    })
  }

  async function openExternal(url: string, key: string) {
    if (!url || openingLink) return
    setOpeningLink(key)
    try {
      await api.app.openLink({ url })
    } catch (error) {
      toast(errorMessage(error, '打开原站失败'), 'error')
    } finally {
      setOpeningLink((current) => current === key ? null : current)
    }
  }

  async function addToReview() {
    if (!problem || schedulePending) return
    setSchedulePending(true)
    try {
      await api.coach.schedule({ id: problem.id, action: 'add' })
      toast('已加入复习计划', 'success')
    } catch (error) {
      toast(errorMessage(error, '加入复习失败'), 'error')
    } finally {
      setSchedulePending(false)
    }
  }

  async function savePractice(event: FormEvent) {
    event.preventDefault()
    if (!practiceEditor || practiceEditor.saving) return
    if (!problemId) {
      patchPracticeEditor({ error: '缺少题号或题目链接，无法保存复盘。' })
      return
    }

    let minutes: number | null = null
    if (practiceEditor.form.minutes.trim()) {
      minutes = Number(practiceEditor.form.minutes)
      if (!Number.isFinite(minutes) || minutes < 0) {
        patchPracticeEditor({ error: '耗时需为不小于 0 的数字。' })
        return
      }
    }
    let occurredAt: number | undefined
    if (practiceEditor.form.occurredAt) {
      const timestamp = new Date(practiceEditor.form.occurredAt).getTime()
      if (!Number.isFinite(timestamp)) {
        patchPracticeEditor({ error: '日期时间格式不正确，请重新选择。' })
        return
      }
      occurredAt = Math.floor(timestamp / 1000)
    }
    const mistakes = [...new Set(
      practiceEditor.form.mistakes.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean),
    )]
    const input: PracticeInput = {
      ...(practiceEditor.practiceId === null ? {} : { id: practiceEditor.practiceId }),
      problemId: problem?.id || problemId,
      text: practiceEditor.form.text.trim(),
      insight: practiceEditor.form.insight.trim(),
      mistakes,
      assistance: practiceEditor.form.assistance,
      outcome: practiceEditor.form.outcome,
      minutes,
      submissionId: practiceEditor.form.submissionId ? Number(practiceEditor.form.submissionId) : null,
      ...(occurredAt === undefined ? {} : { occurredAt }),
    }

    patchPracticeEditor({ saving: true, error: null })
    try {
      await api.data.savePractice(input)
      toast(practiceEditor.practiceId === null ? '复盘已保存' : '复盘已更新', 'success')
      setPracticeEditor(null)
      await loadDetails(true)
    } catch (error) {
      patchPracticeEditor({ error: errorMessage(error, '保存复盘失败') })
    } finally {
      patchPracticeEditor({ saving: false })
    }
  }

  async function deletePractice(id: number) {
    if (practiceDeleting) return
    setPracticeDeleting(true)
    setPracticeActionError(null)
    try {
      await api.data.deletePractice({ id })
      setPracticeToDelete(null)
      toast('复盘已删除', 'success')
      await loadDetails(true)
    } catch (error) {
      setPracticeActionError(errorMessage(error, '删除复盘失败'))
    } finally {
      setPracticeDeleting(false)
    }
  }

  async function loadStatement(refresh = false) {
    if (!problem || statementLoading) return
    setStatementLoading(true)
    setStatementError(null)
    try {
      const next = await api.data.getStatement(refresh ? { id: problem.id, refresh: true } : { id: problem.id })
      setStatement(next)
    } catch (error) {
      setStatementError(errorMessage(error, '加载原站题面失败'))
    } finally {
      setStatementLoading(false)
    }
  }

  function patchCodeView(id: number, patch: Partial<CodeView>) {
    setCodeViews((current) => ({
      ...current,
      [id]: { ...(current[id] || blankCodeView()), ...patch },
    }))
  }

  async function searchFiles(event?: FormEvent) {
    event?.preventDefault()
    if (fileSearching) return
    setFileSearching(true)
    setHasSearched(true)
    setFileSearchError(null)
    const query = fileQuery.trim()
    try {
      const result = await api.data.files({
        offset: 0,
        limit: 30,
        ...(query ? { q: query } : {}),
      })
      setFileResults(result.files)
      setFileTotal(result.total)
    } catch (error) {
      setFileSearchError(errorMessage(error, '搜索本地代码失败'))
    } finally {
      setFileSearching(false)
    }
  }

  async function scanCode() {
    if (scanning) return
    setScanning(true)
    setCodeActionError(null)
    try {
      const result = await api.data.scanCode()
      toast(
        `扫描完成：发现 ${result.files} 个文件，已关联 ${result.linked}，待确认 ${result.ambiguous}，跳过 ${result.skipped}`,
        'success',
      )
      await loadDetails(true)
      if (hasSearched) await searchFiles()
    } catch (error) {
      setCodeActionError(errorMessage(error, '扫描授权目录失败'))
    } finally {
      setScanning(false)
    }
  }

  async function linkFile(file: SourceFile) {
    if (!problem || linkingFile !== null) return
    setLinkingFile(file.id)
    setFileSearchError(null)
    try {
      const linked = await api.data.linkCode({ id: file.id, problemId: problem.id })
      setFileResults((current) => current.map((item) => item.id === linked.id ? linked : item))
      await loadDetails(true)
      toast(file.problemId && file.problemId !== problem.id ? '已重新关联到本题' : '代码已关联到本题', 'success')
    } catch (error) {
      setFileSearchError(errorMessage(error, '关联代码文件失败'))
    } finally {
      setLinkingFile(null)
    }
  }

  async function loadCodeVersion(file: SourceFile, snapshotId: number | null) {
    patchCodeView(file.id, {
      open: true,
      loading: true,
      error: null,
      snapshotId,
      diff: null,
      diffError: null,
    })
    try {
      const code = await api.data.readCode(
        snapshotId === null ? { id: file.id } : { id: file.id, snapshotId },
      )
      patchCodeView(file.id, { name: code.name, text: code.text })
    } catch (error) {
      patchCodeView(file.id, {
        name: '',
        text: '',
        error: errorMessage(error, snapshotId === null ? '读取当前代码失败' : '读取代码快照失败'),
      })
    } finally {
      patchCodeView(file.id, { loading: false })
    }
  }

  async function toggleCode(file: SourceFile) {
    const view = codeViews[file.id]
    if (view?.open) {
      patchCodeView(file.id, { open: false })
      return
    }
    await loadCodeVersion(file, view?.snapshotId ?? null)
  }

  async function saveSnapshot(file: SourceFile) {
    if (snapshotSaving !== null || file.missing) return
    setSnapshotSaving(file.id)
    setCodeActionError(null)
    try {
      const updated = await api.data.snapshotCode({ id: file.id })
      setDetails((current) => current ? {
        ...current,
        files: current.files.map((item) => item.id === updated.id ? updated : item),
      } : current)
      setFileResults((current) => current.map((item) => item.id === updated.id ? updated : item))
      const latest = orderedSnapshots(updated)[0]
      patchCodeView(file.id, {
        diff: null,
        diffError: null,
        diffA: latest ? String(latest.id) : 'current',
        diffB: 'current',
      })
      toast('代码快照已保存', 'success')
    } catch (error) {
      setCodeActionError(errorMessage(error, '保存代码快照失败'))
    } finally {
      setSnapshotSaving(null)
    }
  }

  async function deleteSnapshot(file: SourceFile, snapshotId: number) {
    if (snapshotDeleting !== null) return
    setSnapshotDeleting(snapshotId)
    setCodeActionError(null)
    try {
      await api.data.deleteCodeSnapshot({ id: snapshotId })
      setSnapshotToDelete(null)
      patchCodeView(file.id, { diff: null, diffError: null })
      await loadDetails(true)
      if (codeViews[file.id]?.snapshotId === snapshotId) await loadCodeVersion(file, null)
      toast('代码快照已删除', 'success')
    } catch (error) {
      setCodeActionError(errorMessage(error, '删除代码快照失败'))
    } finally {
      setSnapshotDeleting(null)
    }
  }

  function versionLabel(file: SourceFile, key: string) {
    if (key === 'current') return '当前文件'
    const snapshot = file.snapshots.find((item) => item.id === Number(key))
    return snapshot ? `快照 ${formatDateTime(snapshot.createdAt)}` : `快照 ${key}`
  }

  async function readVersion(file: SourceFile, key: string) {
    return key === 'current'
      ? api.data.readCode({ id: file.id })
      : api.data.readCode({ id: file.id, snapshotId: Number(key) })
  }

  async function compareVersions(file: SourceFile) {
    const view = codeViews[file.id] || createCodeView(file)
    if (view.diffA === view.diffB) {
      patchCodeView(file.id, { diffError: '请选择两个不同版本。', diff: null })
      return
    }
    if (!view.diffA || !view.diffB || view.diffLoading) return
    patchCodeView(file.id, { diffLoading: true, diffError: null, diff: null })
    try {
      const [before, after] = await Promise.all([
        readVersion(file, view.diffA),
        readVersion(file, view.diffB),
      ])
      const result = diffLines(before.text, after.text)
      const changed = result.lines.some((line) => line.kind === 'add' || line.kind === 'del')
      patchCodeView(file.id, {
        diff: {
          lines: changed ? compactDiff(result.lines) : result.lines,
          coarse: result.coarse,
          oldLabel: versionLabel(file, view.diffA),
          newLabel: versionLabel(file, view.diffB),
        },
      })
    } catch (error) {
      patchCodeView(file.id, { diffError: errorMessage(error, '比较代码版本失败') })
    } finally {
      patchCodeView(file.id, { diffLoading: false })
    }
  }

  function verdictClass(verdict: string) {
    const value = verdict.toUpperCase()
    if (['AC', 'ACCEPTED', 'OK', 'PASSED'].includes(value)) return 'green'
    if (/WRONG|TLE|MLE|RE|CE|ERROR|FAILED|RUNTIME|TIME_LIMIT|MEMORY_LIMIT/.test(value)) return 'red'
    if (/PARTIAL|PENDING|RUNNING|JUDGING|COMPIL/.test(value)) return 'orange'
    return 'blue'
  }

  const visibleSubmissions = showAllSubmissions ? submissions : submissions.slice(0, 12)

  return (
    <div className="pdt-page">
      <div className="page-head pdt-head">
        <div className="pdt-heading">
          <button className="icon-btn pdt-back" onClick={() => go('library')} aria-label="返回题库" title="返回题库">
            <ArrowLeft size={19} />
          </button>
          <div className="pdt-heading-text">
            <div className="row pdt-source-line">
              {problem ? (
                <>
                  <span className="badge blue">{platformLabel(problem.platform)}</span>
                  <span className="mono subtle">{problem.key}</span>
                </>
              ) : <span className="subtle">题目详情</span>}
            </div>
            <h1 className="pdt-title">{problem?.title || problem?.key || '题目详情'}</h1>
            {problem && (
              <div className="pdt-meta">
                <span className={`badge ${problem.solved ? 'green' : problem.seen ? 'orange' : 'blue'}`}>
                  {problem.solved ? '已通过' : problem.seen ? '已尝试' : '未练习'}
                </span>
                <span>{problem.difficulty === null ? '难度未知' : `难度 ${problem.difficulty}`}</span>
                <span>{problem.attempts} 次尝试</span>
                {problem.lastAt !== null && <span>最近 {formatDateTime(problem.lastAt)}</span>}
                {problem.tags.map((tag) => <span className="badge" key={tag}>{tag}</span>)}
              </div>
            )}
          </div>
        </div>
        {problem && (
          <div className="pdt-actions">
            <button className="btn primary small" onClick={openNewPractice}>
              <Plus size={15} />添加复盘
            </button>
            <button className="btn ghost small" onClick={() => void addToReview()} disabled={schedulePending}>
              {schedulePending ? <span className="spinner" /> : <BookOpen size={15} />}加入复习
            </button>
            <button className="btn ghost small" onClick={() => go('coach', { id: problem.id })}>
              <MessageCircle size={15} />问教练
            </button>
            {problem.url && (
              <button
                className="btn ghost small"
                onClick={() => void openExternal(problem.url, 'problem')}
                disabled={openingLink !== null}
              >
                {openingLink === 'problem' ? <span className="spinner" /> : <ExternalLink size={15} />}原站打开
              </button>
            )}
          </div>
        )}
      </div>

      {loadError && details && (
        <div className="pdt-error-banner" role="alert">
          <span>{loadError}</span>
          <button className="btn small ghost" onClick={() => void loadDetails()} disabled={loading}>
            <RefreshCw size={14} />重试
          </button>
        </div>
      )}

      {loading && !details ? (
        <div className="card pdt-loading"><span className="spinner" />正在读取题目详情…</div>
      ) : loadError && !details ? (
        <div className="card empty-state pdt-load-error">
          <h2>暂时无法显示题目</h2>
          <p>{loadError}</p>
          <div className="row">
            <button className="btn primary" onClick={() => void loadDetails()}>
              <RefreshCw size={16} />重新读取
            </button>
            <button className="btn ghost" onClick={openNewPractice}><Plus size={16} />补记本题</button>
            <button className="btn ghost" onClick={() => go('library')}>返回题库</button>
          </div>
        </div>
      ) : details && problem ? (
        <>
          <div className="segmented pdt-tabs" role="tablist" aria-label="题目详情页签">
            <button className={tab === 'training' ? 'active' : ''} onClick={() => setTab('training')} role="tab" aria-selected={tab === 'training'}>
              <History size={15} />训练记录
            </button>
            <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')} role="tab" aria-selected={tab === 'code'}>
              <Code2 size={15} />代码{details.files.length > 0 ? ` ${details.files.length}` : ''}
            </button>
            <button className={tab === 'statement' ? 'active' : ''} onClick={() => setTab('statement')} role="tab" aria-selected={tab === 'statement'}>
              <FileText size={15} />原站题面
            </button>
          </div>

          {tab === 'training' && (
            <div className="stack">
              {details.mirrors.length > 0 && (
                <section className="card pdt-mirror-card">
                  <div className="between pdt-mirror-head">
                    <h2>镜像合并来源</h2>
                    <span className="subtle">统一题号 <span className="mono">{problem.canonicalId}</span></span>
                  </div>
                  <div className="pdt-mirror-list">
                    {details.mirrors.map((mirror) => (
                      <div className="pdt-mirror" key={mirror.id}>
                        <div className="pdt-mirror-title">
                          <span className="badge blue">{platformLabel(mirror.platform)}</span>
                          <span className="mono">{mirror.key}</span>
                          <span className="ellipsis" title={mirror.title}>{mirror.title}</span>
                        </div>
                        <span className={`badge ${mirror.solved ? 'green' : mirror.seen ? 'orange' : ''}`}>
                          {mirror.solved ? '已通过' : mirror.seen ? `${mirror.attempts} 次尝试` : '未练习'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <div className="pdt-training-grid">
                <section className="card pdt-section">
                  <div className="between pdt-section-head">
                    <div className="row"><h2>复盘笔记</h2><span className="subtle">{practices.length} 条</span></div>
                    <button className="btn small ghost" onClick={openNewPractice}><Plus size={14} />添加</button>
                  </div>
                  {practiceActionError && <div className="pdt-inline-error" role="alert">{practiceActionError}</div>}
                  {practices.length === 0 ? (
                    <div className="empty-state pdt-compact-empty">
                      <p>还没有复盘，做题后记录卡点和领悟更有效。</p>
                      <button className="btn primary small" onClick={openNewPractice}><Plus size={14} />添加第一条复盘</button>
                    </div>
                  ) : (
                    <div className="pdt-record-list">
                      {practices.map((practice) => {
                        const linkedSubmission = practice.submissionId === null
                          ? undefined
                          : submissionById.get(practice.submissionId)
                        return (
                          <article className="pdt-record" key={practice.id}>
                            <div className="between pdt-record-top">
                              <div className="row pdt-wrap">
                                <span className={`badge ${practice.outcome === 'solved' ? 'green' : practice.outcome === 'stuck' ? 'red' : practice.outcome === 'attempted' ? 'orange' : 'blue'}`}>
                                  {outcomeText[practice.outcome]}
                                </span>
                                <span className="subtle">{assistanceText[practice.assistance]}</span>
                              </div>
                              <div className="row pdt-record-actions">
                                <button className="icon-btn" onClick={() => openEditPractice(practice)} aria-label="编辑复盘" title="编辑复盘">
                                  <Pencil size={15} />
                                </button>
                                <button
                                  className="icon-btn pdt-danger-icon"
                                  onClick={() => setPracticeToDelete(practiceToDelete === practice.id ? null : practice.id)}
                                  aria-label="删除复盘"
                                  title="删除复盘"
                                  disabled={practiceDeleting}
                                >
                                  <Trash2 size={15} />
                                </button>
                              </div>
                            </div>
                            <div className="pdt-record-meta">
                              <span>{formatDateTime(practice.occurredAt)}</span>
                              <span>{platformLabel(practice.platform)} · {practice.account}</span>
                              {practice.minutes !== null && <span>{practice.minutes} 分钟</span>}
                            </div>
                            {practice.text
                              ? <p className="pdt-practice-text">{practice.text}</p>
                              : <p className="subtle">未填写复盘原文</p>}
                            {practice.mistakes.length > 0 && (
                              <div className="pdt-tag-list">
                                {practice.mistakes.map((mistake) => <span className="badge orange" key={mistake}>{mistake}</span>)}
                              </div>
                            )}
                            {practice.insight && (
                              <div className="pdt-insight"><span>关键领悟</span><p>{practice.insight}</p></div>
                            )}
                            <div className="subtle pdt-linked-submission">
                              {linkedSubmission
                                ? `关联提交：${linkedSubmission.externalId} · ${linkedSubmission.verdict}`
                                : practice.submissionId !== null ? '已关联一次提交' : '未关联提交'}
                            </div>
                            {practiceToDelete === practice.id && (
                              <div className="pdt-inline-confirm">
                                <span>确定删除这条复盘？</span>
                                <div className="row">
                                  <button className="btn danger small" onClick={() => void deletePractice(practice.id)} disabled={practiceDeleting}>
                                    {practiceDeleting ? <span className="spinner" /> : <Trash2 size={14} />}确认删除
                                  </button>
                                  <button className="btn ghost small" onClick={() => setPracticeToDelete(null)} disabled={practiceDeleting}>取消</button>
                                </div>
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>

                <section className="card pdt-section">
                  <div className="between pdt-section-head">
                    <div className="row"><h2>提交记录</h2><span className="subtle">{submissions.length} 条</span></div>
                    {submissions.length > 0 && <CheckCircle2 size={18} className="pdt-muted-icon" />}
                  </div>
                  {submissions.length === 0 ? (
                    <div className="empty-state pdt-compact-empty">
                      <p>还没有提交记录，可在原站提交后同步，或直接补记练习。</p>
                      <div className="row">
                        {problem.url && (
                          <button className="btn ghost small" onClick={() => void openExternal(problem.url, 'submission-empty')} disabled={openingLink !== null}>
                            {openingLink === 'submission-empty' ? <span className="spinner" /> : <ExternalLink size={14} />}去原站
                          </button>
                        )}
                        <button className="btn primary small" onClick={openNewPractice}><Plus size={14} />补记练习</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="pdt-record-list">
                        {visibleSubmissions.map((submission) => (
                          <article className="pdt-record pdt-submission" key={submission.id}>
                            <div className="pdt-submission-main">
                              <div className="row pdt-wrap">
                                <span className={`badge ${verdictClass(submission.verdict)}`}>{submission.verdict}</span>
                                <span className="badge blue">{platformLabel(submission.platform)}</span>
                                <span className="mono subtle">{submission.language}</span>
                              </div>
                              <div className="pdt-record-meta">
                                <span title="原站提交时间">{formatDateTime(submission.submittedAt)}</span>
                                <span>{submission.account}</span>
                              </div>
                              <div className="subtle mono pdt-submission-id">
                                #{submission.externalId}
                                {submission.contestId && <span> · {submission.contestId}</span>}
                                {submission.participantType && <span> · {submission.participantType}</span>}
                              </div>
                            </div>
                            {submission.url && (
                              <button
                                className="icon-btn"
                                onClick={() => void openExternal(submission.url, `submission-${submission.id}`)}
                                disabled={openingLink !== null}
                                aria-label="打开原站提交"
                                title="打开原站提交"
                              >
                                {openingLink === `submission-${submission.id}` ? <span className="spinner" /> : <ExternalLink size={15} />}
                              </button>
                            )}
                          </article>
                        ))}
                      </div>
                      {submissions.length > 12 && (
                        <button className="btn ghost small pdt-show-all" onClick={() => setShowAllSubmissions((value) => !value)}>
                          {showAllSubmissions ? '收起提交记录' : `查看全部 ${submissions.length} 条`}
                        </button>
                      )}
                    </>
                  )}
                </section>
              </div>
            </div>
          )}

          {tab === 'code' && (
            <div className="stack">
              <section className="card pdt-code-tools">
                <div className="between pdt-section-head">
                  <div>
                    <h2>本地代码</h2>
                    <p className="subtle pdt-section-caption">仅读取授权目录，不会自动外发代码。</p>
                  </div>
                  <div className="row pdt-wrap">
                    <button className="btn ghost small" onClick={() => go('settings', { section: 'storage' })}>
                      <FolderCog size={14} />授权目录
                    </button>
                    <button className="btn primary small" onClick={() => void scanCode()} disabled={scanning}>
                      {scanning ? <span className="spinner" /> : <ScanSearch size={14} />}扫描目录
                    </button>
                  </div>
                </div>
                <form className="pdt-code-search" onSubmit={(event) => void searchFiles(event)}>
                  <label className="pdt-search-box">
                    <Search size={16} />
                    <input
                      value={fileQuery}
                      onChange={(event) => setFileQuery(event.target.value)}
                      placeholder="搜索文件名或相对路径，选择后关联本题"
                      aria-label="搜索本地代码文件"
                    />
                  </label>
                  <button className="btn ghost" type="submit" disabled={fileSearching}>
                    {fileSearching ? <span className="spinner" /> : <Search size={15} />}搜索已有文件
                  </button>
                </form>
                {codeActionError && <div className="pdt-inline-error" role="alert">{codeActionError}</div>}
                {fileSearchError && <div className="pdt-inline-error" role="alert">{fileSearchError}</div>}
                {hasSearched && (
                  <div className="pdt-search-results">
                    <div className="between pdt-search-summary">
                      <span className="subtle">找到 {fileTotal} 个文件{fileTotal > fileResults.length ? '，显示前 30 个' : ''}</span>
                      {fileSearching && <span className="row subtle"><span className="spinner" />搜索中</span>}
                    </div>
                    {!fileSearching && fileResults.length === 0 ? (
                      <div className="pdt-compact-empty empty-state">
                        <p>没有找到匹配文件，请检查授权目录或调整关键词。</p>
                        <button className="btn ghost small" onClick={() => go('settings', { section: 'storage' })}>
                          <FolderCog size={14} />检查授权目录
                        </button>
                      </div>
                    ) : (
                      <div className="pdt-search-list">
                        {fileResults.map((file) => {
                          const linkedHere = file.problemId === problem.id
                          return (
                            <div className="pdt-search-item" key={file.id}>
                              <div className="pdt-file-path">
                                <FileCode2 size={16} />
                                <div>
                                  <div className="mono ellipsis" title={file.relativePath}>{file.relativePath}</div>
                                  <div className="subtle">目录 {file.rootIndex + 1} · {formatSize(file.size)}{file.missing ? ' · 文件缺失' : ''}</div>
                                </div>
                              </div>
                              <button
                                className="btn ghost small"
                                onClick={() => void linkFile(file)}
                                disabled={linkedHere || linkingFile !== null}
                                title={linkedHere ? '已关联本题' : file.problemId ? '将关联从原题目改为本题' : '关联到本题'}
                              >
                                {linkingFile === file.id ? <span className="spinner" /> : <Link2 size={14} />}
                                {linkedHere ? '已关联' : file.problemId ? '改关联本题' : '关联本题'}
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>

              <section className="pdt-files-section">
                <div className="between pdt-files-heading">
                  <h2>已关联文件</h2>
                  <span className="subtle">{details.files.length} 个</span>
                </div>
                {details.files.length === 0 ? (
                  <div className="card empty-state pdt-code-empty">
                    <FileCode2 size={28} />
                    <h3>还没有关联代码</h3>
                    <p>先设置授权目录并扫描，或搜索已有文件后手动关联。</p>
                    <div className="row">
                      <button className="btn ghost" onClick={() => go('settings', { section: 'storage' })}>
                        <FolderCog size={15} />设置授权目录
                      </button>
                      <button className="btn primary" onClick={() => void scanCode()} disabled={scanning}>
                        {scanning ? <span className="spinner" /> : <ScanSearch size={15} />}扫描目录
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="stack">
                    {details.files.map((file) => {
                      const view = codeViews[file.id] || createCodeView(file)
                      const snapshots = orderedSnapshots(file)
                      const deleteCandidate = snapshots.find((snapshot) => snapshot.id === snapshotToDelete)
                      return (
                        <article className="card pdt-file" key={file.id}>
                          <div className="between pdt-file-head">
                            <div className="pdt-file-path">
                              <FileCode2 size={19} />
                              <div>
                                <h3 className="mono ellipsis" title={file.relativePath}>{file.relativePath}</h3>
                                <div className="pdt-record-meta">
                                  <span>目录 {file.rootIndex + 1}</span>
                                  <span>{formatSize(file.size)}</span>
                                  <span>修改于 {formatDateTime(file.modifiedAt)}</span>
                                </div>
                              </div>
                            </div>
                            <div className="row pdt-wrap pdt-file-actions">
                              <span className={`badge ${file.link === 'ambiguous' ? 'orange' : file.missing ? 'red' : ''}`}>
                                {file.missing ? '文件缺失' : linkText[file.link]}
                              </span>
                              <button className="btn ghost small" onClick={() => void toggleCode(file)} disabled={view.loading}>
                                {view.loading ? <span className="spinner" /> : <Code2 size={14} />}{view.open ? '收起' : '查看'}
                              </button>
                              <button
                                className="btn ghost small"
                                onClick={() => void saveSnapshot(file)}
                                disabled={file.missing || snapshotSaving !== null}
                                title={file.missing ? '文件缺失，无法保存当前快照' : '保存当前文件快照'}
                              >
                                {snapshotSaving === file.id ? <span className="spinner" /> : <Save size={14} />}保存快照
                              </button>
                            </div>
                          </div>

                          {view.open && (
                            <div className="pdt-file-body">
                              <div className="pdt-version-bar">
                                <span className="subtle">查看版本</span>
                                <button
                                  className={`btn small ${view.snapshotId === null ? 'primary' : 'ghost'}`}
                                  onClick={() => void loadCodeVersion(file, null)}
                                  disabled={view.loading}
                                >
                                  当前文件
                                </button>
                                {snapshots.map((snapshot) => (
                                  <div className="pdt-snapshot" key={snapshot.id}>
                                    <button
                                      className={`btn small ${view.snapshotId === snapshot.id ? 'primary' : 'ghost'}`}
                                      onClick={() => void loadCodeVersion(file, snapshot.id)}
                                      disabled={view.loading}
                                    >
                                      <Clock3 size={13} />{formatDateTime(snapshot.createdAt)}
                                    </button>
                                    <button
                                      className="icon-btn pdt-danger-icon"
                                      onClick={() => setSnapshotToDelete(snapshotToDelete === snapshot.id ? null : snapshot.id)}
                                      disabled={snapshotDeleting !== null}
                                      aria-label={`删除 ${formatDateTime(snapshot.createdAt)} 的快照`}
                                      title="删除快照"
                                    >
                                      {snapshotDeleting === snapshot.id ? <span className="spinner" /> : <Trash2 size={13} />}
                                    </button>
                                  </div>
                                ))}
                              </div>

                              {deleteCandidate && (
                                <div className="pdt-inline-confirm">
                                  <span>删除 {formatDateTime(deleteCandidate.createdAt)} 的快照？</span>
                                  <div className="row">
                                    <button className="btn danger small" onClick={() => void deleteSnapshot(file, deleteCandidate.id)} disabled={snapshotDeleting !== null}>
                                      {snapshotDeleting === deleteCandidate.id ? <span className="spinner" /> : <Trash2 size={14} />}确认删除
                                    </button>
                                    <button className="btn ghost small" onClick={() => setSnapshotToDelete(null)} disabled={snapshotDeleting !== null}>取消</button>
                                  </div>
                                </div>
                              )}

                              <div className="pdt-code-view">
                                <div className="between pdt-code-caption">
                                  <span className="mono ellipsis">{view.name || versionLabel(file, view.snapshotId === null ? 'current' : String(view.snapshotId))}</span>
                                  {view.loading && <span className="row subtle"><span className="spinner" />读取中</span>}
                                </div>
                                {view.error ? (
                                  <div className="pdt-inline-error" role="alert">
                                    <span>{view.error}</span>
                                    <button className="btn ghost small" onClick={() => void loadCodeVersion(file, view.snapshotId)} disabled={view.loading}>重试</button>
                                  </div>
                                ) : !view.loading && (
                                  view.text
                                    ? <pre className="pdt-code-text"><code>{view.text}</code></pre>
                                    : <div className="pdt-empty-code">此版本内容为空。</div>
                                )}
                              </div>

                              {snapshots.length > 0 ? (
                                <div className="pdt-diff-section">
                                  <div className="pdt-diff-controls">
                                    <span className="row"><GitCompare size={15} />行差异</span>
                                    <select
                                      aria-label="差异旧版本"
                                      value={view.diffA}
                                      onChange={(event) => patchCodeView(file.id, { diffA: event.target.value, diff: null, diffError: null })}
                                      disabled={view.diffLoading}
                                    >
                                      <option value="current">当前文件</option>
                                      {snapshots.map((snapshot) => <option value={String(snapshot.id)} key={snapshot.id}>快照 · {formatDateTime(snapshot.createdAt)}</option>)}
                                    </select>
                                    <span className="subtle">对比为</span>
                                    <select
                                      aria-label="差异新版本"
                                      value={view.diffB}
                                      onChange={(event) => patchCodeView(file.id, { diffB: event.target.value, diff: null, diffError: null })}
                                      disabled={view.diffLoading}
                                    >
                                      <option value="current">当前文件</option>
                                      {snapshots.map((snapshot) => <option value={String(snapshot.id)} key={snapshot.id}>快照 · {formatDateTime(snapshot.createdAt)}</option>)}
                                    </select>
                                    <button className="btn ghost small" onClick={() => void compareVersions(file)} disabled={view.diffLoading}>
                                      {view.diffLoading ? <span className="spinner" /> : <GitCompare size={14} />}比较
                                    </button>
                                  </div>
                                  {view.diffError && <div className="pdt-inline-error" role="alert">{view.diffError}</div>}
                                  {view.diff && (
                                    <div className="pdt-diff-result">
                                      <div className="between pdt-diff-caption">
                                        <span>{view.diff.oldLabel} → {view.diff.newLabel}</span>
                                        <span className="subtle">绿色为新增，红色为删除</span>
                                      </div>
                                      {view.diff.coarse && <div className="pdt-diff-notice">文件较大，已按整段增删显示，避免阻塞界面。</div>}
                                      {view.diff.lines.every((line) => line.kind === 'same') ? (
                                        <div className="pdt-empty-code">两个版本没有行差异。</div>
                                      ) : (
                                        <div className="pdt-diff" role="table" aria-label="代码行差异">
                                          {view.diff.lines.map((line, index) => line.kind === 'gap' ? (
                                            <div className="pdt-diff-gap" key={`gap-${index}`}>⋯ {line.text}</div>
                                          ) : (
                                            <div className={`pdt-diff-line ${line.kind}`} key={`${index}-${line.oldLine}-${line.newLine}`} role="row">
                                              <span>{line.oldLine ?? ''}</span>
                                              <span>{line.newLine ?? ''}</span>
                                              <span>{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
                                              <code>{line.text || ' '}</code>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <p className="subtle pdt-snapshot-hint">保存快照后，可比较当前代码与历史版本。</p>
                              )}
                            </div>
                          )}
                        </article>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'statement' && (
            <section className="card pdt-statement">
              <div className="between pdt-section-head">
                <div>
                  <h2>原站题面</h2>
                  <p className="subtle pdt-section-caption">手动获取后仅以纯文本展示，不执行原站脚本。</p>
                </div>
                <div className="row pdt-wrap">
                  {statement && (
                    <button className="btn ghost small" onClick={() => void loadStatement(true)} disabled={statementLoading}>
                      {statementLoading ? <span className="spinner" /> : <RefreshCw size={14} />}重新获取
                    </button>
                  )}
                  {problem.url && (
                    <button className="btn ghost small" onClick={() => void openExternal(problem.url, 'statement')} disabled={openingLink !== null}>
                      {openingLink === 'statement' ? <span className="spinner" /> : <ExternalLink size={14} />}原站查看
                    </button>
                  )}
                </div>
              </div>
              {statementError && (
                <div className="pdt-inline-error" role="alert">
                  <span>{statementError}</span>
                  <button className="btn ghost small" onClick={() => void loadStatement(Boolean(statement))} disabled={statementLoading}>重试</button>
                </div>
              )}
              {statementLoading && !statement ? (
                <div className="pdt-loading"><span className="spinner" />正在获取原站题面…</div>
              ) : statement ? (
                <>
                  <div className="pdt-statement-meta">
                    <span>获取于 {formatDateTime(statement.fetchedAt)}</span>
                    <span className="mono ellipsis">{statement.url}</span>
                  </div>
                  {statement.text
                    ? <pre className="pdt-statement-text">{statement.text}</pre>
                    : <div className="empty-state pdt-compact-empty"><p>原站未返回可展示的题面文本，可前往原站查看。</p></div>}
                </>
              ) : !statementError ? (
                <div className="empty-state pdt-statement-empty">
                  <FileText size={30} />
                  <h3>按需加载题面</h3>
                  <p>点击后才会从原站获取，本题页不会自动加载题面。</p>
                  <button className="btn primary" onClick={() => void loadStatement()} disabled={statementLoading}>
                    <FileText size={15} />加载原站题面
                  </button>
                </div>
              ) : null}
            </section>
          )}
        </>
      ) : null}

      {practiceEditor && (
        <div
          className="overlay pdt-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !practiceEditor.saving) setPracticeEditor(null)
          }}
        >
          <div className="modal pdt-modal" role="dialog" aria-modal="true" aria-labelledby="pdt-practice-title">
            <form onSubmit={(event) => void savePractice(event)}>
              <div className="between pdt-modal-head">
                <div>
                  <h2 id="pdt-practice-title">{practiceEditor.practiceId === null ? '添加复盘' : '编辑复盘'}</h2>
                  <p className="subtle">所有字段均可选，未提交也能补记。</p>
                </div>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={() => setPracticeEditor(null)}
                  disabled={practiceEditor.saving}
                  aria-label="关闭复盘表单"
                  title="关闭"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="pdt-form">
                <label className="field">
                  <span>卡点 / 复盘原文 <span className="subtle">（可选）</span></span>
                  <textarea
                    rows={5}
                    value={practiceEditor.form.text}
                    onChange={(event) => patchPracticeForm({ text: event.target.value })}
                    placeholder="记录思路卡在哪里、尝试了哪些方向……"
                    autoFocus
                  />
                </label>

                <div className="pdt-form-grid two">
                  <label className="field">
                    <span>日期时间</span>
                    <input
                      type="datetime-local"
                      value={practiceEditor.form.occurredAt}
                      onChange={(event) => patchPracticeForm({ occurredAt: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    <span>关联具体提交</span>
                    <select
                      value={practiceEditor.form.submissionId}
                      onChange={(event) => patchPracticeForm({ submissionId: event.target.value })}
                    >
                      <option value="">不关联提交</option>
                      {submissions.map((submission: Submission) => (
                        <option value={String(submission.id)} key={submission.id}>
                          {platformLabel(submission.platform)} · {submission.externalId} · {submission.verdict} · {formatDateTime(submission.submittedAt)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="pdt-form-grid three">
                  <label className="field">
                    <span>是否独立</span>
                    <select
                      value={practiceEditor.form.assistance}
                      onChange={(event) => patchPracticeForm({ assistance: event.target.value as Assistance })}
                    >
                      {(Object.keys(assistanceText) as Assistance[]).map((value) => <option value={value} key={value}>{assistanceText[value]}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>练习结果</span>
                    <select
                      value={practiceEditor.form.outcome}
                      onChange={(event) => patchPracticeForm({ outcome: event.target.value as PracticeOutcome })}
                    >
                      {(Object.keys(outcomeText) as PracticeOutcome[]).map((value) => <option value={value} key={value}>{outcomeText[value]}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span>耗时（分钟）</span>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      inputMode="decimal"
                      value={practiceEditor.form.minutes}
                      onChange={(event) => patchPracticeForm({ minutes: event.target.value })}
                      placeholder="可选"
                    />
                  </label>
                </div>

                <label className="field">
                  <span>典型错误标签</span>
                  <input
                    value={practiceEditor.form.mistakes}
                    onChange={(event) => patchPracticeForm({ mistakes: event.target.value })}
                    placeholder="用逗号分隔，如：边界条件，复杂度，状态设计"
                  />
                </label>

                <label className="field">
                  <span>关键领悟</span>
                  <textarea
                    rows={3}
                    value={practiceEditor.form.insight}
                    onChange={(event) => patchPracticeForm({ insight: event.target.value })}
                    placeholder="下次遇到同类问题，最值得记住什么？"
                  />
                </label>
              </div>

              {practiceEditor.error && <div className="pdt-inline-error" role="alert">{practiceEditor.error}</div>}
              <div className="pdt-modal-footer">
                <button className="btn ghost" type="button" onClick={() => setPracticeEditor(null)} disabled={practiceEditor.saving}>取消</button>
                <button className="btn primary" type="submit" disabled={practiceEditor.saving}>
                  {practiceEditor.saving ? <span className="spinner" /> : <Save size={15} />}
                  {practiceEditor.saving ? '保存中…' : '保存复盘'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
