// SPDX-License-Identifier: GPL-3.0-only
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, json } from '../fixture'
import { asProblem, requireProblem } from '../../src/data/identity'
import { difficultyBand, difficultyBands } from '../../src/coach/difficulty'
import type { Platform } from '../../src/shared/types'

type Candidate = { id: string; title: string; difficulty: number | null }
const problem = (id: string, difficulty: number | null) => asProblem(requireProblem(id), id, difficulty)
const result = (ids: string[], minutes: number[] = []) => JSON.stringify({
  items: ids.map((id, index) => ({ id, minutes: minutes[index] ?? 30, reason: '训练', focus: '验证' })),
})

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
} {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function setup(t: TestContext) {
  const f = fixture(t)
  const pools: Candidate[][] = []
  f.ctx.model.isConfigured = () => true
  f.ctx.model.run = async req => {
    const { candidates, count } = JSON.parse(req.messages.at(-1)!.content) as { candidates: Candidate[]; count: number }
    pools.push(candidates)
    return result(candidates.slice(0, count).map(p => p.id))
  }
  const ids = () => pools.at(-1)?.map(p => p.id).sort()
  return { ...f, pools, ids }
}

test('跨站同步仅收录目录返回的精确题号，补记、已删除补记、其他账号的提交和样例均不扩大候选池', async t => {
  const { data, coach, ctx, store, db, pools, ids } = setup(t)
  const note = data.savePractice({ problemId: 'CF2899A', text: '只补记' })
  data.deletePractice({ id: note.id })
  data.savePractice({ problemId: 'P9876', text: '未同步的补记' })
  store.ingest('other', [{
    ...problem('ABC388D', 450), externalId: 'one', verdict: 'AC', language: 'c++',
    submittedAt: 1720000000, participantType: null, startTimeSeconds: null, relativeTimeSeconds: null,
  }])
  // A timestamp from an older database cannot establish the provenance of any individual row.
  db.exec("INSERT INTO sync_catalog(platform,updated_at,next_page) VALUES('luogu',1000,23)")
  assert.ok(data.status().every(s => s.catalogAt === null && s.catalogSize === 0))
  for (const platform of [undefined, 'codeforces', 'luogu', 'atcoder'] as const) {
    await assert.rejects(coach.recommend({ platform }), /同步/)
  }
  assert.equal(pools.length, 0)

  const seenUrls: string[] = []
  ctx.fetch = async url => {
    seenUrls.push(url)
    if (url.includes('problemset.problems')) return json({ status: 'OK', result: {
      problems: [{ contestId: 4, index: 'A', name: '同步的 Watermelon', rating: 800 }],
    } })
    if (url.includes('problem-models.json')) return json({ abc300_d: { difficulty: 610 } })
    if (url.includes('problems.json')) return json([{ id: 'abc300_d', contest_id: 'abc300', title: '同步的 D' }])
    if (url.includes('problem/list')) return json({ status: 200, data: {
      problems: { result: [{ pid: 'P1001', name: '同步的 P1001', difficulty: 1 }], count: 1, perPage: 50 },
    } })
    return json({})
  }
  const expected: string[] = []
  for (const [platform, id] of [
    ['codeforces', 'codeforces/4A'], ['atcoder', 'atcoder/abc300_d'], ['luogu', 'luogu/P1001'],
  ] as const) {
    await assert.rejects(coach.recommend({ platform }), /同步/)
    const status = await data.syncCatalog({ platform })
    assert.equal(status.catalogError, null)
    assert.equal(status.catalogSize, 1)
    assert.ok(status.catalogAt)
    expected.push(id)
    const one = await coach.recommend({ platform, blind: false })
    assert.equal(one.items[0].id, id)
    assert.match(one.items[0].title, /同步的/)
    await coach.recommend({ blind: false })
    assert.deepEqual(ids(), expected.sort())
  }
  assert.ok(seenUrls.some(url => url.endsWith('problem/list?page=1')))
})

test('目录返回空列表或无可识别题目时不标记同步成功，不把占位数据当成题库', async t => {
  const { data, coach, ctx, pools } = setup(t)
  ctx.fetch = async url => {
    if (url.includes('problemset.problems')) return json({ status: 'OK', result: { problems: [{}] } })
    if (url.includes('problem/list')) return json({ status: 200, data: {
      problems: { result: [], count: 100, perPage: 50 },
    } })
    return json([])
  }
  for (const platform of ['codeforces', 'atcoder', 'luogu'] as const) {
    const status = await data.syncCatalog({ platform })
    assert.ok(status.catalogError, platform)
    assert.equal(status.catalogAt, null)
    assert.equal(status.catalogSize, 0)
    await assert.rejects(coach.recommend({ platform }), /同步/)
  }
  assert.equal(pools.length, 0)
})

test('镜像可按本平台难度选取，全站按原题去重，短别名、镜像和链接双向排除', async t => {
  const { coach, store, ids, pools } = setup(t)
  store.catalog([
    problem('CF4A', 800), problem('luogu/CF4A', 2),
    problem('ABC300D', 550), problem('luogu/AT_abc300_d', 3),
  ])
  const all = await coach.recommend({ count: 2, blind: false })
  assert.equal(new Set(all.items.map(item => requireProblem(item.id).canonicalId)).size, 2)
  assert.equal(pools.at(-1)?.length, 2)
  const mirror = await coach.recommend({ platform: 'luogu', min: 2, max: 2, blind: false })
  assert.equal(mirror.items[0].id, 'luogu/CF4A')
  for (const excludeIds of [
    ['4a', 'ABC300 D'], ['cf4a', 'AT_abc300_d'], ['luogu/CF4A', 'luogu/AT_abc300_d'],
    ['https://www.luogu.com.cn/problem/CF4A', 'https://atcoder.jp/contests/abc300/tasks/abc300_d'],
  ]) {
    await assert.rejects(coach.recommend({ excludeIds }), /排除/)
    for (const sourceId of ['codeforces/4A', 'luogu/CF4A', 'atcoder/abc300_d', 'luogu/AT_abc300_d']) {
      await assert.rejects(coach.recommend({ sourceId, excludeIds }), /排除/)
    }
  }
  assert.deepEqual(ids(), ['luogu/CF4A'])
  assert.equal(pools.length, 2)
})

test('通用难度根据各站分界值筛选，简单档覆盖三站，未评级题仍可不限难度选取', async t => {
  const { coach, store, ids } = setup(t)
  const boundaries: Record<Platform, number[]> = {
    codeforces: [800, 1000, 1300, 1700, 2100],
    atcoder: [0, 400, 800, 1200, 1600],
    luogu: [1, 2, 3, 4, 5],
  }
  for (const platform of ['codeforces', 'atcoder', 'luogu'] as const) {
    boundaries[platform].forEach((min, index) => {
      assert.equal(difficultyBand(platform, min), difficultyBands[index])
      if (index > 0) assert.equal(difficultyBand(platform, min - 1), difficultyBands[index - 1])
    })
  }
  store.catalog([
    problem('CF1991A', 900), problem('CF1991B', 1200), problem('CF1991C', 1300),
    problem('ABC388A', 399), problem('ABC388B', 400), problem('ABC388C', 800),
    problem('P8101', 1), problem('P8102', 2), problem('P8103', 3), problem('P8104', null),
  ])
  await coach.recommend({ band: '简单', count: 3, blind: false })
  assert.deepEqual(ids(), ['atcoder/abc388_b', 'codeforces/1991B', 'luogu/P8102'])
  await coach.recommend({ platform: 'luogu', blind: false })
  assert.ok(ids()?.includes('luogu/P8104'))
})

test('模型等待期间原题或镜像新增补记、提交都使整单失效', async t => {
  for (const action of ['practice', 'submission'] as const) {
    const { ctx, coach, data, store } = setup(t)
    store.catalog([problem('CF1900A', 1000), problem('CF1900B', 1200)])
    const pending = deferred<string>()
    ctx.model.run = async () => pending.promise
    const selection = coach.recommend({ count: 2, blind: false })
    if (action === 'practice') data.savePractice({ problemId: 'luogu/CF1900B', text: '已经看过' })
    else store.ingest('', [{
      ...problem('CF1900A', 1000), externalId: 'one', verdict: 'WRONG_ANSWER', language: 'c++',
      submittedAt: 1720000000, participantType: null, startTimeSeconds: null, relativeTimeSeconds: null,
    }])
    pending.resolve(result(['codeforces/1900A', 'codeforces/1900B']))
    await assert.rejects(selection, /记录已变化/)
    assert.equal(coach.sessions().length, 0)
  }
})

test('无效分钟数、求和溢出和模型失败不写入训练单，正常权重分配保证正整数与预算', async t => {
  const { ctx, coach, store, db } = setup(t)
  const ids = ['codeforces/1900A', 'codeforces/1900B']
  store.catalog(ids.map(id => problem(id, 1000)))
  for (const minutes of [Infinity, 1e308, Number.MAX_SAFE_INTEGER + 1, 0, 0.5]) {
    await assert.rejects(coach.recommend({ minutes }), /minutes/)
  }
  for (const values of [[1e308, 1e308], [Number.MAX_SAFE_INTEGER, 1], [30, 2.5], [1, 0]]) {
    ctx.model.run = async () => result(ids, values)
    await assert.rejects(coach.recommend({ count: 2 }), /时长/)
  }
  ctx.model.run = async () => { throw new Error('模拟断线') }
  await assert.rejects(coach.recommend({ count: 2 }), /模拟断线/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM coach_sets').get()?.n, 0)
  ctx.model.run = async () => result(ids, [Number.MAX_SAFE_INTEGER - 1, 1])
  const set = await coach.recommend({ count: 2, minutes: 31 })
  assert.deepEqual(set.items.map(item => item.minutes), [30, 1])
  assert.deepEqual(coach.sessions()[0].items.map(item => item.minutes), [30, 1])
})
