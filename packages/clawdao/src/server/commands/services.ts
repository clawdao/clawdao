/**
 * `add_service` / `list_services` / `remove_service` / `probe_service_url`
 * 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * ## 契约逐字对齐 Rust `commands/services.rs`
 *
 * | 命令 | 说明 |
 * |---|---|
 * | `add_service` | 把 manifest JSON 写到 `~/.clawdao/services/<name>.json` |
 * | `list_services` | 列出目录下的 manifest（**状态恒为 stopped**） |
 * | `remove_service` | 删一个 manifest（先试 `<name>.json`，再大小写不敏感匹配） |
 * | `probe_service_url` | 探测远端服务健康 ⇒ 顺便**推导**一份可保存的 manifest |
 *
 * ## ⭐ 路径护栏（照搬 Rust）
 *
 * - 服务名 / 文件名含 `/` 或 `..` ⇒ **拒**。
 * - `list_services` 里 `status` **恒为 `stopped`**（Rust 侧只读文件、不查进程）。
 *
 * ⭐ `probe_service_url` 的健康判定：`2xx` **或 `401`** 都算「活着」
 *   （401 说明服务在、只是要令牌）—— 这条语义很容易写错。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';

/* ------------------------------------------------------------------ 类型 */

/** Rust `AddServiceRequest`（camelCase）。 */
export interface AddServiceRequest {
  manifestJson: string;
  fileName?: string | null;
}

/** Rust `AddServiceResult`（camelCase）。 */
export interface AddServiceResult {
  success: boolean;
  path: string | null;
  name: string | null;
  error: string | null;
}

/** Rust `ServiceInfo`（camelCase）。 */
export interface ServiceInfo {
  name: string;
  version: string;
  status: string;
  port: number;
  hostname: string;
  pid: number | null;
  token: string | null;
  startedAt: string | null;
  error: string | null;
}

/** Rust `ProbeRequest`（camelCase）。 */
export interface ProbeRequest {
  url: string;
  bearerToken?: string | null;
}

/** Rust `ProbeResult`（camelCase）。 */
export interface ProbeResult {
  healthy: boolean;
  status: number | null;
  openapi: unknown;
  derivedName: string | null;
  derivedManifest: string | null;
  error: string | null;
}

/* ------------------------------------------------------------- 内部工具 */

/** 服务目录（`~/.clawdao/services`）—— 顺带把它建出来（Rust 侧同）。 */
function servicesDir(): string {
  const dir = join(getClawdaoConfigHome(), 'services');
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error(`create services dir: ${err instanceof Error ? err.message : String(err)}`);
  }
  return dir;
}

/**
 * ⭐ Rust `url_host_slug` 的逐字镜像。
 * `https://hermes.example.com` ⇒ `hermes`
 */
export function urlHostSlug(url: string): string {
  let trimmed = url;
  for (const prefix of ['https://', 'http://', 'ws://', 'wss://']) {
    if (trimmed.startsWith(prefix)) {
      trimmed = trimmed.slice(prefix.length);
      break;
    }
  }
  const host = trimmed.split('/')[0] ?? trimmed;
  const hostNoPort = host.split(':')[0] ?? host;
  const firstLabel = hostNoPort.split('.')[0] ?? hostNoPort;
  return firstLabel
    .split('')
    .map((c) => (/[a-zA-Z0-9]/.test(c) ? c.toLowerCase() : '-'))
    .join('')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

/* ----------------------------------------------------------- 命令实现 */

/** `add_service` —— 写 manifest 到磁盘。 */
export function addService(args: Record<string, unknown>): AddServiceResult {
  const req = (args.req ?? args) as AddServiceRequest;
  const manifestJson = String(req.manifestJson ?? '');

  let value: Record<string, unknown>;
  try {
    value = JSON.parse(manifestJson) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`manifest is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  const name = typeof value.name === 'string' ? value.name : null;
  if (!name) throw new Error("manifest missing required key 'name'");
  // ⭐ 路径护栏
  if (name.includes('/') || name.includes('..')) {
    throw new Error(`invalid service name: ${JSON.stringify(name)}`);
  }

  const dir = servicesDir();
  const fileName = req.fileName ?? `${name}.json`;
  if (fileName.includes('/') || fileName.includes('..')) {
    throw new Error(`invalid file_name: ${JSON.stringify(fileName)}`);
  }
  const path = join(dir, fileName);
  try {
    writeFileSync(path, `${JSON.stringify(value, null, 2)}`, 'utf-8');
  } catch (err) {
    throw new Error(`write ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { success: true, path, name, error: null };
}

/**
 * `list_services` —— 列出磁盘上的 manifest。
 *
 * ⭐ `status` **恒为 `stopped`**（Rust 侧只读文件、不查进程），
 *   `hostname` 恒为 `127.0.0.1`，`pid` / `token` / `startedAt` 恒为 null。
 */
export function listServices(): ServiceInfo[] {
  const dir = join(getClawdaoConfigHome(), 'services');
  if (!existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return []; // 目录不存在不是错（与 Rust 同）
  }
  const out: ServiceInfo[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const path = join(dir, entry);
    try {
      const raw = readFileSync(path, 'utf-8');
      const m = JSON.parse(raw) as Record<string, unknown>;
      out.push({
        name: String(m.name ?? ''),
        version: String(m.version ?? ''),
        status: 'stopped',
        port: Number(m.port ?? 0),
        hostname: '127.0.0.1',
        pid: null,
        token: null,
        startedAt: null,
        error: null,
      });
    } catch {
      // 读不动 / 解析失败 ⇒ 跳过（Rust 侧 `load_manifest_from_file` 失败也是跳过）
    }
  }
  return out;
}

/**
 * `remove_service` —— 删一个 manifest。
 *
 * ⭐ 先试 `<name>.json`；没有 ⇒ 再按「文件名 stem 大小写不敏感」找。
 * @returns 删掉了 ⇒ true；本来就没有 ⇒ false
 */
export function removeService(args: Record<string, unknown>): boolean {
  const name = String(args.name ?? '');
  if (name.includes('/') || name.includes('..')) {
    throw new Error(`invalid name: ${JSON.stringify(name)}`);
  }
  const dir = servicesDir();

  const canonical = join(dir, `${name}.json`);
  if (existsSync(canonical)) {
    try {
      rmSync(canonical, { force: true });
    } catch (err) {
      throw new Error(`remove ${canonical}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return true;
  }

  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    throw new Error(`read_dir: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const stem = entry.slice(0, entry.length - '.json'.length);
    if (stem.toLowerCase() === name.toLowerCase()) {
      const path = join(dir, entry);
      try {
        rmSync(path, { force: true });
      } catch (err) {
        throw new Error(`remove ${path}: ${err instanceof Error ? err.message : String(err)}`);
      }
      return true;
    }
  }
  return false;
}

/**
 * `probe_service_url` —— 探测远端服务，并推导一份可保存的 manifest。
 *
 * ⭐ 健康判定：`2xx` **或 `401`** 都算「活着」（401 = 服务在、只是要令牌）。
 * ⭐ 推导出的 manifest **不含令牌**，只给一个 env 变量名提示。
 */
export async function probeServiceUrl(args: Record<string, unknown>): Promise<ProbeResult> {
  const req = (args.req ?? args) as ProbeRequest;
  const base = String(req.url ?? '').replace(/\/+$/, '');
  const bearer = req.bearerToken ?? null;

  const healthUrl = `${base}/health`;
  const openapiUrl = `${base}/openapi.json`;

  const headers: Record<string, string> = {};
  if (bearer) headers.Authorization = `Bearer ${bearer}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000); // ⭐ Rust 侧 8s 超时
  let healthResp: Response;
  try {
    healthResp = await fetch(healthUrl, { headers, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    return {
      healthy: false,
      status: null,
      openapi: null,
      derivedName: null,
      derivedManifest: null,
      error: `GET ${healthUrl} failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  clearTimeout(timer);

  const status = healthResp.status;
  const healthy = healthResp.ok || status === 401;
  if (!healthy) {
    return {
      healthy: false,
      status,
      openapi: null,
      derivedName: null,
      derivedManifest: null,
      error: `health check returned ${status}`,
    };
  }

  // openapi 是**可选**的（拿不到不影响「健康」）。
  let openapi: unknown = null;
  try {
    const resp = await fetch(openapiUrl, { headers });
    if (resp.ok) openapi = await resp.json();
  } catch {
    openapi = null;
  }

  const derivedName = urlHostSlug(base);
  const manifest: Record<string, unknown> = {
    name: derivedName,
    version: '0.0.1',
    description: `Auto-discovered service at ${base}`,
    runtime: 'remote',
    proxyBaseUrl: base,
    ports: { default: 5291 },
    healthcheck: { method: 'GET', path: '/health', timeoutMs: 5000 },
    lifecycle: { autoStart: false, restartOnCrash: false },
  };
  if (bearer) {
    // ⭐ 只提示 env 变量名，**不把令牌写进 manifest**。
    manifest._probeHint = { authTokenEnv: `${derivedName.toUpperCase()}_TOKEN` };
  }

  return {
    healthy: true,
    status,
    openapi,
    derivedName: derivedName,
    derivedManifest: JSON.stringify(manifest, null, 2),
    error: null,
  };
}
