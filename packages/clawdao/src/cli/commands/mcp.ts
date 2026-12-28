/**
 * `clawdao mcp ...` —— MCP server 的增 / 删 / 查 + 工具（v1.0.41）。
 *
 * ── 为什么要有 `add` / `remove`（用户 2026-12-21 诉求）─────────────
 *
 * 手工装一个 HTTP MCP（例：OpenScreen）需要同时写**两个文件**：
 *
 *   ① `<配置根>/mcpRegistry.json`              —— server 条目
 *   ② `<配置根>/services/agent-server.env`     —— `CLAWDAO_MCP_ENV_<ID>_<KEY>=<secret>`
 *
 * 漏掉 ② ⇒ sidecar 的 `buildServerEnv` 拿不到 env ⇒ 头里的 `${VAR}` 替换成空
 * ⇒ 服务器 401。而这两个文件的位置由 sidecar 决定（`getClawdaoConfigHome()`）
 * ⇒ CLI **复用同一套函数**（`server/commands/mcp-registry` + `server/service-env`），
 * 不自己拼路径 ⇒ 「CLI 写的清单 sidecar 读不到」这类坑不会再有。
 *
 * ── 凭据铁律 ────────────────────────────────────────────────
 *
 * manifest 里**只许出现 `${VAR}` 占位符**（`Authorization: Bearer ${TOKEN}`）；
 * 明文 token 一律拒收并给出人话提示（`--bearer-token-env-var` / `--env`）。
 * 值只写进 0600 的 env 文件（或 `POST /api/mcp/env` 推进运行中的 sidecar）。
 *
 * 用法：
 *   clawdao mcp list                               列用户清单里的 server（离线可跑）
 *   clawdao mcp add openscreen --url http://127.0.0.1:47821/mcp \
 *          --bearer-token-env-var OPENSCREEN_MCP_TOKEN \
 *          --env OPENSCREEN_MCP_TOKEN=xxx
 *   clawdao mcp remove openscreen
 *   clawdao mcp tools                              调 /api/mcp/tools（需 gateway）
 *   clawdao mcp call <tool> [jsonArgs]             调一个工具（需 gateway）
 *
 * @module cli/commands/mcp
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { GatewayClient } from '../http';
import {
  isEnvPlaceholderValue,
  listUserRegistryEntries,
  mcpRegistryRemoveUserServer,
  mcpRegistryUpsertUserServer,
  toUserMcpServerView,
} from '../../server/commands/mcp-registry';
import {
  DEFAULT_SERVICE_NAME,
  parseServiceEnvFile,
  serviceEnvFilePath,
} from '../../server/service-env';

/** CLI 解析出来的 flag 集合（同 index.ts 的 `ParsedArgs.flags`）。 */
export type McpFlagMap = Map<string, string[]>;

const flagMany = (flags: McpFlagMap | undefined, key: string): string[] => flags?.get(key) ?? [];
const flagOne = (flags: McpFlagMap | undefined, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = flags?.get(k);
    if (v && v.length) return v[v.length - 1];
  }
  return undefined;
};
const hasFlag = (flags: McpFlagMap | undefined, ...keys: string[]): boolean =>
  keys.some((k) => (flags?.get(k) ?? []).some((v) => v !== 'false'));

/** `CLAWDAO_MCP_ENV_<SERVERID>_<KEY>` 前缀（与 bridge / 路由同口径）。 */
const envIdOf = (serverId: string) => serverId.toUpperCase().replace(/[^A-Z0-9]/g, '_');
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SERVER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const USAGE =
  '用法：clawdao mcp <list|add|remove|tools|call>\n' +
  '  clawdao mcp add <id> --url <url> --bearer-token-env-var <VAR> [--env <VAR>=<value>]\n' +
  '  clawdao mcp add <id> --command <cmd> [--args "<a b>"] [--env <KEY>=<value>]\n' +
  '  clawdao mcp remove <id>\n' +
  '  clawdao mcp list ｜ tools ｜ call <tool> [jsonArgs]';

// ── env 文件写入（0600，原子）────────────────────────────────────────

/**
 * 把 MCP 的 env 写进 service env 文件（`<配置根>/services/agent-server.env`）。
 *
 * ⚠️ sidecar 只在**启动时**读这个文件（`loadServiceScopedEnv`）⇒ 写完后需要
 *   重启 sidecar 才对已运行的进程生效；只要 gateway 在跑，`mcp add` 还会顺手
 *   POST `/api/mcp/env` 立即生效（见 `pushEnvToRunningGateway`）。
 */
function writeServiceEnv(serverId: string, env: Record<string, string>, enabled: boolean | null): string {
  const file = serviceEnvFilePath(DEFAULT_SERVICE_NAME);
  const id = envIdOf(serverId);
  const prefix = `CLAWDAO_MCP_ENV_${id}_`;
  const enabledKey = `CLAWDAO_MCP_ENABLED_${id}`;

  const existing = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  const values = parseServiceEnvFile(existing);
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && v.length > 0) values.set(`${prefix}${k}`, v);
  }
  if (enabled !== null) values.set(enabledKey, enabled ? '1' : '0');

  const contents = [...values.entries()].map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, contents, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* 非 POSIX 平台没有 chmod —— 忽略 */
  }
  return file;
}

/** 从 service env 文件里删掉某个 server 的全部 `CLAWDAO_MCP_ENV_<ID>_*` 键。 */
function purgeServiceEnv(serverId: string): string | null {
  const file = serviceEnvFilePath(DEFAULT_SERVICE_NAME);
  if (!existsSync(file)) return null;
  const id = envIdOf(serverId);
  const prefix = `CLAWDAO_MCP_ENV_${id}_`;
  const enabledKey = `CLAWDAO_MCP_ENABLED_${id}`;
  const values = parseServiceEnvFile(readFileSync(file, 'utf-8'));
  let touched = false;
  for (const k of [...values.keys()]) {
    if (k.startsWith(prefix) || k === enabledKey) {
      values.delete(k);
      touched = true;
    }
  }
  if (!touched) return null;
  const contents = [...values.entries()].map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, contents, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* 同上 */
  }
  return file;
}

/**
 * 尽力把 env 推给**正在运行**的 gateway（`POST /api/mcp/env` + `/api/mcp/reload`）。
 *
 * ⚠️ gateway 没起 ⇒ 静默跳过（env 已在文件里，下次启动 sidecar 会读进去）。
 */
async function pushEnvToRunningGateway(
  serverId: string,
  env: Record<string, string>,
  enabled: boolean,
): Promise<'pushed' | 'skipped'> {
  const client = new GatewayClient({ timeoutMs: 2_000 });
  try {
    await client.post('/api/mcp/env', { serverId, env, enabled });
    try {
      await client.post('/api/mcp/reload', { serverId });
    } catch {
      /* reload 失败不影响：env 已经在 sidecar 内存里了 */
    }
    return 'pushed';
  } catch {
    return 'skipped';
  }
}

// ── 参数解析 ────────────────────────────────────────────────────────

/** 解析 `Key: Value`（`--header`）。 */
function parseHeader(raw: string): { key: string; value: string } {
  const idx = raw.indexOf(':');
  if (idx <= 0) {
    throw new Error(`--header 需要 "名称: 值" 形式，收到：${raw}`);
  }
  return { key: raw.slice(0, idx).trim(), value: raw.slice(idx + 1).trim() };
}

/** 解析 `KEY=VALUE`（`--env`）。 */
function parseEnvPair(raw: string): { key: string; value: string } {
  const idx = raw.indexOf('=');
  if (idx <= 0) throw new Error(`--env 需要 KEY=VALUE 形式，收到：${raw}`);
  const key = raw.slice(0, idx).trim();
  if (!ENV_NAME_RE.test(key)) throw new Error(`--env 的变量名不合法：${key}`);
  return { key, value: raw.slice(idx + 1) };
}

/** 校验「manifest 里只有占位符」——明文凭据当场拒收（不静默丢头）。 */
function assertPlaceholderOnly(headerName: string, value: string): void {
  if (isEnvPlaceholderValue(value)) return;
  throw new Error(
    `--header "${headerName}" 的值不是 \${VAR} 占位符 ⇒ **拒绝把它写进清单**（凭据不许进 manifest）。\n` +
      `  改法：clawdao mcp add <id> ... --bearer-token-env-var <VAR> --env <VAR>=<值>\n` +
      `  或：  --header "${headerName}: Bearer \${<VAR>}" --env <VAR>=<值>`,
  );
}

// ── 动词 ────────────────────────────────────────────────────────────

async function addServer(args: string[], flags: McpFlagMap | undefined): Promise<number> {
  const id = args[0]?.trim();
  if (!id) {
    console.error(USAGE);
    return 64;
  }
  if (!SERVER_ID_RE.test(id)) {
    console.error(`❌ server id 只能用字母/数字/下划线/连字符：${id}`);
    return 64;
  }

  const url = flagOne(flags, 'url');
  const command = flagOne(flags, 'command');
  if (url && command) {
    console.error('❌ --url（HTTP/SSE）与 --command（stdio）只能二选一');
    return 64;
  }
  if (!url && !command) {
    console.error('❌ 需要 --url <url>（HTTP/SSE 类）或 --command <cmd>（stdio 类）');
    return 64;
  }

  const transportType =
    flagOne(flags, 'transport') ?? (url ? 'streamable_http' : 'stdio');
  if (!['stdio', 'http', 'streamable_http', 'sse'].includes(transportType)) {
    console.error(`❌ --transport 只能是 stdio | http | streamable_http | sse，收到：${transportType}`);
    return 64;
  }

  // 请求头：值只许是 ${VAR} 占位符。
  const headers: Record<string, string> = {};
  try {
    for (const raw of flagMany(flags, 'header')) {
      const { key, value } = parseHeader(raw);
      assertPlaceholderOnly(key, value);
      headers[key] = value;
    }
    const bearerVar = flagOne(flags, 'bearer-token-env-var');
    if (bearerVar) {
      if (!ENV_NAME_RE.test(bearerVar)) {
        console.error(`❌ --bearer-token-env-var 需要环境变量名（字母/数字/下划线），收到：${bearerVar}`);
        return 64;
      }
      headers['Authorization'] = `Bearer \${${bearerVar}}`;
    }
  } catch (err) {
    console.error(`❌ ${(err as Error).message}`);
    return 64;
  }

  // env 值（写 0600 文件 + 推运行中的 sidecar；不进 manifest）。
  const env: Record<string, string> = {};
  try {
    for (const raw of flagMany(flags, 'env')) {
      const { key, value } = parseEnvPair(raw);
      if (!value) {
        console.error(`❌ --env ${key}= 的值为空（不写空值）`);
        return 64;
      }
      env[key] = value;
    }
  } catch (err) {
    console.error(`❌ ${(err as Error).message}`);
    return 64;
  }

  const enabled = !hasFlag(flags, 'disabled', 'no-enabled');
  const defaultArgs = flagMany(flags, 'args')
    .flatMap((s) => s.split(/\s+/))
    .filter(Boolean);
  const timeoutRaw = flagOne(flags, 'timeout');
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : undefined;
  if (timeoutRaw && !Number.isFinite(timeoutMs)) {
    console.error(`❌ --timeout 需要毫秒数，收到：${timeoutRaw}`);
    return 64;
  }

  const server: Record<string, unknown> = {
    id,
    name: flagOne(flags, 'name') ?? id,
    description:
      flagOne(flags, 'description') ??
      (url ? `HTTP MCP server at ${url}` : `stdio MCP server (${command})`),
    enabled,
    transportType,
    type: 'custom',
    category: flagOne(flags, 'category') ?? 'enterprise',
    ...(url ? { url } : {}),
    ...(command ? { command } : {}),
    ...(defaultArgs.length ? { defaultArgs } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
  const nameZh = flagOne(flags, 'name-zh');
  if (nameZh) server.name_zh = nameZh;

  let result;
  try {
    result = await mcpRegistryUpsertUserServer({ server });
  } catch (err) {
    console.error(`❌ 写用户清单失败：${(err as Error).message}`);
    return 1;
  }

  const envKeys = Object.keys(env);
  const envFile = envKeys.length
    ? writeServiceEnv(id, env, enabled)
    : writeServiceEnv(id, {}, enabled);

  const referenced = [...new Set([...Object.values(headers), url ?? '', command ?? '']
    .flatMap((text) => [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1])))];

  let push: 'pushed' | 'skipped' = 'skipped';
  if (envKeys.length > 0) {
    const envPayload: Record<string, string> = {};
    for (const k of envKeys) envPayload[k] = env[k];
    push = await pushEnvToRunningGateway(id, envPayload, enabled);
  }

  console.log(
    `${result.action === 'added' ? '✅ 已添加' : '✏️ 已更新'} MCP server「${id}」` +
      `（${transportType}${url ? ` → ${url}` : ` → ${command}`}）`,
  );
  console.log(`   清单：${result.path}（共 ${result.total} 条）`);
  console.log(`   env 文件：${envFile}（0600）`);
  if (referenced.length > 0) {
    const missing = referenced.filter((k) => !envKeys.includes(k));
    if (missing.length > 0) {
      console.log(`   ⚠️ 还缺 env：${missing.join(', ')}（--env ${missing[0]}=<值> 补上）`);
    }
  }
  if (envKeys.length === 0 && referenced.length > 0) {
    console.log(
      `   ℹ️ 没给 --env ⇒ 请在 env 文件里补上：` +
        referenced.map((k) => `CLAWDAO_MCP_ENV_${envIdOf(id)}_${k}=<值>`).join('  '),
    );
  } else if (push === 'pushed') {
    console.log('   ✅ 已推给运行中的 sidecar（立即生效）');
  } else if (envKeys.length > 0) {
    console.log('   ℹ️ gateway 未运行 ⇒ env 已落盘，下次启动 sidecar 自动生效');
  }
  console.log('   界面：ClawDao → 能力中心 → MCP → 我的 MCP → 我创建的 里可见');
  return 0;
}

async function removeServer(args: string[], flags: McpFlagMap | undefined): Promise<number> {
  const id = args[0]?.trim();
  if (!id) {
    console.error('用法：clawdao mcp remove <id>');
    return 64;
  }
  try {
    const result = await mcpRegistryRemoveUserServer({ id });
    const envFile = purgeServiceEnv(id);
    try {
      await new GatewayClient({ timeoutMs: 2_000 }).post('/api/mcp/reload', {});
    } catch {
      /* gateway 没起 ⇒ 无所谓 */
    }
    if (!result.removed) {
      console.log(`（清单里本来就没有「${id}」）`);
      return 0;
    }
    console.log(`🗑️ 已从用户清单删除「${id}」（剩 ${result.total} 条）`);
    if (envFile) console.log(`   同时清掉了它在 ${envFile} 里的 env（${`CLAWDAO_MCP_ENV_${envIdOf(id)}_*`}）`);
    if (hasFlag(flags, 'json')) console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(`❌ 删除失败：${(err as Error).message}`);
    return 1;
  }
}

function listServers(flags: McpFlagMap | undefined): number {
  let entries;
  try {
    entries = listUserRegistryEntries();
  } catch (err) {
    console.error(`❌ 读用户清单失败：${(err as Error).message}`);
    return 1;
  }
  const views = entries.map(toUserMcpServerView);
  if (hasFlag(flags, 'json')) {
    console.log(JSON.stringify({ servers: views, total: views.length }, null, 2));
    return 0;
  }
  if (views.length === 0) {
    console.log('（用户清单里还没有自建 MCP server —— clawdao mcp add <id> --url <url> ...）');
    return 0;
  }
  const envValues = existsSync(serviceEnvFilePath(DEFAULT_SERVICE_NAME))
    ? parseServiceEnvFile(readFileSync(serviceEnvFilePath(DEFAULT_SERVICE_NAME), 'utf-8'))
    : new Map<string, string>();

  const rows = views.map((v) => {
    const target = v.url ?? [v.command, ...(v.defaultArgs ?? [])].filter(Boolean).join(' ') ?? '-';
    const prefix = `CLAWDAO_MCP_ENV_${envIdOf(v.id)}_`;
    const missing = v.envVars.filter((k) => !envValues.get(`${prefix}${k}`));
    return {
      id: v.id,
      transport: v.transportType ?? (v.url ? 'streamable_http' : 'stdio'),
      target: target || '-',
      enabled: v.enabled ? 'yes' : 'no',
      env: v.envVars.length === 0 ? '-' : missing.length ? `缺 ${missing.join(',')}` : 'ok',
    };
  });
  const w = (key: 'id' | 'transport' | 'target' | 'enabled' | 'env') =>
    Math.max(key.length, ...rows.map((r) => String(r[key]).length));
  const widths = { id: w('id'), transport: w('transport'), target: Math.min(w('target'), 60), enabled: w('enabled') };
  console.log(
    `${'id'.padEnd(widths.id)}  ${'transport'.padEnd(widths.transport)}  ${'target'.padEnd(widths.target)}  ${'enabled'.padEnd(widths.enabled)}  env`,
  );
  for (const r of rows) {
    const target = r.target.length > 60 ? `${r.target.slice(0, 57)}...` : r.target;
    console.log(
      `${r.id.padEnd(widths.id)}  ${r.transport.padEnd(widths.transport)}  ${target.padEnd(widths.target)}  ${r.enabled.padEnd(widths.enabled)}  ${r.env}`,
    );
  }
  console.log(`\n共 ${rows.length} 条（用户清单 = clawdao mcp add 写的那些；系统 MCP 在官方清单里）`);
  return 0;
}

/**
 * `clawdao mcp ...` 入口。
 *
 * @param verb  list | add | remove | tools | call
 * @param args  位置参数（add/remove 的第一个 = server id；call 的第一个 = 工具名）
 * @param flags 解析后的 flag 表（index.ts 的 `ParsedArgs.flags`）
 */
export async function mcpCommand(
  verb: string | undefined,
  args: string[],
  flags?: McpFlagMap,
): Promise<number> {
  switch (verb) {
    case 'add':
      return addServer(args, flags);
    case 'remove':
    case 'rm':
      return removeServer(args, flags);
    case 'list':
      // ⚠️ v1.0.41 起 `list` 列的是 **server**（离线可跑）；工具清单搬到 `tools`。
      return listServers(flags);
    case 'tools': {
      const client = new GatewayClient();
      const tools = await client.get<{ tools?: unknown[]; total?: number }>('/api/mcp/tools');
      console.log(JSON.stringify(tools, null, 2));
      return 0;
    }
    case 'call': {
      const tool = args[0];
      if (!tool) {
        console.error('用法：clawdao mcp call <tool> [jsonArgs]');
        return 64;
      }
      const client = new GatewayClient();
      const payload = args[1] ? JSON.parse(args[1]) : {};
      const result = await client.post('/api/mcp/call', { name: tool, arguments: payload });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    default:
      console.error(USAGE);
      return 64;
  }
}
