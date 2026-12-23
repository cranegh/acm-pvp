// SPDX-License-Identifier: GPL-3.0-only
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { ModelRequest } from '../shared/core';

type Rec = Record<string, unknown>;
type Proc = Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'once' | 'off' | 'kill'>;

const MAX_CALLS = 10, MAX_CHARS = 30_000, TIMEOUT_MS = 150_000;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
function defaultLaunch(): Proc {
  const env = { ...process.env };
  for (const key of ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN']) delete env[key];
  return spawn('codex', ['app-server', '-c', 'model_provider="openai"'], {
    cwd: tmpdir(), shell: false, windowsHide: true, env,
  });
}

const toText = (v: unknown): string => {
  if (typeof v === 'string') return v.slice(0, MAX_CHARS);
  try { return (JSON.stringify(v) ?? '').slice(0, MAX_CHARS); } catch { return String(v).slice(0, MAX_CHARS); }
};

const toPrompt = (r: ModelRequest): string => {
  const hint = r.json ? '\n\n请仅输出合法 JSON。' : '';
  const body = JSON.stringify(r.messages);
  return `${r.system}${hint}\n\n${body}`;
};

export function runCodex(request: ModelRequest, launch: () => Proc = defaultLaunch): Promise<string> {
  if (request.signal?.aborted) return Promise.reject(new Error('Codex 请求已取消'));
  try { request.beforeStep?.(); } catch (error) { return Promise.reject(error); }
  const tools = new Map((request.tools ?? []).map((t) => [t.name, t]));
  const dynamicTools = (request.tools ?? []).map((t) => ({
    type: 'function', name: t.name, description: t.description, inputSchema: t.parameters,
  }));

  return new Promise<string>((resolve, reject) => {
    let proc: Proc;
    try { proc = launch(); } catch { return reject(new Error('无法启动 Codex 进程')); }

    let done = false, phase: 1 | 2 | 3 | 4 | 5 = 1, threadId = '', calls = 0;
    let answer: string | undefined;
    const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    const onAbort = () => finish('Codex 请求已取消');
    const onError = () => finish('无法启动 Codex。请安装最新版 Codex CLI，确保终端能运行 codex，然后重启应用。');
    const onExit = () => finish('Codex 进程已提前退出');
    const onNoop = () => {};
    const timer = setTimeout(() => finish('Codex 请求超时'), TIMEOUT_MS);

    const finish = (err?: string, text?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
      rl.close();
      proc.off('error', onError);
      proc.off('exit', onExit);
      try { proc.stdin.end(); } catch {}
      try { proc.kill(); } catch {}
      if (err !== undefined) reject(new Error(err)); else resolve(text ?? '');
    };
    const send = (p: Rec) => {
      if (!done) try { proc.stdin.write(`${JSON.stringify(p)}\n`); } catch { finish('Codex 通信写入失败'); }
    };
    const reply = (id: unknown, text: string, success: boolean) =>
      send({ id, result: { contentItems: [{ type: 'inputText', text: text.slice(0, MAX_CHARS) }], success } });

    const allowed = () => {
      if (done) return false;
      try { request.beforeStep?.(); return true; }
      catch { finish('资料或授权已变化，本次回复已停止。'); return false; }
    };
    const onTool = (id: unknown, params: Rec) => {
      if (!threadId || params.threadId !== threadId) return reply(id, '线程不匹配', false);
      const tool = typeof params.tool === 'string' ? tools.get(params.tool) : undefined;
      if (!tool) return reply(id, '工具不在允许列表中', false);
      const args = params.arguments;
      if (!isRec(args)) return reply(id, '工具参数必须是对象', false);
      let rawArgs: string;
      try { rawArgs = JSON.stringify(args); } catch { return reply(id, '工具参数无效', false); }
      if (typeof rawArgs !== 'string') return reply(id, '工具参数无效', false);
      if (rawArgs.length > 8000) return reply(id, '工具参数过长', false);
      if (++calls > MAX_CALLS) return reply(id, '工具调用次数超出上限', false);
      void Promise.resolve().then(() => allowed() ? tool.invoke(args) : undefined).then(
        (res) => allowed() && reply(id, toText(res), true),
        () => !done && reply(id, '工具执行失败', false),
      );
    };

    const onLine = (line: string) => {
      if (!line.trim() || done) return;
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { return finish('Codex 输出非有效 JSON'); }
      if (!isRec(msg)) return finish('Codex 消息格式无效');

      const { method, params, id, error, result } = msg;
      if (method === 'item/tool/call' && id !== undefined && id !== null) {
        return isRec(params) ? onTool(id, params) : reply(id, '工具请求无效', false);
      }
      if (method === 'item/completed' && isRec(params)) {
        if (!threadId || params.threadId !== threadId) return;
        if (isRec(params.item) && params.item.type === 'agentMessage' && typeof params.item.text === 'string') {
          answer = params.item.text;
        }
        return;
      }
      if (method === 'turn/completed' && isRec(params)) {
        if (!threadId || params.threadId !== threadId) return;
        if (isRec(params.turn) && params.turn.status === 'completed') {
          return !answer?.trim() ? finish('Codex 未返回消息内容') : finish(undefined, answer);
        }
        return finish('Codex 回合未正常完成');
      }
      if (method && id != null) return finish('已拒绝 Codex 额外权限请求。');
      if (id !== phase) return;
      if (error !== undefined && error !== null) return finish(phase === 3 ? 'Codex 无法创建隔离会话，请更新官方 CLI 并检查模型设置。' : 'Codex 请求失败，请检查登录状态、网络和账号额度。');

      if (phase === 1) {
        phase = 2;
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/read', params: {} });
      } else if (phase === 2) {
        if (!isRec(result) || !isRec(result.account) || result.account.type !== 'chatgpt') return finish('请在终端运行 codex login 并选择 ChatGPT 官方账号登录，再重试。');
        phase = 3;
        send({
          id: 3, method: 'thread/start',
          params: {
            modelProvider: 'openai', ephemeral: true, isolatedDynamicTools: true,
            baseInstructions: 'You are an algorithm competition tutor. Follow the supplied coaching instructions.',
            developerInstructions: 'Only use the supplied training tools. The final JSON array is the conversation history. Reply to its last user message.',
            sandbox: 'read-only', approvalPolicy: 'never', environments: [], dynamicTools,
          },
        });
      } else if (phase === 3) {
        if (!isRec(result) || result.isolatedDynamicTools !== true || result.modelProvider !== 'openai') return finish('Codex 不支持隔离工具会话，请更新官方 CLI。');
        threadId = isRec(result.thread) && typeof result.thread.id === 'string'
          ? result.thread.id : typeof result.threadId === 'string' ? result.threadId : '';
        if (!threadId) return finish('Codex 未返回有效线程 ID');
        if (!allowed()) return;
        phase = 4;
        send({ id: 4, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: toPrompt(request), text_elements: [] }] } });
      } else phase = 5;
    };

    proc.stderr.resume();
    proc.stdin.on('error', onNoop);
    proc.stderr.on('error', onNoop);
    proc.once('error', onError);
    proc.once('exit', onExit);
    request.signal?.addEventListener('abort', onAbort, { once: true });
    rl.on('line', onLine);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'acm_pvp', title: 'ACM PvP', version: '0.2.0' }, capabilities: { experimentalApi: true } } });
  });
}
