// SPDX-License-Identifier: GPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, BookOpen, CalendarClock, Check, CheckCheck, ChevronDown, ChevronUp, Clock, Cpu, ExternalLink, Eye, EyeOff, Info, Lightbulb, ListChecks, Lock, MessageSquare, Play, Plus, RefreshCw, RotateCcw, Search, SkipForward, SlidersHorizontal, Sparkles, Target, Trash2, X } from 'lucide-react';
import type { PageProps } from '../shared/ui';
import { api, toast, useRevision } from '../shared/ui';
import type { Platform } from '../shared/types';
import { platformName } from '../shared/types';
import type { Problem } from '../data/api';
import type { RecommendInput, ReviewQueue, ScheduledReview, TrainingItem, TrainingSet } from './api';
import './train.css';

type Tab = 'select' | 'history' | 'reviews';
type BuildMode = 'recommend' | 'criteria' | 'pick';
type SessionAction = 'open' | 'reveal' | 'finish' | 'skip' | 'delete';
type Query = Record<string, string | undefined>;
type ItemHandler = (item: TrainingItem) => void;
interface Picked { id: string; title?: string; platform?: Platform; difficulty?: number | null; tags?: string[] }
interface DiffOption { key: string; label: string; min?: number; max?: number }
interface DiffSpec { unit: string; options: DiffOption[]; format: (value: number) => string }

const TABS: Array<{ id: Tab; label: string; icon: typeof ListChecks }> = [{ id: 'select', label: '选题', icon: ListChecks }, { id: 'history', label: '最近训练', icon: Clock }, { id: 'reviews', label: '复习计划', icon: CalendarClock }];
const PLATFORMS = Object.entries(platformName) as Array<[Platform, string]>;
const MINUTES = [15, 20, 30, 45, 60, 90];
const NO_LIMIT: DiffOption = { key: '', label: '不限' };
function levelSpec(labels: string[]): DiffSpec { return { unit: '难度', options: [NO_LIMIT, ...labels.map((label, index) => ({ key: `lv-${index}`, label, min: index + 1, max: index + 1 }))], format: (value) => labels[value - 1] ?? `难度 ${value}` }; }
const SPEC_LEETCODE = levelSpec(['简单', '中等', '困难']), SPEC_LUOGU = levelSpec(['入门', '普及−', '普及/提高−', '普及+/提高', '提高+/省选−', '省选/NOI−', 'NOI/NOI+']), SPEC_NOWCODER = levelSpec(['简单', '中等', '较难', '困难']), SPEC_GENERIC = levelSpec(['入门', '简单', '中等', '较难', '困难']);
const SPEC_CODEFORCES: DiffSpec = { unit: '评分', format: (value) => `${value} 分`, options: [NO_LIMIT, { key: 'cf-1', label: '≤ 1200', min: 800, max: 1200 }, { key: 'cf-2', label: '1300–1600', min: 1300, max: 1600 }, { key: 'cf-3', label: '1700–2000', min: 1700, max: 2000 }, { key: 'cf-4', label: '2100–2400', min: 2100, max: 2400 }, { key: 'cf-5', label: '≥ 2500', min: 2500 }] };
function diffSpec(platform?: Platform | ''): DiffSpec {
  const key = String(platform ?? '').toLowerCase();
  return key.includes('leetcode') || key === 'lc' ? SPEC_LEETCODE : key.includes('codeforces') || key === 'cf' ? SPEC_CODEFORCES : key.includes('luogu') || key === 'lg' ? SPEC_LUOGU : key.includes('nowcoder') || key === 'nc' ? SPEC_NOWCODER : SPEC_GENERIC;
}
function difficultyText(platform: Platform | undefined, value: number | null | undefined): string | null { return value == null ? null : diffSpec(platform).format(value); }
function platformLabel(platform?: Platform | '' | null): string { return platform ? platformName[platform] ?? String(platform) : '不限平台'; }
function modeText(mode: TrainingSet['mode']): string { return mode === 'model' ? '模型推荐' : mode === 'manual' ? '自选组卷' : '本地规则'; }
function statusInfo(status: TrainingSet['status']): { text: string; tone: string } { return status === 'finished' ? { text: '已完成', tone: 'green' } : status === 'skipped' ? { text: '已跳过', tone: 'orange' } : { text: '进行中', tone: 'blue' }; }
function feedbackText(feedback: 'hard' | 'ok' | 'easy'): string { return feedback === 'hard' ? '困难' : feedback === 'easy' ? '简单' : '一般'; }
const TIME_FMT = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function formatTime(value: number): string { return Number.isFinite(value) ? TIME_FMT.format(new Date(value)) : '—'; }
function splitIds(raw: string | undefined): string[] { return Array.from(new Set((raw ?? '').split(',').map((item) => item.trim()).filter(Boolean))).slice(0, 10); }
function initialTab(params: Query): Tab { return params.tab === 'reviews' ? 'reviews' : params.id ? 'history' : 'select'; }
function errorText(error: unknown, fallback: string): string { return error instanceof Error && error.message ? error.message : typeof error === 'string' && error ? error : fallback; }
function readModelConfigured(raw: unknown): boolean { const model = typeof raw === 'object' && raw !== null ? (raw as { model?: unknown }).model : null; return typeof model === 'object' && model !== null && (model as { configured?: unknown }).configured === true; }

function ProblemMeta({ problem }: { problem: Problem }) {
  const difficulty = difficultyText(problem.platform, problem.difficulty);
  return <div className="row trn-result-meta"><span className="badge blue">{platformLabel(problem.platform)}</span>{difficulty && <span className="badge">{difficulty}</span>}{(problem.tags ?? []).slice(0, 3).map((tag) => <span className="trn-tag" key={tag}>{tag}</span>)}</div>;
}

function ItemCard({ item, index, hidden, opening, reviewBusy, onOpen, onReview, onCoach }: { item: TrainingItem; index: number; hidden: boolean; opening: boolean; reviewBusy: boolean; onOpen: ItemHandler; onReview: ItemHandler; onCoach: ItemHandler }) {
  if (hidden) return <article className="trn-item trn-item-blind">
    <div className="between"><span className="trn-index">第 {index + 1} 题</span><span className="badge orange trn-badge"><Lock size={12} />待揭晓</span></div>
    <div className="trn-blind-body">{item.openedAt ? <span className="badge blue">已打开题面</span> : <span className="muted">题名与标签将在揭晓后显示</span>}<span className="subtle">建议 {item.minutes} 分钟</span></div>
    <div className="trn-item-actions">
      <button className="btn primary small" type="button" onClick={() => onOpen(item)} disabled={opening}>{opening ? <><span className="spinner" />打开中…</> : <><ExternalLink size={13} />打开题面</>}</button>
      <button className="btn small" type="button" onClick={() => onReview(item)} disabled={reviewBusy}><Plus size={13} />加入复习</button>
      <button className="btn ghost small" type="button" onClick={() => onCoach(item)}><MessageSquare size={13} />问教练</button>
    </div>
  </article>;
  const difficulty = difficultyText(item.platform, item.difficulty);
  return <article className="trn-item">
    <button type="button" className="trn-item-title" onClick={() => onOpen(item)} disabled={opening} title={item.title}><span className="trn-index">第 {index + 1} 题</span><span className="ellipsis">{item.title || `题号 ${item.id}`}</span><ExternalLink size={13} /></button>
    <div className="trn-item-meta">
      <span className="badge blue">{platformLabel(item.platform)}</span>{difficulty && <span className="badge">{difficulty}</span>}
      {item.solved ? <span className="badge green">已通过</span> : item.submitted ? <span className="badge green">已提交</span> : item.openedAt ? <span className="badge blue">已打开</span> : null}
      {item.verified && <span className="badge green">已核验</span>}{(item.tags ?? []).slice(0, 4).map((tag) => <span className="trn-tag" key={tag}>{tag}</span>)}
    </div>
    {item.reason && <p className="trn-reason"><Lightbulb size={14} /><span>{item.reason}</span></p>}
    {item.focus && <p className="trn-focus"><Target size={14} /><span>聚焦：{item.focus}</span></p>}
    <div className="trn-item-actions">
      <button className="btn small" type="button" onClick={() => onReview(item)} disabled={reviewBusy}><Plus size={13} />加入复习</button>
      <button className="btn ghost small" type="button" onClick={() => onCoach(item)}><MessageSquare size={13} />问教练</button>
    </div>
  </article>;
}

function Board(props: { set: TrainingSet; embedded?: boolean; busy?: boolean; swapLabel?: string; openingId?: string | null; reviewBusyId?: string | null; onSwap?: () => void; onReveal?: () => void; onFinish?: () => void; onSkip?: () => void; onOpen: (set: TrainingSet, item: TrainingItem) => void; onReview: ItemHandler; onCoach: ItemHandler }) {
  const { set, embedded = false, busy = false, openingId = null, reviewBusyId = null } = props;
  const hidden = set.blind && set.status === 'active' && !set.revealedAt;
  const status = hidden ? { text: '盲练中', tone: 'orange' } : statusInfo(set.status);
  return <section className={embedded ? 'trn-board trn-embedded' : 'card trn-panel trn-board'}>
    <header className="between trn-board-head">
      <div className="row trn-board-title"><h2>训练单 #{set.id}</h2><span className={`badge ${status.tone}`}>{status.text}</span>{set.blind && !hidden && <span className="badge orange">已揭晓</span>}<span className="badge">{modeText(set.mode)}</span></div>
      {props.onSwap && <button className="btn ghost small" type="button" onClick={props.onSwap} disabled={busy}><RefreshCw size={14} className={busy ? 'trn-spin' : ''} />{props.swapLabel ?? '换一组'}</button>}
    </header>
    <div className="trn-board-meta muted"><span><Clock size={13} />{set.minutes} 分钟</span><span>{set.items.length} 题</span><span>{formatTime(set.createdAt)}</span></div>
    {hidden && <div className="trn-blind-note"><Lock size={14} /><span>盲练进行中，揭晓前不显示题名、标签和推荐理由。</span></div>}
    {!hidden && set.notice && <p className="trn-notice"><Info size={14} /><span>{set.notice}</span></p>}
    {set.items.length === 0 ? <div className="empty-state trn-empty"><p>没有找到符合条件的题目，请调整条件后再试。</p></div> : <div className="trn-items">{set.items.map((item, index) => <ItemCard key={item.id} item={item} index={index} hidden={hidden} opening={openingId === item.id} reviewBusy={reviewBusyId !== null} onOpen={(target) => props.onOpen(set, target)} onReview={props.onReview} onCoach={props.onCoach} />)}</div>}
    {!embedded && set.status === 'active' && <footer className="between trn-board-foot">
      <button className="btn ghost small" type="button" onClick={props.onSkip} disabled={busy}><SkipForward size={14} />跳过训练</button>
      <div className="row">{hidden && <button className="btn" type="button" onClick={props.onReveal} disabled={busy}><Eye size={15} />揭晓题目</button>}<button className="btn primary" type="button" onClick={props.onFinish} disabled={busy}><CheckCheck size={15} />结束训练</button></div>
    </footer>}
  </section>;
}

function ReviewCard({ item, busy, disabled, onFeedback, onRemove, onOpen, onSimilar }: { item: ScheduledReview; busy: boolean; disabled: boolean; onFeedback: (id: string, action: 'hard' | 'ok' | 'easy') => void; onRemove: (id: string) => void; onOpen: (problem: Problem) => void; onSimilar: (problem: Problem) => void }) {
  const problem = item.problem, tag = problem.tags[0], difficulty = difficultyText(problem.platform, problem.difficulty);
  return <article className={`trn-review-item${item.due ? ' due' : ''}`}>
    <div className="between trn-review-item-head"><button type="button" className="trn-title" onClick={() => onOpen(problem)} title={problem.title}><span className="ellipsis">{problem.title || `题号 ${problem.id}`}</span><ExternalLink size={13} /></button><span className={`badge ${item.due ? 'orange' : ''}`}>{item.due ? '今日到期' : `下次 ${item.nextDueOn}`}</span></div>
    <div className="trn-item-meta"><span className="badge blue">{platformLabel(problem.platform)}</span>{difficulty && <span className="badge">{difficulty}</span>}<span className="badge">阶段 {item.stage}</span>{item.feedback && <span className="badge">上次：{feedbackText(item.feedback)}</span>}{(problem.tags ?? []).slice(0, 3).map((value) => <span className="trn-tag" key={value}>{value}</span>)}</div>
    {item.reason && <p className="trn-reason"><Lightbulb size={14} /><span>{item.reason}</span></p>}
    <div className="trn-item-actions">
      <span className="subtle trn-feedback-label">反馈：</span>
      <button className="btn small" type="button" disabled={disabled} onClick={() => onFeedback(problem.id, 'hard')} title="回看后仍不熟练">困难</button>
      <button className="btn small" type="button" disabled={disabled} onClick={() => onFeedback(problem.id, 'ok')} title="基本掌握">一般</button>
      <button className="btn small" type="button" disabled={disabled} onClick={() => onFeedback(problem.id, 'easy')} title="非常熟练">简单</button>
      <span className="trn-spacer" />
      <button className="btn ghost small" type="button" onClick={() => onOpen(problem)}><RotateCcw size={13} />重做</button>
      <button className="btn ghost small" type="button" disabled={!tag} title={tag ? `练习「${tag}」同类题` : '该题暂无标签'} onClick={() => onSimilar(problem)}><ArrowRight size={13} />练同类</button>
      <button className="btn ghost small" type="button" disabled={disabled} onClick={() => onRemove(problem.id)}><X size={13} />移除</button>
    </div>
    {busy && <span className="trn-busy-line"><span className="spinner" />更新中…</span>}
  </article>;
}

export default function Page({ params, go }: PageProps) {
  const rev = useRevision('data', 'coach', 'vp', 'app');
  const initialIds = useMemo(() => splitIds(params.ids), [params.ids]);
  const parsedId = Number(params.id), initialTrainingId = Number.isInteger(parsedId) && parsedId > 0 ? parsedId : null;
  const [tab, setTab] = useState<Tab>(() => initialTab(params));
  const [modelOk, setModelOk] = useState<boolean | null>(null), [forceLocal, setForceLocal] = useState(false), localTouched = useRef(false);
  const [buildMode, setBuildMode] = useState<BuildMode>(() => (initialIds.length ? 'pick' : 'recommend')), [blind, setBlind] = useState(() => params.mode !== 'guided');
  const [minutes, setMinutes] = useState(30), [count, setCount] = useState(3), [platform, setPlatform] = useState<Platform | ''>('');
  const [algorithm, setAlgorithm] = useState(params.tag ?? ''), [diffKey, setDiffKey] = useState(''), [preference, setPreference] = useState('');
  const [picked, setPicked] = useState<Picked[]>(() => initialIds.map((id) => ({ id })));
  const [query, setQuery] = useState(''), [searchResults, setSearchResults] = useState<Problem[]>([]), [searchTotal, setSearchTotal] = useState(0);
  const [searching, setSearching] = useState(false), [searchError, setSearchError] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]), [tagsLoading, setTagsLoading] = useState(false), [tagsError, setTagsError] = useState<string | null>(null);
  const [result, setResult] = useState<TrainingSet | null>(null), [lastInput, setLastInput] = useState<RecommendInput | null>(null), [swapExcludes, setSwapExcludes] = useState<string[]>([]);
  const [running, setRunning] = useState(false), [formError, setFormError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<SessionAction | null>(null), [openingId, setOpeningId] = useState<string | null>(null), [reviewBusy, setReviewBusy] = useState<string | null>(null);
  const [sessions, setSessions] = useState<TrainingSet[]>([]), [sessionsLoading, setSessionsLoading] = useState(false), [sessionsError, setSessionsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(initialTrainingId), [detail, setDetail] = useState<TrainingSet | null>(null), [detailLoading, setDetailLoading] = useState(initialTrainingId !== null), [detailError, setDetailError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null), [queue, setQueue] = useState<ReviewQueue | null>(null), [queueLoading, setQueueLoading] = useState(false), [queueError, setQueueError] = useState<string | null>(null);
  const [tick, setTick] = useState(0), resultRef = useRef<HTMLDivElement | null>(null), retry = () => setTick((value) => value + 1);
  const effectiveLocal = !modelOk || forceLocal, spec = diffSpec(platform), diff = spec.options.find((option) => option.key === diffKey) ?? spec.options[0], pickedIds = new Set(picked.map((item) => item.id));

  useEffect(() => {
    let alive = true;
    api.app.settings().then((raw) => { if (!alive) return; const ok = readModelConfigured(raw); setModelOk(ok); if (!ok && !localTouched.current) setForceLocal(true); }).catch((error: unknown) => { if (!alive) return; setModelOk(false); if (!localTouched.current) setForceLocal(true); toast(`读取模型配置失败，已改用本地规则：${errorText(error, '请稍后重试')}`, 'error'); });
    return () => { alive = false; };
  }, [rev]);
  useEffect(() => {
    let alive = true; setTagsLoading(true); setTagsError(null);
    api.data.tags(platform ? { platform } : {}).then((list) => { if (!alive) return; setTags(list); setTagsLoading(false); }).catch((error: unknown) => { if (!alive) return; setTags([]); setTagsError(errorText(error, '加载失败')); setTagsLoading(false); });
    return () => { alive = false; };
  }, [platform, rev, tick]);
  useEffect(() => {
    if (buildMode !== 'pick') return;
    const keyword = query.trim();
    if (!keyword) { setSearchResults([]); setSearchTotal(0); setSearchError(null); setSearching(false); return; }
    let alive = true; setSearching(true); setSearchError(null);
    const timer = window.setTimeout(() => { api.data.search({ q: keyword, limit: 20 }).then((response) => { if (!alive) return; setSearchResults(response.problems); setSearchTotal(response.total); }).catch((error: unknown) => { if (!alive) return; setSearchResults([]); setSearchTotal(0); setSearchError(errorText(error, '搜索失败，请稍后重试')); }).finally(() => { if (alive) setSearching(false); }); }, 320);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [query, buildMode, rev, tick]);
  useEffect(() => {
    if (selectedId === null) { setDetail(null); setDetailError(null); setDetailLoading(false); return; }
    let alive = true; setDetailLoading(true); setDetailError(null);
    api.coach.sessions({ id: selectedId }).then((rows) => { if (!alive) return; const next = rows[0] ?? null; setDetail(next); setDetailLoading(false); if (next) setSessions((prev) => prev.some((item) => item.id === next.id) ? prev.map((item) => item.id === next.id ? next : item) : [next, ...prev]); }).catch((error: unknown) => { if (!alive) return; setDetailError(errorText(error, '读取训练详情失败')); setDetailLoading(false); });
    return () => { alive = false; };
  }, [selectedId, rev, tick]);
  useEffect(() => {
    if (tab !== 'history') return;
    let alive = true; setSessionsLoading(true); setSessionsError(null);
    api.coach.sessions({ limit: 50 }).then((list) => { if (!alive) return; setSessions((prev) => { const keep = prev.filter((item) => item.id === selectedId && !list.some((row) => row.id === item.id)); return [...keep, ...list]; }); setSessionsLoading(false); }).catch((error: unknown) => { if (!alive) return; setSessionsError(errorText(error, '加载训练记录失败')); setSessionsLoading(false); });
    return () => { alive = false; };
  }, [tab, rev, tick]);
  useEffect(() => {
    if (tab !== 'reviews') return;
    let alive = true; setQueueLoading(true); setQueueError(null);
    api.coach.reviewQueue().then((next) => { if (!alive) return; setQueue(next); setQueueLoading(false); }).catch((error: unknown) => { if (!alive) return; setQueueError(errorText(error, '加载复习计划失败')); setQueueLoading(false); });
    return () => { alive = false; };
  }, [tab, rev, tick]);
  useEffect(() => { setDiffKey(''); }, [platform]);
  useEffect(() => { if (result) resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [result?.id]);

  function patchSessions(next: TrainingSet | null, removedId?: number) {
    setSessions((prev) => removedId !== undefined ? prev.filter((item) => item.id !== removedId) : !next ? prev : prev.some((item) => item.id === next.id) ? prev.map((item) => item.id === next.id ? next : item) : [next, ...prev]);
    setResult((prev) => removedId !== undefined ? (prev && prev.id === removedId ? null : prev) : next && prev && prev.id === next.id ? next : prev);
    setDetail((prev) => removedId !== undefined ? (prev && prev.id === removedId ? null : prev) : next && prev && prev.id === next.id ? next : prev);
  }
  async function openExternal(url: string) { try { await api.app.openLink({ url }); } catch (error) { toast(`打开题目失败：${errorText(error, '请检查链接或稍后重试')}`, 'error'); } }
  async function handleOpen(set: TrainingSet, item: TrainingItem) {
    if (openingId) return;
    setOpeningId(item.id);
    try { const next = await api.coach.updateSession({ id: set.id, action: 'open', problemId: item.id }); if (next) patchSessions(next); } catch (error) { toast(`未能记录打开状态：${errorText(error, '已继续打开题目')}`, 'info'); }
    try { await api.app.openLink({ url: item.url }); } catch (error) { toast(`打开题目失败：${errorText(error, '请检查链接或稍后重试')}`, 'error'); } finally { setOpeningId(null); }
  }
  async function sessionAction(action: 'reveal' | 'finish' | 'skip', setId: number, success: string) {
    setActionBusy(action);
    try {
      const raw = await api.coach.updateSession({ id: setId, action });
      if (!raw) { toast('训练记录不存在或已被删除', 'error'); retry(); return; }
      const next = action === 'reveal' && raw.status === 'active' && !raw.revealedAt ? { ...raw, revealedAt: Date.now() } : raw;
      patchSessions(next); toast(success, action === 'skip' ? 'info' : 'success');
    } catch (error) { toast(`操作失败：${errorText(error, '请稍后重试')}`, 'error'); } finally { setActionBusy(null); }
  }
  async function deleteSession(id: number) {
    setActionBusy('delete');
    try { await api.coach.updateSession({ id, action: 'delete' }); patchSessions(null, id); setSelectedId((prev) => prev === id ? null : prev); setConfirmDeleteId(null); toast('已删除训练记录', 'success'); } catch (error) { toast(`删除失败：${errorText(error, '请稍后重试')}`, 'error'); } finally { setActionBusy(null); }
  }
  async function runRecommend() {
    if (running) return;
    if (buildMode === 'pick' && picked.length === 0) { toast('请先选择至少一道题目', 'info'); return; }
    setFormError(null); setRunning(true);
    try {
      let input: RecommendInput;
      if (buildMode === 'pick') input = { blind, minutes, count: picked.length, problemIds: picked.map((item) => item.id), forceLocal: true };
      else {
        input = { blind, minutes, count, forceLocal: effectiveLocal };
        if (platform) input.platform = platform; if (algorithm) input.tag = algorithm;
        if (diff.min !== undefined) input.min = diff.min; if (diff.max !== undefined) input.max = diff.max;
        const pref = preference.trim(); if (pref) input.preference = pref;
      }
      const next = await api.coach.recommend(input);
      setResult(next); setLastInput(input); setSwapExcludes([]); patchSessions(next);
      toast(next.items.length ? `已生成 ${next.items.length} 道题的训练` : '未找到符合条件的题目，请调整条件', next.items.length ? 'success' : 'info');
    } catch (error) { const message = errorText(error, '生成训练失败，请稍后重试'); setFormError(message); toast(message, 'error'); } finally { setRunning(false); }
  }
  async function swapSet() {
    if (!result || result.mode === 'manual' || running) return;
    const excludeIds = Array.from(new Set([...swapExcludes, ...result.items.map((item) => item.id)])); setRunning(true);
    try {
      const next = await api.coach.recommend({ ...(lastInput ?? {}), excludeIds });
      setResult(next); patchSessions(next); setSwapExcludes(excludeIds);
      toast(next.items.length ? (next.items.length === 1 ? '已换一道题' : `已换一组题（${next.items.length} 道）`) : '已没有更多符合条件的新题', next.items.length ? 'success' : 'info');
    } catch (error) { toast(`更换题目失败：${errorText(error, '请稍后重试')}`, 'error'); } finally { setRunning(false); }
  }
  async function updateSchedule(id: string, action: 'add' | 'remove' | 'hard' | 'ok' | 'easy', success: string) {
    if (reviewBusy) return; setReviewBusy(id);
    try { const next = await api.coach.schedule({ id, action }); setQueue(next); toast(success, action === 'remove' ? 'info' : 'success'); } catch (error) { toast(`更新复习计划失败：${errorText(error, '请稍后重试')}`, 'error'); } finally { setReviewBusy(null); }
  }
  function addPick(problem: Problem) {
    const existing = picked.find((item) => item.id === problem.id), data: Picked = { id: problem.id, title: problem.title, platform: problem.platform, difficulty: problem.difficulty, tags: problem.tags };
    if (existing) { if (!existing.title) setPicked((prev) => prev.map((item) => item.id === problem.id ? data : item)); return; }
    if (picked.length >= 10) { toast('最多选择 10 道题', 'info'); return; }
    setPicked((prev) => [...prev, data]);
  }

  const runLabel = buildMode === 'recommend' ? '生成个性训练' : buildMode === 'criteria' ? '按条件组题' : '生成自选训练';
  const feedback = (id: string, action: 'hard' | 'ok' | 'easy') => { void updateSchedule(id, action, `已记录反馈：${feedbackText(action)}`); };
  const openProblem = (problem: Problem) => { void openExternal(problem.url); }, practiceSimilar = (problem: Problem) => { const tag = problem.tags[0]; if (tag) go('train', { tag }); };
  const addReview = (item: TrainingItem) => { void updateSchedule(item.id, 'add', '已加入复习计划'); }, openCoach = (item: TrainingItem) => go('coach', { id: item.id }), openSetItem = (set: TrainingSet, item: TrainingItem) => { void handleOpen(set, item); };
  const minutesField = <label className="field"><span>时长</span><select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>{MINUTES.map((value) => <option key={value} value={value}>{value} 分钟</option>)}</select></label>;
  const runBar = (note: string) => <div className="trn-run-row"><span className="muted trn-run-note">{note}</span><button className="btn primary trn-run" type="button" onClick={() => { void runRecommend(); }} disabled={running}>{running ? <><span className="spinner" />组题中…</> : <><Play size={15} />{runLabel}</>}</button></div>;

  return (
    <div className="trn-page">
      <div className="page-head">
        <div><h1>智能训练</h1><p className="muted trn-sub">按目标组题，专注完成，再按节奏复习。</p></div>
        <span className={`badge trn-badge ${modelOk ? 'green' : modelOk === false ? 'orange' : ''}`}>{modelOk ? <Sparkles size={13} /> : <Cpu size={13} />}{modelOk ? '模型已配置' : modelOk === false ? '本地规则' : '检查模型配置'}</span>
      </div>
      <div className="segmented trn-tabs" role="tablist" aria-label="训练视图">{TABS.map(({ id, label, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><Icon size={15} />{label}</button>)}</div>

      {tab === 'select' && (
        <div className="trn-stack">
          <section className="card trn-panel">
            <div className="trn-mode-row">
              <div className="trn-choice"><span className="trn-choice-label">训练方式</span><div className="segmented trn-seg">
                <button type="button" className={blind ? 'active' : ''} onClick={() => setBlind(true)} title="揭晓前隐藏题名、标签与理由"><EyeOff size={14} />盲练</button>
                <button type="button" className={!blind ? 'active' : ''} onClick={() => setBlind(false)} title="直接显示题目与推荐理由"><Eye size={14} />明示目标</button>
              </div></div>
              <div className="trn-choice"><span className="trn-choice-label">组题方式</span><div className="segmented trn-seg">
                <button type="button" className={buildMode === 'recommend' ? 'active' : ''} onClick={() => setBuildMode('recommend')}><Sparkles size={14} />个性推荐</button>
                <button type="button" className={buildMode === 'criteria' ? 'active' : ''} onClick={() => setBuildMode('criteria')}><SlidersHorizontal size={14} />指定条件</button>
                <button type="button" className={buildMode === 'pick' ? 'active' : ''} onClick={() => setBuildMode('pick')}><ListChecks size={14} />自选组卷</button>
              </div></div>
            </div>
            {buildMode === 'pick' ? (
              <div className="trn-pick">
                <div className="trn-grid trn-grid-pick">
                  {minutesField}
                  <div className="field"><span>题数</span><div className="trn-readonly">{picked.length} / 10 题</div></div>
                  <div className="field trn-span-2"><span>搜索题目</span><div className="trn-search"><Search size={16} className="trn-search-icon" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="输入题名、题号或关键词" aria-label="搜索题目" />{query && <button type="button" className="trn-search-clear" onClick={() => setQuery('')} aria-label="清空搜索"><X size={14} /></button>}</div></div>
                </div>
                {picked.length > 0 && <div className="trn-picked">{picked.map((item) => <span className="trn-chip" key={item.id} title={item.title ?? `题号 ${item.id}`}><span>{item.title ?? `题号 ${item.id}`}</span><button type="button" onClick={() => setPicked((prev) => prev.filter((entry) => entry.id !== item.id))} aria-label={`移除 ${item.title ?? item.id}`}><X size={13} /></button></span>)}</div>}
                {!query.trim() ? <p className="trn-hint muted">输入关键词搜索题库，点击“加入”即可组卷。</p> : searching ? <div className="trn-search-state"><span className="spinner" />正在搜索…</div> : searchError ? <div className="trn-search-state trn-error-text"><AlertCircle size={15} /><span>{searchError}</span><button type="button" className="trn-link" onClick={retry}>重试</button></div> : searchResults.length === 0 ? <div className="trn-search-state"><span className="muted">未找到相关题目，试试更短的关键词。</span></div> : <div className="trn-results">
                  <div className="between trn-results-head"><span className="subtle">共 {searchTotal} 道，显示前 {searchResults.length} 道</span></div>
                  <div className="trn-result-list">{searchResults.map((problem) => { const chosen = pickedIds.has(problem.id); return <div className="trn-result" key={problem.id}><div className="trn-result-main"><button type="button" className="trn-title" onClick={() => openProblem(problem)} title={problem.title}><span className="ellipsis">{problem.title || `题号 ${problem.id}`}</span></button><ProblemMeta problem={problem} /></div><button type="button" className={`btn small${chosen ? '' : ' primary'}`} disabled={chosen} onClick={() => addPick(problem)}>{chosen ? <><Check size={13} />已选</> : <><Plus size={13} />加入</>}</button></div>; })}</div>
                </div>}
                {runBar(picked.length ? `已选 ${picked.length} 题 · 最多 10 题` : '搜索并选择 1–10 道题')}
              </div>
            ) : (
              <>
                <div className="trn-grid">
                  {minutesField}
                  <label className="field"><span>题数</span><select value={count} onChange={(event) => setCount(Number(event.target.value))}>{Array.from({ length: 10 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} 题</option>)}</select></label>
                  <label className="field"><span>平台</span><select value={platform} onChange={(event) => setPlatform(event.target.value as Platform | '')}><option value="">不限平台</option>{PLATFORMS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                  <label className="field"><span className="between"><span>算法</span>{tagsError && <button type="button" className="trn-link" onClick={retry}>重试</button>}</span>
                    <select value={algorithm} onChange={(event) => setAlgorithm(event.target.value)} disabled={tagsLoading}><option value="">{tagsLoading ? '加载中…' : tagsError ? '加载失败，重试后选择' : '不限算法'}</option>{!tagsLoading && !tagsError && tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}{algorithm && !tags.includes(algorithm) && <option value={algorithm}>{algorithm}</option>}</select>
                  </label>
                  <label className="field"><span>难度 <span className="subtle">· {platform ? platformLabel(platform) : '通用'}</span></span><select value={diffKey} onChange={(event) => setDiffKey(event.target.value)}>{spec.options.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}</select></label>
                  <label className="field"><span>偏好 <span className="subtle">可选</span></span><input value={preference} maxLength={80} onChange={(event) => setPreference(event.target.value)} placeholder="例如：想多练图论，少做模拟" /></label>
                  <label className="trn-check"><input type="checkbox" checked={effectiveLocal} disabled={!modelOk} onChange={(event) => { localTouched.current = true; setForceLocal(event.target.checked); }} /><span className="trn-check-text"><strong>仅本地规则</strong><span className="subtle">{modelOk === null ? '正在检查模型配置，暂用本地规则' : modelOk ? '不调用模型，按条件与规则组题' : '未配置模型，将使用本地规则组题'}</span></span></label>
                </div>
                {runBar(blind ? '盲练：揭晓前隐藏题名、标签与理由' : '明示目标：直接显示题目与推荐理由')}
              </>
            )}
          </section>
          {formError && <div className="trn-inline-error"><AlertCircle size={16} /><span>{formError}</span><button type="button" className="trn-link" onClick={() => { void runRecommend(); }}>重试</button></div>}
          <div ref={resultRef}>{result ? <Board set={result} busy={running || actionBusy !== null} swapLabel={result.items.length === 1 ? '换一道' : '换一组'} openingId={openingId} reviewBusyId={reviewBusy} onSwap={result.mode === 'manual' || !lastInput ? undefined : () => { void swapSet(); }} onReveal={() => { void sessionAction('reveal', result.id, '已揭晓题目'); }} onFinish={() => { void sessionAction('finish', result.id, '训练已结束'); }} onSkip={() => { void sessionAction('skip', result.id, '已跳过本次训练'); }} onOpen={openSetItem} onReview={addReview} onCoach={openCoach} /> : !running && <div className="empty-state card trn-empty"><BookOpen size={26} /><p>还没有训练单，调整条件后开始组题。</p><button className="btn small" type="button" onClick={() => go('library')}>浏览题库</button></div>}</div>
        </div>
      )}

      {tab === 'history' && (
        <div className="trn-stack">
          <div className="between trn-section-head"><div><h2>最近训练</h2><p className="muted trn-sub">继续未完成的训练，或回看历史记录。</p></div><button className="btn ghost small" type="button" disabled={sessionsLoading} onClick={retry}><RefreshCw size={14} className={sessionsLoading ? 'trn-spin' : ''} />刷新</button></div>
          {sessionsError && <div className="trn-inline-error"><AlertCircle size={16} /><span>{sessionsError}</span><button type="button" className="trn-link" onClick={retry}>重试</button></div>}
          {sessionsLoading && sessions.length === 0 ? <div className="trn-loading"><span className="spinner" />正在加载训练记录…</div> : sessions.length === 0 && !sessionsError ? <div className="empty-state card trn-empty"><BookOpen size={26} /><p>还没有训练记录，先完成一套训练吧。</p><button className="btn primary small" type="button" onClick={() => setTab('select')}><Play size={14} />去选题训练</button></div> : <div className="trn-session-list">{sessions.map((session) => {
            const open = selectedId === session.id, status = statusInfo(session.status);
            return <section className={`trn-session${open ? ' open' : ''}`} key={session.id}>
              <div className="trn-session-head">
                <button type="button" className="trn-session-toggle" aria-expanded={open} onClick={() => { if (open) setSelectedId(null); else { setDetail(session); setSelectedId(session.id); } }}>
                  <span className="trn-session-main"><span className="trn-session-title">训练单 #{session.id}</span><span className="trn-session-meta"><span className="badge">{session.blind ? '盲练' : '明示目标'}</span><span className="badge">{modeText(session.mode)}</span><span className={`badge ${status.tone}`}>{status.text}</span><span className="subtle">{session.items.length} 题 · {session.minutes} 分钟 · {formatTime(session.createdAt)}</span></span></span>{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>
                <div className="trn-session-actions">
                  {session.status === 'active' && <button className="btn small" type="button" disabled={actionBusy !== null} onClick={() => { setResult(session); setLastInput(null); setSwapExcludes([]); setTab('select'); }}><Play size={13} />继续训练</button>}
                  {session.status === 'active' && <button className="btn ghost small" type="button" disabled={actionBusy !== null} onClick={() => { void sessionAction('skip', session.id, '已跳过本次训练'); }}><SkipForward size={13} />跳过</button>}
                  {confirmDeleteId === session.id ? <><button className="btn danger small" type="button" disabled={actionBusy !== null} onClick={() => { void deleteSession(session.id); }}><Trash2 size={13} />确认删除</button><button className="btn ghost small" type="button" onClick={() => setConfirmDeleteId(null)}>取消</button></> : <button className="btn ghost small" type="button" disabled={actionBusy !== null} onClick={() => setConfirmDeleteId(session.id)}><Trash2 size={13} />删除</button>}
                </div>
              </div>
              {open && (detailLoading && !detail ? <div className="trn-loading"><span className="spinner" />加载训练详情…</div> : detailError ? <div className="trn-inline-error"><AlertCircle size={16} /><span>{detailError}</span><button type="button" className="trn-link" onClick={retry}>重试</button></div> : detail && detail.id === session.id ? <Board set={detail} embedded openingId={openingId} reviewBusyId={reviewBusy} onOpen={openSetItem} onReview={addReview} onCoach={openCoach} /> : <div className="trn-loading"><span className="muted">暂无训练详情</span></div>)}
            </section>;
          })}</div>}
        </div>
      )}

      {tab === 'reviews' && (
        <div className="trn-stack">
          <div className="between trn-section-head"><div><h2>复习计划</h2><p className="muted trn-sub">按间隔复习巩固题目，完成后及时反馈掌握程度。</p></div><button className="btn ghost small" type="button" disabled={queueLoading} onClick={retry}><RefreshCw size={14} className={queueLoading ? 'trn-spin' : ''} />刷新</button></div>
          {queueError && <div className="trn-inline-error"><AlertCircle size={16} /><span>{queueError}</span><button type="button" className="trn-link" onClick={retry}>重试</button></div>}
          {queueLoading && !queue ? <div className="trn-loading"><span className="spinner" />正在加载复习计划…</div> : queue ? (
            <>
              <div className="trn-review-summary"><div className="trn-stat"><span className="trn-stat-num">{queue.due}</span><span className="muted">今日待复习</span></div><div className="trn-stat"><span className="trn-stat-num">{queue.items.length}</span><span className="muted">队列中的题目</span></div><div className="trn-stat"><span className="trn-stat-num">{queue.backlog.length}</span><span className="muted">待补题目</span></div></div>
              {queue.items.length === 0 && queue.backlog.length === 0 ? <div className="empty-state card trn-empty"><CalendarClock size={26} /><p>暂无复习安排，做题后可在训练结果中加入复习。</p><button className="btn primary small" type="button" onClick={() => setTab('select')}><Play size={14} />去选题训练</button></div> : <div className="trn-review-layout">
                <section className="trn-review-section">
                  <div className="between trn-review-head"><h3>复习队列</h3><span className="badge blue">{queue.due} 题到期</span></div>
                  {queue.items.length === 0 ? <p className="trn-hint muted">队列为空，可从下方待补题目添加。</p> : <div className="trn-review-list">{[...queue.items].sort((left, right) => Number(right.due) - Number(left.due) || left.nextDueOn.localeCompare(right.nextDueOn)).map((item) => <ReviewCard key={item.problem.id} item={item} busy={reviewBusy === item.problem.id} disabled={reviewBusy !== null} onFeedback={feedback} onRemove={(id) => { void updateSchedule(id, 'remove', '已从复习队列移除'); }} onOpen={openProblem} onSimilar={practiceSimilar} />)}</div>}
                </section>
                <section className="trn-review-section">
                  <div className="between trn-review-head"><h3>待补题目</h3><span className="badge">{queue.backlog.length} 道</span></div>
                  {queue.backlog.length === 0 ? <p className="trn-hint muted">暂无待补题目。</p> : <div className="trn-backlog-list">{queue.backlog.map((problem) => <div className="trn-backlog-row" key={problem.id}><div className="trn-result-main"><button type="button" className="trn-title" onClick={() => openProblem(problem)} title={problem.title}><span className="ellipsis">{problem.title || `题号 ${problem.id}`}</span><ExternalLink size={13} /></button><ProblemMeta problem={problem} /></div><button className="btn small" type="button" disabled={reviewBusy !== null} onClick={() => { void updateSchedule(problem.id, 'add', '已加入复习计划'); }}><Plus size={13} />加入复习</button></div>)}</div>}
                </section>
              </div>}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
