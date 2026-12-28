/**
 * 鉴权凭据 CRUD + provider 同步（U1） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { logger } from '../logger';

export function registerAuthCrudRoutes(app: Hono) {
  // ── Auth CRUD endpoints (U1) ───────────────────────────────────────────

  // POST /api/auth/set — write an apiKey for a provider into auth.json
  app.post('/api/auth/set', authMiddleware, async (c: Context) => {
    try {
      const body = await c.req.json<{ provider?: unknown; apiKey?: unknown }>();
      if (typeof body?.provider !== 'string' || !body.provider.trim()) {
        return c.json({ success: false, error: 'Missing required field: provider' }, 400);
      }
      if (typeof body?.apiKey !== 'string' || !body.apiKey.trim()) {
        return c.json({ success: false, error: 'Missing required field: apiKey' }, 400);
      }
      const { setProviderAuth } = await import('../pi-runtime');
      await setProviderAuth(body.provider, body.apiKey);
      return c.json({ success: true });
    } catch (err) {
      console.error('[gateway] auth set error:', err);
      return c.json({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // GET /api/auth/list — list all providers with credentials (no key content)
  app.get('/api/auth/list', authMiddleware, async (c: Context) => {
    try {
      const { listProviderAuth } = await import('../pi-runtime');
      return c.json({ providers: await listProviderAuth() });
    } catch (err) {
      console.error('[gateway] auth list error:', err);
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // GET /api/auth/get/:provider — get the apiKey for a specific provider
  app.get('/api/auth/get/:provider', authMiddleware, async (c: Context) => {
    try {
      const provider = c.req.param('provider') ?? '';
      const { getProviderAuth } = await import('../pi-runtime');
      const result = await getProviderAuth(provider);
      if (!result) {
        return c.json({ provider, apiKey: null });
      }
      return c.json(result);
    } catch (err) {
      console.error('[gateway] auth get error:', err);
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // POST /api/auth/delete/:provider — delete credentials for a provider (idempotent)
  app.post('/api/auth/delete/:provider', authMiddleware, async (c: Context) => {
    try {
      const provider = c.req.param('provider') ?? '';
      const { deleteProviderAuth } = await import('../pi-runtime');
      await deleteProviderAuth(provider);
      return c.json({ success: true });
    } catch (err) {
      console.error('[gateway] auth delete error:', err);
      return c.json({ success: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });

  // POST /api/providers/sync — Plan 037-B models.json config bridge.
  // The renderer pushes its full custom-provider set on entry save/delete
  // and once after the sidecar connection is established; the sidecar
  // merges into models.json (sync-state diff) and hot-reloads the
  // ModelRuntime so custom models hit resolvePinnedModel's catalog path.
  app.post('/api/providers/sync', authMiddleware, async (c: Context) => {
    try {
      const body = await c.req.json<{ providers?: unknown }>();
      if (!Array.isArray(body?.providers)) {
        return c.json({ ok: false, error: 'Missing required field: providers (array)' }, 400);
      }
      for (const p of body.providers as Array<Record<string, unknown>>) {
        if (!p || typeof p.id !== 'string' || !p.id.trim() || !Array.isArray(p.models)) {
          return c.json({ ok: false, error: 'Each provider must have { id: string, models: array }' }, 400);
        }
      }
      const { syncModelsJson } = await import('../pi-runtime');
      const result = await syncModelsJson(body.providers as import('../pi-runtime').SyncedProvider[]);
      logger.info({ providers: result.providers }, '[gateway] POST /api/providers/sync');
      return c.json({ ok: true, providers: result.providers });
    } catch (err) {
      console.error('[gateway] providers sync error:', err);
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
