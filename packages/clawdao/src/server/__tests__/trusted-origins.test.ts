/**
 * ⭐⭐⭐ **「来源围栏」与「CORS 白名单」必须是同一份名单** —— 守卫。
 *
 * ## 这里钉的真 bug（2026-11-05 用户实测，dev 桌面端）
 *
 * 用户在桌面端控制台看到两条 `403 Forbidden`，抓包事实：
 *
 * ```
 * GET http://127.0.0.1:5292/api/memory/cron/pending?topic=…&since=0
 * Origin:  http://127.0.0.1:6001      ← 页面由 Vite 发（dev 桌面端）
 * Host:    127.0.0.1:5292             ← gateway 的开发端口
 * → 403  Content-Length: 86
 *      {"error":"Forbidden: origin/host mismatch: origin=127.0.0.1:6001 host=127.0.0.1:5292"}
 * ```
 *
 * ⇒ 根因**不是**鉴权，而是 `checkOrigin()` 的「同 host 不同端口也算跨源」规则
 *   把**自家的 dev 前端**当成了陌生人；而 `launcher.ts` 的 CORS 白名单
 *   **本来就**允许 `http://127.0.0.1:6001` ⇒ 同一个请求「能读响应、却被围栏 403」。
 *
 * ## 四条守卫
 *
 * - **G1**（行为级，**复现用户那条请求**）⇒ 不能再出现 `origin/host mismatch`
 * - **G2**（反向）⇒ 不在名单里的本机端口**照旧** 403（没把白名单松成 `127.0.0.1:*`）
 * - **G3**（结构，防再次分叉）⇒ CORS 名单里的每个 origin 都能过围栏；
 *   且 `launcher.ts` 不再自己写一份字面量名单
 * - **G4**（漂移）⇒ `DEV_FRONTEND_PORT` 与 vite/tauri 的 6001 逐字一致
 */

import { describe, expect, test } from 'bun:test';
import { app } from '../launcher';
import { getAuthToken } from '../auth';
import {
  DEV_FRONTEND_PORT,
  TAURI_WEBVIEW_ORIGINS,
  VITE_DEV_ORIGINS,
  buildAllowedOrigins,
  isTrustedAppOrigin,
} from '../trusted-origins';

/** 读源码（守卫要看的不是运行结果，而是「有没有第二份名单」）。 */
async function readSource(relative: string): Promise<string> {
  const url = new URL(relative, import.meta.url);
  return Bun.file(url.pathname.replace(/^\/([A-Za-z]:)/, '$1')).text();
}

/** 用「显式 Host」打一条 `originGuard` 路由。
 *
 *  ⚠️ **Host 必须显式传** —— Bun 的 `Request` **不会**从 URL 推导 Host
 *  （`new Request('http://x/…').headers.get('host') === null`，实测）。
 *  不显式传 ⇒ `checkOrigin` 看到的 host 是空串 ⇒「Host 必须是本机」与
 *  「origin/host 必须相符」两条**都退化成不生效** ⇒ 守卫会**恒绿**
 *  （这正是本仓反复踩的「量具抓不住 bug」坑）。
 */
async function callSession(host: string, origin: string): Promise<Response> {
  return app.request('/api/session', {
    headers: { Host: host, Origin: origin },
  });
}

describe('G1 复现用户那条请求 —— dev 桌面端不再是「跨源」', () => {
  test('⭐ Origin=http://127.0.0.1:6001 + Host=127.0.0.1:5292 ⇒ 不再 origin/host mismatch', async () => {
    const res = await callSession('127.0.0.1:5292', 'http://127.0.0.1:6001');
    const text = await res.text();

    // 用户实测的那个 403 body（86 字节）必须消失
    expect(text).not.toContain('origin/host mismatch');
    expect(text).not.toContain('cross-origin request rejected');
    expect(res.status).toBe(200);
    // 会话端点本身的功能不变（种 cookie）
    expect(res.headers.get('set-cookie') ?? '').toContain('clawdao_session=');
  });

  test('⭐ localhost:6001 同样放行（Vite 可能以 localhost 打开）', async () => {
    const res = await callSession('127.0.0.1:5292', 'http://localhost:6001');
    expect(await res.text()).not.toContain('origin/host mismatch');
    expect(res.status).toBe(200);
  });

  test('⭐ 桌面端 webview origin 照旧放行（上一轮对齐的行为不能被这次改回退）', async () => {
    for (const origin of TAURI_WEBVIEW_ORIGINS) {
      const res = await callSession('127.0.0.1:5291', origin);
      expect(await res.text()).not.toContain('cross-origin');
      expect(res.status).toBe(200);
    }
  });
});

describe('G2 反向：陌生人照旧被拒（白名单没有松成通配）', () => {
  test('⭐⭐ 不在名单里的本机端口 ⇒ 仍然 origin/host mismatch 403', async () => {
    const res = await callSession('127.0.0.1:5292', 'http://127.0.0.1:9999');
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('origin/host mismatch');
  });

  test('⭐⭐ 远程 origin ⇒ 仍然被拒', async () => {
    const res = await callSession('127.0.0.1:5292', 'http://evil.example.com');
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('cross-origin request rejected');
  });

  test('⭐ 伪装的 Host（非本机）⇒ 仍然被拒', async () => {
    const res = await callSession('evil.example.com:5292', 'http://127.0.0.1:6001');
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('unexpected Host header');
  });
});

describe('G3 结构：两份判据只能有一份名单', () => {
  test('⭐⭐ CORS 名单里的每个 origin 都能过来源围栏（否则就是自相矛盾）', async () => {
    const allowed = buildAllowedOrigins(5292);
    expect(allowed.size).toBeGreaterThan(0);

    for (const origin of allowed) {
      // 两种形态，Host 不一样（这是**浏览器**决定的，不是我们决定的）：
      //  · 「gateway 自己托管前端」⇒ 页面就在 gateway 上 ⇒ Host 与 origin 同源；
      //  · 「webview / dev 前端」⇒ 页面在别处，Host 是它调用的 gateway。
      const url = origin.startsWith('http') ? new URL(origin) : null;
      const isGatewayItself = url !== null && url.port === '5292';
      const host = isGatewayItself ? url!.host : '127.0.0.1:5292';

      const res = await callSession(host, origin);
      const text = await res.text();
      expect(`${origin} (Host=${host}) ⇒ ${text}`).not.toContain('cross-origin request rejected');
      expect(`${origin} (Host=${host}) ⇒ ${text}`).not.toContain('origin/host mismatch');
    }
  });

  test('⭐⭐ launcher.ts 不再自己写一份 origin 字面量名单（没有第二份真相源）', async () => {
    const src = await readSource('../launcher.ts');
    const stripped = src
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n');
    expect(stripped).toContain('buildAllowedOrigins(PORT)');
    // 名单里的字面量必须**只**出现在 trusted-origins.ts
    expect(stripped).not.toContain("'http://127.0.0.1:6001'");
    expect(stripped).not.toContain("'tauri://localhost'");
  });

  test('⭐ auth.ts 的 checkOrigin 走 isTrustedAppOrigin（不再是自己那张表）', async () => {
    const src = await readSource('../auth.ts');
    const stripped = src
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n');
    expect(stripped).toContain('isTrustedAppOrigin(origin)');
    expect(stripped).not.toContain('TAURI_WEBVIEW_ORIGINS.has(origin)');
  });

  test('⭐ isTrustedAppOrigin 覆盖 tauri + vite dev 两组', () => {
    for (const origin of TAURI_WEBVIEW_ORIGINS) expect(isTrustedAppOrigin(origin)).toBe(true);
    for (const origin of VITE_DEV_ORIGINS) expect(isTrustedAppOrigin(origin)).toBe(true);
    expect(isTrustedAppOrigin('http://127.0.0.1:9999')).toBe(false);
    expect(isTrustedAppOrigin('http://evil.example.com')).toBe(false);
  });
});

describe('G4 漂移：DEV_FRONTEND_PORT 与 vite / tauri 配置一致', () => {
  test('⭐⭐ vite.config.ts 的 server.port 与 DEV_FRONTEND_PORT 相同', async () => {
    const src = await readSource('../../../../web/vite.config.ts');
    const match = /^\s*port:\s*(\d+),/m.exec(src);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBe(DEV_FRONTEND_PORT);
  });

  test('⭐⭐ tauri.conf.json 的 devUrl 指向同一个端口', async () => {
    const raw = await readSource('../../../../../apps/desktop/src-tauri/tauri.conf.json');
    const conf = JSON.parse(raw) as { build?: { devUrl?: string } };
    expect(conf.build?.devUrl ?? '').toContain(`:${DEV_FRONTEND_PORT}`);
  });
});
