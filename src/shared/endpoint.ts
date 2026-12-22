// SPDX-License-Identifier: GPL-3.0-only
const TERMINAL_PATH_SUFFIX = /\/(?:chat\/completions|models)$/;
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/;

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || LOOPBACK_IPV4.test(host);
}

export function normalizedBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Base URL 不能为空');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Base URL 格式无效');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Base URL 仅支持 https 或本机 http 地址');
  }

  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error('仅本机地址允许使用 http，请改用 https');
  }

  if (url.username || url.password) {
    throw new Error('Base URL 不能包含账号或密码');
  }

  if (url.search || trimmed.includes('?')) {
    throw new Error('Base URL 不能包含查询参数');
  }

  if (url.hash || trimmed.includes('#')) {
    throw new Error('Base URL 不能包含片段标识');
  }

  const pathname = url.pathname
    .replace(/\/+$/, '')
    .replace(TERMINAL_PATH_SUFFIX, '')
    .replace(/\/+$/, '');

  return `${url.origin}${pathname}`;
}

export function sameBase(a: string, b: string): boolean {
  try {
    return normalizedBase(a) === normalizedBase(b);
  } catch {
    return false;
  }
}
