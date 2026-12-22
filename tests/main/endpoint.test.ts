// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizedBase, sameBase } from '../../src/shared/endpoint';

describe('normalizedBase', () => {
  it('normalizes https://api.example.com/v1 variants', () => {
    const expected = 'https://api.example.com/v1';
    assert.equal(normalizedBase('https://api.example.com/v1'), expected);
    assert.equal(normalizedBase('  https://api.example.com/v1/  '), expected);
    assert.equal(normalizedBase('https://api.example.com/v1///'), expected);
    assert.equal(normalizedBase('https://API.Example.com:443/v1/'), expected);
    assert.equal(normalizedBase('https://api.example.com/v1/chat/completions'), expected);
    assert.equal(normalizedBase('https://api.example.com/v1/chat/completions/'), expected);
    assert.equal(normalizedBase('https://api.example.com/v1/models'), expected);
    assert.equal(normalizedBase('https://api.example.com/v1/models/'), expected);
  });

  it('trims terminal suffixes at root and preserves custom paths', () => {
    assert.equal(normalizedBase('https://api.example.com/'), 'https://api.example.com');
    assert.equal(normalizedBase('https://api.example.com/chat/completions'), 'https://api.example.com');
    assert.equal(normalizedBase('https://api.example.com/models/'), 'https://api.example.com');
    assert.equal(
      normalizedBase('https://api.example.com/custom/gateway/v1/chat/completions'),
      'https://api.example.com/custom/gateway/v1',
    );
    assert.equal(
      normalizedBase('https://api.example.com/v1/models/extra'),
      'https://api.example.com/v1/models/extra',
    );
    assert.equal(
      normalizedBase('https://api.example.com/v1/custom-models'),
      'https://api.example.com/v1/custom-models',
    );
  });

  it('allows http only on loopback hosts', () => {
    assert.equal(normalizedBase('http://localhost:11434/v1/'), 'http://localhost:11434/v1');
    assert.equal(normalizedBase('http://127.0.0.1:8080/v1/chat/completions'), 'http://127.0.0.1:8080/v1');
    assert.equal(normalizedBase('http://[::1]:8080/v1/models/'), 'http://[::1]:8080/v1');

    assert.throws(() => normalizedBase('http://api.example.com/v1'), /本机/);
    assert.throws(() => normalizedBase('http://127.example.com/v1'), /本机/);
    assert.throws(() => normalizedBase('http://192.168.1.10/v1'), /本机/);
  });

  it('rejects empty, malformed, unsupported protocol, credentials, query, and fragment', () => {
    assert.throws(() => normalizedBase('   '), /不能为空/);
    assert.throws(() => normalizedBase('not-a-url'), /格式无效/);
    assert.throws(() => normalizedBase('ftp://api.example.com/v1'), /仅支持/);
    assert.throws(() => normalizedBase('https://user:pass@api.example.com/v1'), /账号或密码/);
    assert.throws(() => normalizedBase('https://user@api.example.com/v1'), /账号或密码/);
    assert.throws(() => normalizedBase('https://api.example.com/v1?foo=bar'), /查询参数/);
    assert.throws(() => normalizedBase('https://api.example.com/v1?'), /查询参数/);
    assert.throws(() => normalizedBase('https://api.example.com/v1#section'), /片段标识/);
    assert.throws(() => normalizedBase('https://api.example.com/v1#'), /片段标识/);
  });
});

describe('sameBase', () => {
  it('matches equivalent base URLs for key retention', () => {
    assert.equal(
      sameBase('https://api.example.com/v1', 'https://api.example.com/v1/chat/completions/'),
      true,
    );
    assert.equal(
      sameBase('https://api.example.com/v1/', 'https://API.EXAMPLE.COM/v1/models'),
      true,
    );
    assert.equal(sameBase('https://api.example.com/v1', 'https://api.example.com'), false);
    assert.equal(sameBase('https://api.example.com/v1', 'https://api.example.com/v2'), false);
  });

  it('returns false when either URL is invalid', () => {
    assert.equal(sameBase('http://api.example.com/v1', 'http://api.example.com/v1'), false);
    assert.equal(sameBase('https://api.example.com/v1?x=1', 'https://api.example.com/v1'), false);
    assert.equal(sameBase('', ''), false);
  });
});
