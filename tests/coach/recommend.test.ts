import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fixture} from '../fixture'
import {asProblem, requireProblem} from '../../src/data/identity'
import type {Problem} from '../../src/data/api'
import type {Account} from '../../src/shared/types'

function makeProblem(rawId: string, title: string, difficulty: number | null, tags: string[]): Problem {
  return asProblem(requireProblem(rawId), title, difficulty, tags)
}

function seedRichCfCatalog(store: ReturnType<typeof fixture>['store']): {
  weakIds: string[]
  stretchIds: string[]
  exploreIds: string[]
  allIds: string[]
} {
  const problems: Problem[] = []
  const weakIds: string[] = []
  const stretchIds: string[] = []
  const exploreIds: string[] = []

  // 20 weakness problems tagged 二分查找 around difficulty 1100-1300
  for (let i = 0; i < 20; i++) {
    const id = `CF${1900 + i}A`
    const p = makeProblem(id, `Binary Search Weak ${i}`, 1100 + (i % 3) * 100, ['二分查找'])
    problems.push(p)
    weakIds.push(p.id)
  }

  // 15 stretch problems in 1200-1400 with distinct non-weak tag (实施/数学)
  for (let i = 0; i < 15; i++) {
    const id = `CF${1920 + i}B`
    const p = makeProblem(id, `Stretch Math ${i}`, 1200 + (i % 3) * 100, ['数学'])
    problems.push(p)
    stretchIds.push(p.id)
  }

  // 12 explore problems across rarely-practiced tags at difficulty 1200
  const exploreTags = ['图论', '树', '贪心', '构造', '动态规划', '字符串', '并查集', '双指针', '差分', '枚举', '位运算', '几何']
  for (let i = 0; i < exploreTags.length; i++) {
    const id = `CF${1940 + i}C`
    const p = makeProblem(id, `Explore ${exploreTags[i]}`, 1200, [exploreTags[i]])
    problems.push(p)
    exploreIds.push(p.id)
  }

  store.catalog(problems)
  return {
    weakIds,
    stretchIds,
    exploreIds,
    allIds: [...weakIds, ...stretchIds, ...exploreIds],
  }
}

interface ModelPayload {
  count: number
  totalMinutes: number
  filters: { platform: string | null; tag: string | null; min: number | null; max: number | null; preference: string | null }
  profileSummary: {
    levels: Record<string, { value: number; basis: string } | undefined>
    weakTopics: { tag: string; priority: number; state: string }[]
    independent: number
    assisted: number
    medianMinutes: number | null
  }
  mistakePatterns: { name: string; quote: string; count: number; advice: string }[]
  coachMemories: { content: string; tags: string[] }[]
  recentVp: string[]
  candidates: { id: string; title: string; platform: string; difficulty: number | null; tags: string[]; bucket: string }[]
}

function capturePayload(raw: string): ModelPayload {
  return JSON.parse(raw) as ModelPayload
}

test('未配置模型时普通推荐报错，但 sourceId 原题重做仍以 local 模式成功', async t => {
  const {coach} = fixture(t)
  await assert.rejects(() => coach.recommend({}), /配置模型/)
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 2}), /配置模型/)

  const retest = await coach.recommend({sourceId: 'codeforces/4A', blind: true})
  assert.equal(retest.mode, 'local')
  assert.equal(retest.blind, true)
  assert.equal(retest.items.length, 1)
  assert.equal(retest.items[0].id, 'codeforces/4A')
})

test('仅含内置示例题时拒绝个性化选题并提示同步真实题库', async t => {
  const {coach, ctx} = fixture(t)
  ctx.model.isConfigured = () => true
  let called = false
  ctx.model.run = async () => {
    called = true
    return '{"items":[]}'
  }

  await assert.rejects(() => coach.recommend({platform: 'codeforces'}), /内置示例题|同步真实题库/)
  assert.equal(called, false)
})

test('空题库与空站别分别给出明确的同步提示错误', async t => {
  const {coach, ctx, db} = fixture(t)
  ctx.model.isConfigured = () => true
  let called = false
  ctx.model.run = async () => {
    called = true
    return '{"items":[]}'
  }

  // Empty station (remove only codeforces problems)
  db.exec("DELETE FROM data_problems WHERE platform = 'codeforces'")
  await assert.rejects(() => coach.recommend({platform: 'codeforces'}), /该站题库为空|同步题库/)

  // Empty catalog entirely
  db.exec('DELETE FROM data_problems')
  await assert.rejects(() => coach.recommend({}), /题库为空|同步题库/)
  assert.equal(called, false)
})

test('真实题库三桶召回、上下文注入与模型选题结果规整', async t => {
  const account: Account = {platform: 'codeforces', handle: 'alice', hasCookie: false}
  const {coach, ctx, data, store, db} = fixture(t, [account])
  seedRichCfCatalog(store)

  // Seed a solved submission, a submitted-only problem, a noted problem, and an excluded problem
  const nowSec = Math.floor(Date.now() / 1000)
  const solvedProblem = makeProblem('CF1850A', 'Already Solved', 1200, ['二分查找'])
  const triedProblem = makeProblem('CF1851A', 'Already Tried', 1200, ['二分查找'])
  const notedProblem = makeProblem('CF1852A', 'Already Noted', 1200, ['二分查找'])
  const excludedProblem = makeProblem('CF1900A', 'Binary Search Weak 0', 1100, ['二分查找'])
  store.catalog([solvedProblem, triedProblem, notedProblem])

  store.ingest('alice', [
    {
      platform: 'codeforces',
      key: '1850A',
      contestId: '1850',
      title: 'Already Solved',
      tags: ['二分查找'],
      difficulty: 1200,
      externalId: 'sub-1',
      verdict: 'OK',
      submittedAt: nowSec - 3600,
      language: 'C++',
      url: 'https://codeforces.com/contest/1850/submission/1',
      participantType: 'PRACTICE',
      startTimeSeconds: null,
      relativeTimeSeconds: null,
    },
    {
      platform: 'codeforces',
      key: '1851A',
      contestId: '1851',
      title: 'Already Tried',
      tags: ['二分查找'],
      difficulty: 1200,
      externalId: 'sub-2',
      verdict: 'WRONG_ANSWER',
      submittedAt: nowSec - 1800,
      language: 'C++',
      url: 'https://codeforces.com/contest/1851/submission/2',
      participantType: 'PRACTICE',
      startTimeSeconds: null,
      relativeTimeSeconds: null,
    },
  ])

  // Record a practice note with mistake pattern for 二分边界
  data.savePractice({
    problemId: 'CF1852A',
    text: '二分边界总是少减一导致死循环，看了题解才过',
    assistance: 'editorial',
    outcome: 'solved',
    minutes: 35,
  })

  // Record a recent VP session in vp_sessions so vpSummary is populated
  const vpEnvelope = {
    origin: 'manual',
    data: {
      contest: {
        platform: 'codeforces',
        contestId: '1800',
        name: 'Codeforces Round 999',
        start: nowSec - 7200,
        durationSeconds: 7200,
        format: 'CF',
      },
      account: 'alice',
      startedAt: nowSec - 7200,
      integrity: 'practice',
      result: {
        source: 'manual',
        score: 3,
        penalty: 120,
        tasks: [],
      },
      boardSource: null,
      lastSync: null,
      warning: null,
      fingerprint: 'test-fp-1800',
    },
  }
  db.prepare(`
    INSERT INTO vp_sessions (id, platform, account, account_key, contest_id, started_at, duration_seconds, data_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'codeforces:alice:1800:1',
    'codeforces',
    'alice',
    'alice',
    '1800',
    nowSec - 7200,
    7200,
    JSON.stringify(vpEnvelope),
    nowSec - 7200,
  )

  // Save a coach memory
  coach.saveMemory({content: '二分结束后务必验证区间只剩两个元素的边界', tags: ['二分查找']})

  let captured: ModelPayload | undefined
  ctx.model.isConfigured = () => true
  ctx.model.run = async req => {
    captured = capturePayload(req.messages.at(-1)?.content ?? '{}')
    const chosen = captured.candidates.slice(0, 3)
    return JSON.stringify({
      items: [
        {id: chosen[0].id, reason: '针对你的二分边界卡点做专项巩固', focus: '核对闭开区间与只剩两元素的情况', minutes: 1},
        {id: chosen[1].id, reason: '小幅拔高练习，提升比赛稳定性', focus: '检查时间复杂度与边界输入', minutes: 2},
        {id: chosen[2].id, reason: '拓展最近练得少的标签视野', focus: '归纳状态或贪心不变量', minutes: 1},
      ],
    })
  }

  const session = await coach.recommend({
    platform: 'codeforces',
    count: 3,
    minutes: 80,
    blind: false,
    excludeIds: [excludedProblem.id],
    preference: '重点练二分边界，顺便保持题感',
  })

  assert.ok(captured)
  const candidateIds = new Set(captured.candidates.map(c => c.id))
  // Excludes solved, submitted, noted, and excluded problems
  assert.equal(candidateIds.has(solvedProblem.id), false)
  assert.equal(candidateIds.has(triedProblem.id), false)
  assert.equal(candidateIds.has(notedProblem.id), false)
  assert.equal(candidateIds.has(excludedProblem.id), false)

  // 3-bucket recall produces bounded pool with weakness, stretch, and explore labels
  assert.ok(captured.candidates.length >= 36 && captured.candidates.length <= 40)
  const buckets = new Set(captured.candidates.map(c => c.bucket))
  assert.ok(buckets.has('weakness'), 'should include weakness bucket')
  assert.ok(buckets.has('stretch'), 'should include stretch bucket')
  assert.ok(buckets.has('explore'), 'should include explore bucket')

  // Includes context sections
  assert.ok(captured.profileSummary.levels.codeforces)
  assert.ok(captured.mistakePatterns.length >= 1)
  assert.ok(captured.coachMemories.some(m => m.content.includes('二分结束后务必验证')))
  assert.ok(captured.recentVp.some(entry => entry.includes('Codeforces Round 999')))
  assert.equal(captured.filters.preference, '重点练二分边界，顺便保持题感')

  // Output uses mode 'model', model-provided reason/focus, normalized integer minutes summing to 80
  assert.equal(session.mode, 'model')
  assert.equal(session.items.length, 3)
  assert.equal(session.items[0].reason, '针对你的二分边界卡点做专项巩固')
  assert.equal(session.items[0].focus, '核对闭开区间与只剩两元素的情况')
  assert.ok(session.items.every(i => Number.isInteger(i.minutes) && i.minutes >= 1))
  assert.equal(session.items.reduce((acc, i) => acc + i.minutes, 0), 80)
})

test('严格校验模型返回的 JSON 且无静默本地回退', async t => {
  const {coach, ctx, store} = fixture(t)
  store.catalog([
    makeProblem('CF1900A', 'Problem A', 1000, ['二分查找']),
    makeProblem('CF1901A', 'Problem B', 1100, ['贪心']),
    makeProblem('CF1902A', 'Problem C', 1200, ['数学']),
  ])
  ctx.model.isConfigured = () => true

  // 1. Invalid JSON
  ctx.model.run = async () => 'not valid json at all'
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /无效的 JSON/)

  // 2. Fabricated ID outside candidate pool
  ctx.model.run = async () => JSON.stringify({
    items: [{id: 'codeforces/9999Z', reason: '理由', focus: '重点', minutes: 30}],
  })
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /编造.*id/)

  // 3. Duplicate IDs
  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    const id = p.candidates[0].id
    return JSON.stringify({
      items: [
        {id, reason: '理由1', focus: '重点1', minutes: 30},
        {id, reason: '理由2', focus: '重点2', minutes: 30},
      ],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 2}), /重复题目/)

  // 4. Wrong count
  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '理由', focus: '重点', minutes: 30}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 2}), /数量与要求不一致/)

  // 5. Empty reason / focus
  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '   ', focus: '重点', minutes: 30}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /推荐理由或训练重点/)

  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '理由', focus: '', minutes: 30}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /推荐理由或训练重点/)

  // 6. Non-positive / non-finite minutes
  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '理由', focus: '重点', minutes: 0}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /建议时长/)

  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '理由', focus: '重点', minutes: -10}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /建议时长/)

  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: [{id: p.candidates[0].id, reason: '理由', focus: '重点', minutes: 'abc'}],
    })
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /建议时长/)

  // 7. Model error propagates directly
  ctx.model.run = async () => {
    throw new Error('上游模型超时 504')
  }
  await assert.rejects(() => coach.recommend({platform: 'codeforces', count: 1}), /上游模型超时 504/)

  // Nothing was silently persisted
  assert.equal(coach.sessions().length, 0)
})

test('盲练未揭示时隐藏模型生成的标题、标签、理由与重点，揭示后完整显示', async t => {
  const {coach, ctx, store} = fixture(t)
  store.catalog([
    makeProblem('CF1910A', 'Secret Binary Title', 1200, ['二分查找', '秘密标签']),
  ])
  ctx.model.isConfigured = () => true
  ctx.model.run = async req => {
    const p = capturePayload(req.messages.at(-1)?.content ?? '{}')
    const target = p.candidates.find(c => c.id === 'codeforces/1910A') ?? p.candidates[0]
    return JSON.stringify({
      items: [{
        id: target.id,
        reason: '模型私有推荐理由 SECRET_REASON',
        focus: '模型私有训练重点 SECRET_FOCUS',
        minutes: 30,
      }],
    })
  }

  const blind = await coach.recommend({platform: 'codeforces', blind: true, count: 1, minutes: 30})
  const hiddenItem = blind.items[0]
  assert.equal(hiddenItem.id, 'codeforces/1910A')
  assert.equal(hiddenItem.title, '练习 1')
  assert.equal(hiddenItem.tags, undefined)
  assert.equal(hiddenItem.reason, undefined)
  assert.equal(hiddenItem.focus, undefined)

  const revealed = coach.updateSession({id: blind.id, action: 'reveal'})
  assert.ok(revealed)
  assert.equal(revealed.items[0].title, 'Secret Binary Title')
  assert.deepEqual(revealed.items[0].tags, ['二分查找', '秘密标签'])
  assert.equal(revealed.items[0].reason, '模型私有推荐理由 SECRET_REASON')
  assert.equal(revealed.items[0].focus, '模型私有训练重点 SECRET_FOCUS')
})

test('历史 manual 与 local 训练单记录可正常读取并参与 displayNo 编号', async t => {
  const {coach, db} = fixture(t)
  const scopeHash = createHash('sha256').update(JSON.stringify([])).digest('hex')
  const nowSec = Math.floor(Date.now() / 1000)

  const historicalLocal = {
    createdAt: nowSec - 7200,
    minutes: 30,
    blind: false,
    mode: 'local',
    status: 'finished',
    items: [{
      id: 'codeforces/4A',
      title: 'Watermelon',
      url: 'https://codeforces.com/contest/4/problem/A',
      minutes: 30,
      platform: 'codeforces',
      tags: ['数学'],
      difficulty: 800,
      reason: '历史本地推荐',
      focus: '注意 n=2',
      verified: false,
    }],
  }
  const historicalManual = {
    createdAt: nowSec - 3600,
    minutes: 45,
    blind: false,
    mode: 'manual',
    status: 'active',
    items: [{
      id: 'luogu/P1001',
      title: 'A+B Problem',
      url: 'https://www.luogu.com.cn/problem/P1001',
      minutes: 45,
      platform: 'luogu',
      tags: ['模拟'],
      difficulty: 1,
      reason: '历史手动选题',
      focus: '检查输入输出',
      verified: false,
    }],
  }

  db.prepare('INSERT INTO coach_sets(scope, data) VALUES(?, ?)').run(scopeHash, JSON.stringify(historicalLocal))
  db.prepare('INSERT INTO coach_sets(scope, data) VALUES(?, ?)').run(scopeHash, JSON.stringify(historicalManual))

  const loaded = coach.sessions()
  assert.equal(loaded.length, 2)
  assert.equal(loaded[0].mode, 'manual')
  assert.equal(loaded[0].displayNo, 2)
  assert.equal(loaded[1].mode, 'local')
  assert.equal(loaded[1].displayNo, 1)
})

test('对话选题未配置模型时给出配置指引，按题号重做原题仍可创建训练单', async t => {
  const {coach} = fixture(t)
  const guide = await coach.chat({text: '给我推荐一道 1200 分的二分题'})
  const guideReply = guide.messages.at(-1)!
  assert.equal(guideReply.session, undefined)
  assert.match(guideReply.content, /配置模型/)

  const retest = await coach.chat({text: '给我重做原题 CF4A', problemId: 'codeforces/4A'})
  const retestReply = retest.messages.at(-1)!
  assert.ok(retestReply.session)
  assert.equal(retestReply.session.mode, 'local')
  assert.equal(retestReply.session.items[0].id, 'codeforces/4A')

  const shortRetest = await coach.chat({text: '重做原题 CF4A'})
  const shortReply = shortRetest.messages.at(-1)!
  assert.ok(shortReply.session)
  assert.equal(shortReply.session.mode, 'local')
  assert.equal(shortReply.session.items[0].id, 'codeforces/4A')

  const aliasRetest = await coach.recommend({sourceId: 'CF4A', blind: true})
  assert.equal(aliasRetest.mode, 'local')
  assert.equal(aliasRetest.items[0].id, 'codeforces/4A')
})

test('AtCoder 难度区间筛选在推荐候选池中正常生效', async t => {
  const {coach, ctx, store} = fixture(t)
  store.catalog([
    makeProblem('abc360_a', 'Low AtCoder', 200, ['模拟']),
    makeProblem('abc360_b', 'Target AtCoder 1', 450, ['枚举']),
    makeProblem('abc360_c', 'Target AtCoder 2', 750, ['贪心']),
    makeProblem('abc360_d', 'High AtCoder', 1200, ['二分查找']),
  ])

  let captured: ModelPayload | undefined
  ctx.model.isConfigured = () => true
  ctx.model.run = async req => {
    captured = capturePayload(req.messages.at(-1)?.content ?? '{}')
    return JSON.stringify({
      items: captured.candidates.slice(0, 1).map(c => ({
        id: c.id,
        reason: '符合 AtCoder 目标难度区间',
        focus: '确认边界与溢出',
        minutes: 30,
      })),
    })
  }

  const session = await coach.recommend({platform: 'atcoder', min: 400, max: 799, count: 1, minutes: 30})
  assert.ok(captured)
  assert.deepEqual(
    captured.candidates.map(c => c.id).sort(),
    ['atcoder/abc360_b', 'atcoder/abc360_c'],
  )
  assert.equal(session.mode, 'model')
  assert.ok(['atcoder/abc360_b', 'atcoder/abc360_c'].includes(session.items[0].id))
})
