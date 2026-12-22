// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import type { OfficialRating } from '../../src/data/api'
import { baseline, officialHistory } from '../../src/vp/official'

const makeRow = (overrides: Partial<OfficialRating> = {}): OfficialRating => ({
  platform: 'atcoder',
  account: 'alice',
  contestId: 'abc350',
  contestName: 'AtCoder Beginner Contest 350',
  rank: 1200,
  ratedAt: 1713619200,
  oldRating: 800,
  newRating: 850,
  performance: 1100,
  ...overrides,
})

test('retains only AtCoder abc+digits contests', () => {
  const rows: OfficialRating[] = [
    makeRow({ contestId: 'abc001', ratedAt: 1 }),
    makeRow({ contestId: 'abc400', ratedAt: 2 }),
    makeRow({ platform: 'codeforces', contestId: 'abc300', ratedAt: 3 }),
    makeRow({ platform: 'luogu', contestId: 'abc301', ratedAt: 4 }),
    makeRow({ contestId: 'arc170', ratedAt: 5 }),
    makeRow({ contestId: 'agc066', ratedAt: 6 }),
    makeRow({ contestId: 'abc', ratedAt: 7 }),
    makeRow({ contestId: 'abc350a', ratedAt: 8 }),
    makeRow({ contestId: 'ABC351', ratedAt: 9 }),
  ]

  const result = officialHistory(rows)
  assert.deepEqual(
    result.map((r) => r.contestId),
    ['abc400', 'abc001'],
  )
})

test('deduplicates by account and contest keeping latest ratedAt', () => {
  const rows: OfficialRating[] = [
    makeRow({ account: 'alice', contestId: 'abc350', ratedAt: 100, newRating: 810 }),
    makeRow({ account: 'alice', contestId: 'abc350', ratedAt: 300, newRating: 890 }),
    makeRow({ account: 'alice', contestId: 'abc350', ratedAt: 200, newRating: 850 }),
    makeRow({ account: 'bob', contestId: 'abc350', ratedAt: 150, newRating: 920 }),
    makeRow({ account: 'a:b', contestId: 'abc351', ratedAt: 160 }),
    makeRow({ account: 'a', contestId: 'b:abc351', ratedAt: 170 }),
  ]

  const result = officialHistory(rows)
  assert.equal(result.length, 3)
  assert.deepEqual(
    result.map((r) => ({ id: r.id, after: r.after, ratedAt: r.ratedAt })),
    [
      { id: 'official:atcoder:alice:abc350', after: 890, ratedAt: 300 },
      { id: 'official:atcoder:a:b:abc351', after: 850, ratedAt: 160 },
      { id: 'official:atcoder:bob:abc350', after: 920, ratedAt: 150 },
    ],
  )
})

test('maps fields, preserves zeros and nulls, sorts newest-first, omits virtual start time', () => {
  const rows: OfficialRating[] = [
    makeRow({
      account: 'zero',
      contestId: 'abc100',
      contestName: 'ABC 100',
      rank: 0,
      ratedAt: 0,
      oldRating: 0,
      newRating: 0,
      performance: 0,
    }),
    makeRow({
      account: 'nulls',
      contestId: 'abc200',
      contestName: 'ABC 200',
      rank: null,
      ratedAt: 500,
      oldRating: 1000,
      newRating: 970,
      performance: null,
    }),
  ]

  const result = officialHistory(rows)
  assert.deepEqual(result, [
    {
      id: 'official:atcoder:nulls:abc200',
      name: 'ABC 200',
      platform: 'atcoder',
      contestId: 'abc200',
      account: 'nulls',
      ratedAt: 500,
      rank: null,
      performance: null,
      before: 1000,
      after: 970,
      delta: -30,
      url: 'https://atcoder.jp/contests/abc200',
    },
    {
      id: 'official:atcoder:zero:abc100',
      name: 'ABC 100',
      platform: 'atcoder',
      contestId: 'abc100',
      account: 'zero',
      ratedAt: 0,
      rank: 0,
      performance: 0,
      before: 0,
      after: 0,
      delta: 0,
      url: 'https://atcoder.jp/contests/abc100',
    },
  ])

  for (const item of result) {
    assert.equal('startTime' in item, false)
    assert.equal('startedAt' in item, false)
  }
})

test('handles empty input', () => {
  assert.deepEqual(officialHistory([]), [])
})

test('baseline throws friendly error on corrupted JSON in data_meta', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE data_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.prepare('INSERT INTO data_meta(key,value) VALUES(?,?)').run('ranking-v1:atcoder:alice', '{broken')

  assert.throws(() => baseline(db, 'atcoder', 'alice'), { message: '训练分起点数据无效。' })
})
