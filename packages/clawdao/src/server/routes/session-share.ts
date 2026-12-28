/**
 * 会话分享占位 + 取消当前回合（/api/cancel） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { cancelActivePrompt } from '../pi-runtime';

export function registerSessionShareRoutes(app: Hono) {
  // ── /share placeholder ───────────────────────────────────────────────
  // Plan 19 D3: GitHub gist upload deferred to a follow-up Plan. Return
  // the contract now so the FE can wire `/share` into the slash menu
  // without holding back the rest of the UX.
  app.post('/api/sessions/:key/share', authMiddleware, async (c: Context) => {
    return c.json({
      success: false,
      sessionKey: c.req.param('key'),
      url: null,
      note: '需要先配置 GITHUB_TOKEN — see plan 19 D3',
    });
  });

  // v2.18+ — server-side cancel endpoint. Called by the FE's 停止 button
  // after it aborts its in-flight SSE fetch — `pi-runtime.ts` keeps a
  // module-level `Map<sessionKey, abort>` so this endpoint can find the
  // active Pi SDK session and stop the model mid-generation. Without
  // this, the FE cancel was purely a UI flag while the LLM kept running
  // on the server until the natural finish.
  app.post('/api/cancel', authMiddleware, async (c: Context) => {
    const body = await c.req.json<{ sessionKey?: string }>();
    const sessionKey = String(body.sessionKey ?? '').trim();
    if (!sessionKey) {
      return c.json({ error: 'Missing or invalid "sessionKey" field' }, 400);
    }
    // v1.0.27-pi bug 022 — await the full abort so the FE knows the
    // session is truly idle by the time this route returns. The previous
    // fire-and-forget signature left a race where the FE re-sent while
    // the SDK's `_isAgentRunActive` was still true and the next prompt
    // got rejected with "Agent is already processing. Specify
    // streamingBehavior...".
    const cancelled = await cancelActivePrompt(sessionKey);
    console.log(`[gateway] POST /api/cancel sessionKey=${sessionKey} cancelled=${cancelled}`);
    return c.json({ success: true, cancelled });
  });

  // GET /api/approval/gate — tells the renderer whether the pre-execution
  // approval gate is active in this sidecar build. The renderer uses it to
  // suppress its legacy post-hoc approval dialog (which cannot block
  // anything) when the real gate owns prompting. Static segment is matched
  // before the `/api/approval/:id` param route.
  app.get('/api/approval/gate', authMiddleware, (c: Context) =>
    c.json({ enabled: process.env.CLAWDAO_APPROVAL_GATE !== '0' }),
  );
}
