/**
 * `extensions/mcp-registry-locator.ts` —— v1.0.37 / plan 163：
 * **官方 MCP 清单位置解析**（唯一入口）。
 *
 * ── 为什么需要它（真机故障：装「亿检链MCP」报 Executable not found）──────
 *
 * 真机报错（2026-12-01，Windows 用户）：
 *
 * ```
 * [tauri/web] Command "mcp_start_server" failed: HTTP 400 —
 *   {"error":"Executable not found in $PATH: 'bun'"}
 * ```
 *
 * 表面看是「用户机器上没有 bun」；**真因是 sidecar 读不到随包发布的官方清单**：
 *
 * 1. 官方清单随包发布在 `<包根>/web/data/mcpRegistry.json`
 *    （由 `scripts/copy-web-dist.mjs` 拷进去，桌面端 = `…/embedded/agent-server/web/data/`）。
 * 2. 旧写法把位置写死成 `dirname(import.meta.url) + "../../../web/data/mcpRegistry.json"`
 *    —— 那只对**源码形态**成立（sidecar 跑在 `<包根>/src/server/extensions/`）。
 * 3. 但桌面端 sidecar 跑的是 **`bin/launcher.js`（`bun build --target bun` 的单文件 bundle）**
 *    ⇒ `import.meta.url` 指向 `<包根>/bin/launcher.js`
 *    ⇒ 旧路径算出来是 `<app>/web/data/mcpRegistry.json`（**不存在**）。
 * 4. ⇒ sidecar 侧**官方条目一条都读不到**（只读得到用户自己那份 `~/ClawDao/mcpRegistry.json`）。
 * 5. ⇒ 官方条目声明的 `runtimeFallback: "self"`（PATH 上没有 bun 就回落 sidecar 自带运行时）
 *    **取不到** ⇒ 直接 spawn 字面量 `bun`。
 * 6. ⇒ 用户机器 PATH 上没有 bun ⇒ Bun 自己报 `Executable not found in $PATH: "bun"`。
 *
 * ⚠️ 与 plan 076 W6（gateway 永远 503）、plan 080（skill.md 找不到）是**同一类根因**：
 *   bundle 改变了 `import.meta.url` 的语义，而旧代码把资源位置写死成
 *   「相对模块目录的固定层级」⇒ 一边对一边错，而错的那边 = 消费者机器。
 *
 * ── 判据：**复用** `resolvePackageRoot()`，不自己再写一份 ──────────────────
 *
 * `src/package-info.ts::resolvePackageRoot()`（仓内**唯一实现**，标注见该文件头）
 * 就是「按 `manifest.json` 向上找」那套判据 ⇒ 源码形态 / bundle 形态 / npm 包形态
 * **三种都对** ⇒ 这里直接用它，**不重复实现**（coding-standards §10 单一机制）。
 *
 * 候选顺序（**官方在前、用户在后** ⇒ 同 id 以靠后的为准 ⇒ 用户可覆盖官方条目）：
 *
 *   ① `<包根>/web/data/mcpRegistry.json`   —— 随包发布的官方清单（**正解**）
 *   ② `<cwd>/web/data/mcpRegistry.json`    —— cwd = agent-server 根（桌面端 Rust 这么起）
 *   ③ `<cwd>/packages/web/src/data/…`      —— 仓库根 cwd（开发态）
 *   ④ `<CLAWDAO_CONFIG_HOME>/mcpRegistry.json` —— 用户清单（**唯一一条**）
 *
 * ⭐ v1.0.38 / plan 168 W1：原先还有一条 `<CLAWDAO_HOME>/mcpRegistry.json`
 * （= `~/ClawDao/mcpRegistry.json`），它让用户清单长在**人会参与的空间**里 ⇒ 已删。
 * 老文件由 `server/config-out-of-space.ts` 启动时幂等搬到配置根。
 *
 * @module server/extensions/mcp-registry-locator
 */

import { join, resolve as resolvePath } from "node:path";
import { getClawdaoConfigHome } from "../paths";
import { resolvePackageRoot } from "../../package-info";

/** 随包发布的官方清单：相对「包根」的固定位置。 */
const BUNDLED_REGISTRY_REL = ["web", "data", "mcpRegistry.json"];

/** 候选清单的可注入参数（便于单测造出各种布局）。 */
export interface McpRegistryLocatorOptions {
  /**
   * 包根。
   *
   * 默认走 `resolvePackageRoot()` —— 「按 `manifest.json` 向上找」，
   * 对源码形态 / bundle 形态 / npm 包形态**都成立**（唯一实现见 `src/package-info.ts`）。
   */
  pkgRoot?: string;
  /** sidecar 的工作目录（桌面端 = agent-server 包根）。 */
  cwd?: string;
}

/**
 * 用户 MCP 清单的**唯一路径**（配置根）。
 *
 * ⭐ 单一机制：候选清单（`mcpRegistryCandidates`）与写盘方
 *   （`commands/mcp-registry.ts`）**必须**用同一条路径
 *   ⇒ 否则「写进去的清单桥接读不到」= 又一个静默失效。
 */
export function userMcpRegistryPath(): string {
  return resolvePath(getClawdaoConfigHome(), "mcpRegistry.json");
}

/**
 * 官方 MCP 清单的**候选路径**（有序；后出现的覆盖先出现的同 id 条目）。
 *
 * ⚠️ 返回的是**候选**，不是「实际存在的那一个」—— 存在性由读取方判断
 *   （合并语义要求「读到的都合并」，而不是「第一个命中就返回」）。
 */
export function mcpRegistryCandidates(opts: McpRegistryLocatorOptions = {}): string[] {
  const pkgRoot = opts.pkgRoot ?? resolvePackageRoot();
  const cwd = opts.cwd ?? process.cwd();

  const candidates: string[] = [
    // ① 随包发布的官方清单（正解）。
    join(pkgRoot, ...BUNDLED_REGISTRY_REL),
    // ② cwd = agent-server 包根（桌面端 Rust 用 `current_dir(manifest.root)` 起 sidecar）。
    resolvePath(cwd, ...BUNDLED_REGISTRY_REL),
    // ③ 仓库根 cwd（开发态）。
    resolvePath(cwd, "packages/web/src/data/mcpRegistry.json"),
    // ④ 用户清单（**排在最后** ⇒ 用户可覆盖官方条目）。
    //
    // ⭐ v1.0.38 / plan 168 W1 —— **用户清单只认配置根，不再认空间根**。
    //   旧写法还有一条 `<CLAWDAO_HOME>/mcpRegistry.json`（= `~/ClawDao/mcpRegistry.json`），
    //   它让「程序配置」长在**人会参与的空间**里（用户 2026-12-07 诉求）。
    //   老用户的那份由 `server/config-out-of-space.ts::migrateConfigOutOfSpace()`
    //   在 sidecar 启动时幂等搬过来（目标已存在且内容不同 ⇒ 另存，不覆盖）。
    userMcpRegistryPath(),
  ];

  // 去重（保持顺序）：同一条路径可能从不同锚点命中。
  return [...new Set(candidates)];
}
