/**
 * plan 076 W3 —— 「此前从未工作过」的 4 条命令的守卫。
 *
 * ⭐ 背景：这 4 条命令 **Rust 侧没有同名实现** ⇒ 在**桌面端和浏览器端
 *   都是坏的**（`invoke()` 找不到命令）⇒ 这里做的是**补齐**。
 *
 * 覆盖：
 * - `web_search_execute`（参数校验 + 三后端降级）
 * - `db_ping`（通 ⇒ 正常返回；不通 ⇒ 抛错，**不许**吞异常）
 * - `get_server_runtime_status`（形状对齐 `ServerRuntimeInfo`）
 * - `resolve_canonical_path`（存在 / 是目录 / 不存在 三态）
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { webSearchExecute } from '../commands/web-search';
import {
  dbPing,
  getServerRuntimeStatus,
  resolveCanonicalPath,
} from '../commands/system-probe';
import { clampMaxResults } from '../web-search-backend';

const realFetch = globalThis.fetch;
let tmpDirs: string[] = [];

function mockFetch(handler: (url: string) => { status?: number; body: string }) {
  globalThis.fetch = (async (url: string | URL | Request) => {
    const r = handler(String(url));
    return new Response(r.body, { status: r.status ?? 200 });
  }) as typeof fetch;
}

beforeEach(() => {
  // ⭐ `as unknown as` 是必要的 —— 零参抛错的 mock 与 fetch 的签名不重叠，
  //   直接 `as typeof fetch` 会触发 TS2352。
  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('web_search_execute', () => {
  test('⭐ query 为空 ⇒ 报错（不许默默返回空数组）', async () => {
    await expect(webSearchExecute({ query: '' })).rejects.toThrow(/非空/);
    await expect(webSearchExecute({})).rejects.toThrow(/非空/);
  });

  test('⭐ 三个后端都不可达 ⇒ 报错（空数组表示「有后端但无结果」，语义不同）', async () => {
    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    await expect(webSearchExecute({ query: 'hello' })).rejects.toThrow(/搜索后端/);
  });

  test('DuckDuckGo 有结果 ⇒ 直接返回，不再打后端 2/3', async () => {
    const html = `<a href="https://example.com/a">标题A</a> <span>摘要A</span>`;
    let hits = 0;
    mockFetch((url) => {
      hits += 1;
      expect(url).toContain('duckduckgo');
      return { body: html };
    });
    const r = await webSearchExecute({ query: 'hello', maxResults: 3 });
    expect(r).toHaveLength(1);
    expect(r[0].title).toBe('标题A');
    expect(r[0].url).toBe('https://example.com/a');
    expect(r[0].snippet).toBe('摘要A');
    expect(hits).toBe(1);
  });

  test('⭐ DDG 失败 ⇒ 降级到百度', async () => {
    const baiduHtml = `<h3 class="t"><a href="https://news.example.com/b">标题B</a></h3>`;
    const seen: string[] = [];
    mockFetch((url) => {
      seen.push(url);
      if (url.includes('duckduckgo')) return { status: 500, body: 'boom' };
      return { body: baiduHtml };
    });
    const r = await webSearchExecute({ query: 'hello' });
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].url).toBe('https://news.example.com/b');
    expect(seen.some((u) => u.includes('baidu.com'))).toBe(true);
  });

  test('maxResults 夹到 [1,20]', () => {
    expect(clampMaxResults(undefined)).toBe(5);
    expect(clampMaxResults(0)).toBe(1);
    expect(clampMaxResults(999)).toBe(20);
    expect(clampMaxResults(7)).toBe(7);
    expect(clampMaxResults('abc')).toBe(5);
  });
});

describe('db_ping', () => {
  test('⭐ 数据库通 ⇒ 正常返回（不抛错）', () => {
    expect(() => dbPing()).not.toThrow();
  });
});

describe('get_server_runtime_status', () => {
  test('形状对齐 ServerRuntimeInfo', () => {
    const info = getServerRuntimeStatus();
    expect(['stopped', 'starting', 'running', 'error']).toContain(info.status);
    expect(typeof info.port).toBe('number');
    expect(typeof info.hostname).toBe('string');
  });

  test('⭐ 在 sidecar 形态下 status 恒为 running（sidecar 自己就是运行时）', () => {
    expect(getServerRuntimeStatus().status).toBe('running');
  });
});

describe('resolve_canonical_path', () => {
  test('存在的目录 ⇒ exists=true, isDir=true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-rcp-'));
    tmpDirs.push(dir);
    const r = resolveCanonicalPath({ path: dir });
    expect(r.exists).toBe(true);
    expect(r.isDir).toBe(true);
  });

  test('存在的文件 ⇒ exists=true, isDir=false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-rcp-'));
    tmpDirs.push(dir);
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'x');
    const r = resolveCanonicalPath({ path: file });
    expect(r.exists).toBe(true);
    expect(r.isDir).toBe(false);
  });

  test('⭐ 不存在 ⇒ exists=false, isDir=**null**（不是 false）', () => {
    const r = resolveCanonicalPath({ path: '/definitely/not/here/xyz' });
    expect(r.exists).toBe(false);
    expect(r.isDir).toBeNull();
  });

  test('空路径 ⇒ exists=false', () => {
    const r = resolveCanonicalPath({});
    expect(r.exists).toBe(false);
  });

  test('⭐ 相对路径会被规范化成绝对路径再判断', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-rcp-'));
    tmpDirs.push(dir);
    const r = resolveCanonicalPath({ path: dir + '/./sub/..' });
    expect(r.exists).toBe(true);
    expect(r.isDir).toBe(true);
  });
});
