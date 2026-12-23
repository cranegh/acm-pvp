// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {declinesRecording} from '../../src/coach/language'

test('无标点空格的拒绝记句式也能识别，且不误伤算法否定句',()=>{
  for(const text of ['这次不要记 我卡在特判','这次不要记X','这次别记X','这次不要记住X']) {
    assert.equal(declinesRecording(text),true,text)
  }
  for(const text of ['这个不要记入答案','这个不要记在答案里','这个不要记入代码','别记错公式']) {
    assert.equal(declinesRecording(text),false,text)
  }
})
