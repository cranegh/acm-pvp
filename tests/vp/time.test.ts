// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../fixture'
import { formatLocalDateTime, fromUnixSeconds, localDateTimeInput, parseLocalDateTime } from '../../src/shared/time'

test('本地日期时间与 Unix 秒双向转换，不改变时区或秒值', () => {
  const seconds = new Date(2024, 1, 29, 23, 59, 7).getTime() / 1000
  assert.equal(parseLocalDateTime('2024-02-29T23:59:07'), seconds)
  assert.equal(parseLocalDateTime('2024-02-29T23:59'), seconds - 7)
  assert.equal(localDateTimeInput(seconds), '2024-02-29T23:59:07')
  assert.equal(formatLocalDateTime(seconds), '2024-02-29 23:59:07')
  assert.equal(fromUnixSeconds(seconds).getTime(), seconds * 1000)
  for (const invalid of ['', '2024-02-29', '2024-02-29T23:59:07Z', '2023-02-29T12:00', '2024-02-30T12:00', '2024-05-01T24:00']) {
    assert.equal(parseLocalDateTime(invalid), null)
  }
  assert.equal(formatLocalDateTime(NaN), '—')
})

test('手工登记和更正使用同一场次主键，历史与评分图按本地时间回显', async t => {
  const { vp, db } = fixture(t, [{ platform: 'atcoder', handle: 'me', hasCookie: false }])
  const startedAt = parseLocalDateTime('2025-05-10T10:20:37')!
  const board = {
    TaskInfo: [{ Assignment: 'A', TaskScreenName: 'abc350_a', Score: 10000 }],
    StandingsData: Array.from({ length: 30 }, (_, i) => ({
      UserScreenName: 'player' + i, OldRating: 1000, Performance: 1300 - i * 10,
      TotalResult: { Score: 10000, Elapsed: (100 + i) * 1e9 },
    })),
  }
  const input = {
    platform: 'atcoder' as const, contestId: 'abc350', durationSeconds: 6000, startedAt,
    integrity: 'blind' as const, result: { score: 100, penalty: 110 },
  }
  const saved = await vp.saveVP({ ...input, boardJson: JSON.stringify(board) })
  assert.equal(saved.status, 'rated', saved.reason)
  assert.equal(db.prepare('SELECT started_at FROM vp_sessions').get()?.started_at, startedAt)
  const edited = await vp.saveVP({
    ...input, startedAt: parseLocalDateTime(localDateTimeInput(saved.startedAt))!, result: { score: 100, penalty: 113 },
  })
  assert.equal(edited.id, saved.id)
  const history = vp.getVPHistory({ platform: 'atcoder' })
  assert.equal(history.total, 1)
  assert.equal(history.sessions[0].penalty, 113)
  assert.equal(formatLocalDateTime(history.sessions[0].startedAt), '2025-05-10 10:20:37')
  assert.equal(formatLocalDateTime(history.ratings[0].points[0].at), '2025-05-10 10:20:37')
  await assert.rejects(() => vp.saveVP({ ...input, startedAt: startedAt * 1000 }), /Unix 秒/)
  assert.equal(vp.getVPHistory().total, 1)
})
