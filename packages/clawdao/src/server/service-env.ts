/**
 * src/service-env.ts — sidecar 启动时从 **0600 的 service-scoped env 文件**
 * 读入 LLM 密钥到内存（P0-4 的根因修正的一半）。
 *
 * ## 为什么需要它
 *
 * 桌面端（`apps/desktop/src-tauri/src/services/embedded.rs`）原先在 spawn
 * sidecar 时把 `LLM_API_KEY_ENV_VARS` **逐条塞进子进程的 env**。那意味着：
 *
 *   1. 密钥出现在 `/proc/<pid>/environ`（同 uid 的任何进程可读）；
 *   2. 顺带被 Pi 的 shell 工具整个复制给 bash 子进程（agent 一条 `env` 就拿到）。
 *
 * 同处注释（`embedded.rs` 的 `env file persistence` 段）本身写明的设计意图
 * 就是「prefer service-scoped env file (0600 on disk) over process.env」——
 * 只是**从没接线**：文件写下去了，**没人读**。
 *
 * ⇒ 本模块补上读的那半边：启动时把文件里的键读进 `process.env`
 *   （**只在内存里**，不落 `/proc/<pid>/environ`），于是
 *   - 桌面端可以**不再**把密钥放进 spawn 的 env；
 *   - sidecar 自己（Pi 的 `getEnvApiKey()`）仍然能从 `process.env` 拿到密钥；
 *   - agent 的 bash 子进程则由 `shell-env.ts` 收窄掉（第二道闸门）。
 *
 * ## 语义（三条，不静默）
 *
 * 1. **不覆盖**已经存在的 `process.env` —— 显式 env（dev shell / CLI 导出）优先。
 * 2. **只记名字，不记值**（日志里出现密钥等于又泄露一次）。
 * 3. 文件不存在 / 读不了 ⇒ **不是错误**（干净的装机本来就没有这个文件）。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getClawdaoConfigHome } from './paths.js';

/** 桌面端 spawn 的服务名（= `packages/clawdao/manifest.json#name`）。 */
export const DEFAULT_SERVICE_NAME = 'agent-server';

/** 合法的 dotenv 键名（与 Rust `parse_dotenv` 的口径一致：不做引号/转义）。 */
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface ServiceScopedEnvOptions {
  /** 服务名（默认 `agent-server`）。 */
  serviceName?: string;
  /** 配置根（默认 `getClawdaoConfigHome()`）。 */
  configHome?: string;
  /** 目标环境变量（默认 `process.env`；测试可注入）。 */
  env?: Record<string, string | undefined>;
  /** 读文件实现（测试可注入）。 */
  readFile?: (path: string) => string;
}

export interface ServiceScopedEnvResult {
  /** 实际读取的文件路径（`null` = 配置根不可解析）。 */
  path: string | null;
  /** 从文件读入并**生效**的键名（只有名字，没有值）。 */
  loaded: string[];
  /** 文件里有、但 `process.env` 已经显式设过 ⇒ 按「显式优先」跳过的键名。 */
  skipped: string[];
  /** 文件存在但读失败时的错误信息（人话）。 */
  error?: string;
}

/**
 * 解析 dotenv 文本（`KEY=VALUE` / `#` 注释 / 空行）。
 *
 * ⚠️ 刻意**不支持**引号 / 转义 / 多行 —— 这个文件是 Rust 侧按
 *   `KEY=VALUE\n` 生成的，内容是 API key（不是用户手写的配置）。
 *   支持引号反而会引入「去掉引号前后不一致」的坑。
 */
export function parseServiceEnvFile(contents: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!ENV_NAME_RE.test(key) || value === '') continue;
    out.set(key, value);
  }
  return out;
}

/** service-scoped env 文件路径：`<configHome>/services/<serviceName>.env`。 */
export function serviceEnvFilePath(
  serviceName: string = DEFAULT_SERVICE_NAME,
  configHome: string = getClawdaoConfigHome(),
): string {
  return join(configHome, 'services', `${serviceName}.env`);
}

/**
 * 把 service-scoped env 文件读进 `process.env`（**只写内存**）。
 *
 * 幂等：已生效的键第二次调用会落到 `skipped`（因为 `process.env` 里已经有了）。
 */
export function loadServiceScopedEnv(
  opts: ServiceScopedEnvOptions = {},
): ServiceScopedEnvResult {
  const serviceName = opts.serviceName ?? DEFAULT_SERVICE_NAME;
  const configHome = opts.configHome ?? getClawdaoConfigHome();
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const readFile = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'));

  if (!configHome) return { path: null, loaded: [], skipped: [] };

  const path = serviceEnvFilePath(serviceName, configHome);
  let raw: string;
  try {
    raw = readFile(path);
  } catch (err) {
    // ⭐ 文件不存在是**正常**形态（干净装机 / CLI 形态）⇒ 不当作错误。
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return { path, loaded: [], skipped: [] };
    return {
      path,
      loaded: [],
      skipped: [],
      error: `读取 ${path} 失败：${(err as Error)?.message ?? String(err)}`,
    };
  }

  const entries = parseServiceEnvFile(raw);
  const loaded: string[] = [];
  const skipped: string[] = [];
  for (const [key, value] of entries) {
    const existing = env[key];
    if (typeof existing === 'string' && existing !== '') {
      skipped.push(key);
      continue;
    }
    env[key] = value;
    loaded.push(key);
  }
  return { path, loaded, skipped };
}
