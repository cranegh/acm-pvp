// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ModelClient} from '../../src/main/model';
import {SettingsStore} from '../../src/main/settings';

interface CapturedRequest {
  url: string;
  opts?: RequestInit;
}

const baseInput = {
  provider: 'custom' as const,
  url: 'https://api.example.com/v1/',
  model: 'gemini-helium',
  key: 'fakeKey',
};

function createTempDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-test-'));
  t.after(() => {
    fs.rmSync(dir, {recursive: true, force: true});
  });
  return dir;
}

function createJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function readPreferences(dir: string): string {
  const filePath = path.join(dir, 'preferences.json');
  assert.equal(fs.existsSync(filePath), true);
  return fs.readFileSync(filePath, 'utf8');
}

function parseJsonBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== 'string') {
    assert.fail('Expected request body to be a JSON string');
  }
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    assert.fail('Expected request body to be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

test('切换到 Codex 后再切回 API 时保留会话密钥且不写入 preferences.json', (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  const transport = async (): Promise<Response> => createJsonResponse({});
  const model = new ModelClient(settings, transport);

  settings.saveModel(baseInput);
  assert.equal(settings.useCodex, false);
  assert.equal(model.isConfigured(), true);

  settings.saveModel({...baseInput, codex: true, key: undefined});
  assert.equal(settings.useCodex, true);

  settings.saveModel({...baseInput, key: undefined});
  assert.equal(settings.useCodex, false);
  assert.equal(model.isConfigured(), true);
  assert.equal(settings.connection({...baseInput, key: undefined}).key, baseInput.key);

  const rawPreferences = readPreferences(dir);
  assert.equal(rawPreferences.includes(baseInput.key), false);
});

test('listModels 使用已保存密钥请求 /v1/models 并返回排序去重后的模型列表', async (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  settings.saveModel(baseInput);

  const requests: CapturedRequest[] = [];
  const transport = async (url: string, opts?: RequestInit): Promise<Response> => {
    requests.push({url, opts});
    return createJsonResponse({
      data: [{id: 'model-b'}, {id: 'model-a'}, {id: 'model-b'}, {id: 'model-c'}],
    });
  };
  const model = new ModelClient(settings, transport);

  const models = await model.listModels({...baseInput, key: undefined});
  assert.deepEqual(models, ['model-a', 'model-b', 'model-c']);
  assert.equal(requests.length, 1);

  const req = requests[0];
  assert.equal(req.url, 'https://api.example.com/v1/models');
  const headers = new Headers(req.opts?.headers);
  assert.equal(headers.get('authorization'), `Bearer ${baseInput.key}`);

  const rawPreferences = readPreferences(dir);
  assert.equal(rawPreferences.includes(baseInput.key), false);
});

test('不同端点或不同提供方调用 settings.connection 时返回空密钥', (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  settings.saveModel(baseInput);

  const otherEndpoint = settings.connection({
    ...baseInput,
    url: 'https://other.example.com/v1/',
    key: undefined,
  });
  assert.equal(otherEndpoint.key, '');

  const otherProvider = settings.connection({
    ...baseInput,
    provider: 'openai' as const,
    key: undefined,
  });
  assert.equal(otherProvider.key, '');

  const rawPreferences = readPreferences(dir);
  assert.equal(rawPreferences.includes(baseInput.key), false);
});

test('model.run 使用 /v1/chat/completions 发送消息并解析返回内容', async (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  settings.saveModel(baseInput);

  const requests: CapturedRequest[] = [];
  const transport = async (url: string, opts?: RequestInit): Promise<Response> => {
    requests.push({url, opts});
    return createJsonResponse({
      choices: [{message: {content: 'ok'}}],
    });
  };
  const model = new ModelClient(settings, transport);

  const reply = await model.run({
    system: 'test',
    messages: [{role: 'user', content: 'test'}],
  });
  assert.equal(reply, 'ok');
  assert.equal(requests.length, 1);

  const req = requests[0];
  assert.equal(req.url, 'https://api.example.com/v1/chat/completions');
  assert.equal((req.opts?.method ?? '').toUpperCase(), 'POST');

  const headers = new Headers(req.opts?.headers);
  assert.equal(headers.get('authorization'), `Bearer ${baseInput.key}`);
  assert.match(headers.get('content-type') ?? '', /application\/json/i);

  const body = parseJsonBody(req.opts?.body);
  assert.equal(body.model, baseInput.model);
  assert.deepEqual(body.messages, [
    {role: 'system', content: 'test'},
    {role: 'user', content: 'test'},
  ]);

  const rawPreferences = readPreferences(dir);
  assert.equal(rawPreferences.includes(baseInput.key), false);
});

test('127.0.0.2 被视为本机地址免 Key 可配置并可获取模型列表', async (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  const localInput = {
    provider: 'custom' as const,
    url: 'http://127.0.0.2:11434/v1/',
    model: 'local-model',
    key: '',
  };
  settings.saveModel(localInput);
  assert.equal(settings.isConfigured(), true);

  const requests: CapturedRequest[] = [];
  const transport = async (url: string, opts?: RequestInit): Promise<Response> => {
    requests.push({url, opts});
    return createJsonResponse({data: [{id: 'local-model'}]});
  };
  const model = new ModelClient(settings, transport);
  const models = await model.listModels({...localInput, key: undefined});
  assert.deepEqual(models, ['local-model']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'http://127.0.0.2:11434/v1/models');
  assert.equal(new Headers(requests[0].opts?.headers).get('authorization'), null);
});

test('旧未规范化 URL 与规范化后 URL 通过 sameBase 复用已有密钥', (t) => {
  const dir = createTempDir(t);
  const vault = {
    encrypt: (text: string) => `enc:${text}`,
    decrypt: (text: string) => text.slice(4),
  };
  fs.writeFileSync(
    path.join(dir, 'preferences.json'),
    JSON.stringify({
      name: '',
      theme: 'light',
      syncMinutes: 30,
      allowCode: false,
      onboarded: false,
      roots: [],
      handles: {},
      encrypted: {model: vault.encrypt('legacyKey')},
      model: {
        provider: 'custom',
        url: 'https://API.Example.com/v1/',
        model: 'gemini-helium',
      },
      codex: false,
    }),
  );

  const settings = new SettingsStore(dir, vault);
  assert.equal(settings.isConfigured(), true);
  assert.equal(
    settings.connection({
      provider: 'custom',
      url: 'https://api.example.com/v1',
      model: 'gemini-helium',
    }).key,
    'legacyKey',
  );
});

test('工具参数为非对象 JSON 时拒绝调用工具并回传错误消息', async (t) => {
  const dir = createTempDir(t);
  const settings = new SettingsStore(dir, null);
  settings.saveModel(baseInput);

  const requests: CapturedRequest[] = [];
  let turn = 0;
  const transport = async (url: string, opts?: RequestInit): Promise<Response> => {
    requests.push({url, opts});
    turn += 1;
    if (turn === 1) {
      return createJsonResponse({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call-1',
                  type: 'function',
                  function: {name: 'ping', arguments: '[]'},
                },
              ],
            },
          },
        ],
      });
    }
    return createJsonResponse({
      choices: [{message: {content: 'done'}}],
    });
  };

  let invoked = false;
  const model = new ModelClient(settings, transport);
  const reply = await model.run({
    system: 'test',
    messages: [{role: 'user', content: 'call ping'}],
    tools: [
      {
        name: 'ping',
        description: 'test tool',
        parameters: {type: 'object', properties: {}, additionalProperties: false},
        invoke: () => {
          invoked = true;
          return {result: 'pong'};
        },
      },
    ],
  });

  assert.equal(reply, 'done');
  assert.equal(invoked, false);
  assert.equal(requests.length, 2);

  const body = parseJsonBody(requests[1].opts?.body);
  const messages = body.messages as Array<Record<string, unknown>>;
  const toolMessage = messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call-1');
  assert.ok(toolMessage);
  assert.equal(typeof toolMessage.content, 'string');
  const toolPayload = JSON.parse(toolMessage.content as string) as Record<string, unknown>;
  assert.equal(typeof toolPayload.error, 'string');
  assert.ok((toolPayload.error as string).length > 0);
});
