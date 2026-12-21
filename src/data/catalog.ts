// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core';
import type { Platform } from '../shared/types';
import type { Problem } from './api';
import { asProblem, problemRef } from './identity';

const CODEFORCES_URL = 'https://codeforces.com/api/problemset.problems';
const ATCODER_PROBLEMS_URL = 'https://kenkoooo.com/atcoder/resources/problems.json';
const ATCODER_MODELS_URL = 'https://kenkoooo.com/atcoder/resources/problem-models.json';
const LUOGU_TAGS_URL = 'https://www.luogu.com.cn/_lfe/tags';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function pageNumber(page: number): number {
  return Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
}

async function requestJson(ctx: AppContext, url: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await ctx.fetch(url, init);
  } catch {
    throw new Error('目录请求失败，请稍后重试。');
  }
  if (!response.ok) {
    throw new Error(`目录请求失败（HTTP ${response.status}）。`);
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error('目录响应格式无效。');
  }
}

export function parseCodeforcesCatalog(payload: unknown): Problem[] {
  if (!isRecord(payload) || payload.status !== 'OK' || !isRecord(payload.result)) {
    throw new Error('Codeforces 目录响应格式无效。');
  }
  const rawProblems = payload.result.problems;
  if (!Array.isArray(rawProblems)) {
    throw new Error('Codeforces 目录缺少题目列表。');
  }

  const problems: Problem[] = [];
  for (const raw of rawProblems) {
    if (!isRecord(raw)) continue;
    const contestId = finiteNumber(raw.contestId);
    const index = nonEmptyString(raw.index);
    const title = nonEmptyString(raw.name);
    if (contestId === null || !Number.isInteger(contestId) || !index || !title) continue;

    const ref = problemRef('codeforces', String(contestId)+index, String(contestId));
    if (!ref) continue;
    const rating = finiteNumber(raw.rating);
    const tags = Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === 'string')
      : [];
    problems.push(asProblem(ref, title, rating, tags));
  }
  return problems;
}

function parseAtcoderModels(payload: unknown): Map<string, number> {
  const models = new Map<string, number>();
  if (!isRecord(payload)) return models;
  for (const [id, value] of Object.entries(payload)) {
    if (!isRecord(value)) continue;
    const rawDifficulty = finiteNumber(value.difficulty);
    if (rawDifficulty === null) continue;
    models.set(id, rawDifficulty < 400 ? Math.round(400*Math.exp(rawDifficulty/400 - 1)) : rawDifficulty);
  }
  return models;
}

export function parseAtcoderCatalog(
  payload: unknown,
  modelsPayload?: unknown,
): Problem[] {
  if (!Array.isArray(payload)) {
    throw new Error('AtCoder 目录响应格式无效。');
  }
  const models = parseAtcoderModels(modelsPayload);
  const problems: Problem[] = [];

  for (const raw of payload) {
    if (!isRecord(raw)) continue;
    const id = nonEmptyString(raw.id);
    const contestId = nonEmptyString(raw.contest_id);
    const title = nonEmptyString(raw.title) ?? nonEmptyString(raw.name);
    if (!id || !contestId || !title) continue;

    const ref = problemRef('atcoder', id, contestId);
    if (!ref) continue;
    problems.push(asProblem(ref, title, models.get(id) ?? null, []));
  }
  return problems;
}

export function parseLuoguTags(payload: unknown): Map<number, string> {
  const tags = new Map<number, string>();

  const visit = (value: unknown, depth: number): void => {
    if (depth > 6 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const record = value as UnknownRecord;
    const id = finiteNumber(record.id);
    const name = nonEmptyString(record.name);
    if (id !== null && Number.isInteger(id) && name) tags.set(id, name);

    for (const [key, child] of Object.entries(record)) {
      if (/^\d+$/.test(key) && typeof child === 'string' && child.trim()) {
        tags.set(Number(key), child.trim());
      } else if (child !== null && typeof child === 'object') {
        visit(child, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return tags;
}

export function parseLuoguCatalog(
  payload: unknown,
  tagNames: ReadonlyMap<number, string> = new Map<number, string>(),
): { items: Problem[]; count: number; perPage: number } {
  if (!isRecord(payload) || payload.status !== 200 || !isRecord(payload.data)) {
    throw new Error('洛谷目录响应格式无效。');
  }
  const rawProblems = payload.data.problems;
  if (!isRecord(rawProblems) || !Array.isArray(rawProblems.result)) {
    throw new Error('洛谷目录缺少题目列表。');
  }
  const count = finiteNumber(rawProblems.count);
  const perPage = finiteNumber(rawProblems.perPage);
  if (count === null || count < 0 || perPage === null || perPage <= 0) {
    throw new Error('洛谷目录分页信息无效。');
  }

  const items: Problem[] = [];
  for (const raw of rawProblems.result) {
    if (!isRecord(raw)) continue;
    const pid = nonEmptyString(raw.pid);
    const title = nonEmptyString(raw.name);
    if (!pid || !title) continue;

    const ref = problemRef('luogu', pid);
    if (!ref) continue;
    const rawDifficulty = finiteNumber(raw.difficulty);
    const tags = Array.isArray(raw.tags)
      ? raw.tags
          .filter((tag): tag is number => typeof tag === 'number' && Number.isInteger(tag))
          .map((tag) => tagNames.get(tag))
          .filter((tag): tag is string => tag !== undefined)
      : [];
    items.push(asProblem(ref, title, rawDifficulty || null, tags));
  }
  return { items, count: Math.floor(count), perPage: Math.floor(perPage) };
}

let cachedLuoguTags: Map<number, string> | null = null;

export async function getLuoguTags(ctx: AppContext): Promise<Map<number, string>> {
  if (cachedLuoguTags) return new Map(cachedLuoguTags);
  try {
    const payload = await requestJson(ctx, LUOGU_TAGS_URL, {
      method: 'GET',
      headers: { 'x-lentille-request': 'content-only' },
    });
    const tags = parseLuoguTags(payload);
    cachedLuoguTags = tags;
    return new Map(tags);
  } catch {
    return new Map();
  }
}

export async function fetchCatalog(
  ctx: AppContext,
  platform: Platform,
  page = 1,
): Promise<{ items: Problem[]; nextPage: number | null }> {
  const currentPage = pageNumber(page);

  if (platform === 'codeforces') {
    const payload = await requestJson(ctx, CODEFORCES_URL);
    return {items:parseCodeforcesCatalog(payload),nextPage:null};
  }

  if (platform === 'atcoder') {
    const payload = await requestJson(ctx, ATCODER_PROBLEMS_URL);
    let modelsPayload: unknown;
    try {
      modelsPayload = await requestJson(ctx, ATCODER_MODELS_URL);
    } catch {
      modelsPayload = undefined;
    }
    return {items:parseAtcoderCatalog(payload, modelsPayload),nextPage:null};
  }

  if (platform === 'luogu') {
    const [payload, tagNames] = await Promise.all([
      requestJson(
        ctx,
        `https://www.luogu.com.cn/problem/list?page=${currentPage}`,
        { method: 'GET', headers: { 'x-lentille-request': 'content-only' } },
      ),
      getLuoguTags(ctx),
    ]);
    const parsed = parseLuoguCatalog(payload, tagNames);
    const start = (currentPage - 1) * parsed.perPage;
    return {
      items: parsed.items,
      nextPage: start + parsed.perPage < parsed.count ? currentPage + 1 : null,
    };
  }

  throw new Error('不支持的平台。');
}
