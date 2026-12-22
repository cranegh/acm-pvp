// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { ratingBand, ratingBands } from '../../src/vp/rating'

test('Codeforces 边界分数映射准确', () => {
  const cases: Array<[number, string, string, string, boolean]> = [
    [-10, 'Newbie', 'Newbie', 'rate-gray', false],
    [0, 'Newbie', 'Newbie', 'rate-gray', false],
    [1199, 'Newbie', 'Newbie', 'rate-gray', false],
    [1199.9, 'Newbie', 'Newbie', 'rate-gray', false],
    [1200, 'Pupil', 'Pupil', 'rate-green', false],
    [1399, 'Pupil', 'Pupil', 'rate-green', false],
    [1400, 'Specialist', 'Specialist', 'rate-cyan', false],
    [1599, 'Specialist', 'Specialist', 'rate-cyan', false],
    [1600, 'Expert', 'Expert', 'rate-blue', false],
    [1899, 'Expert', 'Expert', 'rate-blue', false],
    [1900, 'Candidate Master', 'CM', 'rate-violet', false],
    [2099, 'Candidate Master', 'CM', 'rate-violet', false],
    [2100, 'Master', 'Master', 'rate-orange', false],
    [2299, 'Master', 'Master', 'rate-orange', false],
    [2300, 'International Master', 'IM', 'rate-orange', false],
    [2399, 'International Master', 'IM', 'rate-orange', false],
    [2400, 'Grandmaster', 'GM', 'rate-red', false],
    [2599, 'Grandmaster', 'GM', 'rate-red', false],
    [2600, 'International Grandmaster', 'IGM', 'rate-red', false],
    [2999, 'International Grandmaster', 'IGM', 'rate-red', false],
    [3000, 'Legendary Grandmaster', 'LGM', 'rate-legendary', true],
    [3800, 'Legendary Grandmaster', 'LGM', 'rate-legendary', true],
  ]

  for (const [rating, name, shortName, className, legendary] of cases) {
    const band = ratingBand('codeforces', rating)
    assert.ok(band, `expected band for CF ${rating}`)
    assert.equal(band.name, name, `CF ${rating} name`)
    assert.equal(band.shortName, shortName, `CF ${rating} shortName`)
    assert.equal(band.className, className, `CF ${rating} className`)
    assert.equal(Boolean(band.legendary), legendary, `CF ${rating} legendary`)
  }
})

test('AtCoder 边界分数映射准确', () => {
  const cases: Array<[number, string, string]> = [
    [0, '灰', 'rate-gray'],
    [399, '灰', 'rate-gray'],
    [400, '棕', 'rate-brown'],
    [799, '棕', 'rate-brown'],
    [800, '绿', 'rate-green'],
    [1199, '绿', 'rate-green'],
    [1200, '青', 'rate-cyan'],
    [1599, '青', 'rate-cyan'],
    [1600, '蓝', 'rate-blue'],
    [1999, '蓝', 'rate-blue'],
    [2000, '黄', 'rate-yellow'],
    [2399, '黄', 'rate-yellow'],
    [2400, '橙', 'rate-orange'],
    [2799, '橙', 'rate-orange'],
    [2800, '红', 'rate-red'],
    [4000, '红', 'rate-red'],
  ]

  for (const [rating, name, className] of cases) {
    const band = ratingBand('atcoder', rating)
    assert.ok(band, `expected band for AtCoder ${rating}`)
    assert.equal(band.name, name, `AtCoder ${rating} name`)
    assert.equal(band.shortName, name, `AtCoder ${rating} shortName`)
    assert.equal(band.className, className, `AtCoder ${rating} className`)
    assert.equal(Boolean(band.legendary), false, `AtCoder ${rating} legendary`)
  }
})

test('无效分数返回 null', () => {
  for (const platform of ['codeforces', 'atcoder'] as const) {
    assert.equal(ratingBand(platform, null), null)
    assert.equal(ratingBand(platform, undefined), null)
    assert.equal(ratingBand(platform, Number.NaN), null)
    assert.equal(ratingBand(platform, Number.POSITIVE_INFINITY), null)
    assert.equal(ratingBand(platform, Number.NEGATIVE_INFINITY), null)
  }
})

test('ratingBands 顺序连续且互不重叠', () => {
  for (const platform of ['codeforces', 'atcoder'] as const) {
    const bands = ratingBands(platform)
    assert.ok(bands.length > 0)
    assert.equal(bands[0].min, -Infinity)
    assert.equal(bands[bands.length - 1].max, Infinity)
    for (let i = 0; i < bands.length; i++) {
      assert.ok(bands[i].min <= bands[i].max)
      if (i > 0) {
        assert.equal(bands[i].min, bands[i - 1].max + 1, `${platform} gap/overlap at index ${i}`)
      }
    }
  }
})
