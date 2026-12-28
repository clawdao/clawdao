/**
 * services/mcp/defaultServer.ts —— 「当前默认 MCP」的唯一真源
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────────────
 * 2026-11-29 实测：官方清单里有**两条** `isDefault: true`
 * （`minimax-mcp-js` 与 `limschain`）⇒ 「能力中心 → MCP」列表里
 * **两张卡片都挂「默认」徽标**，而顶部横幅又**写死**找
 * `id === 'minimax-mcp-js'` ⇒ 三处各说各话：
 *   · 徽标：谁都是默认
 *   · 横幅：永远是 MiniMax-MCP-JS
 *   · 用户视角：默认到底是什么？**改不了**（清单是编译进前端的静态 JSON）
 *
 * ⇒ 「默认」必须从**清单里的静态标记**升级成**运行期的单选状态**：
 *   · 真源 = 本模块（localStore 里的 `mcp_default_server_id`）
 *   · 清单里的 `isDefault` 降级为**首次启动的种子值**（没有用户选择时的回落）
 *
 * ── 语义（三种状态，别混）────────────────────────────────────────────────
 *   · `unset` —— 用户还没选过 ⇒ 用清单里的种子（`isDefault: true` 那条）
 *   · `none`  —— 用户**明确取消**了默认 ⇒ 就是没有默认（横幅不出现）
 *   · `id`    —— 用户选了某条 ⇒ 就是它
 *
 * ⚠️ `none` 与 `unset` 必须分开：否则用户取消默认后，
 * 「回落种子」会把它又变回默认 ⇒ 用户以为取消了，其实没取消。
 *
 * ── 单一机制 ───────────────────────────────────────────────────────────
 * 「谁是默认」只有这一处判定（`resolveDefaultMcpId`）；
 * 徽标、横幅、表单开关都读它，**任何地方都不许自己另算一套**。
 */

import { localStore } from '../store';
import type { MCPServerConfig } from './types';

/** localStore 里的键名。 */
export const DEFAULT_MCP_STORAGE_KEY = 'mcp_default_server_id';

/**
 * 「用户对默认的选择」三态。
 *
 * - `unset`：从未选过（首次启动）⇒ 回落清单种子。
 * - `none`：明确取消 ⇒ 没有默认。
 * - `id`：选定了某个 server id。
 */
export type DefaultMcpState =
  | { kind: 'unset' }
  | { kind: 'none' }
  | { kind: 'id'; id: string };

/**
 * ⭐ `none` 落盘时用**空字符串**而不是删除键 ——
 * 删除键等于回到 `unset`（会回落种子）⇒ 取消默认就取消不掉。
 * `localStore.getItem` 走 `value ?? null`，`''` 不是 nullish ⇒ 读回来仍是 `''`。
 */
const NO_DEFAULT_MARKER = '';

/**
 * 内存态。`null` = 还没 hydration 过（此时按 `unset` 处理）。
 *
 * ⚠️ 为什么需要内存态：列表渲染是同步的（首屏不能等一次异步读盘），
 * 与 `overrides.ts` 的 `_overrideCache` 同一思路。
 */
let _state: DefaultMcpState | null = null;

/** 读一次存储，把内存态填上（幂等）。 */
export async function hydrateDefaultMcp(): Promise<DefaultMcpState> {
  if (_state) return _state;
  try {
    const raw = await localStore.getItem<string>(DEFAULT_MCP_STORAGE_KEY);
    if (raw === null || raw === undefined) {
      _state = { kind: 'unset' };
    } else if (raw === NO_DEFAULT_MARKER) {
      _state = { kind: 'none' };
    } else {
      _state = { kind: 'id', id: raw };
    }
  } catch (error) {
    console.error('[DefaultMcp] Failed to load default MCP choice:', error);
    _state = { kind: 'unset' };
  }
  return _state;
}

/** 同步读当前状态（未 hydration 时按 `unset`）。 */
export function getDefaultMcpStateSync(): DefaultMcpState {
  return _state ?? { kind: 'unset' };
}

/**
 * 把某个 MCP 设为默认（单选：换人时旧的那条自动失效）。
 */
export async function setDefaultMcpId(id: string): Promise<void> {
  _state = { kind: 'id', id };
  try {
    await localStore.setItem(DEFAULT_MCP_STORAGE_KEY, id);
  } catch (error) {
    console.error('[DefaultMcp] Failed to persist default MCP id:', error);
  }
}

/**
 * 取消默认（明确置为「无默认」，不是「回到未设置」）。
 */
export async function clearDefaultMcpId(): Promise<void> {
  _state = { kind: 'none' };
  try {
    await localStore.setItem(DEFAULT_MCP_STORAGE_KEY, NO_DEFAULT_MARKER);
  } catch (error) {
    console.error('[DefaultMcp] Failed to clear default MCP id:', error);
  }
}

/**
 * ⭐ 解析「当前默认是谁」——**全仓唯一判定入口**。
 *
 * 优先级：
 *   1. 用户选过且该 server 还在 ⇒ 它
 *   2. 用户选过但该 server 已被删 ⇒ 回落清单种子
 *   3. 用户明确取消默认 ⇒ 没有默认（null）
 *   4. 从没选过 ⇒ 清单里 `isDefault: true` 的那条（种子）
 *
 * @param servers 当前可见的 MCP 服务器清单（系统 + 企业级）
 * @returns 默认 MCP 的 id；没有默认时返回 null
 */
export function resolveDefaultMcpId(servers: MCPServerConfig[]): string | null {
  const state = getDefaultMcpStateSync();

  if (state.kind === 'id') {
    const hit = servers.find((s) => s.id === state.id);
    // 指向的服务器还在 ⇒ 就是它（用户的选择永远优先于种子）
    if (hit) return hit.id;
    // 指向的服务器没了 ⇒ 继续往下走种子回落
  }

  if (state.kind === 'none') return null;

  // 种子：官方清单里的初始默认（最多一条，由守卫测试钉住）
  return servers.find((s) => s.isDefault)?.id ?? null;
}

/**
 * 解析「当前默认的 MCP 服务器」本体（横幅 / 徽标用它）。
 */
export function resolveDefaultMcp(
  servers: MCPServerConfig[],
): MCPServerConfig | undefined {
  const id = resolveDefaultMcpId(servers);
  if (!id) return undefined;
  return servers.find((s) => s.id === id);
}

/** 仅测试用：清掉内存态（让下一次 hydration 重新读盘）。 */
export function __resetDefaultMcpCacheForTest(): void {
  _state = null;
}
