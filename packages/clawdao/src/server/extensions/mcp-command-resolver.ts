/**
 * `extensions/mcp-command-resolver.ts` —— v1.0.37：**stdio MCP 命令解析**（含「免 Node」回落）。
 *
 * ## 为什么从 `clawdao-mcp-bridge.ts` 拆出来
 *
 * ⭐ 仓内硬门槛：单文件 **> 800 行 CI 硬阻断**（`packages/web/scripts/check-file-length.mjs`）。
 * 「免 Node 回落」这段（v1.0.37 / plan 154 的续作）把 bridge 顶到了 **830 行**
 * ⇒ 按仓内纪律「**拆分而非豁免**」⇒ 把这块**纯逻辑**挪进独立文件。
 *
 * ## 这块解决什么
 *
 * 官方清单里的 stdio 条目绝大多数写 `command: "npx"` ⇒ **用户机器上必须有 Node**。
 * 但打包版 .app 从 Finder/Dock 启动时继承的 PATH 是残缺的
 * （`/usr/bin:/bin:/usr/sbin:/sbin`）⇒ 连 `npx` 都找不到 ⇒ ENOENT。
 *
 * ⇒ sidecar **本身就是 bun 运行时** ⇒ `process.execPath` 就是那个 bun 的**绝对路径**
 * ⇒ 官方条目改成 `command: "bun"` + `runtimeFallback: "self"`：
 * **PATH 上有 bun 就用用户的，没有就用 sidecar 自带的** ⇒ 用户零环境依赖。
 *
 * @module server/extensions/mcp-command-resolver
 */

import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

/** 解析命令时需要的**最小**条目形状（结构化 ⇒ 与 bridge 的 `McpServerEntry` 兼容）。 */
export interface McpCommandEntry {
  command?: string;
  /**
   * v1.0.37 —— **免 Node 路线**：命令解析不到时的回落策略。
   *
   * `"self"` ⇒ 命令是裸名字、且 **PATH 上找不到** 时，改用 **sidecar 自己的
   * 运行时**（打包版 = .app 自带的 bun）⇒ 用户机器上**不需要**装 Node 或 bun。
   *
   * 绝对路径、PATH 上找得到的命令都原样保留（尊重用户显式配置）。
   */
  runtimeFallback?: "self";
}

/** Substitute `${VAR}` references inside an MCP server command with env values. */
export function substituteEnv(s: string, env: Record<string, string>): string {
  let out = s;
  for (const [key, value] of Object.entries(env)) {
    out = out.replaceAll(`\${${key}}`, value).replaceAll(`$${key}`, value);
  }
  return out;
}

/**
 * sidecar 自己的运行时绝对路径。
 *
 * 不是 bun 运行时（node 形态，例如 npm 包 standalone 跑）⇒ 返回 null。
 */
export function selfRuntimePath(): string | null {
  if (typeof Bun === "undefined") return null;
  return process.execPath || null;
}

/** PATH 上能不能找到这个可执行文件（Windows 要试 .exe/.cmd/.bat）。 */
export function findExecutableOnPath(name: string, pathEnv: string): boolean {
  if (!name) return false;
  // 带路径分隔符的（绝对/相对路径）不走 PATH 查找
  if (name.includes("/") || name.includes("\\")) return false;
  const sep = process.platform === "win32" ? ";" : ":";
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        if (existsSync(join(dir, name + ext))) return true;
      } catch {
        /* 不可读的目录 ⇒ 当作没找到 */
      }
    }
  }
  return false;
}

/**
 * 解析 stdio MCP 真正要 spawn 的可执行文件。
 *
 * - 普通条目：原样返回（`${VAR}` 先被 env 替换）。
 * - `runtimeFallback: "self"` 的条目：**裸命令名**且 **PATH 上找不到**时
 *   ⇒ 改用 sidecar 自带的运行时（.app 自带 bun）⇒ 用户不用装 Node/bun。
 */
export function resolveMcpCommand(entry: McpCommandEntry, env: Record<string, string>): string {
  const raw = substituteEnv(entry.command ?? "", env);
  if (entry.runtimeFallback !== "self") return raw;
  if (isAbsolute(raw)) return raw;
  if (findExecutableOnPath(raw, env.PATH ?? "")) return raw;
  return selfRuntimePath() ?? raw;
}
