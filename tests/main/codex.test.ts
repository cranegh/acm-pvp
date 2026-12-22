// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { runCodex } from '../../src/main/codex';
import type { ModelRequest } from '../../src/shared/core';

type Rec = Record<string, unknown>;
type Proc = NonNullable<Parameters<typeof runCodex>[1]> extends () => infer R ? R : never;

interface FakeProc extends Proc {
  sent: Rec[];
  killed: boolean;
  emitJson(msg: unknown): void;
  emitRaw(raw: string): void;
  emitError(err: Error): void;
  emitExit(code?: number | null): void;
}

const baseRequest: ModelRequest = {
  system: '你是算法教练',
  messages: [{ role: 'user', content: '你好' }],
};

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function createFakeProc(
  t: test.TestContext,
  onSend?: (msg: Rec, proc: FakeProc) => void,
): FakeProc {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Rec[] = [];
  let buffer = '';
  let killed = false;

  const proc: FakeProc = {
    stdin: stdin as unknown as Proc['stdin'],
    stdout: stdout as unknown as Proc['stdout'],
    stderr: stderr as unknown as Proc['stderr'],
    sent,
    get killed() {
      return killed;
    },
    once: ((event: string, listener: (...args: unknown[]) => void) => {
      emitter.once(event, listener);
      return proc;
    }) as unknown as Proc['once'],
    off: ((event: string, listener: (...args: unknown[]) => void) => {
      emitter.off(event, listener);
      return proc;
    }) as unknown as Proc['off'],
    kill: () => {
      killed = true;
      return true;
    },
    emitJson: (msg: unknown) => {
      stdout.write(`${JSON.stringify(msg)}\n`);
    },
    emitRaw: (raw: string) => {
      stdout.write(raw);
    },
    emitError: (err: Error) => {
      emitter.emit('error', err);
    },
    emitExit: (code = 1) => {
      emitter.emit('exit', code, null);
    },
  };

  const onStdinData = (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line.trim()) {
        const parsed: unknown = JSON.parse(line);
        if (isRec(parsed)) {
          sent.push(parsed);
          onSend?.(parsed, proc);
        }
      }
      idx = buffer.indexOf('\n');
    }
  };
  stdin.on('data', onStdinData);

  t.after(() => {
    stdin.off('data', onStdinData);
    emitter.removeAllListeners();
    stdin.destroy();
    stdout.destroy();
    stderr.destroy();
  });

  return proc;
}

function advanceToThread(proc: FakeProc, threadId = 'thread-1', useTopLevelId = false): void {
  proc.emitJson({ id: 1, result: {} });
  proc.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  if (useTopLevelId) {
    proc.emitJson({ id: 3, result: { isolatedDynamicTools: true, modelProvider: 'openai', threadId } });
  } else {
    proc.emitJson({ id: 3, result: { isolatedDynamicTools: true, modelProvider: 'openai', thread: { id: threadId } } });
  }
}

function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('等待条件超时'));
      setImmediate(check);
    };
    check();
  });
}

test('成功路径（无工具）：完整校验握手参数并返回最终消息', async (t) => {
  const proc = createFakeProc(t, (msg, p) => {
    if (msg.id === 1) {
      p.emitJson({ id: 1, result: {} });
    } else if (msg.id === 2) {
      p.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
    } else if (msg.id === 3) {
      p.emitJson({
        id: 3,
        result: { isolatedDynamicTools: true, modelProvider: 'openai', thread: { id: 'thr-ok' } },
      });
    } else if (msg.id === 4) {
      p.emitJson({ id: 4, result: {} });
      p.emitJson({ method: 'item/completed', params: { threadId: 'thr-ok', item: { type: 'reasoning', text: '忽略' } } });
      p.emitJson({ method: 'item/completed', params: { threadId: 'thr-ok', item: { type: 'agentMessage', text: '中间消息' } } });
      p.emitJson({ method: 'item/completed', params: { threadId: 'thr-ok', item: { type: 'agentMessage', text: '最终答案' } } });
      p.emitJson({ method: 'turn/completed', params: { threadId: 'thr-ok', turn: { status: 'completed' } } });
    }
  });

  const answer = await runCodex({ ...baseRequest, json: true }, () => proc);
  assert.equal(answer, '最终答案');
  assert.equal(proc.killed, true);

  assert.equal(proc.sent.length, 5);
  assert.equal(proc.sent[0].id, 1);
  assert.equal(proc.sent[0].method, 'initialize');
  assert.deepEqual(proc.sent[0].params, {
    clientInfo: { name: 'acm_pvp', title: 'ACM PvP', version: '0.1.1' },
    capabilities: { experimentalApi: true },
  });

  assert.deepEqual(proc.sent[1], { method: 'initialized' });
  assert.deepEqual(proc.sent[2], { id: 2, method: 'account/read', params: {} });

  assert.equal(proc.sent[3].id, 3);
  assert.equal(proc.sent[3].method, 'thread/start');
  const startParams = proc.sent[3].params as Rec;
  assert.equal(startParams.ephemeral, true);
  assert.equal(startParams.isolatedDynamicTools, true);
  assert.equal(startParams.modelProvider, 'openai');
  assert.equal(startParams.sandbox, 'read-only');
  assert.equal(startParams.approvalPolicy, 'never');
  assert.deepEqual(startParams.environments, []);
  assert.deepEqual(startParams.dynamicTools, []);

  assert.equal(proc.sent[4].id, 4);
  assert.equal(proc.sent[4].method, 'turn/start');
  const turnParams = proc.sent[4].params as Rec;
  assert.equal(turnParams.threadId, 'thr-ok');
  const input = turnParams.input as Rec[];
  assert.equal(input.length, 1);
  assert.equal(input[0].type, 'text');
  assert.deepEqual(input[0].text_elements, []);
  const text = String(input[0].text);
  assert.match(text, /你是算法教练/);
  assert.match(text, /请仅输出合法 JSON。/);
  assert.match(text, /你好/);
});

test('成功路径（带动态工具调用）：回写 inputText 结果并支持顶层 threadId 与超长截断', async (t) => {
  const receivedArgs: Rec[] = [];
  const proc = createFakeProc(t, (msg, p) => {
    if (msg.id === 1) {
      p.emitJson({ id: 1, result: {} });
    } else if (msg.id === 2) {
      p.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
    } else if (msg.id === 3) {
      p.emitJson({
        id: 3,
        result: { isolatedDynamicTools: true, modelProvider: 'openai', threadId: 'thr-top' },
      });
    } else if (msg.id === 4) {
      p.emitJson({ id: 4, result: {} });
      p.emitJson({
        id: 'call-1',
        method: 'item/tool/call',
        params: { threadId: 'thr-top', tool: 'lookup', arguments: { id: 123 } },
      });
    } else if (msg.id === 'call-1') {
      p.emitJson({
        id: 'call-2',
        method: 'item/tool/call',
        params: { threadId: 'thr-top', tool: 'long_text', arguments: {} },
      });
    } else if (msg.id === 'call-2') {
      p.emitJson({ method: 'item/completed', params: { threadId: 'thr-top', item: { type: 'agentMessage', text: '工具完成' } } });
      p.emitJson({ method: 'turn/completed', params: { threadId: 'thr-top', turn: { status: 'completed' } } });
    }
  });

  const answer = await runCodex(
    {
      ...baseRequest,
      tools: [
        {
          name: 'lookup',
          description: '查询题目',
          parameters: { type: 'object', properties: { id: { type: 'number' } } },
          invoke: async (args) => {
            receivedArgs.push(args);
            return { title: 'Two Sum', ok: true };
          },
        },
        {
          name: 'long_text',
          description: '返回超长文本',
          parameters: { type: 'object' },
          invoke: () => 'x'.repeat(35_000),
        },
      ],
    },
    () => proc,
  );

  assert.equal(answer, '工具完成');
  assert.deepEqual(receivedArgs, [{ id: 123 }]);

  const startParams = proc.sent[3].params as Rec;
  assert.deepEqual(startParams.dynamicTools, [
    {
      type: 'function',
      name: 'lookup',
      description: '查询题目',
      inputSchema: { type: 'object', properties: { id: { type: 'number' } } },
    },
    {
      type: 'function',
      name: 'long_text',
      description: '返回超长文本',
      inputSchema: { type: 'object' },
    },
  ]);

  const reply1 = proc.sent.find((m) => m.id === 'call-1');
  assert.deepEqual(reply1, {
    id: 'call-1',
    result: {
      contentItems: [{ type: 'inputText', text: JSON.stringify({ title: 'Two Sum', ok: true }) }],
      success: true,
    },
  });

  const reply2 = proc.sent.find((m) => m.id === 'call-2');
  const reply2Items = ((reply2?.result as Rec)?.contentItems as Rec[]) ?? [];
  assert.equal((reply2?.result as Rec)?.success, true);
  assert.equal(reply2Items[0].type, 'inputText');
  assert.equal(String(reply2Items[0].text).length, 30_000);
});

test('预取消的 AbortSignal 直接拒绝且不启动进程', async () => {
  const controller = new AbortController();
  controller.abort();
  let launched = false;

  await assert.rejects(
    runCodex({ ...baseRequest, signal: controller.signal }, () => {
      launched = true;
      throw new Error('should not be called');
    }),
    /Codex 请求已取消/,
  );
  assert.equal(launched, false);
});

test('运行中触发 AbortSignal 会取消请求并终止进程', async (t) => {
  const controller = new AbortController();
  const proc = createFakeProc(t);

  const pending = runCodex({ ...baseRequest, signal: controller.signal }, () => proc);
  controller.abort();

  await assert.rejects(pending, /Codex 请求已取消/);
  assert.equal(proc.killed, true);
});

test('launch 抛错、proc error 与 proc 提前 exit 均返回对应错误', async (t) => {
  await assert.rejects(
    runCodex(baseRequest, () => {
      throw new Error('ENOENT');
    }),
    /无法启动 Codex 进程/,
  );

  const errProc = createFakeProc(t);
  const errPending = runCodex(baseRequest, () => errProc);
  errProc.emitError(new Error('spawn failed'));
  await assert.rejects(errPending, /无法启动 Codex/);
  assert.equal(errProc.killed, true);

  const exitProc = createFakeProc(t);
  const exitPending = runCodex(baseRequest, () => exitProc);
  exitProc.emitExit(1);
  await assert.rejects(exitPending, /Codex 进程已提前退出/);
  assert.equal(exitProc.killed, true);
});

test('输出非有效 JSON 或非对象 JSON 时拒绝', async (t) => {
  const invalidJsonProc = createFakeProc(t);
  const p1 = runCodex(baseRequest, () => invalidJsonProc);
  invalidJsonProc.emitRaw('   \n{bad json\n');
  await assert.rejects(p1, /Codex 输出非有效 JSON/);
  assert.equal(invalidJsonProc.killed, true);

  for (const raw of ['[1,2,3]\n', '42\n', '"hello"\n', 'null\n']) {
    const proc = createFakeProc(t);
    const pending = runCodex(baseRequest, () => proc);
    proc.emitRaw(raw);
    await assert.rejects(pending, /Codex 消息格式无效/);
    assert.equal(proc.killed, true);
  }
});

test('阶段 2 account/read 非 chatgpt 登录会被拦截并提示 codex login', async (t) => {
  const cases: unknown[] = [
    undefined,
    {},
    { account: null },
    { account: { type: 'apiKey' } },
  ];

  for (const result of cases) {
    const proc = createFakeProc(t);
    const pending = runCodex(baseRequest, () => proc);
    proc.emitJson({ id: 1, result: {} });
    proc.emitJson({ id: 2, result });
    await assert.rejects(pending, /codex login/);
    assert.equal(proc.killed, true);
  }
});

test('阶段 3 thread/start 校验 isolatedDynamicTools、modelProvider 与 threadId', async (t) => {
  const badIsolation = createFakeProc(t);
  const p1 = runCodex(baseRequest, () => badIsolation);
  badIsolation.emitJson({ id: 1, result: {} });
  badIsolation.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  badIsolation.emitJson({ id: 3, result: { isolatedDynamicTools: false, modelProvider: 'openai', thread: { id: 't1' } } });
  await assert.rejects(p1, /Codex 不支持隔离工具会话/);

  const badProvider = createFakeProc(t);
  const p2 = runCodex(baseRequest, () => badProvider);
  badProvider.emitJson({ id: 1, result: {} });
  badProvider.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  badProvider.emitJson({ id: 3, result: { isolatedDynamicTools: true, modelProvider: 'custom', thread: { id: 't1' } } });
  await assert.rejects(p2, /Codex 不支持隔离工具会话/);

  const missingId = createFakeProc(t);
  const p3 = runCodex(baseRequest, () => missingId);
  missingId.emitJson({ id: 1, result: {} });
  missingId.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  missingId.emitJson({ id: 3, result: { isolatedDynamicTools: true, modelProvider: 'openai' } });
  await assert.rejects(p3, /Codex 未返回有效线程 ID/);

  const emptyId = createFakeProc(t);
  const p4 = runCodex(baseRequest, () => emptyId);
  emptyId.emitJson({ id: 1, result: {} });
  emptyId.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  emptyId.emitJson({ id: 3, result: { isolatedDynamicTools: true, modelProvider: 'openai', thread: { id: '' } } });
  await assert.rejects(p4, /Codex 未返回有效线程 ID/);
});

test('阶段 3 与其他阶段返回 error 时给出区分提示', async (t) => {
  const phase3Proc = createFakeProc(t);
  const p3 = runCodex(baseRequest, () => phase3Proc);
  phase3Proc.emitJson({ id: 1, result: {} });
  phase3Proc.emitJson({ id: 2, result: { account: { type: 'chatgpt' } } });
  phase3Proc.emitJson({ id: 3, error: { code: -32602, message: 'unsupported' } });
  await assert.rejects(p3, /Codex 无法创建隔离会话/);

  const phase1Proc = createFakeProc(t);
  const p1 = runCodex(baseRequest, () => phase1Proc);
  phase1Proc.emitJson({ id: 1, error: { message: 'boom' } });
  await assert.rejects(p1, /Codex 请求失败，请检查登录状态、网络和账号额度。/);

  const phase2Proc = createFakeProc(t);
  const p2 = runCodex(baseRequest, () => phase2Proc);
  phase2Proc.emitJson({ id: 1, result: {} });
  phase2Proc.emitJson({ id: 2, error: { message: 'unauthorized' } });
  await assert.rejects(p2, /Codex 请求失败，请检查登录状态、网络和账号额度。/);

  const phase4Proc = createFakeProc(t);
  const p4 = runCodex(baseRequest, () => phase4Proc);
  advanceToThread(phase4Proc, 'thr-e4');
  phase4Proc.emitJson({ id: 4, error: { message: 'rate limit' } });
  await assert.rejects(p4, /Codex 请求失败，请检查登录状态、网络和账号额度。/);
});

test('额外权限请求会被立即拒绝（包括 id 为 0 的情况）', async (t) => {
  for (const id of [99, 0, 'req-1']) {
    const proc = createFakeProc(t);
    const pending = runCodex(baseRequest, () => proc);
    proc.emitJson({ id, method: 'item/commandExecution/requestApproval', params: {} });
    await assert.rejects(pending, /已拒绝 Codex 额外权限请求。/);
    assert.equal(proc.killed, true);
  }
});

test('item/tool/call 异常分支：无效 params、线程不匹配、未知工具、非对象或超长参数、超上限与工具抛错', async (t) => {
  const proc = createFakeProc(t);
  const pending = runCodex(
    {
      ...baseRequest,
      tools: [
        {
          name: 'ok',
          description: '正常工具',
          parameters: { type: 'object' },
          invoke: (args) => `ok:${String(args.i)}`,
        },
        {
          name: 'sync_fail',
          description: '同步抛错',
          parameters: { type: 'object' },
          invoke: () => {
            throw new Error('sync boom');
          },
        },
        {
          name: 'async_fail',
          description: '异步拒绝',
          parameters: { type: 'object' },
          invoke: async () => {
            throw new Error('async boom');
          },
        },
        {
          name: 'circular',
          description: '不可 JSON 序列化返回值',
          parameters: { type: 'object' },
          invoke: () => {
            const obj: Rec = {};
            obj.self = obj;
            return obj;
          },
        },
      ],
    },
    () => proc,
  );

  advanceToThread(proc, 'thr-tools');
  proc.emitJson({ id: 4, result: {} });

  // params 非对象
  proc.emitJson({ id: 'bad-params', method: 'item/tool/call', params: 'not-an-object' });
  // 线程不匹配
  proc.emitJson({ id: 'bad-thread', method: 'item/tool/call', params: { threadId: 'other', tool: 'ok', arguments: {} } });
  // 工具不在允许列表
  proc.emitJson({ id: 'bad-tool', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'missing', arguments: {} } });
  // 参数非对象（数组、字符串、null）
  proc.emitJson({ id: 'bad-args-arr', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'ok', arguments: [1] } });
  proc.emitJson({ id: 'bad-args-str', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'ok', arguments: 'x' } });
  proc.emitJson({ id: 'bad-args-null', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'ok', arguments: null } });
  // 参数 JSON 长度超过 8000
  proc.emitJson({
    id: 'bad-args-big',
    method: 'item/tool/call',
    params: { threadId: 'thr-tools', tool: 'ok', arguments: { data: 'a'.repeat(8001) } },
  });

  // 同步抛错、异步拒绝、循环引用（共 3 次计入 MAX_CALLS）
  proc.emitJson({ id: 'sync-err', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'sync_fail', arguments: {} } });
  proc.emitJson({ id: 'async-err', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'async_fail', arguments: {} } });
  proc.emitJson({ id: 'circ-ok', method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'circular', arguments: {} } });

  // 再发起 7 次正常调用（累计 10 次）与第 11 次超上限调用
  for (let i = 1; i <= 8; i++) {
    proc.emitJson({ id: `ok-${i}`, method: 'item/tool/call', params: { threadId: 'thr-tools', tool: 'ok', arguments: { i } } });
  }

  await waitFor(() => proc.sent.some((m) => m.id === 'ok-7') && proc.sent.some((m) => m.id === 'circ-ok'));

  const getReply = (id: string) => {
    const msg = proc.sent.find((m) => m.id === id);
    assert.ok(msg, `missing reply for ${id}`);
    const result = msg.result as Rec;
    const item = (result.contentItems as Rec[])[0];
    return { success: result.success, text: String(item.text) };
  };

  assert.deepEqual(getReply('bad-params'), { success: false, text: '工具请求无效' });
  assert.deepEqual(getReply('bad-thread'), { success: false, text: '线程不匹配' });
  assert.deepEqual(getReply('bad-tool'), { success: false, text: '工具不在允许列表中' });
  assert.deepEqual(getReply('bad-args-arr'), { success: false, text: '工具参数必须是对象' });
  assert.deepEqual(getReply('bad-args-str'), { success: false, text: '工具参数必须是对象' });
  assert.deepEqual(getReply('bad-args-null'), { success: false, text: '工具参数必须是对象' });
  assert.deepEqual(getReply('bad-args-big'), { success: false, text: '工具参数过长' });
  assert.deepEqual(getReply('sync-err'), { success: false, text: '工具执行失败' });
  assert.deepEqual(getReply('async-err'), { success: false, text: '工具执行失败' });
  assert.deepEqual(getReply('circ-ok'), { success: true, text: '[object Object]' });
  assert.deepEqual(getReply('ok-7'), { success: true, text: 'ok:7' });
  assert.deepEqual(getReply('ok-8'), { success: false, text: '工具调用次数超出上限' });

  proc.emitJson({ method: 'item/completed', params: { threadId: 'thr-tools', item: { type: 'agentMessage', text: 'done' } } });
  proc.emitJson({ method: 'turn/completed', params: { threadId: 'thr-tools', turn: { status: 'completed' } } });
  assert.equal(await pending, 'done');
});

test('turn/completed 非 completed 状态或缺少有效 agentMessage 内容时拒绝', async (t) => {
  const failedStatus = createFakeProc(t);
  const p1 = runCodex(baseRequest, () => failedStatus);
  advanceToThread(failedStatus, 'thr-f1');
  failedStatus.emitJson({ method: 'turn/completed', params: { threadId: 'thr-f1', turn: { status: 'failed' } } });
  await assert.rejects(p1, /Codex 回合未正常完成/);

  const missingTurn = createFakeProc(t);
  const p2 = runCodex(baseRequest, () => missingTurn);
  advanceToThread(missingTurn, 'thr-f2');
  missingTurn.emitJson({ method: 'turn/completed', params: { threadId: 'thr-f2' } });
  await assert.rejects(p2, /Codex 回合未正常完成/);

  const noMessage = createFakeProc(t);
  const p3 = runCodex(baseRequest, () => noMessage);
  advanceToThread(noMessage, 'thr-f3');
  noMessage.emitJson({ method: 'turn/completed', params: { threadId: 'thr-f3', turn: { status: 'completed' } } });
  await assert.rejects(p3, /Codex 未返回消息内容/);

  const whitespaceOnly = createFakeProc(t);
  const p4 = runCodex(baseRequest, () => whitespaceOnly);
  advanceToThread(whitespaceOnly, 'thr-f4');
  whitespaceOnly.emitJson({ method: 'item/completed', params: { threadId: 'thr-f4', item: { type: 'agentMessage', text: ' \n\t ' } } });
  whitespaceOnly.emitJson({ method: 'turn/completed', params: { threadId: 'thr-f4', turn: { status: 'completed' } } });
  await assert.rejects(p4, /Codex 未返回消息内容/);
});

test('请求超过 150 秒超时并终止进程', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const proc = createFakeProc(t);
  const pending = runCodex(baseRequest, () => proc);

  t.mock.timers.tick(150_000);
  await assert.rejects(pending, /Codex 请求超时/);
  assert.equal(proc.killed, true);
});

test('忽略不匹配 threadId 或未建立线程时的 item/completed、turn/completed 与无关 id 响应', async (t) => {
  const proc = createFakeProc(t);
  const pending = runCodex(baseRequest, () => proc);

  // 尚未建立 threadId 时收到事件与不匹配 id 的响应应被忽略
  proc.emitJson({ method: 'item/completed', params: { threadId: 'wrong', item: { type: 'agentMessage', text: '错误1' } } });
  proc.emitJson({ method: 'turn/completed', params: { threadId: 'wrong', turn: { status: 'failed' } } });
  proc.emitJson({ id: 999, result: {} });

  advanceToThread(proc, 'thr-right');

  // 线程已建立但 threadId 不匹配
  proc.emitJson({ method: 'item/completed', params: { threadId: 'other', item: { type: 'agentMessage', text: '错误2' } } });
  proc.emitJson({ method: 'turn/completed', params: { threadId: 'other', turn: { status: 'failed' } } });

  // 匹配 threadId 的正常完成
  proc.emitJson({ method: 'item/completed', params: { threadId: 'thr-right', item: { type: 'agentMessage', text: '正确结果' } } });
  proc.emitJson({ method: 'turn/completed', params: { threadId: 'thr-right', turn: { status: 'completed' } } });

  assert.equal(await pending, '正确结果');
});

test('stdin.write 同步抛错时返回通信写入失败', async (t) => {
  const proc = createFakeProc(t);
  proc.stdin.write = (() => {
    throw new Error('broken pipe');
  }) as Proc['stdin']['write'];

  await assert.rejects(runCodex(baseRequest, () => proc), /Codex 通信写入失败/);
  assert.equal(proc.killed, true);
});
