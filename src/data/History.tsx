/**
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  BrainCircuit,
  ChevronLeft,
  ChevronRight,
  Database,
  ExternalLink,
  PencilLine,
  Plus,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import type { PageProps } from '../shared/ui';
import { api, toast, useRevision } from '../shared/ui';
import type { Platform } from '../shared/types';
import { platformName } from '../shared/types';
import './history.css';

type Go = NonNullable<PageProps['go']>;
type SearchResult = Awaited<ReturnType<typeof api.data.search>>;
type Problem = SearchResult['problems'][number];
type Snapshot = Awaited<ReturnType<typeof api.data.snapshot>>;
type SyncStatus = Awaited<ReturnType<typeof api.data.status>>[number];

type HistoryFilter = 'seen' | 'solved' | 'tried' | 'noted';
type LibraryStatus = 'all' | 'seen' | 'solved' | 'tried' | 'unseen' | 'noted';
type SortBy = 'recent' | 'easy' | 'hard' | 'number';
type BadgeTone = '' | 'green' | 'blue' | 'orange' | 'red';

const PLATFORMS = Object.keys(platformName) as Platform[];
const PAGE_SIZE = 20;
const TIMELINE_LIMIT = 80;
const SEARCH_DELAY = 220;
const POLL_INTERVAL = 1500;

const HISTORY_FILTERS: { value: HistoryFilter; label: string }[] = [
  { value: 'seen', label: '做过' },
  { value: 'solved', label: '已 AC' },
  { value: 'tried', label: '尝试' },
  { value: 'noted', label: '已记笔记' },
];

function platformLabel(platform: Platform): string {
  return platformName[platform] ?? platform;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return '未知错误，请稍后重试';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatShort(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatFull(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatNumber(value: number): string {
  return value.toLocaleString('zh-CN');
}

function parseDifficulty(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function verdictLabel(verdict: string): string {
  const value = verdict.trim().toUpperCase();
  if (value === 'OK' || value === 'AC' || value === 'ACCEPTED') return 'AC';
  if (value === 'WRONG_ANSWER' || value === 'WRONG ANSWER' || value === 'WA') return 'WA';
  if (value === 'TIME_LIMIT_EXCEEDED' || value === 'TIME LIMIT EXCEEDED' || value === 'TLE') return 'TLE';
  if (value === 'MEMORY_LIMIT_EXCEEDED' || value === 'MEMORY LIMIT EXCEEDED' || value === 'MLE') return 'MLE';
  if (value === 'RUNTIME_ERROR' || value === 'RUNTIME ERROR' || value === 'RE') return 'RE';
  if (value === 'COMPILATION_ERROR' || value === 'COMPILATION ERROR' || value === 'CE') return 'CE';
  if (value === 'PRESENTATION_ERROR' || value === 'PRESENTATION ERROR' || value === 'PE') return 'PE';
  return value.length > 7 ? `${value.slice(0, 7)}…` : value || '—';
}

function verdictTone(verdict: string): BadgeTone {
  const value = verdict.trim().toUpperCase();
  if (value === 'OK' || value === 'AC' || value === 'ACCEPTED') return 'green';
  if (value.includes('WRONG') || value === 'WA' || value.includes('RUNTIME') || value === 'RE') return 'red';
  if (value.includes('LIMIT') || value === 'TLE' || value === 'MLE' || value === 'PE' || value.includes('PRESENTATION')) return 'orange';
  if (value.includes('COMPIL') || value === 'CE') return 'red';
  return 'blue';
}

async function openExternal(url: string): Promise<void> {
  if (!url) {
    toast('该题暂无原站链接', 'error');
    return;
  }
  try {
    await api.app.openLink({ url });
  } catch (error) {
    toast(`无法打开原站：${errorMessage(error)}`, 'error');
  }
}

function aggregateStatus(statuses: SyncStatus[], platform: Platform): SyncStatus | null {
  const list = statuses.filter(status => status.platform === platform);
  if (list.length === 0) return null;
  const base = list.find(status => Boolean(status.account)) ?? list[0];
  if (!base) return null;
  const lastSuccess = list.reduce<number | null>((best, status) => {
    if (status.lastSuccess == null) return best;
    return best == null || status.lastSuccess > best ? status.lastSuccess : best;
  }, null);
  const catalogAt = list.reduce<number | null>((best, status) => {
    if (status.catalogAt == null) return best;
    return best == null || status.catalogAt > best ? status.catalogAt : best;
  }, null);
  return {
    ...base,
    running: list.some(status => status.running),
    lastSuccess,
    error: list.find(status => status.error)?.error ?? null,
    warning: list.find(status => status.warning)?.warning ?? null,
    hasMore: list.some(status => status.hasMore),
    submissions: list.reduce((sum, status) => sum + status.submissions, 0),
    catalogSize: Math.max(...list.map(status => status.catalogSize)),
    catalogAt,
    catalogRunning: list.some(status => status.catalogRunning),
    catalogError: list.find(status => status.catalogError)?.catalogError ?? null,
  };
}

function mergeStatuses(current: SyncStatus[], incoming: SyncStatus | SyncStatus[]): SyncStatus[] {
  const list = Array.isArray(incoming) ? incoming : [incoming];
  if (list.length === 0) return current;
  const next = [...current];
  for (const status of list) {
    let index = next.findIndex(item => item.platform === status.platform && item.account === status.account);
    if (index < 0 && (!status.account || next.filter(item => item.platform === status.platform).length === 1)) {
      index = next.findIndex(item => item.platform === status.platform);
    }
    const existing = index >= 0 ? next[index] : undefined;
    if (existing) {
      const merged: SyncStatus = { ...existing, ...status };
      if (!status.account) merged.account = existing.account;
      next[index] = merged;
    } else {
      next.push(status);
    }
  }
  return next;
}

function useSyncData(rev: number) {
  const [statuses, setStatuses] = useState<SyncStatus[]>([]);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const reload = useCallback(() => setReloadKey(value => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setStatusError(null);
    api.data.status()
      .then(list => {
        if (cancelled) return;
        setStatuses(list);
        setStatusLoaded(true);
        setStatusError(null);
      })
      .catch(error => {
        if (cancelled) return;
        setStatusLoaded(true);
        setStatusError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [rev, reloadKey]);

  const active = statuses.some(status => status.running || status.catalogRunning);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      api.data.status()
        .then(list => {
          if (cancelled) return;
          setStatuses(list);
          setStatusLoaded(true);
          setStatusError(null);
          if (!list.some(status => status.running || status.catalogRunning)) reload();
        })
        .catch(() => undefined);
    }, POLL_INTERVAL);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, rev, reload]);

  async function syncAll(): Promise<void> {
    if (syncing) return;
    setSyncing(true);
    try {
      const list = await api.data.sync({});
      const hasBoundAccount = statuses.some(status => Boolean(status.account));
      if (list.length > 0) setStatuses(list);
      const failed = list.filter(status => Boolean(status.error));
      const running = list.some(status => status.running);
      if (list.length === 0) {
        toast(hasBoundAccount ? '未获取到同步状态，请稍后重试' : '尚未绑定账号，请先到设置中绑定', 'error');
      } else if (failed.length > 0) {
        toast(`同步完成，${failed.length} 个账号存在异常`, 'error');
      } else if (running) {
        toast('已开始同步，完成后会自动更新', 'info');
      } else if (list.some(status => status.warning)) {
        toast('同步完成，部分账号有提醒，请查看同步状态', 'info');
      } else {
        toast('提交状态已同步', 'success');
      }
      reload();
    } catch (error) {
      toast(`同步失败：${errorMessage(error)}`, 'error');
    } finally {
      setSyncing(false);
    }
  }

  return {
    statuses,
    setStatuses,
    statusLoaded,
    statusError,
    reloadKey,
    reload,
    syncing: syncing || statuses.some(status => status.running),
    syncAll,
  };
}

function PageHeader({
  title,
  syncing,
  onSync,
  onQuickNote,
}: {
  title: string;
  syncing: boolean;
  onSync: () => void;
  onQuickNote: () => void;
}) {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      <div className="row hj-head-actions">
        <button type="button" className="btn" onClick={onSync} disabled={syncing}>
          {syncing
            ? <span className="spinner hj-spinner" aria-hidden="true" />
            : <RefreshCw size={16} aria-hidden="true" />}
          {syncing ? '同步中…' : '一键同步提交'}
        </button>
        <button type="button" className="btn primary" onClick={onQuickNote}>
          <PencilLine size={16} aria-hidden="true" />
          按题号补记
        </button>
      </div>
    </div>
  );
}

function QuickNoteModal({ go, onClose }: { go: Go; onClose: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const input = value.trim();
    if (!input) {
      setError('请输入题号或题目链接');
      return;
    }
    onClose();
    go('problem', { id: input, note: '1' });
  }

  return (
    <div
      className="overlay"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="modal hj-quick"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hj-quick-title"
        onSubmit={handleSubmit}
      >
        <div className="between">
          <h2 id="hj-quick-title">按题号补记</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="field">
          <label htmlFor="hj-quick-input" className="muted">题号或题目链接</label>
          <input
            id="hj-quick-input"
            value={value}
            autoFocus
            maxLength={500}
            placeholder="如 CF 1234A、ABC300 A 或题目链接"
            aria-invalid={error ? true : undefined}
            onChange={event => {
              setValue(event.target.value);
              if (error) setError(null);
            }}
          />
          {error && <small className="hj-field-error" role="alert">{error}</small>}
        </div>
        <div className="row hj-quick-actions">
          <button type="button" className="btn ghost" onClick={onClose}>取消</button>
          <button type="submit" className="btn primary">打开补记</button>
        </div>
      </form>
    </div>
  );
}

function ProblemList({
  mode,
  problems,
  notedIds,
  selected,
  onToggle,
  go,
}: {
  mode: 'history' | 'library';
  problems: Problem[];
  notedIds?: ReadonlySet<string>;
  selected?: ReadonlySet<string>;
  onToggle?: (id: string) => void;
  go: Go;
}) {
  return (
    <div className="card hj-list">
      <ul className="hj-rows">
        {problems.map(problem => {
          const noted = Boolean(notedIds && (notedIds.has(problem.id) || notedIds.has(problem.canonicalId)));
          const isSelected = Boolean(selected?.has(problem.id));
          return (
            <li key={problem.id} className={`hj-item${isSelected ? ' selected' : ''}`}>
              {mode === 'library' && (
                <label className="hj-check" title="加入自选训练">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => onToggle?.(problem.id)}
                    aria-label={`选择 ${problem.title || problem.id}`}
                  />
                </label>
              )}
              <button
                type="button"
                className="hj-open"
                onClick={() => go('problem', { id: problem.id })}
                title={problem.title || problem.id}
              >
                <span className="hj-title ellipsis">{problem.title || problem.id}</span>
                <span className="hj-meta">
                  <span className="badge blue">{platformLabel(problem.platform)}</span>
                  {problem.difficulty != null && (
                    <span className="hj-meta-item mono">难度 {problem.difficulty}</span>
                  )}
                  {mode === 'history' && problem.attempts > 0 && (
                    <span className="hj-meta-item">{problem.attempts} 次提交</span>
                  )}
                  {mode === 'history' && problem.lastAt != null && (
                    <span className="hj-meta-item" title={formatFull(problem.lastAt)}>
                      {formatShort(problem.lastAt)}
                    </span>
                  )}
                  {mode === 'library' && !problem.seen && (
                    <span className="hj-meta-item">未见</span>
                  )}
                </span>
              </button>
              <div className="hj-actions">
                {mode === 'history' && (
                  <>
                    {problem.solved
                      ? <span className="badge green">已 AC</span>
                      : problem.attempts > 0
                        ? <span className="badge orange">尝试</span>
                        : <span className="badge">看过</span>}
                    {noted && <span className="badge blue">笔记</span>}
                  </>
                )}
                {mode === 'library' && problem.solved && <span className="badge green">已 AC</span>}
                {mode === 'library' && !problem.solved && problem.seen && (
                  <span className="badge orange">尝试</span>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  title="打开原站"
                  aria-label={`打开 ${problem.title || problem.id} 原站`}
                  onClick={() => openExternal(problem.url)}
                >
                  <ExternalLink size={15} aria-hidden="true" />
                </button>
                {mode === 'history' && (
                  <button
                    type="button"
                    className="icon-btn"
                    title="找教练复盘"
                    aria-label={`让教练复盘 ${problem.title || problem.id}`}
                    onClick={() => go('coach', { id: problem.id })}
                  >
                    <BrainCircuit size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Pager({
  total,
  offset,
  limit,
  onChange,
}: {
  total: number;
  offset: number;
  limit: number;
  onChange: (offset: number) => void;
}) {
  if (total <= 0) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="hj-pager">
      <span>
        共 {formatNumber(total)} 题
        {pages > 1 ? ` · 第 ${page} / ${pages} 页` : ''}
      </span>
      {pages > 1 && (
        <div className="row">
          <button
            type="button"
            className="btn small ghost"
            disabled={page <= 1}
            onClick={() => onChange(Math.max(0, offset - limit))}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            上一页
          </button>
          <button
            type="button"
            className="btn small ghost"
            disabled={page >= pages}
            onClick={() => onChange(offset + limit)}
          >
            下一页
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function SubmissionTimeline({
  snapshot,
  loading,
  error,
  onRetry,
  onSync,
  syncing,
  go,
}: {
  snapshot: Snapshot | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSync: () => void;
  syncing: boolean;
  go: Go;
}) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    snapshot?.problems.forEach(problem => {
      const title = problem.title || problem.id;
      map.set(problem.id, title);
      map.set(problem.canonicalId, title);
    });
    return map;
  }, [snapshot]);

  const sorted = useMemo(() => {
    if (!snapshot) return [];
    return [...snapshot.submissions].sort((left, right) => (
      left.submittedAt - right.submittedAt || left.id - right.id
    ));
  }, [snapshot]);

  const visible = sorted.length > TIMELINE_LIMIT ? sorted.slice(-TIMELINE_LIMIT) : sorted;

  useEffect(() => {
    const element = scrollerRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [visible.length, snapshot]);

  return (
    <aside className="card hj-timeline" aria-label="提交时间线" title="按提交时间从早到晚排列">
      <div className="between hj-timeline-head">
        <h3>提交时间线</h3>
        {snapshot && !error && (
          <span className="subtle mono hj-timeline-count">{formatNumber(sorted.length)} 条</span>
        )}
      </div>
      {loading ? (
        <div className="empty-state hj-timeline-state">
          <span className="spinner" aria-hidden="true" />
          <span className="muted">正在加载提交…</span>
        </div>
      ) : error ? (
        <div className="empty-state hj-timeline-state">
          <span className="muted">提交时间线加载失败</span>
          <button type="button" className="btn small" onClick={onRetry}>重试</button>
        </div>
      ) : sorted.length === 0 ? (
        <div className="empty-state hj-timeline-state">
          <span className="muted">暂无提交记录</span>
          <button type="button" className="btn small" onClick={onSync} disabled={syncing}>
            {syncing
              ? <span className="spinner hj-spinner" aria-hidden="true" />
              : <RefreshCw size={14} aria-hidden="true" />}
            同步提交
          </button>
        </div>
      ) : (
        <>
          {sorted.length > visible.length && (
            <p className="hj-timeline-foot subtle">
              仅显示最近 {TIMELINE_LIMIT} 条，共 {formatNumber(sorted.length)} 条
            </p>
          )}
          <div className="hj-timeline-list" ref={scrollerRef}>
            <ol className="hj-sub-list">
              {visible.map(submission => {
                const title = titleById.get(submission.problemId)
                  ?? titleById.get(submission.canonicalId)
                  ?? submission.problemId;
                return (
                  <li key={submission.id} className="hj-sub">
                    <span className="hj-sub-time" title={formatFull(submission.submittedAt)}>
                      {formatShort(submission.submittedAt)}
                    </span>
                    <span className={`badge ${verdictTone(submission.verdict)}`}>
                      {verdictLabel(submission.verdict)}
                    </span>
                    <button
                      type="button"
                      className="hj-sub-title ellipsis"
                      title={title}
                      onClick={() => go('problem', { id: submission.problemId })}
                    >
                      {title}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        </>
      )}
    </aside>
  );
}

function HistoryPage({ go }: { go: Go }) {
  const rev = useRevision('data', 'coach', 'vp', 'app');
  const syncState = useSyncData(rev);
  const [quickOpen, setQuickOpen] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>('seen');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(true);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      api.data.search({
        q: q.trim() || undefined,
        status: filter,
        offset,
        limit: PAGE_SIZE,
        sort: 'recent',
      })
        .then(result => {
          if (cancelled) return;
          setProblems(result.problems);
          setTotal(result.total);
          if (result.problems.length === 0 && result.total > 0 && offset > 0) {
            setOffset(Math.max(0, Math.floor((result.total - 1) / PAGE_SIZE) * PAGE_SIZE));
          }
        })
        .catch(searchError => {
          if (cancelled) return;
          setProblems([]);
          setTotal(0);
          setError(errorMessage(searchError));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, SEARCH_DELAY);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [filter, q, offset, rev, syncState.reloadKey]);

  useEffect(() => {
    let cancelled = false;
    setSnapshotLoading(true);
    setSnapshotError(null);
    api.data.snapshot()
      .then(data => {
        if (cancelled) return;
        setSnapshot(data);
      })
      .catch(snapshotLoadError => {
        if (cancelled) return;
        setSnapshotError(errorMessage(snapshotLoadError));
      })
      .finally(() => {
        if (!cancelled) setSnapshotLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [rev, syncState.reloadKey]);

  const notedIds = useMemo(() => {
    const ids = new Set<string>();
    snapshot?.practices.forEach(practice => {
      ids.add(practice.problemId);
      ids.add(practice.canonicalId);
    });
    return ids;
  }, [snapshot]);

  const hasFilter = filter !== 'seen' || q.trim() !== '';
  const unbound = syncState.statusLoaded
    && !syncState.statusError
    && !syncState.statuses.some(status => Boolean(status.account));

  function resetFilter(): void {
    setFilter('seen');
    setQ('');
    setOffset(0);
  }

  return (
    <div className="hj-page">
      <PageHeader
        title="刷题记录"
        syncing={syncState.syncing}
        onSync={() => { void syncState.syncAll(); }}
        onQuickNote={() => setQuickOpen(true)}
      />

      {syncState.statusError && (
        <div className="card hj-banner hj-banner-error">
          <div className="row">
            <AlertTriangle size={16} className="hj-banner-icon" aria-hidden="true" />
            <span>同步状态读取失败：{syncState.statusError}</span>
          </div>
          <button type="button" className="btn small ghost" onClick={syncState.reload}>重试</button>
        </div>
      )}

      {unbound && (
        <div className="card hj-banner">
          <div className="row">
            <AlertTriangle size={16} className="hj-banner-icon" aria-hidden="true" />
            <span>尚未绑定账号，无法同步提交记录。</span>
          </div>
          <button
            type="button"
            className="btn small"
            onClick={() => go('settings', { section: 'accounts' })}
          >
            <Settings size={14} aria-hidden="true" />
            去绑定
          </button>
        </div>
      )}

      <div className="card hj-toolbar">
        <div className="segmented hj-seg" role="group" aria-label="刷题记录筛选">
          {HISTORY_FILTERS.map(item => (
            <button
              key={item.value}
              type="button"
              className={filter === item.value ? 'active' : ''}
              aria-pressed={filter === item.value}
              onClick={() => {
                setFilter(item.value);
                setOffset(0);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="hj-search-wrap">
          <Search size={15} aria-hidden="true" />
          <input
            className="hj-search"
            value={q}
            onChange={event => {
              setQ(event.target.value);
              setOffset(0);
            }}
            placeholder="搜索题名或题号"
            aria-label="搜索题名或题号"
          />
        </label>
        {loading && <span className="spinner hj-spinner" role="status" aria-label="正在加载" />}
      </div>

      <div className="hj-grid">
        <section className="hj-main" aria-label="刷题记录列表">
          {error ? (
            <div className="card hj-state empty-state">
              <h3>加载失败</h3>
              <p className="muted">{error}</p>
              <div className="row hj-state-actions">
                <button type="button" className="btn primary" onClick={syncState.reload}>重试</button>
              </div>
            </div>
          ) : loading && problems.length === 0 ? (
            <div className="card hj-state empty-state">
              <span className="spinner" aria-hidden="true" />
              <p className="muted">正在加载刷题记录…</p>
            </div>
          ) : problems.length === 0 ? (
            <div className="card hj-state empty-state">
              <h3>{hasFilter ? '没有符合条件的记录' : '还没有刷题记录'}</h3>
              <p className="muted">
                {hasFilter
                  ? '可以换个筛选条件或关键词再试试。'
                  : '绑定账号并同步提交后，做过的题会出现在这里。'}
              </p>
              <div className="row hj-state-actions">
                {hasFilter ? (
                  <button type="button" className="btn primary" onClick={resetFilter}>查看全部做过</button>
                ) : (
                  <>
                    <button type="button" className="btn primary" onClick={() => go('library')}>
                      <BookOpen size={15} aria-hidden="true" />
                      去题库看看
                    </button>
                    {unbound && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => go('settings', { section: 'accounts' })}
                      >
                        <Settings size={15} aria-hidden="true" />
                        去绑定账号
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              <ProblemList mode="history" problems={problems} notedIds={notedIds} go={go} />
              <Pager total={total} offset={offset} limit={PAGE_SIZE} onChange={setOffset} />
            </>
          )}
        </section>

        <SubmissionTimeline
          snapshot={snapshot}
          loading={snapshotLoading}
          error={snapshotError}
          onRetry={syncState.reload}
          onSync={() => { void syncState.syncAll(); }}
          syncing={syncState.syncing}
          go={go}
        />
      </div>

      {quickOpen && <QuickNoteModal go={go} onClose={() => setQuickOpen(false)} />}
    </div>
  );
}

function sourceBadge(status: SyncStatus | null, ready: boolean, unknown: boolean): {
  label: string;
  tone: BadgeTone;
} {
  if (unknown) return { label: '状态未知', tone: '' };
  if (!ready) return { label: '读取中', tone: '' };
  if (!status) return { label: '未绑定', tone: '' };
  if (status.error || status.catalogError) return { label: '异常', tone: 'red' };
  if (status.running || status.catalogRunning) return { label: '同步中', tone: 'blue' };
  if (status.warning) return { label: '提醒', tone: 'orange' };
  if (!status.account) return { label: '未绑定', tone: '' };
  if (status.lastSuccess || status.catalogAt) return { label: '正常', tone: 'green' };
  return { label: '未同步', tone: '' };
}

function SourceCard({
  platform,
  statuses,
  statusLoaded,
  statusError,
  busy,
  onCatalog,
  onMore,
  go,
}: {
  platform: Platform;
  statuses: SyncStatus[];
  statusLoaded: boolean;
  statusError: string | null;
  busy: Record<string, 'catalog' | 'more'>;
  onCatalog: (platform: Platform) => void;
  onMore: (platform: Platform) => void;
  go: Go;
}) {
  const status = aggregateStatus(statuses, platform);
  const label = platformLabel(platform);
  const ready = statusLoaded || Boolean(status);
  const unknown = Boolean(statusError) && !status;
  const bound = Boolean(status?.account);
  const showUnbound = ready && !unknown && !bound;
  const statsReady = Boolean(status) || (statusLoaded && !statusError);
  const catalogBusy = busy[platform] === 'catalog';
  const moreBusy = busy[platform] === 'more';
  const catalogRunning = Boolean(status?.catalogRunning);
  const syncRunning = Boolean(status?.running);
  const lastSuccessAt = status?.lastSuccess ?? null;
  const catalogAt = status?.catalogAt ?? null;
  const errorText = status?.error ?? null;
  const catalogErrorText = status?.catalogError ?? null;
  const warningText = status?.warning ?? null;
  const hasCatalog = catalogAt != null;
  const badge = sourceBadge(status, ready, unknown);
  const badgeClass = badge.tone ? `badge ${badge.tone}` : 'badge';
  const actionsReady = ready || unknown;
  const catalogDisabled = !actionsReady || catalogBusy || moreBusy || catalogRunning;
  const moreDisabled = !actionsReady || catalogBusy || moreBusy || catalogRunning || syncRunning;
  const catalogText = hasCatalog ? '刷新题库' : '补充题库';
  const lastSuccessText = lastSuccessAt != null
    ? formatShort(lastSuccessAt)
    : (statsReady ? '尚未同步' : '—');
  const catalogStats = catalogAt != null
    ? `${formatNumber(status?.catalogSize ?? 0)} 题`
    : (statsReady ? '未补齐' : '—');

  return (
    <div className="hj-source">
      <div className="hj-source-head">
        <span className="hj-source-name" title={label}>{label}</span>
        <span className={badgeClass}>{badge.label}</span>
      </div>
      <div className="hj-source-stats">
        <span>题库 {catalogStats}</span>
        <span>提交 {statsReady ? formatNumber(status?.submissions ?? 0) : '—'}</span>
      </div>
      <div className="hj-source-time">
        <span title={lastSuccessAt != null ? formatFull(lastSuccessAt) : undefined}>
          上次成功 {lastSuccessText}
        </span>
        {catalogAt != null && (
          <>
            <span className="hj-source-sep" aria-hidden="true">·</span>
            <span title={formatFull(catalogAt)}>题库更新 {formatShort(catalogAt)}</span>
          </>
        )}
      </div>

      {showUnbound && (
        <div className="hj-source-msg warn">
          <AlertTriangle size={12} aria-hidden="true" />
          <span>未绑定账号，无法同步提交</span>
        </div>
      )}
      {errorText && (
        <div className="hj-source-msg err" title={errorText}>
          <AlertTriangle size={12} aria-hidden="true" />
          <span className="hj-clamp">{errorText}</span>
        </div>
      )}
      {catalogErrorText && (
        <div className="hj-source-msg err" title={catalogErrorText}>
          <AlertTriangle size={12} aria-hidden="true" />
          <span className="hj-clamp">题库：{catalogErrorText}</span>
        </div>
      )}
      {warningText && (
        <div className="hj-source-msg warn" title={warningText}>
          <AlertTriangle size={12} aria-hidden="true" />
          <span className="hj-clamp">{warningText}</span>
        </div>
      )}

      <div className="hj-source-actions">
        {bound ? (
          <>
            <button
              type="button"
              className="btn small"
              disabled={catalogDisabled}
              title={hasCatalog ? `完整刷新 ${label} 题库` : `补充 ${label} 题库`}
              onClick={() => onCatalog(platform)}
            >
              {catalogBusy || catalogRunning
                ? <span className="spinner hj-spinner" aria-hidden="true" />
                : <Database size={14} aria-hidden="true" />}
              {catalogText}
            </button>
            {status?.hasMore && (
              <button
                type="button"
                className="btn small ghost"
                disabled={moreDisabled}
                title={`继续补齐 ${label} 的提交记录`}
                onClick={() => onMore(platform)}
              >
                {moreBusy || syncRunning
                  ? <span className="spinner hj-spinner" aria-hidden="true" />
                  : <Plus size={14} aria-hidden="true" />}
                继续补齐
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => go('settings', { section: 'accounts' })}
            >
              <Settings size={14} aria-hidden="true" />
              去绑定
            </button>
            <button
              type="button"
              className="btn small"
              disabled={catalogDisabled}
              title={hasCatalog ? `完整刷新 ${label} 题库` : `补充 ${label} 题库`}
              onClick={() => onCatalog(platform)}
            >
              {catalogBusy || catalogRunning
                ? <span className="spinner hj-spinner" aria-hidden="true" />
                : <Database size={14} aria-hidden="true" />}
              {catalogText}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function SourcePanel({
  platforms,
  statuses,
  statusLoaded,
  statusError,
  busy,
  onCatalog,
  onMore,
  onRetry,
  go,
}: {
  platforms: Platform[];
  statuses: SyncStatus[];
  statusLoaded: boolean;
  statusError: string | null;
  busy: Record<string, 'catalog' | 'more'>;
  onCatalog: (platform: Platform) => void;
  onMore: (platform: Platform) => void;
  onRetry: () => void;
  go: Go;
}) {
  return (
    <section className="card hj-sources" aria-label="题库状态">
      {statusError && (
        <div className="hj-inline-error">
          <span className="row">
            <AlertTriangle size={14} aria-hidden="true" />
            同步状态读取失败：{statusError}
          </span>
          <button type="button" className="btn small ghost" onClick={onRetry}>重试</button>
        </div>
      )}
      <div className="hj-source-grid">
        {platforms.map(platform => (
          <SourceCard
            key={platform}
            platform={platform}
            statuses={statuses}
            statusLoaded={statusLoaded}
            statusError={statusError}
            busy={busy}
            onCatalog={onCatalog}
            onMore={onMore}
            go={go}
          />
        ))}
      </div>
    </section>
  );
}

function LibraryPage({ go }: { go: Go }) {
  const rev = useRevision('data', 'coach', 'vp', 'app');
  const syncState = useSyncData(rev);
  const [quickOpen, setQuickOpen] = useState(false);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [tag, setTag] = useState('');
  const [minStr, setMinStr] = useState('');
  const [maxStr, setMaxStr] = useState('');
  const [stateFilter, setStateFilter] = useState<LibraryStatus>('all');
  const [sortBy, setSortBy] = useState<SortBy>('recent');
  const [offset, setOffset] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagLoading, setTagLoading] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<Record<string, 'catalog' | 'more'>>({});

  const platforms = useMemo(() => {
    if (PLATFORMS.length > 0) return PLATFORMS;
    return Array.from(new Set(syncState.statuses.map(status => status.platform)));
  }, [syncState.statuses]);

  useEffect(() => {
    let cancelled = false;
    setTagLoading(true);
    setTagError(null);
    api.data.tags(platform ? { platform } : undefined)
      .then(list => {
        if (cancelled) return;
        setTags(list);
        setTag(previous => (previous && !list.includes(previous) ? '' : previous));
      })
      .catch(tagsLoadError => {
        if (cancelled) return;
        setTags([]);
        setTagError(errorMessage(tagsLoadError));
      })
      .finally(() => {
        if (!cancelled) setTagLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [platform, rev, syncState.reloadKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const min = parseDifficulty(minStr);
    const max = parseDifficulty(maxStr);
    const timer = window.setTimeout(() => {
      api.data.search({
        q: q.trim() || undefined,
        platform: platform || undefined,
        tag: tag || undefined,
        min,
        max,
        status: stateFilter,
        offset,
        limit: PAGE_SIZE,
        sort: sortBy,
      })
        .then(result => {
          if (cancelled) return;
          setProblems(result.problems);
          setTotal(result.total);
          if (result.problems.length === 0 && result.total > 0 && offset > 0) {
            setOffset(Math.max(0, Math.floor((result.total - 1) / PAGE_SIZE) * PAGE_SIZE));
          }
        })
        .catch(searchError => {
          if (cancelled) return;
          setProblems([]);
          setTotal(0);
          setError(errorMessage(searchError));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, SEARCH_DELAY);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q, platform, tag, minStr, maxStr, stateFilter, sortBy, offset, rev, syncState.reloadKey]);

  const hasActiveFilters = q.trim() !== ''
    || platform !== ''
    || tag !== ''
    || minStr.trim() !== ''
    || maxStr.trim() !== ''
    || stateFilter !== 'all'
    || sortBy !== 'recent';
  const unbound = syncState.statusLoaded
    && !syncState.statusError
    && !syncState.statuses.some(status => Boolean(status.account));

  function resetFilters(): void {
    setQ('');
    setPlatform('');
    setTag('');
    setMinStr('');
    setMaxStr('');
    setStateFilter('all');
    setSortBy('recent');
    setOffset(0);
    setTags([]);
  }

  function toggleSelected(id: string): void {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function addToTraining(): void {
    if (selected.size === 0) return;
    go('train', { ids: Array.from(selected).join(',') });
  }

  async function refreshCatalog(target: Platform): Promise<void> {
    if (busy[target]) return;
    const current = aggregateStatus(syncState.statuses, target);
    const hasCatalog = Boolean(current?.catalogAt);
    const label = platformLabel(target);
    setBusy(previous => ({ ...previous, [target]: 'catalog' }));
    try {
      const result = await api.data.syncCatalog({ platform: target, full: hasCatalog });
      syncState.setStatuses(previous => mergeStatuses(previous, result));
      if (result.catalogRunning) {
        toast(`${label} 已开始更新题库`, 'info');
      } else {
        toast(hasCatalog ? `${label} 题库已刷新` : `${label} 题库已补齐`, 'success');
      }
      syncState.reload();
    } catch (actionError) {
      toast(`${label} 题库更新失败：${errorMessage(actionError)}`, 'error');
    } finally {
      setBusy(previous => {
        const next = { ...previous };
        delete next[target];
        return next;
      });
    }
  }

  async function continueFill(target: Platform): Promise<void> {
    if (busy[target]) return;
    const label = platformLabel(target);
    setBusy(previous => ({ ...previous, [target]: 'more' }));
    try {
      const list = await api.data.sync({ platform: target, full: false });
      const failed = list.find(status => status.error);
      if (list.length > 0) syncState.setStatuses(previous => mergeStatuses(previous, list));
      if (list.length === 0) {
        toast('未获取到同步状态，请稍后重试', 'error');
      } else if (failed?.error) {
        toast(`${label} 补齐失败：${failed.error}`, 'error');
      } else if (list.some(status => status.running)) {
        toast(`${label} 正在继续补齐`, 'info');
      } else {
        toast(`${label} 已继续补齐`, 'success');
      }
      syncState.reload();
    } catch (actionError) {
      toast(`${label} 补齐失败：${errorMessage(actionError)}`, 'error');
    } finally {
      setBusy(previous => {
        const next = { ...previous };
        delete next[target];
        return next;
      });
    }
  }

  return (
    <div className="hj-page">
      <PageHeader
        title="题库"
        syncing={syncState.syncing}
        onSync={() => { void syncState.syncAll(); }}
        onQuickNote={() => setQuickOpen(true)}
      />

      <SourcePanel
        platforms={platforms}
        statuses={syncState.statuses}
        statusLoaded={syncState.statusLoaded}
        statusError={syncState.statusError}
        busy={busy}
        onCatalog={target => { void refreshCatalog(target); }}
        onMore={target => { void continueFill(target); }}
        onRetry={syncState.reload}
        go={go}
      />

      <div className="card hj-toolbar hj-filters">
        <label className="hj-search-wrap">
          <Search size={15} aria-hidden="true" />
          <input
            className="hj-search"
            value={q}
            onChange={event => {
              setQ(event.target.value);
              setOffset(0);
            }}
            placeholder="搜索题名或题号"
            aria-label="搜索题名或题号"
          />
        </label>

        <select
          className="hj-select"
          aria-label="站点"
          value={platform}
          onChange={event => {
            setPlatform(event.target.value as Platform | '');
            setTag('');
            setTags([]);
            setOffset(0);
          }}
        >
          <option value="">全部站点</option>
          {platforms.map(item => (
            <option key={item} value={item}>{platformLabel(item)}</option>
          ))}
        </select>

        <select
          className="hj-select hj-tag-select"
          aria-label="标签"
          value={tag}
          aria-busy={tagLoading}
          onChange={event => {
            setTag(event.target.value);
            setOffset(0);
          }}
        >
          <option value="">{tagLoading ? '标签加载中…' : '全部标签'}</option>
          {tags.map(item => (
            <option key={item} value={item}>{item}</option>
          ))}
        </select>

        <div className="hj-range" role="group" aria-label="难度范围">
          <input
            className="hj-num"
            type="number"
            min={0}
            step="any"
            inputMode="numeric"
            placeholder="难度下限"
            aria-label="难度下限"
            value={minStr}
            onChange={event => {
              setMinStr(event.target.value);
              setOffset(0);
            }}
          />
          <span className="subtle" aria-hidden="true">–</span>
          <input
            className="hj-num"
            type="number"
            min={0}
            step="any"
            inputMode="numeric"
            placeholder="难度上限"
            aria-label="难度上限"
            value={maxStr}
            onChange={event => {
              setMaxStr(event.target.value);
              setOffset(0);
            }}
          />
        </div>

        <select
          className="hj-select"
          aria-label="做题状态"
          value={stateFilter}
          onChange={event => {
            setStateFilter(event.target.value as LibraryStatus);
            setOffset(0);
          }}
        >
          <option value="all">全部状态</option>
          <option value="unseen">未见</option>
          <option value="seen">做过</option>
          <option value="solved">已通过</option>
          <option value="tried">尝试</option>
          <option value="noted">已记笔记</option>
        </select>

        <select
          className="hj-select"
          aria-label="排序"
          value={sortBy}
          onChange={event => {
            setSortBy(event.target.value as SortBy);
            setOffset(0);
          }}
        >
          <option value="recent">最近</option>
          <option value="number">题号</option>
          <option value="easy">难度升序</option>
          <option value="hard">难度降序</option>
        </select>

        {hasActiveFilters && (
          <button type="button" className="btn small ghost" onClick={resetFilters}>重置筛选</button>
        )}
        {tagError && (
          <span className="hj-filter-error" title={tagError}>
            <AlertTriangle size={13} aria-hidden="true" />
            标签加载失败
            <button type="button" className="hj-text-btn" onClick={syncState.reload}>重试</button>
          </span>
        )}
        {loading && <span className="spinner hj-spinner" role="status" aria-label="正在加载题目" />}
      </div>

      {selected.size > 0 && (
        <div className="hj-selectbar between">
          <span className="hj-selected-count">已选 {selected.size} 题</span>
          <div className="row">
            <button
              type="button"
              className="btn small ghost"
              onClick={() => setSelected(new Set<string>())}
            >
              清空
            </button>
            <button type="button" className="btn small primary" onClick={addToTraining}>
              <Plus size={14} aria-hidden="true" />
              加入自选训练
            </button>
          </div>
        </div>
      )}

      {error ? (
        <div className="card hj-state empty-state">
          <h3>题目加载失败</h3>
          <p className="muted">{error}</p>
          <div className="row hj-state-actions">
            <button type="button" className="btn primary" onClick={syncState.reload}>重试</button>
          </div>
        </div>
      ) : loading && problems.length === 0 ? (
        <div className="card hj-state empty-state">
          <span className="spinner" aria-hidden="true" />
          <p className="muted">正在加载题目…</p>
        </div>
      ) : problems.length === 0 ? (
        <div className="card hj-state empty-state">
          <h3>{hasActiveFilters ? '没有符合条件的题目' : '题库暂无题目'}</h3>
          <p className="muted">
            {hasActiveFilters
              ? '放宽筛选条件，或换一个关键词再试试。'
              : '可在上方按站点补齐题库，或先绑定账号同步提交。'}
          </p>
          {hasActiveFilters ? (
            <div className="row hj-state-actions">
              <button type="button" className="btn primary" onClick={resetFilters}>重置筛选</button>
            </div>
          ) : (
            <div className="row hj-state-actions hj-empty-actions">
              {unbound && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => go('settings', { section: 'accounts' })}
                >
                  <Settings size={15} aria-hidden="true" />
                  去绑定账号
                </button>
              )}
              {platforms.map(item => (
                <button
                  key={item}
                  type="button"
                  className="btn small"
                  disabled={Boolean(busy[item]) || !syncState.statusLoaded}
                  onClick={() => { void refreshCatalog(item); }}
                >
                  {busy[item] === 'catalog'
                    ? <span className="spinner hj-spinner" aria-hidden="true" />
                    : <Database size={14} aria-hidden="true" />}
                  补充{platformLabel(item)}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <ProblemList
            mode="library"
            problems={problems}
            selected={selected}
            onToggle={toggleSelected}
            go={go}
          />
          <Pager total={total} offset={offset} limit={PAGE_SIZE} onChange={setOffset} />
        </>
      )}

      {quickOpen && <QuickNoteModal go={go} onClose={() => setQuickOpen(false)} />}
    </div>
  );
}

export default function Page({ page, params, go }: PageProps) {
  void params;
  if (!go) {
    return <div className="empty-state">页面导航不可用</div>;
  }
  return page === 'library' ? <LibraryPage go={go} /> : <HistoryPage go={go} />;
}
