// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, json } from '../fixture';

test('官方正式场在榜单同步前后展示待定状态、重算估值且禁止修改或删除', async (t) => {
  const { ctx, store, vp } = fixture(t, [
    { platform: 'atcoder', handle: 'me', hasCookie: false },
  ]);

  store.ratings([{platform:'atcoder',account:'me',contestId:'arc170',contestName:'ARC',rank:15,
    oldRating:1150,newRating:1200,performance:1260,ratedAt:1699900000}])
  t.mock.method(Date,'now',()=>1699999999000)
  assert.equal(vp.getVPHistory().ratings.find(r=>r.platform==='atcoder')?.training,1200)
  t.mock.restoreAll()
  store.ratings([
    {
      platform: 'atcoder',
      account: 'me',
      contestId: 'abc350',
      contestName: 'AtCoder Beginner Contest 350',
      rank: 10,
      oldRating: 1200,
      newRating: 1347,
      performance: 1800,
      ratedAt: 1700006000,
    },
    {
      platform: 'atcoder',
      account: 'me',
      contestId: 'arc175',
      contestName: 'AtCoder Regular Contest 175',
      rank: 25,
      oldRating: 1347,
      newRating: 1410,
      performance: 1650,
      ratedAt: 1700100000,
    },
  ]);

  const standingsData = Array.from({ length: 36 }, (_, idx) => {
    const isMe = idx === 9;
    const rank = idx + 1;
    const seconds = rank * 60;
    const elapsed = seconds * 1e9;
    const oldRating = isMe
      ? 1200
      : idx < 9
        ? 1600 + (9 - idx) * 20
        : 1100 + (35 - idx) * 10;
    const performance = isMe
      ? 1800
      : idx < 9
        ? 1900 + (9 - idx) * 15
        : 1000 + (35 - idx) * 15;

    return {
      Rank: rank,
      IsRated: true,
      UserScreenName: isMe ? 'me' : `u${rank}`,
      OldRating: oldRating,
      Performance: performance,
      TotalResult: {
        Score: 10000,
        Elapsed: elapsed,
      },
      TaskResults: {
        abc350_a: {
          Score: 10000,
          Elapsed: elapsed,
          Count: 1,
        },
      },
    };
  });

  const resultsData = standingsData.map((row) => ({
    IsRated: true,
    Place: row.Rank,
    OldRating: row.OldRating,
    NewRating: row.UserScreenName === 'me' ? 1347 : row.OldRating + 12,
    Performance: row.Performance,
    UserScreenName: row.UserScreenName,
  }));

  ctx.fetch = async (url) => {
    const target = String(url);
    if (target.includes('contests.json')) {
      return json([
        {
          id: 'abc350',
          start_epoch_second: 1700000000,
          duration_second: 6000,
        },
      ]);
    }
    if (target.includes('standings/json')) {
      return json({
        TaskInfo: [{ Assignment: 'A', TaskScreenName: 'abc350_a', Score: 10000 }],
        StandingsData: standingsData,
      });
    }
    if (target.includes('results/json')) {
      return json(resultsData);
    }
    throw new Error(`unexpected url: ${target}`);
  };

  const beforeSync = vp.getVPHistory();
  assert.equal(beforeSync.total, 1);
  assert.equal(beforeSync.sessions.length, 1);

  const pending = beforeSync.sessions[0];
  assert.ok(pending);
  assert.equal(pending.status, 'pending');
  assert.ok(pending.official);
  assert.equal(pending.official.rank, 10);
  assert.equal(pending.official.before, 1200);
  assert.equal(pending.official.after, 1347);

  await vp.syncVP({ id: pending.id });
  const afterFirst = vp.getVPHistory();

  assert.equal(afterFirst.total, 1);
  assert.equal(afterFirst.sessions.length, 1);

  const rated = afterFirst.sessions[0];
  assert.ok(rated);
  assert.equal(rated.id, pending.id);
  assert.equal(rated.status, 'rated');
  assert.equal(rated.participants, 36);
  assert.ok(rated.official);
  assert.equal(rated.official.rank, 10);
  assert.equal(rated.official.before, 1200);
  assert.equal(rated.official.after, 1347);
  assert.equal(rated.before,1200);
  assert.equal(typeof rated.after, 'number');
  assert.notEqual(rated.after, rated.official.after);

  const firstRating = afterFirst.ratings.find((r) => r.platform === 'atcoder');
  assert.ok(firstRating);
  assert.equal(firstRating.ratedCount, 1);
  assert.equal(firstRating.training, rated.after);
  assert.equal(firstRating.points.length, 1);

  await vp.syncVP({ id: pending.id });
  const afterSecond = vp.getVPHistory();

  assert.equal(afterSecond.total, 1);
  assert.equal(afterSecond.sessions.length, 1);

  const repeated = afterSecond.sessions[0];
  assert.ok(repeated);
  assert.equal(repeated.id, pending.id);
  assert.equal(repeated.status, 'rated');
  assert.equal(repeated.participants, 36);
  assert.deepEqual(repeated.after, rated.after);

  const secondRating = afterSecond.ratings.find((r) => r.platform === 'atcoder');
  assert.ok(secondRating);
  assert.equal(secondRating.ratedCount, 1);
  assert.equal(secondRating.training, firstRating.training);
  assert.equal(secondRating.points.length, 1);

  assert.throws(() => vp.setVPIntegrity({ id: pending.id, integrity: 'practice' }));
  assert.throws(() => vp.removeVP({ id: pending.id }));
});

test('首次同步独立获取正式赛。旧 VP 和旧正式赛不计分，后续数据不会重置初始分', async t=>{
  const {vp,ctx,data,store}=fixture(t,[{platform:'atcoder',handle:'me',hasCookie:false}])
  ctx.fetch=async url=>{
    if(!url.endsWith('/history/json'))throw new Error('提交源离线')
    return json([true,false].map((IsRated,i)=>({
      ContestScreenName:'abc35'+i+'.contest.atcoder.jp',IsRated,Place:23,OldRating:500,NewRating:700,
      EndTime:'2024-05-01 21:40:00+0900',Performance:1000,
    })))
  }
  await data.sync({platform:'atcoder'})
  const history=vp.getVPHistory({platform:'atcoder'})
  assert.equal(history.total,1)
  assert.equal(history.sessions[0].status,'archived')
  assert.equal(history.ratings[0].training,700)
  const old=await vp.saveVP({platform:'atcoder',contestId:'abc345',startedAt:1700000000,durationSeconds:6000,integrity:'blind',result:{score:0,penalty:0}})
  assert.equal(old.status,'archived')
  store.ratings([{platform:'atcoder',account:'me',contestId:'abc360',contestName:'ABC360',rank:40,
    oldRating:700,newRating:800,performance:900,ratedAt:1715000000}])
  const rating=vp.getVPHistory({platform:'atcoder'}).ratings[0]
  assert.equal(rating.official,800)
  assert.equal(rating.training,700)
  assert.equal(rating.points.length,0)
  assert.deepEqual(rating.baseline,history.ratings[0].baseline)
})

test('CF 正式赛按原榜估分。VP 待确认、计分和撤回按时间重算',async t=>{
  const {ctx,store,vp}=fixture(t,[{platform:'codeforces',handle:'me',hasCookie:false}])
  t.mock.method(Date,'now',()=>1699999999000)
  const entry={platform:'codeforces' as const,account:'me',contestName:'CF Round',rank:10,performance:null}
  store.ratings([{...entry,contestId:'1899',oldRating:1000,newRating:1250,ratedAt:1699950000}])
  vp.getVPHistory()
  t.mock.restoreAll()
  store.ratings([{...entry,contestId:'1900',oldRating:1250,newRating:1280,ratedAt:1700007500}])
  const handles=Array.from({length:35},(_,i)=>i===9?'me':'p'+i)
  const changes=(contestId:number,players:string[])=>players.map(handle=>({handle,contestId,oldRating:1300}))
  const board=(id:number,players:string[])=>({
    contest:{id,name:'Round',phase:'FINISHED',type:'CF',durationSeconds:7200,startTimeSeconds:1700000000},
    problems:[{index:'A',points:500}],rows:players.map((handle,i)=>({
      party:{participantType:'CONTESTANT',members:[{handle}]},points:500-i,penalty:0,
      problemResults:[{type:'FINAL',points:500-i,bestSubmissionTimeSeconds:100,rejectedAttemptCount:0}]
    }))
  })
  ctx.fetch=async url=>json(url.includes('ratingChanges')?changes(1900,handles):board(1900,handles))
  const result=await vp.syncVP({platform:'codeforces'})
  assert.deepEqual(result.warnings,[])
  const history=()=>vp.getVPHistory({platform:'codeforces'})
  const official=history().sessions[0]
  assert.equal(official.status,'rated',official.reason)
  assert.equal(official.participants,35)
  assert.equal(official.before,1250)
  assert.equal(official.official?.after,1280)
  const other=handles.filter(h=>h!=='me')
  const virtual=await vp.saveVP({platform:'codeforces',contestId:'1897',startedAt:1700100000,durationSeconds:7200,
    integrity:'unknown',result:{score:480,penalty:0},boardJson:JSON.stringify({standings:board(1897,other),ratingChanges:changes(1897,other)})})
  assert.equal(virtual.status,'pending')
  assert.equal(history().ratings[0].ratedCount,1)
  const rated=vp.setVPIntegrity({id:virtual.id,integrity:'blind'})
  assert.equal(rated.before,official.after)
  assert.equal(history().ratings[0].ratedCount,2)
  vp.setVPIntegrity({id:virtual.id,integrity:'practice'})
  assert.equal(history().ratings[0].training,official.after)
})
