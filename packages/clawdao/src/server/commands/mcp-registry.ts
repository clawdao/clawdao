/**
 * `commands/mcp-registry.ts` —— v1.0.39 / plan 172 W1-1：
 * **用户自建 MCP server 清单的落盘**（sidecar 侧）。
 *
 * ── 为什么要有这条命令（M2）─────────────────────────────────────────────
 *
 * 用户在 UI 里新建的 MCP server 只存在**渲染侧**的 localStorage
 * （`services/mcp/registry.ts` 的 `enterprise_mcp_servers`）⇒
 * sidecar 读不到 ⇒ 桥接（`extensions/clawdao-mcp-bridge.ts`）**一条都起不来**
 * ⇒ 用户看到「已启用」，**模型拿不到它的任何工具**（静默失效）。
 *
 * ⇒ 本命令把用户条目写进**配置根的用户清单**（`<CLAWDAO_CONFIG_HOME>/mcpRegistry.json`）
 *   —— 桥接的候选清单里已经有这一条（`mcp-registry-locator.ts`）⇒ 写完就能读到。
 *
 * ── 硬约束（plan 172 §2 W1-1 / 167 §10.8）─────────────────────────────
 *
 * ① **路径由 sidecar 解析**（`getClawdaoConfigHome()`）—— 命令**不接受** root/path 参数
 *    （渲染侧不许指定写哪儿）。
 * ② **按 id 合并**，**不整表覆盖** —— 配置根里已有的自建 server
 *    （例：OpenScreen）不能被抹掉。
 * ③ **原子写**（临时文件 + rename）—— 写一半断电不能把清单写坏。
 * ④ **不写任何凭据**：`oauthConfig` / `requiredEnvKeys` / `optionalEnvKeys`
 *    一律不进清单（凭据值由渲染侧经 `POST /api/mcp/env` 推进 sidecar 的 env）。
 *    `headers` 只在**值全是 `${VAR}` 占位符**时进清单（`Authorization: Bearer ${TOKEN}`
 *    这种 —— 引用 env，不是凭据本身）；含明文值的头在这里被丢掉。
 * ⑤ v1.0.41 —— 新增**回读**（`listUserRegistryEntries`）：UI 的列表是
 *    「用户清单 ∪ 渲染侧 localStorage」的并集 ⇒ 手工 / CLI 写进清单的
 *    server（例：OpenScreen）在 UI 里也看得见（此前只写不读 ⇒ UI 里查不到）。
 *
 * @module server/commands/mcp-registry
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userMcpRegistryPath } from '../extensions/mcp-registry-locator';
import type { McpServerEntry } from '../extensions/clawdao-mcp-bridge';

/**
 * 允许写进清单的字段（**白名单**）。
 *
 * ⚠️ 白名单而不是黑名单 ⇒ 新增字段**默认不进清单**（凭据类字段天然被挡住）。
 */
const ALLOWED_FIELDS = [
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
  // ⭐ v1.0.41 —— 展示元数据（无凭据）⇒ 从清单读回来的条目在 UI 里能正常显示/编辑。
  'category',
  'icon',
  'authType',
  // ⭐ v1.0.41 —— `headers` 只在值是 `${VAR}` 占位符时保留（见 sanitizePlaceholderHeaders）。
  'headers',
] as const;

/** 单条条目的字段白名单。 */
const ALLOWED_FIELD_SET = new Set<string>(ALLOWED_FIELDS);

/** 读出来的用户清单（顶层结构：保留未知的顶层字段）。 */
interface UserRegistryFile {
  servers: McpServerEntry[];
  [key: string]: unknown;
}

/** 读用户清单（不存在 ⇒ 空清单；**解析失败 ⇒ 抛错**，不许覆盖坏文件）。 */
function readUserRegistry(path: string): UserRegistryFile {
  if (!existsSync(path)) return { servers: [] };
  const raw = readFileSync(path, 'utf-8');
  if (!raw.trim()) return { servers: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(
      `用户 MCP 清单解析失败（${path}）：${e instanceof Error ? e.message : String(e)}。` +
        '为避免毁掉你的配置，**没有**写入。请先手动修好该文件。',
    );
  }
  const obj = (parsed ?? {}) as Record<string, unknown>;
  const servers = Array.isArray(obj.servers) ? (obj.servers as McpServerEntry[]) : [];
  return { ...obj, servers };
}

/**
 * 「整个值就是一个 env 占位符」的判据（可带 scheme 前缀）。
 *
 * ✅ `Bearer ${OPENSCREEN_MCP_TOKEN}` / `${TOKEN}`
 * ❌ `Bearer sk-live-xxx`（明文凭据 ⇒ 不许进清单）
 */
const PLACEHOLDER_ONLY_RE = /^(?:[A-Za-z][A-Za-z0-9_-]*\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

/** 这个请求头的值是不是纯 env 占位符（不含明文凭据）。 */
export function isEnvPlaceholderValue(value: unknown): boolean {
  return typeof value === 'string' && PLACEHOLDER_ONLY_RE.test(value.trim());
}

/**
 * 只保留**值全是占位符**的请求头（含明文值的头直接丢掉）。
 *
 * ⚠️ 静默丢掉而不是抛错：渲染侧「新建 MCP」表单本来就会带明文头
 *   （`headers: { Authorization: 'Bearer sk-...' }`）⇒ 抛错会把那条既有路径打挂。
 *   而 CLI 侧在调用前就自己校验并报错（见 `cli/commands/mcp.ts`）⇒ 不会静默失效。
 */
export function sanitizePlaceholderHeaders(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!k || !isEnvPlaceholderValue(v)) continue;
    out[k] = String(v).trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 从任意文本里抽出 `${VAR}` 引用的变量名（去重，按出现顺序）。 */
export function envVarsReferencedIn(...texts: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) seen.add(m[1]);
  }
  return [...seen];
}

/** 原子写（临时文件 + rename）。 */
function writeUserRegistryAtomic(path: string, data: UserRegistryFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.mcpRegistry.json.tmp-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
    renameSync(tmp, path);
  } catch (e) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
}

/**
 * 把渲染侧传来的条目**裁剪**成清单条目（白名单）。
 *
 * ⭐ 凭据类字段（`headers` / `oauthConfig` / `requiredEnvKeys` / `optionalEnvKeys`）
 *   **在这里就被挡掉** ⇒ 清单里不可能出现凭据。
 */
export function sanitizeUserServerEntry(input: Record<string, unknown>): McpServerEntry {
  const out: Record<string, unknown> = {};
  for (const key of ALLOWED_FIELDS) {
    if (!ALLOWED_FIELD_SET.has(key)) continue;
    const value = input[key];
    if (value === undefined || value === null) continue;
    out[key] = value;
  }
  const id = String(out.id ?? '').trim();
  if (!id) throw new Error('MCP server 条目缺少 id');
  out.id = id;
  if (!out.name) out.name = id;
  if (typeof out.enabled !== 'boolean') out.enabled = false;
  // ⛔ 凭据不许进清单：headers 只留「值是 ${VAR} 占位符」的那些。
  if ('headers' in out) {
    const safe = sanitizePlaceholderHeaders(out.headers);
    if (safe) out.headers = safe;
    else delete out.headers;
  }
  return out as McpServerEntry;
}

/**
 * 读用户清单的**全部条目**（v1.0.41 回读路径）。
 *
 * 解析失败 ⇒ 抛错（与写入一致：不静默把坏文件当空清单）。
 */
export function listUserRegistryEntries(): McpServerEntry[] {
  const file = readUserRegistry(userMcpRegistryPath());
  return file.servers.filter((s): s is McpServerEntry => !!s && typeof s.id === 'string');
}

/**
 * 回给渲染侧 / CLI 的**安全视图**（不含凭据值）。
 *
 * - `headers` 只带占位符形式（不是凭据）；非占位符的头的**值**永不出现，
 *   只在 `headerNames` 里留键名；
 * - `envVars` = 条目里 `${VAR}` 引用的变量名（调用方据此判断 env 是否齐）。
 */
export interface UserMcpServerView {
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
  headers?: Record<string, string>;
  headerNames: string[];
  envVars: string[];
}

/** 把清单条目裁成**安全视图**（不回传任何凭据值）。 */
export function toUserMcpServerView(entry: McpServerEntry): UserMcpServerView {
  const raw = entry as unknown as Record<string, unknown>;
  const headers = sanitizePlaceholderHeaders(raw.headers);
  const rawHeaderNames =
    raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers)
      ? Object.keys(raw.headers as Record<string, unknown>)
      : [];
  const str = (k: string): string | undefined =>
    typeof raw[k] === 'string' && (raw[k] as string).length > 0 ? (raw[k] as string) : undefined;
  return {
    id: entry.id,
    name: entry.name || entry.id,
    name_zh: str('name_zh'),
    name_en: str('name_en'),
    description: str('description'),
    description_zh: str('description_zh'),
    description_en: str('description_en'),
    enabled: entry.enabled !== false,
    transportType: str('transportType'),
    url: str('url'),
    command: str('command'),
    defaultArgs: Array.isArray(entry.defaultArgs) ? entry.defaultArgs.map(String) : undefined,
    timeoutMs: typeof raw.timeoutMs === 'number' ? (raw.timeoutMs as number) : undefined,
    runtimeFallback: str('runtimeFallback'),
    category: str('category'),
    icon: str('icon'),
    authType: str('authType'),
    headers,
    headerNames: rawHeaderNames,
    envVars: envVarsReferencedIn(
      ...Object.values(headers ?? {}),
      str('url'),
      str('command'),
      ...(Array.isArray(entry.defaultArgs) ? entry.defaultArgs.map(String) : []),
    ),
  };
}

/** 写盘结果（回给渲染侧，用于「真的写进去了」的如实回报）。 */
export interface UserServerWriteResult {
  ok: true;
  id: string;
  /** 清单文件路径（sidecar 解析出来的，渲染侧不能指定）。 */
  path: string;
  /** 清单里现在有几条。 */
  total: number;
  /** 这次是「新增」还是「更新」。 */
  action: 'added' | 'updated';
}

/**
 * `mcp_registry_upsert_user_server` —— 写入 / 更新**一条**用户自建 server。
 *
 * ⚠️ **按 id 合并**：同 id 覆盖，其它条目（含 OpenScreen 等自建 server）**原样保留**。
 */
export async function mcpRegistryUpsertUserServer(
  args: Record<string, unknown>,
): Promise<UserServerWriteResult> {
  const rawServer = (args.server ?? args.entry ?? args) as Record<string, unknown>;
  if (!rawServer || typeof rawServer !== 'object') {
    throw new Error('mcp_registry_upsert_user_server：缺少 server 参数');
  }
  // ⛔ 命令**不接受**路径参数（路径由 sidecar 解析）。
  for (const forbidden of ['path', 'root', 'dir', 'filePath', 'registryPath']) {
    if (forbidden in rawServer) {
      throw new Error(
        `mcp_registry_upsert_user_server：不接受 "${forbidden}" 参数（清单路径由 sidecar 解析）`,
      );
    }
  }

  const entry = sanitizeUserServerEntry(rawServer);
  const path = userMcpRegistryPath();
  const file = readUserRegistry(path);

  const index = file.servers.findIndex((s) => s?.id === entry.id);
  const action: 'added' | 'updated' = index === -1 ? 'added' : 'updated';
  if (index === -1) file.servers.push(entry);
  else file.servers[index] = entry;

  writeUserRegistryAtomic(path, file);
  console.log(`[mcp-registry] 用户清单 ${action}：${entry.id}（共 ${file.servers.length} 条）→ ${path}`);
  return { ok: true, id: entry.id, path, total: file.servers.length, action };
}

/** `mcp_registry_remove_user_server` —— 从用户清单里删掉一条。 */
export async function mcpRegistryRemoveUserServer(
  args: Record<string, unknown>,
): Promise<{ ok: true; id: string; removed: boolean; total: number; path: string }> {
  const id = String(args.id ?? '').trim();
  if (!id) throw new Error('mcp_registry_remove_user_server：缺少 id');
  const path = userMcpRegistryPath();
  const file = readUserRegistry(path);
  const before = file.servers.length;
  file.servers = file.servers.filter((s) => s?.id !== id);
  const removed = file.servers.length !== before;
  if (removed) writeUserRegistryAtomic(path, file);
  console.log(`[mcp-registry] 用户清单删除：${id}（${removed ? '已删除' : '本来就没有'}）`);
  return { ok: true, id, removed, total: file.servers.length, path };
}
