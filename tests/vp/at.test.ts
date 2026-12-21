import test from 'node:test'
import assert from 'node:assert/strict'
import {parseAtBoard} from '../../src/vp/atcoder'
test('ABC 数组榜单支持省略满分、负表现和 Ex 题',()=>{
 const board=parseAtBoard({TaskInfo:[{Assignment:'Ex',TaskScreenName:'abc350_h'}],StandingsData:[
 {UserScreenName:'sample',OldRating:450,TotalResult:{Score:80000,Elapsed:600e9},TaskResults:{abc350_h:{Score:80000}}}
 ]},'abc350','me',6000,0,[{UserScreenName:'sample',Performance:-200,IsRated:true}])
 assert.equal(board.tasks[0]?.max,800)
 assert.equal(board.tasks[0]?.key,'atcoder/abc350_h')
 assert.deepEqual(board.field[0],[800,600,450,89])
})
import {settle} from '../../src/vp/rating'
import type {Board,SessionData} from '../../src/vp/domain'
test('同档对手、完整盲打、提前结束、练习和已见题的分数处理',()=>{
 const board:Board={platform:'atcoder',contestId:'abc350',name:'ABC350',durationSeconds:6000,start:1,format:'ABC',tasks:[{index:'A',key:'atcoder/abc350_a',max:100}],models:[],ownOfficial:false,missedRated:0,
 field:Array.from({length:45},(_,i)=>[100,100+i,1000,1300-i*10])}
 const data:SessionData={account:'me',contest:board,startedAt:10000,integrity:'blind',result:{source:'manual',score:100,penalty:110,tasks:[]},lastSync:16000,boardSource:'import',warning:null,fingerprint:''}
 const result=settle(data,board,1000)
 assert.equal(result.rank,11)
 assert.equal(result.status,'rated')
 assert.equal(result.peers?.draws,1)
 assert.equal(settle({...data,lastSync:15999},board,1000).status,'pending')
 assert.equal(settle({...data,integrity:'practice'},board,1000).status,'practice')
 assert.equal(settle(data,board,1000,'赛前已见题').status,'practice')
})
