/**
 * **路由清单**守卫 —— 「注册在 Hono 上的路由集合」不许漂移。
 *
 * ⭐⭐⭐ 为什么需要它（2026-10-22 实测发现）：
 *   gateway 的 72 条路由**几乎全在 `launcher.ts` 一个文件里**（2235 行）⇒
 *   plan 076 R10 明写「必须拆 `routes/`，否则 CI 直接红」
 *   ⇒ 拆分是**必然要做的**，但拆分时**最容易丢的就是路由**：
 *   少注册一条 ⇒ 前端某个功能**静默 404**（不报错，只是那个功能不见了）。
 *
 *   ⭐ 而本仓**只有 2 个端点族有路由级 HTTP 测试**
 *   （`/api/mcp/tools` 与 `/api/sandbox/*`）⇒ 其余 70 条**没有**路由级覆盖
 *   ⇒ ⇒ 拆分若无清单守卫 ⇒ **丢路由不会被任何测试发现**。
 *
 * ⇒ 本守卫把「路由集合」变成**一份可核对的清单**：
 *   ① 清单里的每条路由都**真的注册了**（漏注册 ⇒ 红）
 *   ② **实际注册了但不在清单里**的路由 ⇒ 红（新增路由要同步清单 ⇒ 不会悄悄多出）
 *   ③ 条数一致（防「只比了交集」这类空判据）
 *
 * ⭐ 清单用**快照文件**存（`routes.snapshot.json`）⇒
 *   拆分只是「把注册代码搬到别的文件」，**路由集合不变** ⇒ 快照不动 ⇒ 绿灯
 *   ⇒ 拆分真正验证的是「**没丢没多**」，这正是我们想要的。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { app } from '../launcher';

interface RouteEntry {
  method: string;
  path: string;
}

// ⭐ 快照在 `src/server/routes.snapshot.json` ⇒ 从 `__tests__/` 往上 **1** 级
const SNAPSHOT_PATH = join(import.meta.dir, '..', 'routes.snapshot.json');

/**
 * 枚举 app 上真正注册的路由。
 *
 * ⭐⭐ **Hono 的 `app.routes` 会把「每个中间件」也记一条**
 *   （`app.get('/x', mw, handler)` ⇒ 两条 `/x` 的 GET 记录）
 *   ⇒ 原始列表里同一个 (method, path) 会出现多次 ⇒ **必须按 (method, path) 去重**
 *   ⇒ 实测：原始 147 条 ⇒ 去重后 **72** 条才是真实路由数。
 */
function registeredRoutes(): RouteEntry[] {
  const raw = (app as unknown as { routes: { path: string; method: string }[] }).routes ?? [];
  const seen = new Map<string, RouteEntry>();
  for (const r of raw) {
    const method = String(r.method).toUpperCase();
    if (r.path === '*' || method === 'ALL') continue;
    const key = `${method} ${r.path}`;
    if (!seen.has(key)) seen.set(key, { method, path: r.path });
  }
  return [...seen.values()].sort((a, b) =>
    a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
  );
}

describe('⭐⭐⭐ 路由清单守卫（拆 launcher.ts 的安全网）', () => {
  const actual = registeredRoutes();
  const expected = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf-8')) as RouteEntry[];

  test('① ⭐ 清单里的每条路由都**真的注册了**（漏注册 ⇒ 红）', () => {
    const actualKeys = new Set(actual.map((r) => `${r.method} ${r.path}`));
    const missing = expected.filter((r) => !actualKeys.has(`${r.method} ${r.path}`));
    expect(missing.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  test('② ⭐ 实际注册了但**不在清单里**的路由 ⇒ 红（新增路由要同步清单）', () => {
    const expectedKeys = new Set(expected.map((r) => `${r.method} ${r.path}`));
    const extra = actual.filter((r) => !expectedKeys.has(`${r.method} ${r.path}`));
    expect(extra.map((r) => `${r.method} ${r.path}`)).toEqual([]);
  });

  test('③ ⭐ 清单不是空的（空判据会伪装成绿灯）', () => {
    expect(expected.length).toBeGreaterThan(30);
    expect(actual.length).toBeGreaterThan(30);
  });

  test('④ ⭐ 清单里没有重复项（同一个 method+path 出现两次说明清单本身脏了）', () => {
    const keys = expected.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('⑤ ⭐ 清单条数与实际一致（防「只比了交集」这类空判据）', () => {
    expect(actual.length).toBe(expected.length);
  });
  test('⑥ ⭐⭐ 路由模块里不许有**同层**相对引用（require/import 都算）', () => {
    // ⭐⭐ 2026-10-22 实测踩到：`sse.ts` 里有 `require('./ws-bus')`（**不是** `import`）
    //   ⇒ 搬进 `routes/` 后它变成了 `routes/ws-bus`（不存在）
    //   ⇒ **SSE 端点 500**（路由注册着、清单守卫也绿 ⇒ 只有真跑才看得到）
    //   ⇒ ⇒ 「同层相对引用」在 `routes/` 里**一定是错的** ⇒ 直接禁掉。
    const dir = join(import.meta.dir, '..', 'routes');
    const offenders: string[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.ts')) continue;
      const src = readFileSync(join(dir, f), 'utf-8');
      // 只看**代码**里的（注释里的不算）⇒ 粗略地剥掉行注释
      const code = src.replace(/\/\/[^\n]*/g, '');
      for (const re of [/require\('\.\//g, /import\('\.\//g, /from '\.\//g]) {
        let m: RegExpExecArray | null;
        while ((m = re.exec(code)) !== null) {
          offenders.push(`${f}: ${m[0]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

});
