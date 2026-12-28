/**
 * MCP 服务器与工具（plan 076 W4：占位改真实实现） —— plan 076 R10 / W1 的 `routes/` 拆分。
 *
 * ⭐ 拆分前先上了 `__tests__/route-inventory.test.ts`（路由清单守卫，72 条）
 *   ⇒ 搬完之后**路由集合必须一模一样** ⇒ 搬错/漏搬会立刻红。
 * ⭐ 中间件**直接 import**（`../auth`）而不是从 launcher 传参
 *   ⇒ `auth.ts` 不依赖 launcher ⇒ 无循环依赖 ⇒ 参数更少、更好读。
 */

import type { Context } from 'hono';
import type { Hono } from 'hono';
import { authMiddleware } from '../auth';
import { mcpListServers, mcpListTools } from '../commands/mcp';
// ⭐ v1.0.41 —— 用户 MCP 清单的**回读**路径（此前只写不读 ⇒ 手工/CLI 写进清单的
//   server（例：OpenScreen）在 UI 里完全看不见）。
import { listUserRegistryEntries, toUserMcpServerView } from '../commands/mcp-registry';
import { getMcpClient } from '../extensions/mcp-client-registry';
import { listMcpToolAccess } from '../extensions/mcp-tool-access';
import { isServerEnabled } from '../extensions/clawdao-mcp-bridge';

/** `CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` 前缀（与 bridge 的 `buildServerEnv` 同口径）。 */
const envIdOf = (serverId: string) => serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_');

/** 该 server 已经注册给模型的工具数（未注册 ⇒ 0）。 */
function countRegisteredTools(serverId: string): number {
  let n = 0;
  for (const access of listMcpToolAccess().values()) {
    if (access.serverId === serverId) n++;
  }
  return n;
}

export function registerMcpRoutes(app: Hono) {
  /**
   * v1.0.41 —— **用户自建 MCP 清单**（`<CLAWDAO_CONFIG_HOME>/mcpRegistry.json`）的回读。
   *
   * ⭐ 为什么需要它（用户 2026-12-21 报「能力中心 → MCP 搜 openscreen 空」）：
   *   MCP 清单是「渲染侧 localStorage ∪ sidecar 用户清单」的并集，但此前只有
   *   **写**（`mcp_registry_upsert_user_server`）没有**读** ⇒ 手工 / CLI 写进清单的
   *   server 在 UI 里不存在。⇒ 这个端点就是那条读。
   *
   * ⭐ 只回**安全视图**（`toUserMcpServerView`）：凭据值（headers 里非占位符的值 /
   *   env 值）**永远不出现**；headers 只带 `${VAR}` 占位符形式 + 头名。
   *
   * GET /api/mcp/servers → { servers: [...], total: number }
   *   ｜ enabled        运行期是否启用（渲染侧推的 CLAWDAO_MCP_ENABLED_* 优先）
   *   ｜ connected      常驻 client 是否活着
   *   ｜ toolCount      模型当前能看到的工具数（活着 ⇒ 现场 tools/list；否则用已注册数）
   *   ｜ envVars        条目里 `${VAR}` 引用的变量名
   *   ｜ missingEnvVars 引用了、但 sidecar 里没有的（⇒ 这就是「连不上」的原因）
   */
  app.get('/api/mcp/servers', authMiddleware, async (c: Context) => {
    let entries;
    try {
      entries = listUserRegistryEntries();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[gateway] GET /api/mcp/servers: 读用户清单失败:', message);
      return c.json({ error: message, servers: [], total: 0 }, 500);
    }
    const servers: Array<Record<string, unknown>> = [];
    for (const entry of entries) {
      const view = toUserMcpServerView(entry);
      const prefix = `CLAWDAO_MCP_ENV_${envIdOf(entry.id)}_`;
      const client = getMcpClient(entry.id);
      const connected = !!client && client.isAlive();
      let toolCount = countRegisteredTools(entry.id);
      if (connected) {
        try {
          toolCount = (await mcpListTools({ id: entry.id })).length;
        } catch (err) {
          console.warn(`[gateway] GET /api/mcp/servers: ${entry.id} 列工具失败:` , err);
        }
      }
      servers.push({
        ...view,
        enabled: isServerEnabled(entry),
        missingEnvVars: view.envVars.filter((k) => !process.env[`${prefix}${k}`]),
        connected,
        toolCount,
      });
    }
    return c.json({ servers, total: servers.length });
  });

  app.get('/api/mcp/tools', authMiddleware, async (c: Context) => {
    const tools: Array<{
      name: string;
      description: string;
      inputSchema: unknown;
      serverId: string;
    }> = [];
    for (const serverId of mcpListServers()) {
      try {
        const list = await mcpListTools({ id: serverId });
        for (const t of list) {
          tools.push({ ...t, serverId });
        }
      } catch (err) {
        console.warn(`[McpTools] 服务器 "${serverId}" 列工具失败:`, err);
      }
    }
    return c.json({ tools, total: tools.length });
  });

  // MCP env var sync — the renderer stores MCP env vars (API keys etc.)
  // in localStorage under `mcp_env::<serverId>`, but the sidecar's
  // `clawdao-mcp-bridge` reads them from `process.env`. This endpoint
  // mirrors renderer's localStorage state into `process.env` so the
  // bridge can pass them through `Bun.spawn({ env })`.
  //
  // v1.0.10 round 7 — fixes "GitLab MCP says env not set" by giving the
  // renderer a path to push env into the sidecar at submit time.
  //
  // POST /api/mcp/env  body: { serverId: string, env: Record<string, string>, enabled?: boolean }
  // Reply:             { ok: true, count: number }
  app.post('/api/mcp/env', authMiddleware, async (c: Context) => {
    const body = await c.req.json<{ serverId?: unknown; env?: unknown; enabled?: unknown }>();
    const serverId = typeof body?.serverId === 'string' ? body.serverId : '';
    const env = body?.env && typeof body.env === 'object' ? (body.env as Record<string, unknown>) : null;
    if (!serverId || !env) {
      return c.json({ error: 'Missing serverId or env' }, 400);
    }
    const prefix = `CLAWDAO_MCP_ENV_${serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`;
    let count = 0;
    for (const [k, v] of Object.entries(env)) {
      if (typeof v === 'string' && v.length > 0) {
        process.env[`${prefix}${k}`] = v;
        count++;
      }
    }
    // v1.0.10 round 7 — mirror `enabled` flag too. The bridge filters out
    // `enabled: false` servers from `mcpRegistry.json`. The renderer
    // toggles `enabled` in-memory via the McpServerForm, but that state
    // never reaches the JSON file (which is a static module import on
    // both sides). Without this mirror the bridge thinks the user never
    // enabled gitlab, even when they did.
    if (typeof body.enabled === 'boolean') {
      const stateKey = `CLAWDAO_MCP_ENABLED_${serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
      process.env[stateKey] = body.enabled ? '1' : '0';
    }
    console.log(`[gateway] POST /api/mcp/env: serverId=${serverId}, count=${count}, enabled=${body.enabled}`);
    return c.json({ ok: true, count });
  });

  // v1.0.27-pi follow-up — explicit MCP reload trigger. The renderer fires
  // this after `POST /api/mcp/env` to pre-warm stdio subprocesses for
  // newly-enabled servers, so the next `session_start` (which fires when
  // the user's `getOrCreateEmployeeSession` call detects a fingerprint
  // change) hits the `existing?.isAlive()` short-circuit and skips the
  // cold-spawn latency. This matters most for `npx -y
  // @executeautomation/playwright-mcp-server` which downloads ~50MB on
  // first use.
  //
  // POST /api/mcp/reload  body: (none) 或 { serverId?: string }
  // Reply:              { ok: true, spawned: string[], alreadyAlive: string[], failed: string[], failedDetails: Record<string,string>, killed?: string[] }
  //
  // 🔧 2026-11-27（plan fix-08）：支持**指定 serverId 强制重启**。
  //   场景：用户在客户端切了亿检链组织 → 渲染进程推了新 env（DDN_HUB_DAO_ID）
  //   → 但 MCP server 是**常驻子进程**，env 在 spawn 那刻就固定了
  //   → 必须先杀掉再重新 spawn，否则智能体还拿着旧组织发内容。
  // 🔧 v1.0.39（浏览器操控排查）：带 serverId 时**只热启这一个** server
  //   （不被别的 enabled server 的冷下载/卡死拖累）；响应新增 failedDetails
  //   （每个失败 server 的人话原因）⇒ 渲染侧能弹可见提示，不再静默失效。
  app.post('/api/mcp/reload', authMiddleware, async (c: Context) => {
    try {
      const body = await c.req.json<{ serverId?: unknown }>().catch(() => ({}) as { serverId?: unknown });
      const serverId = typeof body?.serverId === 'string' ? body.serverId.trim() : '';
      const { reloadMcpServers, killMcpServer } = await import('../extensions/clawdao-mcp-bridge.js');
      const killed: string[] = [];
      if (serverId && killMcpServer(serverId)) {
        killed.push(serverId);
      }
      const r = await reloadMcpServers(serverId || undefined);
      console.log(`[gateway] POST /api/mcp/reload: killed=${killed.join(',') || '-'}, spawned=${r.spawned.length}, alreadyAlive=${r.alreadyAlive.length}, failed=${r.failed.length}`);
      return c.json({ ok: true, ...r, killed });
    } catch (err) {
      console.error('[gateway] POST /api/mcp/reload failed:', err);
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  });
}
