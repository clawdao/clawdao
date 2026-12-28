/**
 * ⭐⭐⭐ **会话端点 + 桌面端 origin** 的守卫（2026-10-22 实测的真洞）。
 *
 * ## 背景
 *
 * plan 076 W1 把浏览器形态的凭证定成**会话 cookie** ⇒ 前端不再发
 * `Authorization` 头 ⇒ 但 cookie **只有一个地方会种**：`static.ts` 的
 * `setSessionCookie()`，而它**只在 gateway 自己发 HTML 时**才被调用。
 *
 * ⇒ **dev 形态**（vite 在 6001，HTML 由 vite 发）⇒ 永远没有 cookie
 *   ⇒ 只靠 cookie 鉴权 ⇒ 401。
 *
 * ⇒ 这里补一条显式的「建立会话」端点：`GET /api/session`。
 *
 * ## 两条安全不变式（这里守住）
 *
 * 1. `/api/session` **过来源校验**（`originGuard`）⇒ 别的站点拿不到会话；
 * 2. `/api/session` **不过 `authMiddleware`** ⇒ 它就是「拿凭证的那条路」，
 *    不能要求先有凭证（`gateway_get_token` 那个死循环的同款陷阱）。
 *
 * ## 顺带守住的另一条
 *
 * 桌面端 webview 的 origin（`http://tauri.localhost` / `tauri://localhost`）
 * **永远不等于** gateway 的 Host ⇒ `checkOrigin()` 原本会把它当跨源拒绝
 * ⇒ 桌面端调任何带来源校验的路由都会 403 ⇒ 这三条 origin 与 CORS 白名单
 * 是**同一个信任级别** ⇒ 这里对齐。
 */

import { describe, expect, test } from 'bun:test';
import { app } from '../launcher';
import { getAuthToken, TAURI_WEBVIEW_ORIGINS } from '../auth';
import { buildAllowedOrigins } from '../trusted-origins';

describe('GET /api/session —— 建立会话', () => {
  test('⭐ 同源请求 ⇒ 200 且种下会话 cookie（值 = gateway 自己的 token）', async () => {
    const res = await app.request('/api/session', {
      headers: { Origin: 'http://localhost' },
    });
    expect(res.status).toBe(200);

    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('clawdao_session=');
    // ⭐ HttpOnly + SameSite=Strict —— 页面 JS 读不到 ⇒ XSS 偷不走
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');

    const token = getAuthToken();
    if (token) {
      expect(setCookie).toContain(encodeURIComponent(token));
    }
  });

  test('⭐⭐ **跨源请求 ⇒ 403**（不能给陌生站点发会话）', async () => {
    const res = await app.request('/api/session', {
      headers: { Origin: 'http://evil.example.com' },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('cross-origin request rejected');
  });

  test('⭐⭐ 桌面端 webview 的 origin ⇒ **放行**（与 CORS 白名单同级别）', async () => {
    for (const origin of TAURI_WEBVIEW_ORIGINS) {
      const res = await app.request('/api/session', { headers: { Origin: origin } });
      expect(res.status).toBe(200);
    }
  });

  test('⭐ 桌面端 origin 必须在 CORS 白名单里 ⇒ 两边必须一致（防漂移）', async () => {
    // ⭐ 2026-11-05：名单的**唯一真相源**搬到 `trusted-origins.ts` 之后
    //   「读 launcher.ts 源码找字面量」这种写法**证明不了**想证明的事
    //   （它只能证明字面量在某处存在，证明不了两个消费者读同一份）。
    //   ⇒ 改成对着**行为**断言，且 dev / prod 两个端口都验。
    for (const port of [5291, 5292]) {
      const allowed = buildAllowedOrigins(port);
      for (const origin of TAURI_WEBVIEW_ORIGINS) {
        // 断言串里带上 origin 与端口 ⇒ 红的时侯一眼看出是哪一个漂了
        expect(`${origin} @${port}: ${String(allowed.has(origin))}`).toBe(`${origin} @${port}: true`);
      }
    }
  });
});

describe('checkOrigin —— 桌面端 origin 的判定', () => {
  test('⭐⭐ 桌面端 origin 不被当成跨源（否则桌面端所有带来源校验的路由全 403）', async () => {
    // `/api/runtimes` 是 `originGuard + authMiddleware` 的组合。
    const res = await app.request('/api/runtimes', {
      headers: {
        Origin: 'http://tauri.localhost',
        Authorization: `Bearer ${getAuthToken()}`,
      },
    });
    const text = await res.text();
    expect(text).not.toContain('cross-origin request rejected');
    expect(text).not.toContain('origin/host mismatch');
  });

  test('⭐⭐ 陌生 origin 仍然被拒（这条不能因为上面的放行而松掉）', async () => {
    const res = await app.request('/api/runtimes', {
      headers: {
        Origin: 'http://evil.example.com',
        Authorization: `Bearer ${getAuthToken()}`,
      },
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('cross-origin request rejected');
  });
});
