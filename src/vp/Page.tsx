// SPDX-License-Identifier: GPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, CheckCircle2, ChevronDown, ChevronUp, Clock, ExternalLink, FileJson, Pencil, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Target, Trash2, Upload, X, XCircle } from 'lucide-react';
import { api, toast, useRevision } from '../shared/ui';
import type { PageProps } from '../shared/ui';
import type { Platform } from '../shared/types';
import { platformName } from '../shared/types';
import { formatLocalDateTime, localDateTimeInput, parseLocalDateTime } from '../shared/time';
import type { VPHistory, VPImport, VPIntegrity, VPPlatform, VPRecommendInput, VPRecommendation, VPRating, VPSession, VPStatus } from './api';
import { ratingBand, ratingBands } from './rating';
import { defaultDurationMinutes, formatDurationOption, normalizeDurationMinutes, vpDurationOptions } from './duration';
import './vp.css';

const PLATFORMS = ['codeforces', 'atcoder'] as const;
const PAGE_SIZE = 60;
const LABEL: Record<VPStatus, string> = { archived:'历史记录', pending: '待确认', rated: '已计分', practice: '练习' };
const BADGE: Record<VPStatus, string> = { archived:'', pending: 'orange', rated: 'green', practice: '' };
const SOURCE: Record<VPSession['source'], string> = { standings: '原榜', submissions: '提交记录', manual: '手动登记', unknown: '未知' };
const BOARD: Record<NonNullable<VPSession['boardSource']>, string> = { online: '在线', import: '导入' };
const INTEGRITY: { value: VPIntegrity; label: string; desc: string }[] = [
  { value: 'blind', label: '原赛盲打', desc: '完整陌生题、无暂停提示，计入估算' },
  { value: 'practice', label: '练习', desc: '看过题解、暂停过或非原赛，不计分' },
  { value: 'unknown', label: '暂不确认', desc: '保留记录，稍后再确认盲打资格' },
];
interface FormState { platform: VPPlatform; contestId: string; startedAt: string; duration: string; integrity: VPIntegrity; score: string; penalty: string; boardJson: string; virtualJson: string; }
const p2 = (n: number) => String(n).padStart(2, '0');
const platformLabel = (p: VPPlatform): string => platformName[p as Platform] ?? p;
const badgeTone = (p: VPPlatform) => (p === 'codeforces' ? 'blue' : 'green');
const fmtNum = (n: number | null | undefined): string => n === null || n === undefined || !Number.isFinite(n) ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
const fmtInt = (n: number | null | undefined): string => n === null || n === undefined || !Number.isFinite(n) ? '—' : String(Math.round(n));
const fmtDelta = (n: number): string => `${n > 0 ? '+' : ''}${fmtInt(n)}`;
const deltaCls = (n: number | null | undefined) => (n === null || n === undefined || n === 0 ? 'flat' : n > 0 ? 'up' : 'down');
const formatMinutes = (sec: number): string => { const m = Math.round(sec / 60); return m % 60 === 0 ? `${m / 60} 小时` : m > 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m} 分钟`; };
const formatDuration = (sec: number): string => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return h > 0 ? `${h} 小时${m > 0 ? ` ${m} 分` : ''}` : m > 0 ? `${m} 分${s > 0 ? ` ${s} 秒` : ''}` : `${s} 秒`; };
const formatClock = (sec: number): string => { const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60; return h > 0 ? `${h}:${p2(m)}:${p2(s)}` : `${m}:${p2(s)}`; };
const errorText = (err: unknown, fallback: string): string => err instanceof Error && err.message.trim() ? err.message.trim() : typeof err === 'string' && err.trim() ? err.trim() : fallback;
const gapText = (n: number | null): string => n === null ? '—' : n === 0 ? '无缺口' : `未匹配 ${n} 场已计分记录`;

function RatingChart({ rating, platform }: { rating: VPRating; platform: VPPlatform }) {
  const pts = [...rating.points].sort((a, b) => a.at - b.at).slice(-12);
  if (!pts.length) return <div className="vpp-chart-empty">完成计分场次后生成走势</div>;
  const W = 320, H = 112, PL = 36, PR = 10, PT = 12, PB = 12;
  const vals = pts.flatMap((p) => [p.rating, p.performance]);
  const min = Math.min(...vals), max = Math.max(...vals), rawSpan = max - min;
  const pad = Math.max(20, rawSpan * 0.14);
  const yMin = rawSpan < 40 ? (min + max) / 2 - 20 : min - pad;
  const yMax = rawSpan < 40 ? (min + max) / 2 + 20 : max + pad;
  const span = Math.max(1, yMax - yMin);
  const x = (i: number) => PL + (pts.length === 1 ? (W - PL - PR) / 2 : (i * (W - PL - PR)) / (pts.length - 1));
  const y = (v: number) => PT + (1 - (v - yMin) / span) * (H - PT - PB);
  const bands = ratingBands(platform);
  const visibleBands = bands.flatMap((b) => {
    const lo = Math.max(yMin, b.min === -Infinity ? yMin : b.min);
    const hi = Math.min(yMax, b.max === Infinity ? yMax : b.max + 1);
    return hi > lo ? [{ band: b, lo, hi }] : [];
  });
  const line = (key: 'rating' | 'performance') => pts.map((p, i) => `${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  const rateLine = line('rating'), perfLine = line('performance'), area = `${x(0).toFixed(1)},${H - PB} ${rateLine} ${x(pts.length - 1).toFixed(1)},${H - PB}`;
  const last = pts[pts.length - 1];
  const lastBand = ratingBand(platform, last.rating);
  const lineColor = lastBand?.colorVar ?? 'var(--accent)';
  const ticks = [yMax, (yMin + yMax) / 2, yMin];
  return (
    <div className="vpp-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${platformLabel(platform)} 训练分走势，最新 ${fmtInt(last.rating)}${lastBand ? `（${lastBand.name}）` : ''}`}>
        <g aria-hidden="true">
          {visibleBands.map(({ band, lo, hi }) => (
            <rect key={`${band.name}-${band.min}`} className="vpp-band" x={PL} y={y(hi)} width={W - PL - PR} height={Math.max(0, y(lo) - y(hi))} fill={band.colorVar} />
          ))}
          {visibleBands.map(({ band }) => band.min > yMin && band.min < yMax ? (
            <line key={`b-${band.min}`} className="vpp-band-line" x1={PL} x2={W - PR} y1={y(band.min)} y2={y(band.min)} stroke={band.colorVar} />
          ) : null)}
          {ticks.map((t, k) => (
            <g key={k}>
              <line className="vpp-grid" x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} />
              <text className="vpp-axis-label" x={PL - 5} y={y(t) + 3.5} textAnchor="end">{fmtInt(t)}</text>
            </g>
          ))}
        </g>
        {pts.length > 1 && <polygon className="vpp-area" style={{ fill: lineColor }} points={area} />}
        {pts.length > 1 && <polyline className="vpp-perf-line" points={perfLine} />}
        {pts.length > 1 && <polyline className="vpp-rate-line" style={{ stroke: lineColor }} points={rateLine} />}
        {pts.map((p, i) => {
          const rBand = ratingBand(platform, p.rating);
          const pBand = ratingBand(platform, p.performance);
          return (
            <g key={p.id || i}>
              <circle className="vpp-dot-perf" cx={x(i)} cy={y(p.performance)} r="2.3" style={{ fill: pBand?.colorVar ?? 'var(--muted)' }} />
              <circle className="vpp-dot-rate" cx={x(i)} cy={y(p.rating)} r="3" style={{ stroke: rBand?.colorVar ?? 'var(--accent)' }} />
              <title>{`${formatLocalDateTime(p.at)} · 训练 ${fmtInt(p.rating)}${rBand ? ` (${rBand.name})` : ''} · 表现 ${fmtInt(p.performance)}${pBand ? ` (${pBand.name})` : ''}`}</title>
            </g>
          );
        })}
      </svg>
      <div className="vpp-chart-legend"><span><i className="vpp-key rate" style={{ background: lineColor }} />训练分</span><span><i className="vpp-key perf" />表现分</span><span className="vpp-chart-range">区间 {fmtInt(min)}–{fmtInt(max)}</span></div>
    </div>
  );
}

function RatingCard({ rating, platform }: { rating: VPRating; platform: VPPlatform }) {
  const insufficient = rating.ratedCount === 0 || rating.points.length === 0;
  const officialBand = ratingBand(platform, rating.official);
  const trainingBand = ratingBand(platform, rating.training);
  return (
    <article className="card vpp-rating">
      <div className="between vpp-rating-head"><div className="row vpp-rating-title"><span className={`badge ${badgeTone(platform)}`}>{platformLabel(platform)}</span><span className="vpp-account ellipsis">{rating.account || '默认账号'}</span></div><div className="row vpp-badges">{rating.provisional && <span className="badge orange">暂定</span>}{insufficient && <span className="badge">记录不足</span>}</div></div>
      <div className="vpp-scores">
        <div>
          <span className="vpp-score-label">官方分{officialBand && <span className={`badge rating-badge vpp-rank-badge ${officialBand.className}`} title={officialBand.name}>{officialBand.shortName}</span>}</span>
          <span className={`vpp-score-value${officialBand ? ` ${officialBand.className}` : ''}`}>{fmtInt(rating.official)}</span>
        </div>
        <div>
          <span className="vpp-score-label">估算训练分{trainingBand && <span className={`badge rating-badge vpp-rank-badge ${trainingBand.className}`} title={trainingBand.name}>{trainingBand.shortName}</span>}</span>
          <span className="vpp-score-value vpp-training"><span className={`vpp-score-num${trainingBand ? ` ${trainingBand.className}` : ''}`}>{fmtInt(rating.training)}</span>{rating.delta !== null && <span className={`vpp-delta ${deltaCls(rating.delta)}`}>{fmtDelta(rating.delta)}</span>}</span>
        </div>
      </div>
      <div className="vpp-rating-meta"><span>已计分 {rating.ratedCount} 场</span><span>待确认 {rating.pendingCount} 场</span>{rating.provisional && <span>训练分为暂定估算</span>}{insufficient && <span>样本不足，暂不形成稳定估算</span>}</div>
      {rating.baseline && <div className="vpp-rating-meta"><span>初始分 {rating.baseline.rating}</span><span>{formatLocalDateTime(rating.baseline.at)} 初始化</span></div>}
      <RatingChart rating={rating} platform={platform} />
    </article>
  );
}

export default function Page({ page, params, go }: PageProps) {
  const rev = useRevision('data', 'coach', 'vp', 'app');
  const [history, setHistory] = useState<VPHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [remoteFocus, setRemoteFocus] = useState<VPSession | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(params.id ? [params.id] : []));
  const [search, setSearch] = useState('');
  const [filterPlatform, setFilterPlatform] = useState<'all' | VPPlatform>('all');
  const [filterStatus, setFilterStatus] = useState<'all' | 'official' | 'virtual' | VPStatus>('all');
  const [syncNotes, setSyncNotes] = useState<string[]>([]);
  const [syncingAll, setSyncingAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [recPlatform, setRecPlatform] = useState<VPPlatform>('codeforces');
  const [recMinutes, setRecMinutes] = useState(() => defaultDurationMinutes('codeforces'));
  const durationOptions = vpDurationOptions(recPlatform);
  const [rec, setRec] = useState<VPRecommendation | null>(null);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);
  const [recTried, setRecTried] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [editing, setEditing] = useState<VPSession | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'delete' | 'integrity'; session: VPSession } | null>(null);
  const [choice, setChoice] = useState<VPIntegrity>('blind');
  const [dialogBusy, setDialogBusy] = useState(false);
  const recRef = useRef<HTMLElement | null>(null);
  const sessionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const excludeRef = useRef<string[]>([]), recSeq = useRef(0), autoRecRef = useRef(false), deepScrolled = useRef(false);

  useEffect(() => {
    let alive = true;
    setLoading(true); setLoadError(null);
    async function load() {
      const h=await api.vp.getVPHistory({limit:Math.min(limit,200)})
      while(alive && h.sessions.length<Math.min(limit,h.total)){
        const chunk=await api.vp.getVPHistory({offset:h.sessions.length,limit:Math.min(200,limit-h.sessions.length)})
        if(!chunk.sessions.length)break
        h.sessions.push(...chunk.sessions)
      }
      return h
    }
    load().then((h) => { if (alive) setHistory(h); }).catch((e) => { if (alive) setLoadError(errorText(e, '读取训练记录失败')); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [rev, reloadKey, limit]);
  useEffect(() => {
    const id = params.id;
    if (!id) return;
    let alive = true;
    api.vp.getVPHistory({ id }).then((h) => { if (!alive) return; const target = h.sessions.find((s) => s.id === id) ?? h.sessions[0]; if (target) { setRemoteFocus(target); setExpanded((prev) => new Set(prev).add(target.id)); } }).catch((e) => { if (alive) toast(`读取指定场次失败：${errorText(e, '请稍后重试')}`, 'error'); });
    return () => { alive = false; };
  }, [params.id, rev, reloadKey]);
  useEffect(() => { if (params.id) setExpanded((prev) => new Set(prev).add(params.id as string)); }, [params.id]);
  useEffect(() => { if (params.action !== 'recommend' || autoRecRef.current) return; autoRecRef.current = true; window.requestAnimationFrame(() => recRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })); void runRecommend(recPlatform, recMinutes, false); }, [params.action]);

  const formOpen = form !== null, dialogOpen = dialog !== null;
  useEffect(() => {
    if (!formOpen && !dialogOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !saving && !dialogBusy) { if (formOpen) closeForm(); else setDialog(null); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [formOpen, dialogOpen, saving, dialogBusy]);

  const sessions = history?.sessions ?? [];
  const allSessions = (remoteFocus && !sessions.some((s) => s.id === remoteFocus.id) ? [remoteFocus, ...sessions] : sessions).slice().sort((a, b) => b.startedAt - a.startedAt);
  const keyword = search.trim().toLowerCase();
  const filtered = allSessions.filter((s) => (filterPlatform === 'all' || s.platform === filterPlatform) && (filterStatus === 'all' || s.status === filterStatus || (filterStatus==='official' && !!s.official) || (filterStatus==='virtual' && !s.official)) && (!keyword || `${s.name} ${s.contestId} ${s.account} ${platformLabel(s.platform)}`.toLowerCase().includes(keyword)));
  const total = history?.total ?? allSessions.length, hasMore = history !== null && history.sessions.length < history.total, hasFilter = keyword !== '' || filterPlatform !== 'all' || filterStatus !== 'all', ratings = history?.ratings ?? [];
  const targetReady = !!params.id && allSessions.some((s) => s.id === params.id);
  useEffect(() => { const id = params.id; if (!id || !targetReady || deepScrolled.current) return; deepScrolled.current = true; const timer = window.setTimeout(() => sessionRefs.current[id]?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60); return () => window.clearTimeout(timer); }, [params.id, targetReady]);
  const roundOptions = form ? Array.from(new Map<string, string>([...allSessions.filter((s) => s.platform === form.platform).map((s) => [s.contestId, s.name] as [string, string]), ...(rec && rec.platform === form.platform ? [[rec.contestId, rec.name] as [string, string]] : [])]).entries()) : [];
  const roundName = form ? roundOptions.find(([id]) => id === form.contestId.trim())?.[1] ?? '' : '';
  const editStartSame = editing !== null && form !== null && form.startedAt === localDateTimeInput(editing.startedAt);
  const identityChanged = editing !== null && form !== null && (editing.platform !== form.platform || editing.contestId !== form.contestId.trim() || !editStartSame);

  function reloadHistory() { setReloadKey((k) => k + 1); }
  function toggleSession(id: string) { setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function clearFilters() { setSearch(''); setFilterPlatform('all'); setFilterStatus('all'); }
  function resetRec(platform: VPPlatform, minutes: number) {
    const nextMinutes = normalizeDurationMinutes(platform, minutes);
    recSeq.current += 1; excludeRef.current = []; setRecPlatform(platform); setRecMinutes(nextMinutes); setRec(null); setRecTried(false); setRecError(null); setRecLoading(false);
  }
  async function runRecommend(platform = recPlatform, minutes = recMinutes, replace = false) {
    const token = ++recSeq.current;
    setRecLoading(true); setRecError(null); setRecTried(true);
    const prev = replace && rec ? rec.contestId : null;
    if (prev && !excludeRef.current.includes(prev)) excludeRef.current = [...excludeRef.current, prev];
    const input: VPRecommendInput = { platform, minutes };
    if (excludeRef.current.length) input.exclude = excludeRef.current;
    try { const result = await api.vp.recommendVP(input); if (token === recSeq.current) setRec(result); }
    catch (e) { if (token === recSeq.current) { setRec(null); setRecError(errorText(e, '暂时无法获取推荐')); } }
    finally { if (token === recSeq.current) setRecLoading(false); }
  }
  function quickRecommend(platform: VPPlatform) {
    const nextMinutes = normalizeDurationMinutes(platform, recMinutes);
    resetRec(platform, nextMinutes);
    recRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    void runRecommend(platform, nextMinutes, false);
  }
  function afterSync(r: { added: number; updated: number; warnings: string[] }) {
    const warnings = r.warnings ?? []; setSyncNotes(warnings);
    toast(warnings.length ? `原站已刷新，有 ${warnings.length} 条提示` : `已刷新正式赛历史，新增 ${r.added} 场 VP，更新 ${r.updated} 份榜单`, warnings.length ? 'info' : 'success');
    reloadHistory();
  }
  async function syncAll() { if (syncingAll || busy) return; setSyncingAll(true); try {
    const status=await Promise.all((['atcoder','codeforces'] as const).map(async platform =>
      (await api.data.sync({platform})).find(item=>item.platform===platform)))
    const result=await api.vp.syncVP({})
    for(const item of status) if(item?.account){
      for(const message of [item.error,item.warning]) if(message)result.warnings.push(platformLabel(item.platform as VPPlatform)+' · '+message)
    }
    afterSync(result)
  } catch (e) { toast(`刷新原站失败：${errorText(e, '请稍后重试')}`, 'error'); } finally { setSyncingAll(false); } }
  async function syncSession(s: VPSession) { if (busy || syncingAll) return; setBusy(`${s.id}:sync`); try { afterSync(await api.vp.syncVP({ id: s.id, platform: s.platform })); } catch (e) { toast(`刷新原站失败：${errorText(e, '请稍后重试')}`, 'error'); } finally { setBusy(null); } }
  async function openOriginal(url: string, key: string) {
    if (!url) { toast('该场次没有可打开的原站链接', 'info'); return; }
    if (opening) return; setOpening(key);
    try { await api.app.openLink({ url }); } catch (e) { toast(`打开原站失败：${errorText(e, '请检查链接后重试')}`, 'error'); } finally { setOpening(null); }
  }
  function openCreate(from?: VPRecommendation) {
    setEditing(null); setFormError(null);
    setForm({ platform: from?.platform ?? recPlatform, contestId: from?.contestId ?? '', startedAt: localDateTimeInput(Math.floor(Date.now() / 1000)), duration: String(from ? Math.max(1, Math.round(from.durationSeconds / 60)) : recMinutes), integrity: 'practice', score: '', penalty: '', boardJson: '', virtualJson: '' });
  }
  function openEdit(s: VPSession) {
    setEditing(s); setFormError(null);
    setForm({ platform: s.platform, contestId: s.contestId, startedAt: localDateTimeInput(s.startedAt), duration: String(Math.max(1, Math.round(s.durationSeconds / 60))), integrity: s.integrity, score: s.score === null ? '' : String(s.score), penalty: s.penalty === null ? '' : String(s.penalty), boardJson: '', virtualJson: '' });
  }
  function closeForm() { if (!saving) { setForm(null); setEditing(null); setFormError(null); } }
  async function readFile(file: File, kind: 'board' | 'virtual') {
    if (file.size > 16 * 1024 * 1024) { toast('文件超过 16 MB，请确认后再导入', 'error'); return; }
    try {
      const text = await file.text();
      if (!text.trim()) { toast('所选文件内容为空', 'error'); return; }
      setForm((f) => { if (!f) return f; return kind === 'board' ? { ...f, boardJson: text } : { ...f, virtualJson: text }; });
      toast(`已读取 ${file.name}`, 'success');
    } catch (e) { toast(`读取文件失败：${errorText(e, '请重新选择文件')}`, 'error'); }
  }
  async function submitForm() {
    if (!form || saving) return;
    setFormError(null);
    const contestId = form.contestId.trim();
    if (!contestId) { setFormError('请填写轮次 / 比赛 ID。'); return; }
    if (/\s/.test(contestId)) { setFormError('轮次 / 比赛 ID 不能包含空格。'); return; }
    const minutes = Number(form.duration);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) { setFormError('时长需为 1 至 1440 分钟之间的数字。'); return; }
    const startedAt = editStartSame && editing ? editing.startedAt : parseLocalDateTime(form.startedAt);
    if (startedAt === null) { setFormError('请选择有效的开始时间（含时、分、秒）。'); return; }
    let result: VPImport['result'];
    const scoreText = form.score.trim(), penaltyText = form.penalty.trim();
    if (scoreText !== '') {
      const score = Number(scoreText), penalty = penaltyText === '' ? 0 : Number(penaltyText);
      if (!Number.isFinite(score) || score < 0) { setFormError('本人分数需为不小于 0 的数字。'); return; }
      if (!Number.isFinite(penalty) || penalty < 0) { setFormError('罚时需为不小于 0 的数字。'); return; }
      result = { score, penalty };
    } else if (penaltyText !== '') { setFormError('填写罚时前请先填写本人分数。'); return; }
    const boardJson = form.boardJson.trim(), virtualJson = form.virtualJson.trim();
    for (const [label, raw] of [['原榜单 JSON', boardJson], ['VP JSON', virtualJson]] as const) {
      if (!raw) continue;
      try { JSON.parse(raw); } catch { setFormError(`${label} 不是有效的 JSON，请检查内容是否完整。`); return; }
    }
    const payload: VPImport = { platform: form.platform, contestId, startedAt, durationSeconds: Math.round(minutes * 60), integrity: form.integrity };
    if (result) payload.result = result;
    if (boardJson) payload.boardJson = boardJson;
    if (virtualJson) payload.virtualJson = virtualJson;
    setSaving(true);
    try {
      const saved = await api.vp.saveVP(payload);
      toast(editing ? (identityChanged ? '已按修改后的信息保存' : '场次已更新') : '场次已登记', 'success');
      if (saved) { setRemoteFocus(saved); setExpanded((prev) => new Set(prev).add(saved.id)); }
      clearFilters(); setForm(null); setEditing(null); reloadHistory();
    } catch (e) { const msg = errorText(e, '保存场次失败'); setFormError(msg); toast(`保存失败：${msg}`, 'error'); } finally { setSaving(false); }
  }
  function openIntegrity(s: VPSession) { setChoice(s.integrity); setDialog({ kind: 'integrity', session: s }); }
  async function confirmIntegrity() {
    if (!dialog || dialog.kind !== 'integrity' || dialogBusy) return;
    setDialogBusy(true);
    try {
      const saved = await api.vp.setVPIntegrity({ id: dialog.session.id, integrity: choice });
      toast(saved.status === 'rated' ? '已确认盲打，计入训练分' : saved.reason, saved.status === 'rated' ? 'success' : 'info');
      setDialog(null); reloadHistory();
    }
    catch (e) { toast(`更新盲打资格失败：${errorText(e, '请稍后重试')}`, 'error'); } finally { setDialogBusy(false); }
  }
  async function confirmDelete() {
    if (!dialog || dialog.kind !== 'delete' || dialogBusy) return;
    const id = dialog.session.id; setDialogBusy(true);
    try { await api.vp.removeVP({ id }); toast('场次已删除', 'success'); setDialog(null); setRemoteFocus((prev) => (prev?.id === id ? null : prev)); setExpanded((prev) => { const next = new Set(prev); next.delete(id); return next; }); reloadHistory(); }
    catch (e) { toast(`删除场次失败：${errorText(e, '请稍后重试')}`, 'error'); } finally { setDialogBusy(false); }
  }

  return (
    <div className="vpp-page" data-page={page}>
      <header className="page-head vpp-head">
        <div><h1>比赛与 VP 训练</h1><p className="vpp-sub muted">各平台从初始化时的官方分起算。之后的正式赛自动估分，VP 需逐场确认完整盲打。</p></div>
        <div className="row vpp-head-actions">
          <button type="button" className="btn ghost" onClick={() => void syncAll()} disabled={syncingAll || busy !== null}><RefreshCw size={16} className={syncingAll ? 'vpp-spin' : ''} />{syncingAll ? '刷新中…' : '刷新原站'}</button>
          <button type="button" className="btn primary" onClick={() => openCreate()}><Plus size={16} />登记场次</button>
        </div>
      </header>
      {syncNotes.length > 0 && <div className="vpp-banner"><AlertTriangle size={16} /><div className="vpp-banner-text"><strong>原站同步提示</strong><div className="vpp-warn-list">{syncNotes.map((w, i) => <div key={i}>· {w}</div>)}</div></div><button type="button" className="icon-btn" onClick={() => setSyncNotes([])} aria-label="关闭提示"><X size={16} /></button></div>}

      <section ref={recRef} className="card vpp-rec">
        <div className="vpp-rec-top">
          <div className="vpp-rec-heading"><div className="row"><h2>智能推荐原赛</h2><span className="badge blue">平台 + 时长</span></div><p className="vpp-sub muted">只推荐所选平台上时长不超过上限的原赛。</p></div>
          <div className="vpp-rec-controls">
            <div className="segmented" role="group" aria-label="推荐平台">{PLATFORMS.map((p) => <button key={p} type="button" className={recPlatform === p ? 'active' : ''} onClick={() => resetRec(p, recMinutes)} disabled={recLoading} aria-pressed={recPlatform === p}>{platformLabel(p)}</button>)}</div>
            <label className="vpp-inline-field"><span className="muted">时长上限</span><select value={recMinutes} onChange={(e) => resetRec(recPlatform, Number(e.target.value))} disabled={recLoading} aria-label="比赛时长">{durationOptions.map((m) => <option key={m} value={m}>{formatDurationOption(m)}</option>)}</select></label>
            <button type="button" className="btn primary" onClick={() => void runRecommend(recPlatform, recMinutes, recTried)} disabled={recLoading}>{recLoading ? <span className="spinner" /> : <Sparkles size={15} />}{recLoading ? '匹配中…' : recTried ? '换一个' : '智能推荐'}</button>
          </div>
        </div>
        {recError && <div className="vpp-inline-error"><AlertTriangle size={15} /><span>推荐失败：{recError}</span><button type="button" className="btn ghost small" onClick={() => void runRecommend(recPlatform, recMinutes, false)}>重试</button></div>}
        {recLoading ? <div className="vpp-rec-result vpp-rec-skeleton"><span className="spinner" />正在筛选符合条件的原赛…</div> : rec ? (
          <div className="vpp-rec-result">
            <div className="vpp-rec-main">
              <div className="row vpp-rec-title"><span className={`badge ${badgeTone(rec.platform)}`}>{platformLabel(rec.platform)}</span><h3>{rec.name}</h3></div>
              <div className="row vpp-rec-meta muted"><span><Clock size={14} />{formatMinutes(rec.durationSeconds)}</span><span><Target size={14} />目标分 {rec.targetRating}</span><span className="mono">{rec.contestId}</span></div>
              <p className="vpp-rec-reason">{rec.reason}</p>
            </div>
            <div className="vpp-rec-actions"><button type="button" className="btn primary" onClick={() => void openOriginal(rec.url, 'rec')} disabled={opening !== null}><ExternalLink size={15} />{opening === 'rec' ? '打开中…' : '去原站比赛'}</button><button type="button" className="btn ghost" onClick={() => openCreate(rec)}><Plus size={15} />用这场登记</button></div>
          </div>
        ) : recTried && !recError ? <div className="empty-state vpp-rec-empty">没有找到符合条件的原赛，试试调整平台或时长后再推荐。</div> : !recError ? <div className="vpp-rec-idle muted"><Sparkles size={15} />选择平台与时长上限，点击“智能推荐”查找一场原赛。</div> : null}
        <div className="vpp-policy"><ShieldCheck size={15} /><span>正式赛自动估分；VP 需到原站完成整场，只有完整陌生题、无暂停提示的原赛盲打才计分。</span></div>
      </section>

      {!history ? (loading ? <div className="card vpp-state-card"><span className="spinner" /><span>正在读取比赛与 VP 记录…</span></div> : (
        <div className="card vpp-state-card"><AlertTriangle size={24} className="vpp-state-icon error" /><strong>读取比赛与 VP 记录失败</strong><span>{loadError ?? '请稍后重试'}</span><button type="button" className="btn primary" onClick={reloadHistory}><RefreshCw size={15} />重新加载</button></div>
      )) : (
        <>
          <section className="vpp-section">
            <div className="between vpp-section-head"><div className="row"><h2>双站估算与官方分</h2><span className="badge">训练分</span></div><span className="vpp-tip muted">训练分为本地估算，官方分以原站为准</span></div>
            <div className="vpp-ratings-grid">{PLATFORMS.map((p) => {
              const list = ratings.filter((r) => r.platform === p);
              if (!list.length) return <article key={p} className="card vpp-rating vpp-rating-empty"><div className="row"><span className={`badge ${badgeTone(p)}`}>{platformLabel(p)}</span><span className="badge">暂无数据</span></div><div className="vpp-mini-empty">该平台还没有训练分记录。同步初始化后的正式赛，或完成一场符合条件的 VP 盲打并同步后，这里会显示官方分与估算训练分。</div><button type="button" className="btn ghost small" onClick={() => quickRecommend(p)}><Sparkles size={14} />找一场比赛</button></article>;
              return list.map((r, i) => <RatingCard key={`${p}-${r.account ?? 'main'}-${i}`} rating={r} platform={p} />);
            })}</div>
          </section>

          <section className="vpp-section">
            <div className="between vpp-section-head"><div className="row"><h2>历史场次</h2><span className="badge">{total} 场</span>{loading && <span className="spinner" aria-label="正在刷新" />}</div>{hasFilter && <button type="button" className="btn ghost small" onClick={clearFilters}><X size={13} />清除筛选</button>}</div>
            {loadError && <div className="vpp-banner error"><AlertTriangle size={16} /><div className="vpp-banner-text">刷新记录失败：{loadError}</div><button type="button" className="btn ghost small" onClick={reloadHistory}>重试</button></div>}
            <div className="vpp-filters">
              <div className="vpp-search"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索比赛、轮次或账号" aria-label="搜索历史场次" /></div>
              <select value={filterPlatform} onChange={(e) => setFilterPlatform(e.target.value as 'all' | VPPlatform)} aria-label="按平台筛选"><option value="all">全部平台</option>{PLATFORMS.map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}</select>
              <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value as 'all' | 'official' | 'virtual' | VPStatus)} aria-label="按状态筛选"><option value="all">全部状态</option><option value="official">正式赛</option><option value="virtual">VP</option><option value="archived">历史记录</option><option value="pending">待确认或待同步</option><option value="rated">已计分</option><option value="practice">练习</option></select>
            </div>
            {!filtered.length ? (
              <div className="card vpp-history-empty">
                <div className="vpp-empty-icon"><BookOpen size={20} /></div><div className="vpp-empty-title">{hasFilter ? '没有符合筛选的场次' : '还没有场次记录'}</div>
                <div className="vpp-empty-desc">{hasFilter ? '调整搜索词或筛选条件后再试。' : '绑定账号后刷新原站，或手动登记已完成的 VP。'}</div>
                <div className="vpp-empty-actions">{hasFilter ? <button type="button" className="btn ghost" onClick={clearFilters}>清除筛选</button> : <><button type="button" className="btn primary" onClick={() => quickRecommend(recPlatform)}><Sparkles size={15} />智能推荐</button><button type="button" className="btn ghost" onClick={() => openCreate()}><Plus size={15} />手动登记</button></>}</div>
              </div>
            ) : (
              <div className="vpp-sessions">{filtered.map((s) => {
                const open = expanded.has(s.id), pending = busy === `${s.id}:sync`;
                return (
                  <div key={s.id} ref={(el) => { sessionRefs.current[s.id] = el; }} className={`card vpp-session${open ? ' vpp-session-open' : ''}`}>
                    <button type="button" className="vpp-session-head" aria-expanded={open} onClick={() => toggleSession(s.id)}>
                      <span className="vpp-session-main">
                        <span className="vpp-session-top"><span className={`badge ${badgeTone(s.platform)}`}>{platformLabel(s.platform)}</span><span className="badge">{s.official?'正式赛':'VP'}</span><strong className="ellipsis vpp-session-name">{s.name || s.contestId}</strong><span className={`badge ${BADGE[s.status]}`}>{s.official&&s.status==='pending'?'待同步':LABEL[s.status]}</span>{!s.official && s.integrity === 'blind' && <span className="badge green">盲打</span>}{s.warning && <AlertTriangle size={14} className="vpp-warn-ico" aria-label="有提示" />}</span>
                        <span className="vpp-session-meta muted"><span><Clock size={13} />{s.official&&!s.durationSeconds?'官方记录时间 ':''}{formatLocalDateTime(s.startedAt)}</span>{s.durationSeconds>0&&<span>{formatDuration(s.durationSeconds)}</span>}
                          {s.official&&<><span>官方排名 {s.official.rank===null?'—':'#'+s.official.rank}</span><span>官方分 {s.official.before} → {s.official.after}（{fmtDelta(s.official.delta)}）</span></>}
                          {s.delta!==null&&<span>训练分 {fmtDelta(s.delta)}</span>}<span className="mono">{s.contestId}</span>{s.score !== null && <span>得分 {fmtNum(s.score)}</span>}{!s.official && s.rank !== null && <span>#{s.rank}{s.participants !== null ? ` / ${s.participants}` : ''}</span>}{s.performance !== null && <span>表现 {fmtInt(s.performance)}</span>}</span>
                      </span>
                      <span className="vpp-chevron">{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</span>
                    </button>
                    {open && (
                      <div className="vpp-session-body">
                        <div className="vpp-detail-grid">{([
                          ...(s.official ? [['官方表现分',fmtInt(s.official.performance)],['参赛账号',s.account]] : []),
                          ['估算名次', s.rank !== null ? `#${s.rank}${s.participants !== null ? ` / ${s.participants}` : ''}` : '—'],
                          ['同档范围', s.peers ? `±${s.peers.width} · ${s.peers.wins}胜 ${s.peers.draws}平 ${s.peers.losses}负` : '暂无同档数据'],
                          ['用时', s.durationSeconds?formatDuration(s.durationSeconds):'—'],
                          ['成绩来源', s.official&&!s.boardSource?'官方评级历史':`${SOURCE[s.source]}${s.boardSource ? ` · ${BOARD[s.boardSource]}` : ''}`],
                          ['榜单匹配缺口', gapText(s.missedRated)],
                          ['表现分', s.performance !== null ? fmtInt(s.performance) : '—'],
                          ['估算变化', s.before !== null && s.after !== null ? `${fmtInt(s.before)} → ${fmtInt(s.after)}${s.delta !== null ? `（${fmtDelta(s.delta)}）` : ''}` : '—'],
                        ] as [string, string][]).map(([label, value]) => <div className="vpp-detail-item" key={label}><span className="vpp-detail-label">{label}</span><span className="vpp-detail-value">{value}</span></div>)}</div>
                        {s.reason && <div className="vpp-detail-notes"><p><span className="muted">判定说明：</span>{s.reason}</p></div>}
                        {s.warning && <div className="vpp-session-warning"><AlertTriangle size={15} /><span>{s.warning}</span></div>}
                        <div className="vpp-tasks">
                          <div className="between vpp-tasks-head"><h3>逐题表现</h3><span className="muted">{s.tasks.length} 题</span></div>
                          {s.tasks.length > 0 ? <table className="vpp-table"><thead><tr><th>题目</th><th>结果</th><th>错误</th><th>用时</th><th>得分</th></tr></thead><tbody>{s.tasks.map((t, i) => <tr key={`${t.canonicalId}-${t.index}-${i}`}><td><span className="vpp-task-no">{t.index || '—'}</span><span className="vpp-canonical mono muted" title={t.canonicalId}>{t.canonicalId}</span></td><td>{t.accepted ? <span className="vpp-ok"><CheckCircle2 size={14} />通过</span> : <span className="vpp-bad"><XCircle size={14} />未通过</span>}</td><td>{t.wrong}</td><td className="mono">{t.elapsedSeconds !== null ? formatClock(t.elapsedSeconds) : '—'}</td><td className="mono">{fmtNum(t.score)}</td></tr>)}</tbody></table> : <div className="vpp-inline-empty muted">暂无逐题数据，可刷新原站或导入原榜后补全。</div>}
                        </div>
                        <div className="vpp-session-actions">
                          {!s.official && s.status!=='archived' && <button type="button" className={`btn small ${s.integrity === 'unknown' ? 'primary' : 'ghost'}`} onClick={() => openIntegrity(s)} disabled={busy !== null || syncingAll}><ShieldCheck size={14} />{s.integrity === 'unknown' ? '确认盲打资格' : '调整资格'}</button>}
                          <button type="button" className="btn ghost small" onClick={() => void syncSession(s)} disabled={busy !== null || syncingAll}><RefreshCw size={14} className={pending ? 'vpp-spin' : ''} />{pending ? '刷新中…' : '刷新原站'}</button>
                          {!s.official && s.status!=='archived' && <button type="button" className="btn ghost small" onClick={() => openEdit(s)} disabled={busy !== null || syncingAll}><Pencil size={14} />更正</button>}
                          <button type="button" className="btn ghost small" onClick={() => void openOriginal(s.url, `s:${s.id}`)} disabled={opening !== null}><ExternalLink size={14} />{opening === `s:${s.id}` ? '打开中…' : '原站'}</button>
                          <button type="button" className="btn ghost small" onClick={() => go('coach', { vpId: s.id })}><BookOpen size={14} />教练复盘</button>
                          {!s.official && <button type="button" className="btn danger small" onClick={() => setDialog({ kind: 'delete', session: s })} disabled={busy !== null || syncingAll}><Trash2 size={14} />删除</button>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}</div>
            )}
            {hasMore && <div className="vpp-load-more"><button type="button" className="btn ghost" onClick={() => setLimit((n) => n + PAGE_SIZE)} disabled={loading}>{loading && <span className="spinner" />}{loading ? '加载中…' : `加载更多（已显示 ${sessions.length} / ${total}）`}</button></div>}
          </section>
        </>
      )}

      {form && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeForm(); }}>
          <div className="modal vpp-dialog" role="dialog" aria-modal="true" aria-labelledby="vpp-form-title">
            <div className="between vpp-dialog-head"><div><h2 id="vpp-form-title">{editing ? '更正场次' : '登记场次'}</h2><p className="vpp-sub muted">{editing ? '保留原始场次身份与开始时间秒值，可修正时长、成绩与资格。' : '手动登记已完成的原赛或练习记录。'}</p></div><button type="button" className="icon-btn" onClick={closeForm} disabled={saving} aria-label="关闭"><X size={18} /></button></div>
            <form className="vpp-form" onSubmit={(e) => { e.preventDefault(); void submitForm(); }} noValidate>
              {formError && <div className="vpp-inline-error"><AlertTriangle size={15} /><span>{formError}</span></div>}
              <div className="vpp-form-row">
                <div className="field"><span className="vpp-label">平台</span><div className="segmented" role="group" aria-label="比赛平台">{PLATFORMS.map((p) => <button key={p} type="button" className={form.platform === p ? 'active' : ''} onClick={() => setForm((f) => f ? { ...f, platform: p } : f)} disabled={saving} aria-pressed={form.platform === p}>{platformLabel(p)}</button>)}</div></div>
                <div className="field"><label className="vpp-label" htmlFor="vpp-f-duration">时长（分钟）</label><input id="vpp-f-duration" type="number" min={1} max={1440} step={1} value={form.duration} onChange={(e) => setForm((f) => f ? { ...f, duration: e.target.value } : f)} disabled={saving} /></div>
              </div>
              <div className="field"><label className="vpp-label" htmlFor="vpp-f-start">开始时间（本地，含秒）</label><input id="vpp-f-start" type="datetime-local" step={1} value={form.startedAt} onChange={(e) => setForm((f) => f ? { ...f, startedAt: e.target.value } : f)} disabled={saving} /><span className="vpp-hint">按本地时区记录，精确到秒。</span></div>
              <div className="field"><label className="vpp-label" htmlFor="vpp-f-contest">轮次 / 比赛 ID</label><input id="vpp-f-contest" list="vpp-rounds" value={form.contestId} onChange={(e) => setForm((f) => f ? { ...f, contestId: e.target.value } : f)} placeholder={form.platform === 'codeforces' ? '例如 1999' : '例如 abc380'} autoComplete="off" disabled={saving} /><datalist id="vpp-rounds">{roundOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</datalist>{roundName && <span className="vpp-hint">比赛：{roundName}</span>}</div>
              <div className="field"><span className="vpp-label">记录方式</span><div className="segmented vpp-int-seg" role="group" aria-label="记录方式">{INTEGRITY.map((o) => <button key={o.value} type="button" className={form.integrity === o.value ? 'active' : ''} onClick={() => setForm((f) => f ? { ...f, integrity: o.value } : f)} disabled={saving} aria-pressed={form.integrity === o.value}>{o.label}</button>)}</div><span className="vpp-hint">只有完整陌生题、无暂停提示的原赛盲打才计分；其余请选“练习”。</span></div>
              <div className="vpp-form-row">
                <div className="field"><label className="vpp-label" htmlFor="vpp-f-score">本人分数（选填）</label><input id="vpp-f-score" type="number" min={0} step="any" inputMode="decimal" value={form.score} onChange={(e) => setForm((f) => f ? { ...f, score: e.target.value } : f)} placeholder="如 4200" disabled={saving} /></div>
                <div className="field"><label className="vpp-label" htmlFor="vpp-f-penalty">罚时（选填）</label><input id="vpp-f-penalty" type="number" min={0} step="any" inputMode="decimal" value={form.penalty} onChange={(e) => setForm((f) => f ? { ...f, penalty: e.target.value } : f)} placeholder="如 120" disabled={saving} /></div>
              </div>
              {identityChanged && <div className="vpp-inline-warn"><AlertTriangle size={15} /><span>平台、轮次或开始时间已改动，将按修改后的信息保存；如需更新原场次，请恢复这些字段。</span></div>}
              <div className="vpp-import">
                <div className="row vpp-import-head"><FileJson size={15} /><strong>导入原榜 / VP JSON（选填）</strong></div>
                <div className="field">
                  <div className="between"><label className="vpp-label" htmlFor="vpp-f-board">原榜单 JSON</label><label className="btn ghost small vpp-file-btn"><Upload size={13} />选择文件<input type="file" accept=".json,application/json" className="vpp-file-input" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void readFile(file, 'board'); }} disabled={saving} /></label></div>
                  <textarea id="vpp-f-board" rows={3} value={form.boardJson} onChange={(e) => setForm((f) => f ? { ...f, boardJson: e.target.value } : f)} placeholder={form.platform === 'codeforces' ? '粘贴 {"standings": 原站响应, "ratingChanges": 原站响应}' : '粘贴 AtCoder 原站 standings/json'} spellCheck={false} disabled={saving} />
                  <span className="vpp-hint">CF 原榜 JSON 格式为 <code>{'{"standings": …, "ratingChanges": …}'}</code>；AtCoder ABC 使用原站 <code>standings/json</code>。</span>
                </div>
                <div className="field">
                  <div className="between"><label className="vpp-label" htmlFor="vpp-f-virtual">VP JSON（可选）</label><label className="btn ghost small vpp-file-btn"><Upload size={13} />选择文件<input type="file" accept=".json,application/json" className="vpp-file-input" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void readFile(file, 'virtual'); }} disabled={saving} /></label></div>
                  <textarea id="vpp-f-virtual" rows={2} value={form.virtualJson} onChange={(e) => setForm((f) => f ? { ...f, virtualJson: e.target.value } : f)} placeholder="粘贴 VP JSON，或选择 .json 文件" spellCheck={false} disabled={saving} />
                </div>
              </div>
              <div className="vpp-dialog-actions"><button type="button" className="btn ghost" onClick={closeForm} disabled={saving}>取消</button><button type="submit" className="btn primary" disabled={saving}>{saving && <span className="spinner" />}{saving ? '保存中…' : editing ? '保存更正' : '登记场次'}</button></div>
            </form>
          </div>
        </div>
      )}

      {dialog && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !dialogBusy) setDialog(null); }}>
          {dialog.kind === 'integrity' ? (
            <div className="modal vpp-dialog" role="dialog" aria-modal="true" aria-labelledby="vpp-int-title">
              <div className="between vpp-dialog-head"><div><h2 id="vpp-int-title">盲打资格确认</h2><p className="vpp-sub muted">只有完整陌生题、无暂停提示的原赛盲打才计分。</p></div><button type="button" className="icon-btn" onClick={() => setDialog(null)} disabled={dialogBusy} aria-label="关闭"><X size={18} /></button></div>
              <div className="vpp-choices">{INTEGRITY.map((o) => <button key={o.value} type="button" className={`vpp-choice${choice === o.value ? ' active' : ''}`} onClick={() => setChoice(o.value)} disabled={dialogBusy} aria-pressed={choice === o.value}><span className="vpp-choice-radio" /><span className="vpp-choice-body"><strong>{o.label}</strong><small className="muted">{o.desc}</small></span></button>)}</div>
              <div className="vpp-dialog-actions"><button type="button" className="btn ghost" onClick={() => setDialog(null)} disabled={dialogBusy}>取消</button><button type="button" className="btn primary" onClick={() => void confirmIntegrity()} disabled={dialogBusy}>{dialogBusy && <span className="spinner" />}{dialogBusy ? '保存中…' : '保存资格'}</button></div>
            </div>
          ) : (
            <div className="modal vpp-dialog" role="dialog" aria-modal="true" aria-labelledby="vpp-del-title">
              <div className="between vpp-dialog-head"><div><h2 id="vpp-del-title">删除场次</h2><p className="vpp-sub muted">该操作无法恢复。</p></div><button type="button" className="icon-btn" onClick={() => setDialog(null)} disabled={dialogBusy} aria-label="关闭"><X size={18} /></button></div>
              <p className="vpp-dialog-text">确定删除“{dialog.session.name || dialog.session.contestId}”吗？该场次的逐题记录、训练分估算影响与导入数据将被移除。</p>
              <div className="vpp-dialog-actions"><button type="button" className="btn ghost" onClick={() => setDialog(null)} disabled={dialogBusy}>取消</button><button type="button" className="btn danger" onClick={() => void confirmDelete()} disabled={dialogBusy}>{dialogBusy && <span className="spinner" />}<Trash2 size={15} />{dialogBusy ? '删除中…' : '确认删除'}</button></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
