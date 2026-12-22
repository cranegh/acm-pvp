// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import type { AppContext } from '../../src/shared/core'
import type { DataApi } from '../../src/data/api'
import {
  VP_DURATION_OPTIONS,
  defaultDurationMinutes,
  formatDurationOption,
  normalizeDurationMinutes,
  vpDurationOptions,
} from '../../src/vp/duration'
import { suggest } from '../../src/vp/suggest'

const mockCtx = {
  fetch: async () => {
    throw new Error('offline')
  },
} as unknown as AppContext

const mockData = {
  snapshot: () => ({
    problems: [],
    submissions: [],
    practices: [],
    ratings: [],
  }),
} as unknown as DataApi

const budgets = [100, 120, 135, 150, 180]

test('两站均使用相同时长上限并集，切站时保留所有合法选项', () => {
  for (const platform of ['codeforces', 'atcoder'] as const) {
    assert.deepEqual(vpDurationOptions(platform), budgets)
    assert.deepEqual(VP_DURATION_OPTIONS[platform], budgets)
    for (const minutes of budgets) {
      assert.equal(normalizeDurationMinutes(platform, minutes), minutes)
    }
  }
})

test('defaultDurationMinutes 返回各平台默认时长', () => {
  assert.equal(defaultDurationMinutes('codeforces'), 120)
  assert.equal(defaultDurationMinutes('atcoder'), 100)
})

test('只有不在并集内的时长才回退到该站默认值', () => {
  for (const bad of [NaN, Infinity, -1, 30, 60, 90, 240]) {
    assert.equal(normalizeDurationMinutes('codeforces', bad), 120)
    assert.equal(normalizeDurationMinutes('atcoder', bad), 100)
  }
})

test('formatDurationOption 与现有格式风格一致', () => {
  assert.equal(formatDurationOption(100), '100 分钟')
  assert.equal(formatDurationOption(120), '2 小时')
  assert.equal(formatDurationOption(135), '135 分钟')
  assert.equal(formatDurationOption(150), '150 分钟')
  assert.equal(formatDurationOption(180), '3 小时')
})

test('时长为上限，指定单站找不到符合条件的原赛时保留空结果', async () => {
  for (const platform of ['codeforces', 'atcoder'] as const) {
    for (const minutes of budgets) {
      const rec = await suggest(mockCtx, mockData, { platform, minutes }, [], [])
      if (platform === 'codeforces' && minutes === 100) {
        assert.equal(rec, null)
      } else {
        assert.ok(rec)
        assert.equal(rec.platform, platform)
        assert.ok(rec.durationSeconds <= minutes * 60)
      }
    }
  }
  assert.equal((await suggest(mockCtx, mockData, { minutes: 100 }, [], []))?.platform, 'atcoder')
})

test('在线赛程按秒检查时长上限，排除已推荐的比赛后不跨站补位', async () => {
  const ctx = {
    fetch: async () => Response.json({
      status: 'OK',
      result: [7200, 7201].map((durationSeconds, index) => ({
        id: 1234 + index, type: 'CF', phase: 'FINISHED', name: 'Codeforces Round 123 (Div. 2)',
        startTimeSeconds: 1700000000, durationSeconds,
      })),
    }),
  } as unknown as AppContext
  const input = { platform: 'codeforces' as const, minutes: 120 }
  const first = await suggest(ctx, mockData, input, [], [])
  assert.equal(first?.contestId, '1234')
  const next = await suggest(ctx, mockData, { ...input, exclude: [first.contestId] }, [], [])
  assert.equal(next, null)
  const larger = await suggest(ctx, mockData, { ...input, minutes: 135, exclude: [first.contestId] }, [], [])
  assert.equal(larger?.contestId, '1235')
})
