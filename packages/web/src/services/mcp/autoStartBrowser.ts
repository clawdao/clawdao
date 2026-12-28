/**
 * services/mcp/autoStartBrowser.ts — v1.0.27-pi follow-up
 *
 * When the user pins a `browser-*` skill in the chat-input Capability
 * dropdown, the underlying tools (e.g. `mcp__playwright__playwright_navigate`)
 * need to be available to the LLM. The Pi session in the sidecar only
 * sees MCP tools that have been:
 *   1. Marked `enabled: true` in the renderer registry
 *   2. Mirrored into the sidecar's `process.env` via `pushMcpEnvToSidecar`
 *      so `clawdao-mcp-bridge`'s `loadAll()` picks them up on the next
 *      `session_start` (see `extensions/clawdao-mcp-bridge.ts:loadAll`)
 *   3. Spawned as a subprocess by `loadAll()` and registered via
 *      `pi.registerTool()` on the new session
 *
 * Steps 1+2 are the only renderer-side responsibilities. Step 3 happens
 * automatically when `getOrCreateEmployeeSession` recreates the session
 * (fingerprint change → see pi-runtime.ts `sessionFingerprint`).
 *
 * As of v1.0.39 (浏览器操控排查) we ALSO await a **targeted**
 * `POST /api/mcp/reload { serverId }` per browser server and report whether
 * the tools are REALLY supply-ready (`supplyReady` / `supplyErrors`).
 * 旧实现只 fire-and-forget 预热、只 console.warn：spawn 失败/挂死时
 * UI 永远显示「已启动」，实际 `/api/mcp/tools` total=0（静默失效）。
 * 现在失败原因（failedDetails）会回到调用方 ⇒ 弹可见提示。
 * Pre-warming still lets the next `session_start` hit the alive-client
 * short-circuit; first `bun x --bun @executeautomation/playwright-mcp-server`
 * cold download can take ~1–2min (cached afterwards: ~200ms).
 *
 * Failure semantics: if `pushMcpEnvToSidecar` fails, we **do not** flip
 * the in-memory `enabled` flag — the UI shows a warning toast and the
 * selection remains "not active" until the user retries. This matches
 * the McpServerForm convention (envSync.ts docblock). A reload failure
 * does NOT roll back the enabled flag (the env push already succeeded —
 * the next session_start will spawn the subprocess on demand), but it
 * IS surfaced via `supplyReady=false` + `supplyErrors` so the caller
 * can tell the user the tools are not actually usable yet.
 *
 * No automatic disable on un-check: pinning a browser-* skill is
 * intentional even after the spawn, and tearing down the subprocess
 * on every deselect would burn the `bun x --bun @executeautomation/playwright-mcp-server`
 * download the user already paid for. The MCP registry's own toggle
 * remains the canonical disable path.
 */

import { mcpRegistry } from './registry';
import { pushMcpEnvToSidecar, type PushMcpEnvResult } from './envSync';
import { fetchWithAuth, getGatewayUrl } from '../http/gatewayService';
import type { MCPServerConfig } from './types';

/** Server ids whose tools implement the `browser-*` skill surface. */
export const BROWSER_MCP_SERVER_IDS = ['playwright', 'chrome-devtools'] as const;
export type BrowserMcpServerId = (typeof BROWSER_MCP_SERVER_IDS)[number];

export interface AutoStartResult {
  /** Whether every targeted server was successfully enabled (env push). */
  ok: boolean;
  /** Server ids whose enabled state actually changed (for UI feedback). */
  serversChanged: BrowserMcpServerId[];
  /** Server ids that failed to push to the sidecar. */
  serversFailed: BrowserMcpServerId[];
  /** Per-server error messages (when failed). */
  errors: Partial<Record<BrowserMcpServerId, string>>;
  /**
   * v1.0.39 —— 工具是否**真的就绪**（sidecar spawn + tools/list 成功）。
   * `ok=true` 只代表 env 推送成功；旧实现到此为止 ⇒ spawn 挂死/失败时
   * UI 仍显示「已启动」（静默失效）。调用方必须同时看这个字段。
   */
  supplyReady: boolean;
  /** 工具未就绪的逐 server 人话原因（弹可见提示用）。 */
  supplyErrors: Partial<Record<BrowserMcpServerId, string>>;
}

/**
 * Extract the env map from a server's MCP config (headers only — the
 * bridge reads `CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` from process.env and
 * substitutes into command/args).
 */
function envFromServer(server: MCPServerConfig): Record<string, string> {
  const env: Record<string, string> = {};
  if (server.headers && typeof server.headers === 'object') {
    for (const [k, v] of Object.entries(server.headers)) {
      if (typeof v === 'string' && v.length > 0) env[k] = v;
    }
  }
  return env;
}

/**
 * Enable every browser-class MCP server in the renderer registry + push
 * the enabled state to the sidecar's process.env so the next session
 * load spawns the subprocess and registers the tools.
 *
 * Idempotent: servers already enabled are not re-flipped, but env is
 * still mirrored and supply is still verified (v1.0.39: 「已 enabled 但
 * 进程早已死掉」正是用户报「开了没反应」的形态之一，不能跳过验证).
 * The caller can diff `serversChanged` to know what actually moved.
 *
 * Non-throwing: a per-server failure is recorded in `errors` and the
 * function returns `{ ok: false, serversFailed: [...] }`. The renderer
 * decides whether to show a toast.
 */
export async function ensureBrowserMcpServersEnabled(): Promise<AutoStartResult> {
  const result: AutoStartResult = {
    ok: true,
    serversChanged: [],
    serversFailed: [],
    errors: {},
    supplyReady: true,
    supplyErrors: {},
  };
  const pushed: BrowserMcpServerId[] = [];

  for (const id of BROWSER_MCP_SERVER_IDS) {
    const server = mcpRegistry.getServerById(id);
    if (!server) {
      // Unknown server id (e.g. registry trimmed) — skip silently; not
      // a user-facing failure since the dropdown shouldn't surface it.
      continue;
    }

    // The renderer flag is what `CapabilityDropdown` reads via
    // `mcpRegistry.getEnabledServers()`. Flip it BEFORE pushing env so
    // any observer (e.g. the MCP panel) sees the new state.
    const wasEnabled = !!server.enabled;
    if (!wasEnabled) {
      mcpRegistry.updateServerEnabled(id, true);
    }

    let push: PushMcpEnvResult;
    try {
      push = await pushMcpEnvToSidecar(id, envFromServer(server), true);
    } catch (e) {
      push = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }

    if (!push.ok) {
      // Roll back the renderer flag so UI and sidecar stay in sync.
      if (!wasEnabled) {
        mcpRegistry.updateServerEnabled(id, false);
      }
      result.ok = false;
      result.serversFailed.push(id);
      result.errors[id] = push.error ?? 'unknown error';
      console.warn(`[autoStartBrowser] pushMcpEnvToSidecar failed for ${id}:`, push.error);
      continue;
    }

    if (!wasEnabled) {
      result.serversChanged.push(id);
    }
    pushed.push(id);
  }

  // v1.0.39 —— 逐 server 定向热启 + **等待结果**（不再 fire-and-forget）。
  // 只 reload 浏览器 server 自己 ⇒ 不被别的 enabled server（如 gitlab 冷下载）
  // 拖累；sidecar 侧 spawnAndInit / tools/list 已有超时 ⇒ 这里不会永久挂起。
  // 失败不回滚 enabled（env 已推成功，下次 session_start 仍会按需 spawn），
  // 但必须写进 supplyErrors ⇒ 调用方弹可见提示，不再静默失效。
  await Promise.all(
    pushed.map(async (id) => {
      try {
        const res = await fetchWithAuth(`${getGatewayUrl()}/api/mcp/reload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serverId: id }),
        });
        if (!res.ok) {
          result.supplyErrors[id] = `sidecar 预热接口返回 HTTP ${res.status}`;
          return;
        }
        const json = (await res.json()) as {
          ok?: boolean;
          error?: string;
          spawned?: string[];
          alreadyAlive?: string[];
          failed?: string[];
          failedDetails?: Record<string, string>;
        };
        if (json.ok === false) {
          result.supplyErrors[id] = json.error ?? 'sidecar 预热失败';
          return;
        }
        if ((json.failed ?? []).includes(id)) {
          result.supplyErrors[id] = json.failedDetails?.[id] ?? '启动失败（原因未知）';
          return;
        }
        if (!(json.spawned ?? []).includes(id) && !(json.alreadyAlive ?? []).includes(id)) {
          result.supplyErrors[id] = 'server 未被启动（不在 sidecar 的 enabled 清单里）';
        }
      } catch (err) {
        // 网络层失败：不回滚 enabled，但如实告知「未验证到工具就绪」。
        result.supplyErrors[id] = `无法连接 sidecar 预热接口：${err instanceof Error ? err.message : String(err)}`;
      }
    }),
  );
  if (Object.keys(result.supplyErrors).length > 0) {
    result.supplyReady = false;
    for (const [id, msg] of Object.entries(result.supplyErrors)) {
      console.warn(`[autoStartBrowser] ${id} 工具未就绪：`, msg);
    }
  }

  return result;
}
