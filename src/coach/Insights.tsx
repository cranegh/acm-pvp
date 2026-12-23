// SPDX-License-Identifier: GPL-3.0-only

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Search, X } from 'lucide-react';
import type { PageProps } from '../shared/ui';
import { api, toast, useRevision } from '../shared/ui';
import type { CoachMemory, CoachProfile, Topic } from './api';
import { SourceLink } from './SourceLink';
import type { Practice } from '../data/api';
import type { Platform } from '../shared/types';
import { platformName } from '../shared/types';
import './insights.css';

type TabKey = 'topics' | 'mistakes' | 'memories' | 'coachMemories';
type BadgeTone = 'green' | 'blue' | 'orange' | 'red' | '';
type EvidenceItem = CoachProfile['evidence'][number];

interface EditDraft {
  practice: Practice;
  text: string;
  problemId: string;
  assistance: Practice['assistance'];
  minutes: string;
}

interface CoachMemoryDraft {
  memory: CoachMemory;
  content: string;
  tags: string;
}

const TAB_META: Record<TabKey, { label: string; placeholder: string; searchLabel: string }> = {
  topics: {
    label: '知识点',
    placeholder: '搜索知识点、状态或原题',
    searchLabel: '搜索知识点',
  },
  mistakes: {
    label: '常见错误',
    placeholder: '搜索错误、原话或建议',
    searchLabel: '搜索常见错误',
  },
  memories: {
    label: '练习记录',
    placeholder: '搜索复盘内容、题号或错误',
    searchLabel: '搜索卡点原话',
  },
  coachMemories: {
    label: '长期记忆',
    placeholder: '搜索长期记忆内容、标签或来源题号',
    searchLabel: '搜索长期记忆',
  },
};

const TAB_ORDER: TabKey[] = ['topics', 'mistakes', 'memories', 'coachMemories'];

const PAGE_SIZE: Record<TabKey, number> = {
  topics: 6,
  mistakes: 5,
  memories: 6,
  coachMemories: 8,
};

function parseInitialTab(value: string | undefined): TabKey {
  if (value === 'topics' || value === 'mistakes' || value === 'memories' || value === 'coachMemories') {
    return value;
  }
  return 'topics';
}

const TOPIC_STATE: Record<Topic['state'], { label: string; tone: BadgeTone }> = {
  collecting: { label: '收集中', tone: 'blue' },
  building: { label: '构建中', tone: 'blue' },
  revisit: { label: '待回访', tone: 'orange' },
  stable: { label: '已稳定', tone: 'green' },
};

const ASSISTANCE_LABEL: Record<Practice['assistance'], string> = {
  unknown: '帮助未知',
  independent: '独立完成',
  hint: '看过提示',
  editorial: '参考题解',
};

const ASSISTANCE_TONE: Record<Practice['assistance'], BadgeTone> = {
  unknown: '',
  independent: 'green',
  hint: 'orange',
  editorial: 'orange',
};

const ASSISTANCE_OPTIONS: ReadonlyArray<{ value: Practice['assistance']; label: string }> = [
  { value: 'unknown', label: '帮助未知' },
  { value: 'independent', label: '独立完成' },
  { value: 'hint', label: '看过提示' },
  { value: 'editorial', label: '参考题解' },
];

const OUTCOME_LABEL: Record<Practice['outcome'], string> = {
  unknown: '结果未知',
  solved: '已解决',
  stuck: '卡住',
  attempted: '尝试过',
  seen: '仅看过',
};

const OUTCOME_TONE: Record<Practice['outcome'], BadgeTone> = {
  unknown: '',
  solved: 'green',
  stuck: 'red',
  attempted: 'orange',
  seen: 'blue',
};

const FOLLOWUP_TEXT: Record<string, string> = {
  improved: '较之前有改善',
  regressed: '较之前有退步',
  unchanged: '与之前相近',
  unknown: '后续情况尚不明确',
};

const DATE_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function badgeClass(tone: BadgeTone): string {
  return tone ? `badge ${tone}` : 'badge';
}

function safeCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', {
    maximumFractionDigits: Number.isInteger(value) ? 0 : 1,
  });
}

function formatDate(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  return DATE_FORMATTER.format(new Date(seconds * 1000)).replace(/\//g, '-');
}

function formatDateTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  return DATE_TIME_FORMATTER.format(new Date(seconds * 1000)).replace(/\//g, '-');
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message && /[\u3400-\u9fff]/.test(message)) return message;
  } else if (typeof error === 'string') {
    const message = error.trim();
    if (message && /[\u3400-\u9fff]/.test(message)) return message;
  }
  return fallback;
}

function matchesQuery(keyword: string, parts: ReadonlyArray<string | number | null | undefined>): boolean {
  return parts.some((part) => {
    if (part === null || part === undefined) return false;
    return String(part).toLowerCase().includes(keyword);
  });
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (value && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function followupText(value: string): string {
  return FOLLOWUP_TEXT[value.trim().toLowerCase()] ?? value;
}

interface TopicFigures {
  attempted: number;
  independent: number;
  assisted: number;
  unknown: number;
  remaining: number;
  total: number;
}

function getTopicFigures(topic: Topic): TopicFigures {
  const attempted = safeCount(topic.attempted);
  const solved = safeCount(topic.solved);
  const independent = safeCount(topic.independent);
  const assisted = safeCount(topic.assisted);
  const unknown = Math.max(0, solved - independent - assisted);
  const remaining = Math.max(0, attempted - independent - assisted - unknown);
  const total = Math.max(independent + assisted + unknown + remaining, 1);
  return { attempted, independent, assisted, unknown, remaining, total };
}

function Statistic({
  label,
  value,
  unit,
  note,
  dot,
}: {
  label: string;
  value: string;
  unit?: string;
  note: string;
  dot: 'green' | 'blue' | 'orange' | 'muted';
}) {
  return (
    <div className="ins-stat">
      <div className="ins-stat-label">
        <span className={`ins-dot ${dot}`} aria-hidden="true" />
        <span>{label}</span>
      </div>
      <div className="ins-stat-value mono">
        {value}
        {unit && <span className="ins-stat-unit">{unit}</span>}
      </div>
      <div className="ins-stat-note">{note}</div>
    </div>
  );
}

function EmptyState({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="empty-state ins-empty">
      <h2>{title}</h2>
      <p className="muted">{description}</p>
      <div className="ins-empty-actions">{children}</div>
    </div>
  );
}

function Pager({
  page,
  totalPages,
  onPage,
}: {
  page: number;
  totalPages: number;
  onPage: (page: number) => void;
}) {
  if (totalPages <= 1) return null;
  return (
    <nav className="ins-pager" aria-label="分页">
      <span className="ins-pager-info">
        第 <strong className="mono">{page}</strong> / {totalPages} 页
      </span>
      <div className="ins-pager-controls">
        <button
          type="button"
          className="btn ghost small ins-with-icon"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
        >
          <ChevronLeft size={14} aria-hidden="true" />
          上一页
        </button>
        <button
          type="button"
          className="btn ghost small ins-with-icon"
          onClick={() => onPage(page + 1)}
          disabled={page >= totalPages}
        >
          下一页
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

export default function Page({ params, go }: PageProps) {
  const revision = useRevision('data', 'coach', 'vp', 'app');

  const [profile, setProfile] = useState<CoachProfile | null>(null);
  const [coachMemories, setCoachMemories] = useState<CoachMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [tab, setTab] = useState<TabKey>(() => parseInitialTab(params.tab));
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [expandedMistakes, setExpandedMistakes] = useState<Set<string>>(() => new Set());

  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<{ id: number; message: string } | null>(null);

  const [confirmCoachMemDeleteId, setConfirmCoachMemDeleteId] = useState<number | null>(null);
  const [deletingCoachMemId, setDeletingCoachMemId] = useState<number | null>(null);
  const [coachMemDeleteError, setCoachMemDeleteError] = useState<{ id: number; message: string } | null>(null);
  const [coachMemDraft, setCoachMemDraft] = useState<CoachMemoryDraft | null>(null);
  const [coachMemFormError, setCoachMemFormError] = useState<string | null>(null);
  const [savingCoachMem, setSavingCoachMem] = useState(false);

  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (params.tab) setTab(parseInitialTab(params.tab));
  }, [params.tab]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const [data, distilled] = await Promise.all([
          api.coach.profile(),
          api.coach.memories({includeLocal:true}),
        ]);
        if (!cancelled) {
          setProfile(data);
          setCoachMemories(distilled);
          setLoading(false);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(errorMessage(loadError, '加载个人画像失败，请稍后重试。'));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [revision, refreshTick]);

  const draftOpen = draft !== null;
  const coachMemDraftOpen = coachMemDraft !== null;

  useEffect(() => {
    if (!draftOpen && !coachMemDraftOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving && !savingCoachMem) {
        if (draftOpen) {
          setDraft(null);
          setFormError(null);
        } else if (coachMemDraftOpen) {
          setCoachMemDraft(null);
          setCoachMemFormError(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draftOpen, coachMemDraftOpen, saving, savingCoachMem]);

  const keyword = query.trim().toLowerCase();
  const topics = profile?.topics ?? [];
  const mistakes = profile?.mistakes ?? [];
  const memories = profile?.memories ?? [];

  const evidenceById = useMemo(() => {
    const map = new Map<string, EvidenceItem>();
    if (profile) {
      for (const item of profile.evidence) {
        if (item.id) map.set(item.id, item);
      }
    }
    return map;
  }, [profile]);

  const filteredTopics = useMemo(() => {
    if (!profile) return [];
    if (!keyword) return profile.topics;
    return profile.topics.filter((topic) => {
      const state = TOPIC_STATE[topic.state];
      const evidenceText = topic.evidence.flatMap((id) => {
        const item = evidenceById.get(id);
        return item ? [item.title, item.id, ...item.tags] : [id];
      });
      return matchesQuery(keyword, [topic.tag, state.label, ...evidenceText]);
    });
  }, [profile, keyword, evidenceById]);

  const filteredMistakes = useMemo(() => {
    if (!profile) return [];
    if (!keyword) return profile.mistakes;
    return profile.mistakes.filter((mistake) =>
      matchesQuery(keyword, [
        mistake.name,
        mistake.advice,
        ...mistake.subsequent,
        ...mistake.evidence.flatMap((evidence) => [
          evidence.quote,
          evidence.id,
          evidence.inferred ? '推测' : '明确记录',
        ]),
      ]),
    );
  }, [profile, keyword]);

  const filteredMemories = useMemo(() => {
    if (!profile) return [];
    if (!keyword) return profile.memories;
    return profile.memories.filter((memory) =>
      matchesQuery(keyword, [
        memory.text,
        memory.insight,
        memory.problemId,
        memory.canonicalId,
        ASSISTANCE_LABEL[memory.assistance],
        OUTCOME_LABEL[memory.outcome],
        ...memory.mistakes,
      ]),
    );
  }, [profile, keyword]);

  const filteredCoachMemories = useMemo(() => {
    if (!keyword) return coachMemories;
    return coachMemories.filter((memory) =>
      matchesQuery(keyword, [memory.content, memory.sourceProblemId, ...memory.tags]),
    );
  }, [coachMemories, keyword]);

  const tabMeta = TAB_META[tab];
  const pageSize = PAGE_SIZE[tab];

  const allCount =
    tab === 'topics'
      ? topics.length
      : tab === 'mistakes'
        ? mistakes.length
        : tab === 'memories'
          ? memories.length
          : coachMemories.length;
  const totalRows =
    tab === 'topics'
      ? filteredTopics.length
      : tab === 'mistakes'
        ? filteredMistakes.length
        : tab === 'memories'
          ? filteredMemories.length
          : filteredCoachMemories.length;

  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * pageSize;
  const pageEnd = pageStart + pageSize;
  const visibleTopics = filteredTopics.slice(pageStart, pageEnd);
  const visibleMistakes = filteredMistakes.slice(pageStart, pageEnd);
  const visibleMemories = filteredMemories.slice(pageStart, pageEnd);
  const visibleCoachMemories = filteredCoachMemories.slice(pageStart, pageEnd);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const levelEntries = profile
    ? (Object.keys(profile.levels) as Platform[]).flatMap((platform) => {
        const info = profile.levels[platform];
        return info ? [[platform, info] as const] : [];
      })
    : [];

  const reloadProfile = () => {
    setRefreshTick((value) => value + 1);
  };

  const changeTab = (next: TabKey) => {
    if (next === tab) return;
    setTab(next);
    setQuery('');
    setPage(1);
    setExpandedMistakes(new Set());
    setConfirmDeleteId(null);
    setDeleteError(null);
    setConfirmCoachMemDeleteId(null);
    setCoachMemDeleteError(null);
  };

  const changeQuery = (value: string) => {
    setQuery(value);
    setPage(1);
  };

  const clearSearch = () => {
    setQuery('');
    setPage(1);
  };

  const changePage = (next: number) => {
    setPage(Math.min(Math.max(1, next), totalPages));
  };

  const toggleMistake = (name: string) => {
    setExpandedMistakes((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const openEdit = (practice: Practice) => {
    setDraft({
      practice,
      text: practice.text,
      problemId: practice.problemId,
      assistance: practice.assistance,
      minutes: practice.minutes === null ? '' : String(practice.minutes),
    });
    setFormError(null);
    setConfirmDeleteId(null);
    setDeleteError(null);
  };

  const closeEdit = () => {
    if (saving) return;
    setDraft(null);
    setFormError(null);
  };

  const saveEdit = async () => {
    if (!draft || saving) return;

    const text = draft.text.trim();
    if (!text) {
      setFormError('复盘内容不能为空，请填写后再保存。');
      return;
    }

    const problemId = draft.problemId.trim();
    if (!problemId) {
      setFormError('题号不能为空，请填写有效的题目编号。');
      return;
    }

    let minutes: number | null = null;
    const rawMinutes = draft.minutes.trim();
    if (rawMinutes !== '') {
      const parsed = Number(rawMinutes);
      if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed) || parsed < 0) {
        setFormError('耗时请填写不小于 0 的整数分钟数，或留空。');
        return;
      }
      minutes = parsed;
    }

    setSaving(true);
    setFormError(null);
    try {
      const saved = await api.coach.revise({
        id: draft.practice.id,
        text,
        assistance: draft.assistance,
        minutes,
        problemId,
      });
      if (!saved) {
        throw new Error('这条记忆可能已被删除，请刷新后重试。');
      }
      toast('复盘记忆已更新', 'success');
      setDraft(null);
      reloadProfile();
    } catch (saveError) {
      const message = errorMessage(saveError, '保存修改失败，请稍后重试。');
      setFormError(message);
      toast(message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const deleteMemory = async (practice: Practice) => {
    setDeletingId(practice.id);
    setDeleteError(null);
    try {
      await api.coach.revise({ id: practice.id, remove: true });
      toast('复盘记忆已删除', 'success');
      setConfirmDeleteId(null);
      reloadProfile();
    } catch (removeError) {
      const message = errorMessage(removeError, '删除失败，请稍后重试。');
      setDeleteError({ id: practice.id, message });
      toast(message, 'error');
    } finally {
      setDeletingId(null);
    }
  };

  const openCoachMemEdit = (memory: CoachMemory) => {
    setCoachMemDraft({
      memory,
      content: memory.content,
      tags: memory.tags.join('，'),
    });
    setCoachMemFormError(null);
    setConfirmCoachMemDeleteId(null);
    setCoachMemDeleteError(null);
  };

  const closeCoachMemEdit = () => {
    if (savingCoachMem) return;
    setCoachMemDraft(null);
    setCoachMemFormError(null);
  };

  const saveCoachMemEdit = async () => {
    if (!coachMemDraft || savingCoachMem) return;
    const content = coachMemDraft.content.trim();
    if (!content) {
      setCoachMemFormError('记忆内容不能为空。');
      return;
    }
    const tags = coachMemDraft.tags
      .split(/[,，、;；]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    setSavingCoachMem(true);
    setCoachMemFormError(null);
    try {
      await api.coach.saveMemory({
        id: coachMemDraft.memory.id,
        content,
        tags,
      });
      toast('长期记忆已更新', 'success');
      setCoachMemDraft(null);
      reloadProfile();
    } catch (saveError) {
      const message = errorMessage(saveError, '保存长期记忆失败，请稍后重试。');
      setCoachMemFormError(message);
      toast(message, 'error');
    } finally {
      setSavingCoachMem(false);
    }
  };

  const deleteCoachMemory = async (memory: CoachMemory) => {
    setDeletingCoachMemId(memory.id);
    setCoachMemDeleteError(null);
    try {
      await api.coach.deleteMemory({ id: memory.id });
      toast('长期记忆已删除', 'success');
      setConfirmCoachMemDeleteId(null);
      reloadProfile();
    } catch (removeError) {
      const message = errorMessage(removeError, '删除失败，请稍后重试。');
      setCoachMemDeleteError({ id: memory.id, message });
      toast(message, 'error');
    } finally {
      setDeletingCoachMemId(null);
    }
  };

  const header = (
    <div className="page-head">
      <div className="ins-head-copy">
        <h1>个人画像</h1>
        <p className="ins-head-sub">基于练习、复盘与教练记录</p>
      </div>
      <div className="ins-head-actions">
        <button
          type="button"
          className="btn ghost small ins-with-icon"
          onClick={reloadProfile}
          disabled={loading}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {loading ? '刷新中…' : '刷新'}
        </button>
        <button type="button" className="btn primary small" onClick={() => go('train')}>
          开始训练
        </button>
      </div>
    </div>
  );

  let content: ReactNode;

  if (loading && !profile) {
    content = (
      <div className="ins-loading" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <span>正在整理你的训练画像…</span>
      </div>
    );
  } else if (error) {
    content = (
      <div role="alert">
        <EmptyState title="画像加载失败" description={error}>
          <button type="button" className="btn primary" onClick={reloadProfile}>
            重新加载
          </button>
        </EmptyState>
      </div>
    );
  } else if (!profile) {
    content = (
      <EmptyState title="暂无画像数据" description="还没有读取到训练记录，请刷新后再试。">
        <button type="button" className="btn primary" onClick={reloadProfile}>
          重新加载
        </button>
      </EmptyState>
    );
  } else {
    const summary = profile.summary;
    const practiced = safeCount(summary.practiced);
    const solved = safeCount(summary.solved);
    const independent = safeCount(summary.independent);
    const assisted = safeCount(summary.assisted);
    const unknownSolved = Math.max(0, solved - independent - assisted);
    const due = safeCount(summary.due);
    const noted = safeCount(summary.noted);
    const reportedTimes = safeCount(summary.reportedTimes);
    const medianMinutes =
      summary.medianMinutes !== null && Number.isFinite(summary.medianMinutes)
        ? summary.medianMinutes
        : null;

    const isProfileEmpty =
      practiced === 0 &&
      profile.topics.length === 0 &&
      profile.mistakes.length === 0 &&
      profile.memories.length === 0 &&
      coachMemories.length === 0;

    const tabCounts: Record<TabKey, number> = {
      topics: topics.length,
      mistakes: mistakes.length,
      memories: memories.length,
      coachMemories: coachMemories.length,
    };

    content = (
      <>
        <div className="ins-stats">
          <Statistic
            label="练习题目"
            value={formatNumber(practiced)}
            note={`已解决 ${formatNumber(solved)} 题`}
            dot="blue"
          />
          <Statistic
            label="独立完成"
            value={formatNumber(independent)}
            note="明确记录为独立完成"
            dot="green"
          />
          <Statistic
            label="辅助完成"
            value={formatNumber(assisted)}
            note="看过提示或参考题解"
            dot="orange"
          />
          <Statistic
            label="已过·独立未知"
            value={formatNumber(unknownSolved)}
            note="已解决但未记录帮助方式"
            dot="blue"
          />
          <Statistic
            label="自述中位耗时"
            value={medianMinutes === null ? '—' : formatNumber(medianMinutes)}
            unit={medianMinutes === null ? undefined : '分钟'}
            note={
              reportedTimes > 0
                ? `仅统计用户自述（${formatNumber(reportedTimes)} 次）`
                : '仅统计用户自述，暂无数据'
            }
            dot="muted"
          />
          <Statistic
            label="待复习"
            value={formatNumber(due)}
            note={noted > 0 ? `复习队列 · 已记录 ${formatNumber(noted)} 条笔记` : '复习队列中的题目'}
            dot="orange"
          />
        </div>

        {levelEntries.length > 0 && (
          <section className="ins-levels" aria-label="平台水平">
            <span className="ins-levels-label">平台水平</span>
            <div className="ins-levels-list">
              {levelEntries.map(([platform, info]) => (
                <span className="ins-level" key={platform} title={info.basis || undefined}>
                  <span className="ins-level-name">{platformName[platform] || platform}</span>
                  <strong className="ins-level-value mono">{formatNumber(info.value)}</strong>
                  {info.basis && <span className="ins-level-basis">{info.basis}</span>}
                </span>
              ))}
            </div>
          </section>
        )}

        {isProfileEmpty ? (
          <EmptyState
            title="还没有可分析的训练记录"
            description="完成一次练习并记录复盘后，这里会生成你的知识点、常见错误和教练记忆。"
          >
            <button type="button" className="btn primary" onClick={() => go('train')}>
              去训练
            </button>
            <button type="button" className="btn ghost" onClick={() => go('history')}>
              去补记
            </button>
            <button type="button" className="btn ghost" onClick={() => go('coach')}>
              找教练复盘
            </button>
          </EmptyState>
        ) : (
          <>
            <div className="ins-toolbar">
              <div className="segmented" role="tablist" aria-label="画像内容">
                {TAB_ORDER.map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    id={`ins-tab-${key}`}
                    aria-selected={tab === key}
                    aria-controls="ins-panel"
                    className={tab === key ? 'active' : undefined}
                    onClick={() => changeTab(key)}
                  >
                    {TAB_META[key].label}
                    <span className="ins-tab-count">{tabCounts[key]}</span>
                  </button>
                ))}
              </div>
              <label className="ins-search">
                <Search size={16} aria-hidden="true" />
                <input
                  type="text"
                  value={query}
                  onChange={(event) => changeQuery(event.target.value)}
                  placeholder={tabMeta.placeholder}
                  aria-label={tabMeta.searchLabel}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </div>

            <div
              className="ins-panel"
              id="ins-panel"
              role="tabpanel"
              aria-labelledby={`ins-tab-${tab}`}
            >
              {(tab === 'memories' || tab === 'coachMemories') && (
                <p className="muted">更正或删除后，教练会停用旧来源和相关记忆。原聊天仍可在本机回看，已有导出与备份保持不变。</p>
              )}
              {allCount > 0 && (
                <div className="ins-result-line">
                  <span>
                    {keyword
                      ? `筛选结果 ${totalRows} / ${allCount} 条`
                      : `共 ${allCount} 条`}
                  </span>
                  {query !== '' && (
                    <button type="button" className="ins-link-btn" onClick={clearSearch}>
                      清空搜索
                    </button>
                  )}
                </div>
              )}

              {totalRows === 0 ? (
                keyword !== '' ? (
                  <EmptyState
                    title={`没有找到匹配的${tabMeta.label}`}
                    description="试试更换关键词，或清空搜索查看全部记录。"
                  >
                    <button type="button" className="btn primary" onClick={clearSearch}>
                      清空搜索
                    </button>
                  </EmptyState>
                ) : tab === 'topics' ? (
                  <EmptyState
                    title="还没有知识点画像"
                    description="完成练习并记录掌握情况后，这里会汇总知识点的独立、辅助与通过情况。"
                  >
                    <button type="button" className="btn primary" onClick={() => go('train')}>
                      去训练
                    </button>
                    <button type="button" className="btn ghost" onClick={() => go('coach')}>
                      找教练复盘
                    </button>
                  </EmptyState>
                ) : tab === 'mistakes' ? (
                  <EmptyState
                    title="还没有常见错误记录"
                    description="练习后写下复盘，或在教练复盘中标记错误，这里会整理原话、建议和后续变化。"
                  >
                    <button type="button" className="btn primary" onClick={() => go('history')}>
                      去补记
                    </button>
                    <button type="button" className="btn ghost" onClick={() => go('coach')}>
                      找教练复盘
                    </button>
                  </EmptyState>
                ) : tab === 'memories' ? (
                  <EmptyState
                    title="还没有练习记录"
                    description="在题目页手动填写的练习和复盘记录会显示在这里。聊天中交给教练记住的内容请看「长期记忆」。"
                  >
                    <button type="button" className="btn primary" onClick={() => go('history')}>
                      去补记
                    </button>
                    <button type="button" className="btn ghost" onClick={() => go('coach')}>
                      找教练复盘
                    </button>
                    <button type="button" className="btn ghost" onClick={() => go('train')}>
                      去训练
                    </button>
                  </EmptyState>
                ) : (
                  <EmptyState
                    title="还没有长期记忆"
                    description="与教练聊聊你的目标、想做的题或训练经历。保存后可以在这里查原话、更正进度或删除。"
                  >
                    <button type="button" className="btn primary" onClick={() => go('coach')}>
                      去和教练复盘
                    </button>
                  </EmptyState>
                )
              ) : (
                <>
                  <div className="ins-list">
                    {tab === 'topics' &&
                      visibleTopics.map((topic, index) => {
                        const state = TOPIC_STATE[topic.state];
                        const figures = getTopicFigures(topic);
                        const evidenceIds = uniqueStrings(topic.evidence);
                        return (
                          <article className="ins-item ins-topic" key={`${topic.tag}-${index}`}>
                            <div className="ins-topic-head">
                              <div className="ins-topic-title">
                                <h3>{topic.tag}</h3>
                                <span className={badgeClass(state.tone)}>{state.label}</span>
                              </div>
                              <div className="ins-topic-meta">
                                <span className="ins-meta">
                                  样本 <strong className="mono">{formatNumber(figures.attempted)}</strong>
                                </span>
                                <span className="ins-meta">
                                  优先级 <strong className="mono">{formatNumber(topic.priority)}</strong>
                                </span>
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => go('train', { tag: topic.tag })}
                                >
                                  针对训练
                                </button>
                              </div>
                            </div>

                            <div className="ins-topic-chart">
                              <div
                                className="ins-bar"
                                role="img"
                                aria-label={`独立完成 ${formatNumber(figures.independent)}，辅助完成 ${formatNumber(figures.assisted)}，已过但独立未知 ${formatNumber(figures.unknown)}，未解决 ${formatNumber(figures.remaining)}`}
                              >
                                {figures.independent > 0 && (
                                  <span
                                    className="ins-bar-part ins-bar-independent"
                                    style={{ width: `${(figures.independent / figures.total) * 100}%` }}
                                  />
                                )}
                                {figures.assisted > 0 && (
                                  <span
                                    className="ins-bar-part ins-bar-assisted"
                                    style={{ width: `${(figures.assisted / figures.total) * 100}%` }}
                                  />
                                )}
                                {figures.unknown > 0 && (
                                  <span
                                    className="ins-bar-part ins-bar-unknown"
                                    style={{ width: `${(figures.unknown / figures.total) * 100}%` }}
                                  />
                                )}
                                {figures.remaining > 0 && (
                                  <span
                                    className="ins-bar-part ins-bar-remaining"
                                    style={{ width: `${(figures.remaining / figures.total) * 100}%` }}
                                  />
                                )}
                              </div>
                              <div className="ins-legend">
                                <span className="ins-legend-item">
                                  <span className="ins-dot green" aria-hidden="true" />
                                  独立完成 <strong className="mono">{formatNumber(figures.independent)}</strong>
                                </span>
                                <span className="ins-legend-item">
                                  <span className="ins-dot orange" aria-hidden="true" />
                                  辅助完成 <strong className="mono">{formatNumber(figures.assisted)}</strong>
                                </span>
                                <span className="ins-legend-item">
                                  <span className="ins-dot blue" aria-hidden="true" />
                                  已过·独立未知 <strong className="mono">{formatNumber(figures.unknown)}</strong>
                                </span>
                                <span className="ins-legend-item">
                                  <span className="ins-dot muted" aria-hidden="true" />
                                  未解决 <strong className="mono">{formatNumber(figures.remaining)}</strong>
                                </span>
                              </div>
                            </div>

                            <div className="ins-evidence-row">
                              <span className="ins-evidence-label">原题证据</span>
                              {evidenceIds.length > 0 ? (
                                <div className="ins-evidence-list">
                                  {evidenceIds.map((id) => {
                                    const evidence = evidenceById.get(id);
                                    return (
                                      <button
                                        key={id}
                                        type="button"
                                        className="ins-evidence-chip"
                                        onClick={() => go('problem', { id })}
                                        title={evidence ? `打开原题：${evidence.title}` : `打开原题 ${id}`}
                                      >
                                        <span className="ins-chip-text">
                                          {evidence?.title || id}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="ins-inline-empty">
                                  暂无原题证据，可先做一次针对训练，或
                                  <button
                                    type="button"
                                    className="ins-link-btn"
                                    onClick={() => go('history')}
                                  >
                                    去补记
                                  </button>
                                  、
                                  <button
                                    type="button"
                                    className="ins-link-btn"
                                    onClick={() => go('coach')}
                                  >
                                    问教练
                                  </button>
                                  。
                                </span>
                              )}
                            </div>
                          </article>
                        );
                      })}

                    {tab === 'mistakes' &&
                      visibleMistakes.map((mistake, index) => {
                        const isOpen = expandedMistakes.has(mistake.name);
                        const inferredCount = mistake.evidence.filter((item) => item.inferred).length;
                        const explicitCount = mistake.evidence.length - inferredCount;
                        const evidenceSummary =
                          mistake.evidence.length === 0
                            ? { label: '暂无证据', tone: '' as BadgeTone }
                            : inferredCount === 0
                              ? { label: '明确记录', tone: 'green' as BadgeTone }
                              : explicitCount === 0
                                ? { label: '推测记录', tone: 'orange' as BadgeTone }
                                : {
                                    label: `含推测 · 明确 ${explicitCount}`,
                                    tone: 'orange' as BadgeTone,
                                  };

                        return (
                          <article className="ins-item ins-mistake" key={`${mistake.name}-${index}`}>
                            <div className="ins-mistake-head">
                              <div className="ins-mistake-title">
                                <div className="ins-chip-row">
                                  <h3>{mistake.name}</h3>
                                  <span className="badge">
                                    出现 {formatNumber(mistake.count)} 次
                                  </span>
                                  <span className={badgeClass(evidenceSummary.tone)}>
                                    {evidenceSummary.label}
                                  </span>
                                </div>
                                <span className="ins-small-meta">
                                  最近记录 {formatDate(mistake.recentAt)}
                                  {mistake.subsequent.length > 0
                                    ? ` · 已有 ${mistake.subsequent.length} 条后续`
                                    : ' · 暂无后续'}
                                </span>
                              </div>
                              <div className="ins-mistake-actions">
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => go('train', { tag: mistake.name })}
                                >
                                  去训练
                                </button>
                              </div>
                            </div>

                            <div className="ins-advice">
                              <span className="ins-label">建议</span>
                              <p className="ins-advice-text">
                                {mistake.advice.trim() || '暂无训练建议，可向教练询问下一步方向。'}
                              </p>
                            </div>

                            {isOpen && (
                              <div className="ins-details">
                                <div className="ins-detail-block">
                                  <div className="ins-detail-head">
                                    <span className="ins-label">原话与证据</span>
                                    {mistake.evidence.length > 0 && (
                                      <span className="ins-small-meta">
                                        共 {mistake.evidence.length} 条
                                      </span>
                                    )}
                                  </div>
                                  {mistake.evidence.length > 0 ? (
                                    <div className="ins-quote-list">
                                      {mistake.evidence.map((evidence, evidenceIndex) => (
                                        <blockquote
                                          className={`ins-quote${evidence.inferred ? ' inferred' : ''}`}
                                          key={`${evidence.practiceId}-${evidence.id}-${evidenceIndex}`}
                                        >
                                          <p className="ins-quote-text">
                                            {evidence.quote
                                              ? `“${evidence.quote}”`
                                              : '（未记录原话）'}
                                          </p>
                                          <div className="ins-quote-meta">
                                            <span
                                              className={badgeClass(
                                                evidence.inferred ? 'orange' : 'green',
                                              )}
                                            >
                                              {evidence.inferred ? '推测' : '明确记录'}
                                            </span>
                                            <span>{formatDate(evidence.at)}</span>
                                            <span className="mono">
                                              练习 #{evidence.practiceId}
                                            </span>
                                            {evidence.id && (
                                              <button
                                                type="button"
                                                className="ins-link-btn"
                                                onClick={() => go('problem', { id: evidence.id })}
                                              >
                                                回原题
                                              </button>
                                            )}
                                          </div>
                                        </blockquote>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="ins-inline-empty ins-inline-empty-box">
                                      <span>还没有记录原话证据，当前判断仅来自已有练习记录。</span>
                                      <button
                                        type="button"
                                        className="ins-link-btn"
                                        onClick={() => go('history')}
                                      >
                                        去补记
                                      </button>
                                      <button
                                        type="button"
                                        className="ins-link-btn"
                                        onClick={() =>
                                          go('coach', {
                                            prompt: `请帮我回顾「${mistake.name}」这个错误的原话和证据，并补充到教练记忆。`,
                                          })
                                        }
                                      >
                                        问教练
                                      </button>
                                    </div>
                                  )}
                                </div>

                                <div className="ins-detail-block">
                                  <div className="ins-detail-head">
                                    <span className="ins-label">后续是否改善</span>
                                    {mistake.subsequent.length > 0 && (
                                      <span className="badge">
                                        {mistake.subsequent.length} 条后续
                                      </span>
                                    )}
                                  </div>
                                  {mistake.subsequent.length > 0 ? (
                                    <ul className="ins-followup-list">
                                      {mistake.subsequent.map((item, itemIndex) => (
                                        <li key={`${item}-${itemIndex}`}>{followupText(item)}</li>
                                      ))}
                                    </ul>
                                  ) : (
                                    <div className="ins-inline-empty ins-inline-empty-box">
                                      <span>暂无后续记录，还不能判断是否改善。</span>
                                      <button
                                        type="button"
                                        className="ins-link-btn"
                                        onClick={() =>
                                          go('coach', {
                                            prompt: `请分析我的「${mistake.name}」错误最近有没有改善，并给出下一步训练建议。`,
                                          })
                                        }
                                      >
                                        问教练
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}

                            <div className="ins-mistake-foot">
                              <button
                                type="button"
                                className="btn ghost small"
                                aria-expanded={isOpen}
                                onClick={() => toggleMistake(mistake.name)}
                              >
                                {isOpen
                                  ? '收起证据与后续'
                                  : `查看原话与后续${mistake.evidence.length > 0 ? `（${mistake.evidence.length}）` : ''}`}
                              </button>
                            </div>
                          </article>
                        );
                      })}

                    {tab === 'memories' &&
                      visibleMemories.map((memory) => {
                        const isConfirming = confirmDeleteId === memory.id;
                        const isDeleting = deletingId === memory.id;
                        const hasText = memory.text.trim() !== '';

                        return (
                          <article
                            className="ins-item ins-memory"
                            key={memory.id}
                            aria-busy={isDeleting}
                          >
                            <div className="ins-memory-head">
                              <div className="ins-memory-meta">
                                <span className="ins-memory-date mono">
                                  {formatDateTime(memory.occurredAt)}
                                </span>
                                {memory.problemId ? (
                                  <button
                                    type="button"
                                    className="ins-problem-link"
                                    onClick={() => go('problem', { id: memory.problemId })}
                                    title="打开原题"
                                  >
                                    题目 <span className="mono">{memory.problemId}</span>
                                  </button>
                                ) : (
                                  <span className="ins-small-meta">题目未记录</span>
                                )}
                                {memory.canonicalId && memory.canonicalId !== memory.problemId && (
                                  <span className="ins-small-meta">
                                    规范题号 <span className="mono">{memory.canonicalId}</span>
                                  </span>
                                )}
                                <span className={badgeClass(ASSISTANCE_TONE[memory.assistance])}>
                                  {ASSISTANCE_LABEL[memory.assistance]}
                                </span>
                                <span className={badgeClass(OUTCOME_TONE[memory.outcome])}>
                                  {OUTCOME_LABEL[memory.outcome]}
                                </span>
                                <span className="ins-small-meta">
                                  {memory.minutes === null
                                    ? '未填耗时'
                                    : `自述 ${formatNumber(memory.minutes)} 分钟`}
                                </span>
                              </div>

                              <div className="ins-memory-actions">
                                {isConfirming ? (
                                  <>
                                    <span className="ins-confirm-text">确认删除？</span>
                                    <button
                                      type="button"
                                      className="btn danger small"
                                      disabled={isDeleting || loading}
                                      onClick={() => void deleteMemory(memory)}
                                    >
                                      {isDeleting ? '删除中…' : '确认删除'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn ghost small"
                                      disabled={isDeleting}
                                      onClick={() => {
                                        setConfirmDeleteId(null);
                                        setDeleteError(null);
                                      }}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="btn ghost small"
                                      disabled={deletingId !== null || loading}
                                      onClick={() => openEdit(memory)}
                                    >
                                      修正
                                    </button>
                                    <button
                                      type="button"
                                      className="btn danger small"
                                      disabled={deletingId !== null || loading}
                                      onClick={() => {
                                        setConfirmDeleteId(memory.id);
                                        setDeleteError(null);
                                      }}
                                    >
                                      删除
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>

                            {deleteError?.id === memory.id && (
                              <div className="ins-alert" role="alert">
                                {deleteError.message}
                              </div>
                            )}

                            <p
                              className={
                                hasText
                                  ? 'ins-memory-text'
                                  : 'ins-memory-text ins-memory-text-empty'
                              }
                            >
                              {hasText ? memory.text : '这条记忆还没有复盘内容，可点击“修正”补充。'}
                            </p>

                            {memory.insight.trim() && (
                              <div className="ins-memory-block">
                                <span className="ins-label">收获</span>
                                <p className="ins-memory-insight">{memory.insight}</p>
                              </div>
                            )}

                            {memory.mistakes.length > 0 && (
                              <div className="ins-memory-block">
                                <span className="ins-label">当时记录的错误</span>
                                <div className="ins-chip-row">
                                  {memory.mistakes.map((item, mistakeIndex) => (
                                    <span
                                      className="badge orange"
                                      key={`${item}-${mistakeIndex}`}
                                    >
                                      {item}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </article>
                        );
                      })}

                    {tab === 'coachMemories' &&
                      visibleCoachMemories.map((memory) => {
                        const isConfirming = confirmCoachMemDeleteId === memory.id;
                        const isDeleting = deletingCoachMemId === memory.id;
                        return (
                          <article
                            className="ins-item ins-memory"
                            key={memory.id}
                            aria-busy={isDeleting}
                          >
                            <div className="ins-memory-head">
                              <div className="ins-memory-meta">
                                <span className="ins-memory-date mono" title="记忆内容发生时间">
                                  发生于 {formatDateTime(memory.observedAt)}
                                </span>
                                {memory.updatedAt > memory.observedAt && (
                                  <span className="ins-small-meta">
                                    更新于 {formatDateTime(memory.updatedAt)}
                                  </span>
                                )}
                                <span className="badge blue">长期记忆</span>
                                <span className="muted">#{memory.id}</span>
                                {memory.localOnly && <span className="badge orange">旧版记录 · 仅本机</span>}
                                {memory.sourceProblemId && (
                                  <button
                                    type="button"
                                    className="ins-problem-link"
                                    onClick={() => go('problem', { id: memory.sourceProblemId! })}
                                    title="打开来源题目"
                                  >
                                    来源 <span className="mono">{memory.sourceProblemId}</span>
                                  </button>
                                )}
                                {memory.tags.map((tag) => (
                                  <span className="badge" key={tag}>{tag}</span>
                                ))}
                              </div>
                              <div className="ins-memory-actions">
                                {isConfirming ? (
                                  <>
                                    <span className="ins-confirm-text">确认删除？</span>
                                    <button
                                      type="button"
                                      className="btn danger small"
                                      disabled={isDeleting || loading}
                                      onClick={() => void deleteCoachMemory(memory)}
                                    >
                                      {isDeleting ? '删除中…' : '确认删除'}
                                    </button>
                                    <button
                                      type="button"
                                      className="btn ghost small"
                                      disabled={isDeleting}
                                      onClick={() => {
                                        setConfirmCoachMemDeleteId(null);
                                        setCoachMemDeleteError(null);
                                      }}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="btn ghost small"
                                      disabled={deletingCoachMemId !== null || loading}
                                      onClick={() => openCoachMemEdit(memory)}
                                    >
                                      编辑
                                    </button>
                                    <button
                                      type="button"
                                      className="btn danger small"
                                      disabled={deletingCoachMemId !== null || loading}
                                      onClick={() => {
                                        setConfirmCoachMemDeleteId(memory.id);
                                        setCoachMemDeleteError(null);
                                      }}
                                    >
                                      删除
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            {coachMemDeleteError?.id === memory.id && (
                              <div className="ins-alert" role="alert">
                                {coachMemDeleteError.message}
                              </div>
                            )}
                            <p className="ins-memory-text">{memory.content}</p>
                            {memory.sources.length > 0 && <div className="row">
                              <span className="ins-small-meta">原话来源</span>
                              {memory.sources.map(source => <SourceLink key={`${source.messageId}-${source.createdAt}`} source={source}/>)}
                            </div>}
                          </article>
                        );
                      })}
                  </div>

                  <Pager page={currentPage} totalPages={totalPages} onPage={changePage} />
                </>
              )}
            </div>
          </>
        )}
      </>
    );
  }

  return (
    <div className="ins-page">
      {header}
      {content}

      {draft && (
        <div
          className="overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving) closeEdit();
          }}
        >
          <div
            className="modal ins-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ins-edit-title"
          >
            <div className="ins-modal-head">
              <div>
                <h2 id="ins-edit-title">修正复盘记忆</h2>
                <p className="ins-modal-sub">
                  原记录：{formatDateTime(draft.practice.occurredAt)} ·{' '}
                  {ASSISTANCE_LABEL[draft.practice.assistance]} ·{' '}
                  {OUTCOME_LABEL[draft.practice.outcome]}
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeEdit}
                disabled={saving}
                aria-label="关闭修正窗口"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <form
              className="ins-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveEdit();
              }}
            >
              <div className="field">
                <label htmlFor="ins-edit-text">复盘内容</label>
                <textarea
                  id="ins-edit-text"
                  value={draft.text}
                  onChange={(event) =>
                    setDraft((current) =>
                      current ? { ...current, text: event.target.value } : current,
                    )
                  }
                  rows={5}
                  disabled={saving}
                  autoFocus
                  placeholder="写下这次练习的复盘内容"
                />
              </div>

              <div className="ins-form-grid">
                <div className="field">
                  <label htmlFor="ins-edit-problem">题号</label>
                  <input
                    id="ins-edit-problem"
                    type="text"
                    value={draft.problemId}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, problemId: event.target.value } : current,
                      )
                    }
                    disabled={saving}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="例如 CF1932A"
                  />
                </div>

                <div className="field">
                  <label htmlFor="ins-edit-assistance">帮助方式</label>
                  <select
                    id="ins-edit-assistance"
                    value={draft.assistance}
                    onChange={(event) =>
                      setDraft((current) =>
                        current
                          ? {
                              ...current,
                              assistance: event.target.value as Practice['assistance'],
                            }
                          : current,
                      )
                    }
                    disabled={saving}
                  >
                    {ASSISTANCE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="ins-edit-minutes">自述耗时（分钟）</label>
                  <input
                    id="ins-edit-minutes"
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    value={draft.minutes}
                    onChange={(event) =>
                      setDraft((current) =>
                        current ? { ...current, minutes: event.target.value } : current,
                      )
                    }
                    disabled={saving}
                    placeholder="留空为未记录"
                  />
                </div>
              </div>

              <p className="ins-modal-note">
                修改题号会把这则记忆关联到新的题目；耗时仅用于你的自述统计。
              </p>

              {formError && (
                <div className="ins-alert" role="alert">
                  {formError}
                </div>
              )}

              <div className="ins-modal-actions">
                <button type="button" className="btn ghost" onClick={closeEdit} disabled={saving}>
                  取消
                </button>
                <button type="submit" className="btn primary" disabled={saving}>
                  {saving ? '保存中…' : '保存修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {coachMemDraft && (
        <div
          className="overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingCoachMem) closeCoachMemEdit();
          }}
        >
          <div
            className="modal ins-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ins-coach-mem-title"
          >
            <div className="ins-modal-head">
              <div>
                <h2 id="ins-coach-mem-title">编辑长期记忆</h2>
                <p className="ins-modal-sub">
                  {coachMemDraft.memory.localOnly ? '保存后授权教练使用这条旧版记忆，并保留原有记录。' : '更正后将以你的修改为准，并保留原出处与发生日期。'}
                </p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={closeCoachMemEdit}
                disabled={savingCoachMem}
                aria-label="关闭编辑窗口"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <form
              className="ins-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveCoachMemEdit();
              }}
            >
              <div className="field">
                <label htmlFor="ins-coach-mem-content">
                  记忆内容
                </label>
                <textarea
                  id="ins-coach-mem-content"
                  value={coachMemDraft.content}
                  onChange={(event) =>
                    setCoachMemDraft((current) =>
                      current ? { ...current, content: event.target.value } : current,
                    )
                  }
                  rows={3}
                  disabled={savingCoachMem}
                  autoFocus
                />
              </div>
              <div className="field">
                <label htmlFor="ins-coach-mem-tags">标签（逗号分隔，最多 5 个）</label>
                <input
                  id="ins-coach-mem-tags"
                  type="text"
                  value={coachMemDraft.tags}
                  onChange={(event) =>
                    setCoachMemDraft((current) =>
                      current ? { ...current, tags: event.target.value } : current,
                    )
                  }
                  disabled={savingCoachMem}
                  placeholder="例如：二分查找，边界"
                />
              </div>
              {coachMemFormError && (
                <div className="ins-alert" role="alert">
                  {coachMemFormError}
                </div>
              )}
              <div className="ins-modal-actions">
                <button type="button" className="btn ghost" onClick={closeCoachMemEdit} disabled={savingCoachMem}>
                  取消
                </button>
                <button type="submit" className="btn primary" disabled={savingCoachMem}>
                  {savingCoachMem ? '保存中…' : '保存修改'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
