/**
 * ⭐⭐⭐ v1.0.33 / fix-45 —— **不许裸 `fetch()` 打 gateway 的 `/api/*`**。
 *
 * ## 这条闸门钉的是什么
 *
 * 2026-10-30 用户实测（devtools 截图）：桌面端每 2 秒刷一条红色
 * `401 Unauthorized`，URL 是
 *   `http://127.0.0.1:5291/api/cron/pending?topic=…`
 *   `http://127.0.0.1:5291/api/memory/cron/pending?topic=…`
 *
 * ### 根因（不是「token 过期」，是**请求压根没带凭据**）
 *
 * · 这两个轮询器用的是**裸 `fetch()`** ⇒ 没有 `Authorization` 头；
 * · 桌面形态是**跨源**的（Tauri webview ⇒ `http://127.0.0.1:5291`）⇒
 *   `SameSite=Strict` 的会话 cookie **送不到** ⇒ 两条凭证通道同时落空；
 * · gateway 的 `authMiddleware` 判「Missing Authorization header or
 *   session cookie」⇒ **401**。
 *
 * ⭐ **同一个洞还有更深的版本**（这次一并挖出来的）：
 *   `/api/cron/register` / `update` / `unregister` / `status`、
 *   `/api/scripts/run` 与 `/api/sessions/:key/model`
 *   **同样**是裸 fetch ⇒
 *   · **定时任务根本没注册进 gateway 的调度器**；
 *   · **记忆抽取 / 合并 / 梦境反思**整条链静默失败；
 *   · **切换模型后不记录 model_change**。
 *   它们不报错、不刷屏，只在业务上「没发生」
 *   ⇒ 「401 噪音」只是这个洞**最吵的那个出口**，不是全部。
 *
 * ### ⭐⭐ 为什么判据用**路由清单**而不是「URL 长得像不像 /api/」
 *
 * 「凡是有 `/api/` 就当 gateway」会**误伤外网**：
 *   `https://openrouter.ai/api/v1/models`（外网）、
 *   `${ollamaRoot}/api/tags`（本地 ollama）、
 *   `/api/v1/desktop-auth/handoff/ack`（ddn-hub）—— 都不是 gateway。
 *
 * ⇒ 真相源取 **gateway 自己的路由清单**
 *   （`packages/clawdao/src/server/routes.snapshot.json`，
 *   由 `route-inventory.test.ts` 守着，72 条）。
 *   ⇒ **「是不是 gateway 的端点」由契约回答，不由语法猜。**
 *   （这正是 fix-22 总结的病根：「守卫/量具依赖「实现位置」而不是「契约」」。）
 *
 * ### 为什么要有这条闸门（而不是修完就算了）
 *
 * 同一个错**还会再犯**：新写一个轮询器时，裸 `fetch()` 是最自然的写法，
 * 而它的失败形态是「控制台有点红」+「功能悄悄没通电」，
 * **没有任何测试会红**。
 *
 * ⇒ 这条闸门把「打 gateway 的 `/api/*`」这件事收敛到**一条通道**：
 *   `fetchWithAuth`（桌面形态带 Bearer / 浏览器形态先建会话 cookie）。
 *
 * ## ⭐⭐ 为什么必须**先剥注释**再扫（fix-39 的 M5 教训，本仓第三次）
 *
 * 判据是「读源码」⇒ 注释里出现的 `fetch('/api/...')` 会被当成代码读出来
 * ⇒ 守卫恒绿、变异直接漏过。
 * 本仓已经在 Δ155（sidecar `launcher.ts`）、Δ164（`App.tsx`）各踩过一次。
 * ⇒ 这里**必须**复用 `test-utils/stripSourceComments`（仓内**唯一**那份实现）。
 *
 * ## ⚠️ 这条闸门的**已知边界**（写清楚，免得被当成更强的工具）
 *
 * · 只看**字面量**里的端点：`fetch(someVariable)` 这种动态 URL **扫不到**
 *   ⇒ 动态 URL 的调用点必须**人工**保证走 `fetchWithAuth`。
 * · 只覆盖 `packages/web`（前端）；sidecar 侧有自己的路由守卫。
 *
 * @module services/http/__tests__/noRawGatewayFetch
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const SRC_ROOT = join(__dirname, '..', '..', '..');
const PKG_ROOT = join(SRC_ROOT, '..');
const REPO_ROOT = join(PKG_ROOT, '..');
/** gateway 自己的路由清单（契约的唯一真相源）。 */
const ROUTE_SNAPSHOT = join(REPO_ROOT, 'clawdao', 'src', 'server', 'routes.snapshot.json');

/**
 * 允许裸 `fetch()` 的地方 —— 每一处都必须**写明理由**。
 *
 * ⭐ 判据：**只有「不需要凭据的端点」才允许裸 fetch**。
 *   全「需要凭据」的端点一律走 `fetchWithAuth`。
 */
const ALLOWED_RAW_FETCH: Array<{ file: string; endpoint: string; why: string }> = [
  {
    file: 'src/services/http/gatewayService.ts',
    endpoint: '/api/health',
    why: '健康探针 —— gateway **刻意**不鉴权（无鉴权路由表里就它一个）。' +
      '它被用来判断「sidecar 起没起」，此刻还**拿不到** token。',
  },
  {
    file: 'src/services/scriptRunner.ts',
    endpoint: '/api/health',
    why: '同上（`isAvailable()` 的探活）。',
  },
  {
    file: 'src/services/http/session.ts',
    endpoint: '/api/session',
    why: '**它就是种会话 cookie 的那条** ⇒ 必须免鉴权，' +
      '否则就变成「要先有 cookie 才能拿到 cookie」的死循环。',
  },
];

/** 测试文件不算「生产调用点」。 */
function isTestFile(rel: string): boolean {
  return /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.(ts|tsx)$/.test(rel);
}

function walk(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** gateway 路由清单（去掉 SPA 兜底的 `/*`）。 */
function gatewayRoutes(): string[] {
  const raw = JSON.parse(readFileSync(ROUTE_SNAPSHOT, 'utf8')) as Array<{ path: string }>;
  return raw.map((r) => r.path).filter((p) => p !== '/*');
}

/**
 * 这个字面量路径是不是 gateway 的端点。
 *
 * ⭐ 逐段比对，`:param` 段匹配任意单段，且**允许字面量只是路由的一段前缀**
 *   （源码里模板串带插值时，只能拿到前缀：
 *    `` `/api/sessions/${encodeURIComponent(k)}/model` `` ⇒ `/api/sessions/`）。
 */
function isGatewayRoute(endpoint: string, routes: string[]): boolean {
  const path = endpoint.split('?')[0] ?? endpoint;
  const segs = path.split('/').filter(Boolean);
  if (segs.length === 0) return false;
  return routes.some((r) => {
    const rsegs = r.split('/').filter(Boolean);
    // 字面量前缀不能比整条路由还长。
    if (rsegs.length < segs.length) return false;
    // 逐段比对（`:param` 段匹配任意单段）；**前缀必须落在段边界上**
    // ⇒ `/api/session` 不会命中 `/api/sessions`。
    return segs.every((s, i) => rsegs[i].startsWith(':') || rsegs[i] === s);
  });
}

/** 从 `fetch(` 往后取一段窗口，用来判断它打的是哪个端点。 */
function windowAfter(src: string, at: number): string {
  return src.slice(at, at + 240);
}

/**
 * 取出窗口里的**相对**端点前缀（`/api/xxx`）。
 *
 * ⭐ 只认「`/api/` 前面是引号 / 反引号 / `}`」的形态
 *   ⇒ 外网 URL（`https://openrouter.ai/api/v1/models`）**不会**被误判
 *   —— 它的 `/api/` 前面是 `.ai`。
 *
 * ⭐ 遇到模板串插值就**截断**（`${…}` 里的内容不是字面量）
 *   ⇒ 返回的是**前缀**（`/api/sessions/`）⇒ 由 `isGatewayRoute` 做前缀匹配。
 */
function endpointOf(windowText: string): string | null {
  const m = windowText.match(/(['"`}])\/api\/[A-Za-z0-9_\-./]*/);
  if (!m) return null;
  return m[0].slice(1);
}

/**
 * 允许名单判定：文件 + 端点都对上才算豁免。
 *
 * ⭐ 端点比较**必须落在段边界上** ⇒ `/api/session` 不会豁免 `/api/sessions/…`。
 */
function isAllowed(rel: string, endpoint: string): boolean {
  return ALLOWED_RAW_FETCH.some(
    (a) =>
      a.file === rel &&
      (endpoint === a.endpoint || endpoint.startsWith(a.endpoint + '/')),
  );
}

interface Violation {
  file: string;
  line: number;
  endpoint: string;
  text: string;
}

function scan(): Violation[] {
  const routes = gatewayRoutes();
  const violations: Violation[] = [];
  for (const file of walk(SRC_ROOT)) {
    const rel = relative(PKG_ROOT, file).split(sep).join('/');
    if (isTestFile(rel)) continue;

    const src = stripSourceComments(readFileSync(file, 'utf8'));
    const lines = src.split('\n');
    // ⚠️ `fetchWithAuth(` **不含**子串 `fetch(`（"fetch" 后面跟的是 "With"）
    //   ⇒ 这里天然只匹配裸 fetch。
    let idx = src.indexOf('fetch(');
    while (idx !== -1) {
      // 排除 `prefetch(` / `Prefetch(` 之类（`fetch(` 前面紧跟字母）。
      const before = idx > 0 ? src[idx - 1] : '';
      if (!/[A-Za-z0-9_$]/.test(before)) {
        const endpoint = endpointOf(windowAfter(src, idx));
        if (endpoint && isGatewayRoute(endpoint, routes) && !isAllowed(rel, endpoint)) {
          const lineNo = src.slice(0, idx).split('\n').length;
          violations.push({
            file: rel,
            line: lineNo,
            endpoint,
            text: lines[lineNo - 1]?.trim() ?? '',
          });
        }
      }
      idx = src.indexOf('fetch(', idx + 1);
    }
  }
  return violations;
}

describe('v1.0.33 / fix-45 —— 打 gateway 的 /api/* 只能走 fetchWithAuth', () => {
  it('① ⭐⭐ 没有裸 fetch 打 gateway 的受保护端点', () => {
    const violations = scan();
    const report = violations
      .map((v) => `   ${v.file}:${v.line}  ${v.endpoint}  →  ${v.text}`)
      .join('\n');
    expect(
      violations,
      `发现 ${violations.length} 处裸 fetch 打 gateway 的 /api/*：\n${report}\n\n` +
        '它们**不会**带 Authorization 头 ⇒ 桌面形态（跨源）必然 401，' +
        '而且很多业务（定时任务注册、脚本执行、模型切换记录）会**静默失效**。\n' +
        '修法：改成 `fetchWithAuth(\'/api/xxx\', { … })`（它自己拼 base URL、' +
        '桌面形态带 Bearer、浏览器形态先建会话 cookie）。\n' +
        '若确实是免鉴权端点（目前只有 /api/health 与 /api/session），' +
        '把它登记进本文件的 ALLOWED_RAW_FETCH 并写明理由。',
    ).toEqual([]);
  });

  it('② 守卫本身是活的：判据抓得住一个真实的裸 fetch 样例', () => {
    // ⭐⭐ 「量具必须证明它抓得住 bug」（本仓纪律）。
    //   用一段**内存里的样例**跑同一套判据 ⇒ 若判据写坏了（永远返回 []），
    //   这条会红 ⇒ 守卫不会变成「恒绿摆设」。
    const fake = [
      "import { getGatewayUrl } from './http/gatewayBase';",
      'export async function bad() {',
      '  const res = await fetch(`${getGatewayUrl()}/api/cron/pending?since=0`);',
      '  return res.json();',
      '}',
    ].join('\n');
    const endpoint = endpointOf(windowAfter(fake, fake.indexOf('fetch(')));
    expect(endpoint, '判据连样例都读不出端点 ⇒ 守卫是摆设').toBe('/api/cron/pending');
    expect(isGatewayRoute(endpoint!, gatewayRoutes())).toBe(true);
    expect(isAllowed('src/services/whatever.ts', endpoint!)).toBe(false);
  });

  it('③ ⭐ 外网 / 非 gateway 的 /api/ 路径不许被误判（守卫不能变成噪音）', () => {
    const routes = gatewayRoutes();
    for (const external of [
      'https://openrouter.ai/api/v1/models',
      'http://127.0.0.1:11434/api/tags',
      'https://ddn-hub.example.com/api/v1/desktop-auth/handoff/ack',
    ]) {
      const endpoint = endpointOf(windowAfter(`fetch('${external}')`, 0));
      if (endpoint) {
        expect(
          isGatewayRoute(endpoint, routes),
          `外网地址 ${external} 被当成了 gateway 端点（${endpoint}）⇒ 守卫会变成噪音`,
        ).toBe(false);
      }
    }
  });

  it('④ 豁免名单里的端点确实是免鉴权的（不是随口写的）', () => {
    for (const a of ALLOWED_RAW_FETCH) {
      expect(a.why.trim().length, `${a.file} 的豁免理由不能是空话`).toBeGreaterThan(10);
      expect(a.endpoint.startsWith('/api/')).toBe(true);
    }
    const allowedEndpoints = new Set(ALLOWED_RAW_FETCH.map((a) => a.endpoint));
    expect(allowedEndpoints.has('/api/health')).toBe(true);
    expect(allowedEndpoints.has('/api/session')).toBe(true);
    // ⭐ 关键：**只有**这两个端点免鉴权 ⇒ 不许悄悄多登记。
    expect(ALLOWED_RAW_FETCH.length).toBe(3); // /api/health 出现两次（两个文件）
  });

  it('⑤ 豁免名单里列的文件必须真的存在（不许登记一个不存在的路径）', () => {
    for (const a of ALLOWED_RAW_FETCH) {
      expect(
        () => readFileSync(join(PKG_ROOT, a.file), 'utf8'),
        `豁免名单里的 ${a.file} 不存在 ⇒ 这条豁免是幻觉`,
      ).not.toThrow();
    }
  });

  it('⑥ 路由清单读得到（真相源没丢）', () => {
    const routes = gatewayRoutes();
    expect(routes.length, '路由清单读不到 ⇒ 全部判据会空转').toBeGreaterThan(50);
    expect(routes).toContain('/api/cron/pending');
    expect(routes).toContain('/api/memory/cron/pending');
  });
});
