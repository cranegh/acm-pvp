// SPDX-License-Identifier: GPL-3.0-only
import type { AppContext } from '../shared/core';
import type { Platform } from '../shared/types';
import type { OfficialRating } from './api';

const invalidData = '官方评级数据格式不正确，请稍后重试';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseCodeforcesRatings(data: unknown, handle: string): OfficialRating[] {
  if (!isRecord(data) || data.status !== 'OK' || !Array.isArray(data.result)) {
    throw new Error(invalidData);
  }
  return data.result.map((row): OfficialRating => {
    if (!isRecord(row)) throw new Error(invalidData);
    const id = numberOrNull(row.contestId);
    const rank = numberOrNull(row.rank);
    const oldRating = numberOrNull(row.oldRating);
    const newRating = numberOrNull(row.newRating);
    const ratedAt = numberOrNull(row.ratingUpdateTimeSeconds);
    if (id === null || oldRating === null || newRating === null || ratedAt === null) {
      throw new Error(invalidData);
    }
    return {
      platform: 'codeforces',
      account: handle,
      contestId: String(id),
      contestName: typeof row.contestName === 'string' ? row.contestName : String(id),
      rank,
      oldRating,
      newRating,
      performance: null,
      ratedAt,
    };
  }).sort((a, b) => a.ratedAt - b.ratedAt);
}

export function parseAtCoderRatings(data: unknown, handle: string): OfficialRating[] {
  if (!Array.isArray(data)) throw new Error(invalidData);
  return data.filter((row) => isRecord(row) && row.IsRated === true).map((row): OfficialRating => {
    if (!isRecord(row)) throw new Error(invalidData);
    const screenName = row.ContestScreenName;
    const id = typeof screenName === 'string' ? screenName.split('.')[0] : '';
    const place = numberOrNull(row.Place);
    const oldRating = numberOrNull(row.OldRating);
    const newRating = numberOrNull(row.NewRating);
    const endTime = typeof row.EndTime === 'string' ? row.EndTime : '';
    const normalizedTime = endTime.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
    const milliseconds = Date.parse(normalizedTime);
    if (!id || place === null || oldRating === null || newRating === null || !Number.isFinite(milliseconds)) {
      throw new Error(invalidData);
    }
    return {
      platform: 'atcoder',
      account: handle,
      contestId: id,
      contestName: typeof row.ContestNameEn === 'string' && row.ContestNameEn
        ? row.ContestNameEn
        : id,
      rank: place,
      oldRating,
      newRating,
      performance: numberOrNull(row.Performance),
      innerPerformance: numberOrNull(row.InnerPerformance),
      ratedAt: Math.floor(milliseconds / 1000),
    };
  }).sort((a, b) => a.ratedAt - b.ratedAt);
}

export async function fetchRatings(
  ctx: AppContext,
  platform: Platform,
  handle: string,
): Promise<OfficialRating[]> {
  if (platform !== 'codeforces' && platform !== 'atcoder') return [];
  const url = platform === 'codeforces'
    ? `https://codeforces.com/api/user.rating?handle=${encodeURIComponent(handle)}`
    : `https://atcoder.jp/users/${encodeURIComponent(handle)}/history/json`;
  let data: unknown;
  try {
    const response = await ctx.fetch(url);
    if (!response.ok) throw new Error();
    data = await response.json();
  } catch {
    throw new Error('获取官方评级失败，请检查网络后重试');
  }
  return platform === 'codeforces'
    ? parseCodeforcesRatings(data, handle)
    : parseAtCoderRatings(data, handle);
}
