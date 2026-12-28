/**
 * `services/mcp/userManifest.ts` —— v1.0.39 / plan 172 W1-1：
 * 把「用户自建 MCP server」写进 **sidecar 侧的用户清单**。
 *
 * ── 为什么需要 ──────────────────────────────────────────────────────────
 *
 * 用户在 UI 里新建的 MCP server 只存在**渲染侧**的 localStorage
 * ⇒ sidecar 读不到 ⇒ 桥接一条都起不来 ⇒ 用户看到「已启用」，
 * **模型拿不到它的任何工具**（静默失效，167 §1.1 M2）。
 *
 * ⇒ 这里把条目交给 sidecar 的 `mcp_registry_upsert_user_server` 命令
 *   （**路径由 sidecar 解析**，渲染侧不能指定写哪儿）。
 *
 * ── 失败语义：**A fail loud**（2026-12-09 用户拍板）──────────────────────
 *
 * 落盘失败 ⇒ **抛错**并明确说「sidecar 未运行，server 未保存」
 * ⇒ 不留「显示已启用、模型拿不到工具」的静默失效。
 * （选 B best-effort 的话就必须一起做 W1-2「会话接入状态」—— 那是另一件事。）
 *
 * ── v1.0.41 —— **回读**（用户 2026-12-21 报「能力中心搜 openscreen 空」）───
 *
 * 此前这里只有「写」（`upsertUserServerToSidecar`）：清单是**渲染侧 localStorage
 * ∪ sidecar 用户清单**的并集，但凡手工 / CLI 写进清单的 server 在 UI 里不存在
 * ⇒ 页面搜不到、也打不开。现在补上读：`fetchUserServersFromSidecar()`
 * （GET `/api/mcp/servers`，只拿**安全视图**：无任何凭据值）
 * + `toServerConfig()` 把它译成渲染侧的 `MCPServerConfig`。
 *
 * @module services/mcp/userManifest
 */

import { invoke } from '../tauri';
import { fetchWithAuth, getGatewayUrl } from '../http/gatewayService';
import type { MCPAuthType, MCPCategory, MCPServerConfig, MCPTransportType } from './types';

/**
 * 清单条目的字段（**白名单**）。
 *
 * ⚠️ 凭据类字段（`oauthConfig` / `requiredEnvKeys` / `optionalEnvKeys` / `authType`）
 *   **一律不进清单**；凭据值走 `POST /api/mcp/env` 推进 sidecar 的 env（不进文件）。
 *
 * ⭐ `headers` 是个**例外**：只有「值是 `${VAR}` 占位符」的头才进（见
 *   `placeholderHeadersOnly`）—— 那是引用 env，不是凭据本身。
 *   否则 CLI 写的 `Authorization: Bearer ${OPENSCREEN_MCP_TOKEN}` 会在
 *   「编辑一下就丢头」的时候弄丢。
 */
const MANIFEST_FIELDS = [
  'id',
  'name',
  'name_zh',
  'name_en',
  'description',
  'description_zh',
  'description_en',
  'enabled',
  'command',
  'defaultArgs',
  'transportType',
  'url',
  'timeoutMs',
  'runtimeFallback',
  'category',
  'icon',
  'headers',
] as const;

/** 「整个值就是一个 env 占位符」的判据（与 sidecar `mcp-registry.ts` 同口径）。 */
const PLACEHOLDER_ONLY_RE = /^(?:[A-Za-z][A-Za-z0-9_-]*\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** 只留「值全是 `${VAR}` 占位符」的头（含明文值的头不进清单）。 */
export function placeholderHeadersOnly(headers: unknown): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (!k || typeof v !== 'string' || !PLACEHOLDER_ONLY_RE.test(v.trim())) continue;
    out[k] = v.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 把渲染侧的 server 配置裁成清单条目（白名单）。 */
export function toUserManifestEntry(server: MCPServerConfig): Record<string, unknown> {
  const source = server as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of MANIFEST_FIELDS) {
    const value = source[field];
    if (value === undefined || value === null) continue;
    out[field] = value;
  }
  // ⛔ 明文凭据不进清单（只留 `${VAR}` 占位符形式的头）。
  if ('headers' in out) {
    const safe = placeholderHeadersOnly(out.headers);
    if (safe) out.headers = safe;
    else delete out.headers;
  }
  return out;
}

/** 把错误包成「用户看得懂」的一句话。 */
function failMessage(server: MCPServerConfig, err: unknown): Error {
  const detail = err instanceof Error ? err.message : String(err);
  const label = server.name_zh ?? server.name ?? server.id;
  return new Error(
    `MCP server「${label}」**未保存**：sidecar 未运行，或清单落盘失败（${detail}）。` +
      '请确认本地服务（sidecar）已启动后重试 —— 否则它不会进入会话，模型也调不到它的工具。',
  );
}

/**
 * 写入 / 更新一条用户自建 server（**按 id 合并**，其它条目原样保留）。
 *
 * @throws sidecar 不可用 / 落盘失败 ⇒ 抛错（fail loud）。
 */
export async function upsertUserServerToSidecar(server: MCPServerConfig): Promise<void> {
  try {
    await invoke('mcp_registry_upsert_user_server', { server: toUserManifestEntry(server) });
  } catch (err) {
    throw failMessage(server, err);
  }
}

/**
 * 从用户清单里删掉一条（用户删除 MCP server 时调用）。
 *
 * @throws sidecar 不可用 / 落盘失败 ⇒ 抛错（fail loud：否则 sidecar 重启后
 *   这个 server 还会被清单重新拉起来 ⇒ 「删了还在跑」）。
 */
export async function removeUserServerFromSidecar(serverId: string): Promise<void> {
  try {
    await invoke('mcp_registry_remove_user_server', { id: serverId });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `MCP server「${serverId}」**未删除**：sidecar 未运行，或清单落盘失败（${detail}）。` +
        '请确认本地服务（sidecar）已启动后重试。',
    );
  }
}

/**
 * sidecar `GET /api/mcp/servers` 回来的一条（**安全视图**：不含任何凭据值）。
 *
 * 对应 sidecar 侧 `commands/mcp-registry.ts#UserMcpServerView` + 运行期状态。
 */
export interface SidecarUserServer {
  id: string;
  name: string;
  name_zh?: string;
  name_en?: string;
  description?: string;
  description_zh?: string;
  description_en?: string;
  enabled: boolean;
  transportType?: string;
  url?: string;
  command?: string;
  defaultArgs?: string[];
  timeoutMs?: number;
  runtimeFallback?: string;
  category?: string;
  icon?: string;
  authType?: string;
  /** 只有 `${VAR}` 占位符形式（不是凭据）。 */
  headers?: Record<string, string>;
  headerNames?: string[];
  /** 条目里 `${VAR}` 引用的变量名。 */
  envVars?: string[];
  /** 引用了、但 sidecar 里没有的变量名 ⇒ 这就是「连不上」的原因。 */
  missingEnvVars?: string[];
  connected?: boolean;
  toolCount?: number;
}

/** 读回用户清单的结果（不抛：调用方只是往列表里合并）。 */
export type FetchUserServersResult =
  | { ok: true; servers: SidecarUserServer[] }
  | { ok: false; error: string };

/**
 * v1.0.41 —— 从 sidecar 读回用户 MCP 清单（GET `/api/mcp/servers`）。
 *
 * ⚠️ **不抛**：sidecar 没跑 / 老版本没这条路由 ⇒ 返回 `{ ok: false }`
 *   ⇒ 界面照旧显示系统清单（最坏情况回到 v1.0.40 的行为，不会白屏）。
 */
export async function fetchUserServersFromSidecar(): Promise<FetchUserServersResult> {
  try {
    const res = await fetchWithAuth(`${getGatewayUrl()}/api/mcp/servers`, { method: 'GET' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    const body = (await res.json().catch(() => ({}))) as { servers?: unknown };
    const servers = Array.isArray(body.servers)
      ? (body.servers as SidecarUserServer[]).filter((s) => !!s && typeof s.id === 'string')
      : [];
    return { ok: true, servers };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * 把 sidecar 的清单条目译成渲染侧的 `MCPServerConfig`（只用于界面展示 / 编辑）。
 *
 * ⚠️ `type` 固定成 `'enterprise'` —— 「我的 MCP → 我创建的」= `type === 'enterprise'`，
 *   而清单里的条目都是用户自己加的（含 CLI 写的）。
 */
export function toServerConfig(entry: SidecarUserServer): MCPServerConfig {
  const headers = placeholderHeadersOnly(entry.headers);
  const authFromHeaders: MCPAuthType | undefined = headers?.Authorization
    ? 'bearer_token'
    : headers
      ? 'http_header'
      : undefined;
  const rawTransport = entry.transportType ?? (entry.url ? 'streamable_http' : 'stdio');
  const transportType = (
    rawTransport === 'http' || rawTransport === 'streamable_http' || rawTransport === 'stdio'
      ? rawTransport
      : 'stdio'
  ) as MCPTransportType;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    name_zh: entry.name_zh,
    name_en: entry.name_en,
    description: entry.description ?? '',
    description_zh: entry.description_zh,
    description_en: entry.description_en,
    category: (entry.category ?? 'enterprise') as MCPCategory,
    icon: entry.icon,
    transportType,
    command: entry.command,
    defaultArgs: entry.defaultArgs,
    url: entry.url,
    runtimeFallback: entry.runtimeFallback === 'self' ? 'self' : undefined,
    authType: (entry.authType as MCPAuthType | undefined) ?? authFromHeaders ?? 'none',
    headers,
    // ⚠️ 只有**键名**（envVars 就是 `${VAR}` 里引用的名字）⇒ 表单能提示「该填哪些 env」。
    requiredEnvKeys: Array.isArray(entry.envVars) ? entry.envVars : [],
    optionalEnvKeys: [],
    type: 'enterprise',
    enabled: entry.enabled !== false,
  };
}
