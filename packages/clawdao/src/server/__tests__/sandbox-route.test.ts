/**
 * 沙箱 HTTP 端点的**端到端**守卫（2026-10-22）。
 *
 * ⭐⭐⭐ **为什么必须是端到端（过 Hono）**：
 *   隔离性验收（§3.6.25）走的是**直接调 `execInSandbox()`** ⇒ 全绿；
 *   而**产品真实路径**（CLI → HTTP → 网关）**从没被跑过** ⇒
 *   于是 `POST /api/sandbox/exec` 里那句
 *   `await c.json().catch(() => ({}))` 一直躺着：
 *   Hono 里 `c.json()` 是**响应构造器**（返回 `Response`），**不是 Promise**
 *   ⇒ `.catch` 不存在 ⇒ **TypeError ⇒ 500**
 *   ⇒ **这条端点从来没成功返回过**。
 *
 *   ⇒ 教训：**验里层 ≠ 验产品** ⇒ 凡是「HTTP 端点」，守卫必须**过 Hono**。
 *
 * ⭐⭐⭐ 同一个 grep 陷阱：这段错代码是**跨行**写的
 *   （`c` 换行 `.json<...>()` 换行 `.catch(...)`）
 *   ⇒ `grep "c.json().catch"` **抓不到** ⇒
 *   ⇒ 本文件另加一条**静态守卫**（剥注释 + 折叠空白后扫 `await c . json`）。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { app } from '../launcher';
import { getAuthToken } from '../auth';

function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

describe('沙箱 HTTP 端点 —— ⭐⭐ 端到端（过 Hono，不是直接调 handler）', () => {
  test('① POST /api/sandbox/exec 不是 500（body 读取用 c.req.json()）', async () => {
    // ⭐ 之前这层是 500：`await c.json().catch(...)` ⇒ `c.json().catch is not a function`
    //   ⇒ Hono 的 `c.json()` 是**响应构造器** ⇒ `.catch` 不存在。
    const res = await app.request('/api/sandbox/exec', {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'echo hi', cwd: process.cwd() }),
    });
    // ⭐ 不管沙箱开没开，都**不能是 500**（500 = 代码炸了）。
    //   沙箱关着时路由会正常返回 200（ranIn:'local'）⇒ 这才是「代码没炸」。
    expect(res.status).not.toBe(500);
    const body = await res.json();
    expect(body).not.toHaveProperty('error');
  });

  test('② 缺 cwd ⇒ 400（且**不是** 500 ⇒ 说明 body 真的被解析了）', async () => {
    const res = await app.request('/api/sandbox/exec', {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'echo hi' }),
    });
    expect(res.status).toBe(400);
    // ⭐ `res.json()` 的类型是 `unknown` ⇒ 直接取 `.error` 会报 TS18046
    const body = (await res.json()) as { error?: string };
    expect(String(body.error ?? '')).toContain('cwd');
  });

  test('③ body 是坏 JSON ⇒ 也不能 500（要回落到空 body ⇒ 400）', async () => {
    const res = await app.request('/api/sandbox/exec', {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect(res.status).not.toBe(500);
  });

  test('④ GET /api/sandbox/status 正常返回（形状自洽）', async () => {
    const res = await app.request('/api/sandbox/status', { headers: authHeaders() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('mode');
    expect(body).toHaveProperty('image');
    expect(body).toHaveProperty('dockerAvailable');
  });
});

describe('⭐⭐⭐ 静态守卫：路由读 body 必须用 `c.req.json()`（不能是 `c.json()`）', () => {
  /**
   * 剥注释 + **折叠空白**（⭐ 关键：错代码是**跨行**写的，
   * 不折叠空白就匹配不到 ⇒ 就会「以为查过了」）。
   */
  function stripCommentsAndCollapse(src: string): string {
    // 先去掉行注释与块注释（保持长度不重要的场景下，可用简单状态机）
    let out = '';
    let i = 0;
    let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
    let tplInterp = 0;
    while (i < src.length) {
      const c = src[i];
      const next = src[i + 1];
      if (state === 'code') {
        if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
        if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
        if (c === "'") { state = 'sq'; out += c; i += 1; continue; }
        if (c === '"') { state = 'dq'; out += c; i += 1; continue; }
        if (c === '`') { state = 'tpl'; out += c; i += 1; continue; }
        out += c; i += 1; continue;
      }
      if (state === 'line') { if (c === '\n') { state = 'code'; } i += 1; continue; }
      if (state === 'block') { if (c === '*' && next === '/') { state = 'code'; i += 2; continue; } i += 1; continue; }
      if (c === '\\') { out += ' '; i += 2; continue; }
      if (state === 'sq' && c === "'") { state = 'code'; out += c; i += 1; continue; }
      if (state === 'dq' && c === '"') { state = 'code'; out += c; i += 1; continue; }
      if (state === 'tpl') {
        if (c === '$' && next === '{') { tplInterp += 1; out += ' '; i += 2; continue; }
        if (c === '}' && tplInterp > 0) { tplInterp -= 1; out += c; i += 1; continue; }
        if (c === '`' && tplInterp === 0) { state = 'code'; out += c; i += 1; continue; }
        out += c; i += 1; continue;
      }
      out += c; i += 1;
    }
    // ⭐ 折叠所有空白（含换行）⇒ 跨行的调用点也能匹配
    return out.replace(/\s+/g, ' ');
  }

  const SRC_DIR = join(import.meta.dir, '..', '..');

  /** 整个 `src/` 下的所有 .ts（**排除**测试文件自身）。 */
  function sourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) sourceFiles(p, out);
      else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) out.push(p);
    }
    return out;
  }

  test('① ⭐ 没有 `await c.json(...)`（await 响应构造器永远是错的）', () => {
    // ⭐ 扫**整个 src**（123 个文件）而不是只扫 routes/：
    //   错法可能在任何定义路由的地方（launcher.ts 里就有一大片）。
    const files = sourceFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(50);
    const bad: string[] = [];
    for (const f of files) {
      const code = stripCommentsAndCollapse(readFileSync(f, 'utf-8'));
      // `c` 后面（可隔空白）跟 `.json(` ⇒ 就是把响应构造器当请求体读
      const re = /await\s+c\s*\.\s*json\s*[(<]/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) {
        bad.push(`${f.slice(SRC_DIR.length + 1)}: ${code.slice(m.index, m.index + 60)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test('② ⭐ 没有 `c.json(...).catch` / `.then`（响应构造器没有 promise 方法）', () => {
    const files = sourceFiles(SRC_DIR);
    const bad: string[] = [];
    for (const f of files) {
      const code = stripCommentsAndCollapse(readFileSync(f, 'utf-8'));
      const re = /c\s*\.\s*json\s*[(<][^;]{0,200}?\.\s*(catch|then)\s*\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(code)) !== null) {
        bad.push(`${f.slice(SRC_DIR.length + 1)}: ${code.slice(m.index, m.index + 70)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test('③ ⭐ 守卫**自证**：合成的坏代码必须被抓（否则这条是空判据）', () => {
    // 跨行写法（与真实事故同形）
    const bad = 'const body = await c\n  .json<{a?:string}>()\n  .catch(() => ({}));';
    const code = stripCommentsAndCollapse(bad);
    expect(/await\s+c\s*\.\s*json\s*[(<]/.test(code)).toBe(true);
    // 正确写法不该被抓
    const good = 'const body = await c.req.json<{a?:string}>().catch(() => null);';
    expect(/await\s+c\s*\.\s*json\s*[(<]/.test(stripCommentsAndCollapse(good))).toBe(false);
    // 而**响应**构造器的正常用法（return c.json(...)）不该被抓
    const resp = 'return c.json({ ok: true }, 200);';
    expect(/await\s+c\s*\.\s*json\s*[(<]/.test(stripCommentsAndCollapse(resp))).toBe(false);
  });
});
