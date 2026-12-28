#!/usr/bin/env node
/**
 * host-arch.mjs — 「这台构建机到底是什么架构」的唯一判定点（§10 单一机制）。
 *
 * ── 为什么 process.arch 不算答案 ───────────────────────────────────────
 *
 * `process.arch` 报的是 **Node 那个可执行文件自身的架构**，不是操作系统、
 * 更不是 Rust 工具链的架构。三者在 Windows ARM64 上会分叉：
 *
 *   OS / CPU           : ARM64
 *   rustc host triple  : aarch64-pc-windows-msvc   ← cargo 实际按它编译
 *   node 可执行文件     : x86_64（nvm-windows 装的 x64 Node）
 *   → process.arch     : "x64"   ← **骗人**
 *
 * ARM64 Windows 会用系统自带的 x64 模拟层跑 x64 程序，于是 nvm 装出来的
 * x64 Node 在 ARM64 机器上 `process.arch === "x64"`，而 rustup 默认装的
 * toolchain 是 `stable-aarch64-pc-windows-msvc`。2026-10-12 用户在这台机器
 * 上跑 `yarn build`，`check-toolchain.mjs` 因此要求 `rustup target add
 * x86_64-pc-windows-msvc`（预检失败），同时 `build-desktop.mjs` 的
 * "ARM64 宿主必须硬失败"守卫因为 `process.arch !== "arm64"` 而**静默失效**
 * ——那正是 AGENTS.md「Windows 打包架构硬约束」第 2 条要拦的事故。
 *
 * 唯一可信的答案是问 Rust 自己：`rustc -vV` 的 `host:` 字段。
 *
 * ── 判定顺序 ───────────────────────────────────────────────────────────
 *
 *   1. `CLAWDAO_HOST_ARCH=x64|arm64`  —— 逃生阀（CI / rustc 不可用时）
 *   2. `rustc -vV` 的 `host:`        —— 权威：cargo 能原生编译的架构
 *   3. `process.arch`                —— 兜底，且**明确标注来源是 node**
 *
 * 兜底分支会在返回值里带 `source: "node"`，调用方若要在错误文案里说
 * "宿主是 ARM64"，就该看一眼 source —— 它可能只是 x64 Node 的自述。
 *
 * 参见：AGENTS.md「Windows 打包架构硬约束」第 7 条。
 */

import { spawnSync } from "node:child_process";
import path from "node:path";

/** 归一化后的两种宿主架构。与 Rust / Tauri 的 `--arch` token 同名。 */
export const ARCH_X64 = "x64";
export const ARCH_ARM64 = "arm64";

/**
 * 从 `rustc -vV` 的输出里取 host triple。
 *
 * 输出长这样：
 *   rustc 1.98.1 (48a229cea 2026-09-01)
 *   binary: rustc
 *   host: aarch64-pc-windows-msvc
 *   release: 1.98.1
 *
 * @param {string} stdout
 * @returns {string|null} 形如 `aarch64-pc-windows-msvc`；取不到返回 null
 */
export function parseRustcHostTriple(stdout) {
  const m = String(stdout ?? "").match(/^\s*host:\s*(\S+)/m);
  return m ? m[1] : null;
}

/**
 * Rust target triple → 归一化架构。
 *
 * 注意 `arm64-` 前缀是 Apple 的拼法（`arm64-apple-darwin`），
 * `aarch64-` 是 Windows / Linux 的拼法，两者都要认。
 *
 * @param {string|null} triple
 * @returns {"x64"|"arm64"|null}
 */
export function archFromTriple(triple) {
  if (!triple) return null;
  const t = String(triple).toLowerCase();
  if (t.startsWith("aarch64") || t.startsWith("arm64")) return ARCH_ARM64;
  if (t.startsWith("x86_64") || t.startsWith("amd64")) return ARCH_X64;
  return null;
}

/**
 * 平台 + 架构 → 该平台的 Rust target triple。
 *
 * 用于 `rustc` 不可用时的兜底：此时我们只有架构，推不出厂商/ABI，
 * 但本项目只打包这四个平台，按平台取默认 ABI 不会错。
 *
 * @param {string} platform `process.platform`
 * @param {"x64"|"arm64"|null} arch
 * @returns {string|null}
 */
export function hostTripleForArch(platform, arch) {
  const a = arch === ARCH_ARM64 ? "aarch64" : arch === ARCH_X64 ? "x86_64" : null;
  if (!a) return null;
  switch (platform) {
    case "win32":
      return `${a}-pc-windows-msvc`;
    case "darwin":
      return `${a}-apple-darwin`;
    case "linux":
      return `${a}-unknown-linux-gnu`;
    default:
      return null;
  }
}

/** 默认的 `rustc -vV` 执行器。注入点：测试用假 run 替掉。 */
function defaultRun(command, args) {
  try {
    const r = spawnSync(command, args, { encoding: "utf8", timeout: 20000 });
    if (r.error) return null;
    return `${r.stdout ?? ""}${r.stderr ?? ""}`;
  } catch {
    return null;
  }
}

/**
 * `rustc` 的候选路径。rustup 把 shim 放在 `~/.cargo/bin`，而 PATH 未必
 * 已经刷新（与 check-toolchain.mjs 的 findCommand 是同一个坑）。
 */
function rustcCandidates(env) {
  const out = [];
  const override = (env.CLAWDAO_RUSTC ?? "").trim();
  if (override) out.push(override);
  out.push("rustc");
  const home = env.USERPROFILE || env.HOME || "";
  if (home) {
    out.push(path.join(home, ".cargo", "bin", "rustc.exe"));
    out.push(path.join(home, ".cargo", "bin", "rustc"));
  }
  return out;
}

/**
 * 读出 rustc 的 host triple。
 *
 * @param {{env?: NodeJS.ProcessEnv, run?: (cmd:string,args:string[])=>string|null}} [opts]
 * @returns {string|null}
 */
export function resolveRustHostTriple(opts = {}) {
  const env = opts.env ?? process.env;
  const run = opts.run ?? defaultRun;
  for (const candidate of rustcCandidates(env)) {
    const out = run(candidate, ["-vV"]);
    const triple = parseRustcHostTriple(out);
    if (triple) return triple;
  }
  return null;
}

/**
 * 这台构建机的架构。
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   run?: (cmd:string,args:string[])=>string|null,
 *   triple?: string|null,      // 已知的 rustc host triple（测试 / 复用）
 *   nodeArch?: string,         // 兜底用的 Node 架构（测试）
 * }} [opts]
 * @returns {{ arch: "x64"|"arm64", triple: string|null, source: "env"|"rustc"|"node" }}
 */
export function detectHostArch(opts = {}) {
  const env = opts.env ?? process.env;
  const nodeArch = opts.nodeArch ?? process.arch;

  const override = String(env.CLAWDAO_HOST_ARCH ?? "").trim().toLowerCase();
  if (override === ARCH_X64 || override === ARCH_ARM64) {
    return { arch: override, triple: opts.triple ?? null, source: "env" };
  }

  const triple = opts.triple !== undefined ? opts.triple : resolveRustHostTriple({ env, run: opts.run });
  const fromTriple = archFromTriple(triple);
  if (fromTriple) {
    return { arch: fromTriple, triple, source: "rustc" };
  }

  // rustc 不可用（或 host 字段解析失败）：退回 Node 自述，并如实标注来源。
  return {
    arch: nodeArch === "arm64" ? ARCH_ARM64 : ARCH_X64,
    triple: null,
    source: "node",
  };
}

/**
 * 给人看的一行描述，形如 `aarch64-pc-windows-msvc (rustc)`。
 * 用于日志与错误文案 —— 别再单独打 `process.arch` 了。
 */
export function describeHostArch(host) {
  if (!host) return "(unknown)";
  const where = host.source === "rustc" ? "rustc" : host.source === "env" ? "CLAWDAO_HOST_ARCH" : "node(兜底)";
  return host.triple ? `${host.triple} (${where})` : `${host.arch} (${where})`;
}