#!/usr/bin/env node
/**
 * build-win-all.mjs — Windows 默认打包入口：把所有**可打包**的包都打出来。
 *
 * ── 为什么存在 ───────────────────────────────────────────────────────────
 *
 * 2026-10-15 之前，`yarn build` / `yarn release` 在 Windows 上只产出**一个**
 * 包（默认 x86_64）。这在架构正确性上是对的（x64 是唯一能覆盖 Intel 的那个），
 * 但它有两个用户明确指出、且不该由默认值悄悄吞掉的问题：
 *
 *   1. **这台机器的原生能力被浪费。** 本项目的 Windows 构建宿主就是
 *      ARM64 Windows VM（Apple Silicon Mac + UTM/Parallels），它原生就能编
 *      ARM64，却每次只发一个交叉编译出来的 x64 包。
 *   2. **与 mac 不一致。** macOS 上 `yarn build` 一直默认打满三个 arch
 *      （arm64 + x64 + universal），同一句命令、同一个仓库，两种行为。
 *
 * `yarn build` / `yarn release` 是本项目的两个核心命令，它们的目标就是
 * **一次命令产出该平台能产出的全部产物**。本脚本就是把 Windows 补齐到这一条。
 *
 * ── 三个包分别是什么 ─────────────────────────────────────────────────────
 *
 *   universal  一个安装包带两份二进制，安装器按 CPU 选
 *              （Windows 没有 universal2 —— 一个 PE 只有一个 Machine 字段；
 *               详见 pe-arch.mjs 与 build-win-universal.mjs 的头部说明）
 *   arm64      ARM64 原生。在本机（ARM64 宿主）上它是最快的一条
 *   x64        Intel 原生，ARM64 上靠系统 x64 模拟层。**永远不能少这个**
 *
 * ── 关键设计：能打几个打几个，而不是"缺工具就中止" ──────────────────────
 *
 * 三个包的能力前提是**不同**的（x64 要 MSVC x64 工具 + x86_64 rustup target，
 * arm64 要 ARM64 那套，universal 两者都要）。一台只装了 x64 工具链的机器
 * 完全可以打 x64 和 universal 之外的所有能打的包。
 *
 * 所以本脚本先**探测**每个架构的 MSVC 工具与 rustup target，缺的就跳过它并
 * 打出可操作的补装提示，而不是让发布流程死在第一个缺失的工具上 —— 这正是
 * 用户要求的行为（"如果平台不能全部支持，就打包可支持即可"）。
 *
 * ⚠ 但**一个都打不出来**时必须硬失败：静默产出零个包、让上传步骤去传一个
 * 空目录，那是最坏的结局（历史上 upload-release 的兜底逻辑就制造过
 * 1.0.26 → 1.0.27 的错版上传事故）。
 *
 * ── 顺序不是随意的 ───────────────────────────────────────────────────────
 *
 *   1. universal —— 它内部要先编 ARM64 并把产物暂存成包内资源
 *   2. arm64     —— cargo 缓存已被上一步焐热，这一趟基本只剩 NSIS 压缩
 *   3. x64       —— **必须最后**：x64 的 bundle 目录会被它自己清空重建，
 *                   而 universal 的外层二进制也是 x64，排在后面才不会被
 *                   build-win.mjs 的 per-triple 清理误删
 *
 * 详见 `build-win-universal.mjs` 的 INSTALLED 与 installer.nsh 的对应关系。
 *
 * ── 退出码 ───────────────────────────────────────────────────────────────
 *
 *   0  全部成功（含"该跳过的都跳过了，但至少有一个包产出"）
 *   1  没有任何一个包能构建
 *   2  宿主不是 Windows / 参数非法（沿用 build-win.mjs 的约定）
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  WIN_PACKAGE_ORDER,
  WIN_TRIPLES,
  resolveWindowsBuildSet,
  formatWindowsTargetRefusal,
} from "../lib/win-target.mjs";
import {
  findBuildOutputLocks,
  formatBuildLockWarning,
  triplesOf,
} from "../lib/build-lock-check.mjs";
import { REPO_ROOT } from "../lib/tauri-paths.mjs";
import { describeHostArch, detectHostArch } from "../lib/host-arch.mjs";
import { resolveMsvcEnv } from "../lib/msvc-env.mjs";
import { alreadyBuiltWin, newestShippedInput, readConfigVersion } from "../lib/release-artifacts.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "..", "..");

/** 每个架构对应的 rustup target（与 build-win.mjs 的 ARCHS 一致）。 */
const RUSTUP_TARGET = {
  x64: "x86_64-pc-windows-msvc",
  arm64: "aarch64-pc-windows-msvc",
};

/** --dry-run 由 main() 从 argv 解析后写进来（runScript 是模块级函数）。 */
let DRY_RUN = false;

function log(...args) {
  console.log("[build-win-all]", ...args);
}

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { force: false, dryRun: false };
  for (const a of args) {
    if (a === "--force" || a === "--force-build") out.force = true;
    else if (a === "--dry-run") out.dryRun = true;
  }
  return out;
}

/**
 * 这个架构能不能编？返回 `{ ok }` 或 `{ ok: false, reason, hint }`。
 *
 * 探测用 `resolveMsvcEnv({ arch })` —— 它内部真的跑一次 `vcvarsall <arch>` 并
 * 检查 INCLUDE/LIB 有没有被设上，所以它本身就是一次精确的能力探测，而不是
 * "装没装 VS"这种糊弄人的检查（`ring` 的 build.rs 在 win-arm64 上强制用
 * clang 编 C 代码，clang 没有 MSVC 的头文件布局就会在半小时后炸
 * `assert.h file not found` —— 那时候才发现就太晚了）。
 *
 * rustup target 同样在这里查：它可以自动补装，但**只在本架构本来就可用时**
 * 才补（探测失败时先跳过，别去装一个仍然编不出来的 target）。
 */
function probeArch(arch, hostArch) {
  // 宿主架构本身不需要交叉 —— 但仍要确认 MSVC 对它可用（VS Build Tools 可能
  // 只装了另一套）。arch === hostArch 时 vcvarsall 走的是原生的那套。
  const msvc = resolveMsvcEnv({ arch });
  if (!msvc.ok) {
    const component =
      arch === "arm64"
        ? "Microsoft.VisualStudio.Component.VC.Tools.ARM64"
        : "Microsoft.VisualStudio.Component.VC.Tools.x86.x64";
    return {
      ok: false,
      reason:
        arch === hostArch
          ? `本机 MSVC 环境不可用：${msvc.reason ?? "未知原因"}`
          : `${arch === "arm64" ? "ARM64" : "x64"} 交叉工具不可用：${msvc.reason ?? "未知原因"}`,
      hint: `VS Installer → Individual components → 安装 ${component}`,
    };
  }

  const target = RUSTUP_TARGET[arch];
  let installed = "";
  const r = spawnSync("rustup", ["target", "list", "--installed"], { encoding: "utf8" });
  if (r.status === 0) {
    installed = (r.stdout || "").trim();
  } else {
    return {
      ok: false,
      reason: "rustup 不在 PATH 上（无法确认 rustup target）",
      hint: "先装 rustup：https://rustup.rs",
    };
  }
  if (!installed.split(/\s+/).includes(target)) {
    // 工具齐了才补 target —— 这条路径是"补个零件"，不是"整套重来"。
    log(`  installing rustup target ${target} ...`);
    const add = spawnSync("rustup", ["target", "add", target], { stdio: "inherit" });
    if (add.status !== 0) {
      return {
        ok: false,
        reason: `\`rustup target add ${target}\` 失败`,
        hint: "网络问题或 rustup 损坏；修好后重跑，或用 CLAWDAO_BUILD_WIN_TARGET 缩小范围",
      };
    }
  }
  return { ok: true };
}

/**
 * 这一趟要不要打这个包？
 *
 * `--force` / CLAWDAO_FORCE_BUILD=1 → 一定打。
 * 否则复用新鲜且完整的包（与 mac 的 reuseExistingBuilt 同一套语义：
 * 存在 + 比所有进包源文件都新）。
 *
 * ⭐ `baseline` = 「**本轮构建开始时**的源码状态」快照（见 main() 里的说明）。
 *   整轮都用同一个基准 ⇒ 这一轮产出的包必然比基准新 ⇒ 不会被自己的
 *   `gen-gateway-commands.mjs` 改写输入的动作判成「过期」。
 */
function shouldSkipBuilt(version, kind, force, baseline) {
  if (force || process.env.CLAWDAO_FORCE_BUILD === "1") return false;
  if (!version) return false;
  const state = alreadyBuiltWin(version, kind, baseline);
  if (!state.built) return false;
  log(
    `  ↷ ${kind}: 已有新鲜产物 ${state.items[0].name} (${state.items[0].sizeMB} MB) → 跳过（--force 可强制重打）`,
  );
  return true;
}

/** 跑一个子脚本（非零退出即抛）。 */
function runScript(args) {
  if (DRY_RUN) {
    log(`  [DRY-RUN] node scripts/ci/${path.basename(args[0])} ${args.slice(1).join(" ")}`);
    return;
  }
  const r = spawnSync(process.execPath, args, {
    cwd: workspaceRoot,
    stdio: "inherit",
    env: { ...process.env },
  });
  if (r.status !== 0) {
    throw new Error(
      `${path.basename(args[0])} ${args.slice(1).join(" ")} exited with code ${r.status}`,
    );
  }
}

function main() {
  if (process.platform !== "win32") {
    console.error(
      `[build-win-all] This script must run on Windows. Current host: ${process.platform}.`,
    );
    process.exit(2);
  }

  const args = parseArgs();
  DRY_RUN = args.dryRun;
  if (args.force) process.env.CLAWDAO_FORCE_BUILD = "1";

  const host = detectHostArch();
  const set = resolveWindowsBuildSet({ host, env: process.env });

  if (set.kind === "ambiguous-arm64") {
    throw new Error(formatWindowsTargetRefusal({ host, describeHost: describeHostArch }));
  }
  if (set.badArch) {
    throw new Error(
      `[build-win-all] CLAWDAO_BUILD_WIN_TARGET="${set.badArch}" is not a known arch. ` +
        `Use one of: ${Object.keys(WIN_TRIPLES).join(", ")}.`,
    );
  }

  const version = readConfigVersion();
  log(`host=${describeHostArch(host)}  version=${version ?? "(unreadable)"}`);
  log(`requested packages: ${set.packages.map((p) => p.kind).join(", ")}  (mode: ${set.kind})`);

  // ── 0b. 新鲜度基准快照（**必须在这里取**，且整轮只用它）─────────────
  // ⭐ 为什么（2026-10-22 实测）：构建过程本身会改写输入树 ——
  //   `beforeBuildCommand` 里的 `scripts/gen-gateway-commands.mjs` 会重写
  //   `packages/web/src/services/gatewayCommands.ts`（**生成物**，却住在
  //   `packages/web/src` 里面 ⇒ 被 shippedInputRoots 扫到）。
  //   ⇒ 一轮「三个包连打」里，universal 先产出，之后输入被改写，
  //   最后那一步自检就会说「universal / arm64 报告构建完成但产物不可用」
  //   ⇒ **整条 `yarn build` FATAL**，而那两个包其实刚打出来、完好的。
  //
  //   ⇒ 基准必须是「**本轮开始时**的源码状态」：这一轮产出的任何包都比它新。
  //   （代价：构建**进行中**改的源码不算数 —— 那是下一轮的事。）
  const baseline = newestShippedInput();
  log(
    `freshness baseline: ${baseline ? `${baseline.rel} @ ${baseline.mtime.toISOString()}` : "(no shipped input found)"}`,
  );

  // ── 0. 构建输出锁占用检查（必须在任何探测/编译之前）────────────────────
  // 2026-10-15 实测：有上一次跑过的 ClawDao 留下的孤儿 bun 进程正在执行
  // target/<triple>/release/embedded/agent-server/bin/bun.exe。Windows 上
  // **正在运行的 exe 是锁死的**，tauri build 往同一位置复制资源时撞上
  // ERROR_SHARING_VIOLATION，cargo 报「另一个程序正在使用此文件」(os error 32)。
  // 那条报错出现在几十分钟之后、与真实原因毫无关系，所以在开头拦。
  {
    const triples = triplesOf(set.packages);
    const locks = findBuildOutputLocks({ repoRoot: REPO_ROOT, triples });
    if (locks.length > 0) {
      console.error(`\n${formatBuildLockWarning(locks, triples)}\n`);
      process.exit(1);
    }
  }

  if (set.kind === "all") {
    console.log(
      "\n[build-win-all] Windows 默认打全部三个包（与 macOS 的三个 arch 对齐）。\n" +
        "  每个包缺工具就跳过它并提示怎么补，不会因为一台机器只装了半套工具链就中止发布。\n",
    );
  }

  // ── 1. 能力探测 ────────────────────────────────────────────────────────
  // 按架构去重（universal 依赖 x64 + arm64，不需要第三次探测）。
  const archs = [...new Set(set.packages.flatMap((p) => p.needs))];
  const probes = {};
  log("probing build capability per arch:");
  for (const arch of archs) {
    probes[arch] = probeArch(arch, host.arch);
    log(`  ${arch.padEnd(5)} → ${probes[arch].ok ? "available" : "UNAVAILABLE"}`);
  }

  const runnable = [];
  const skipped = [];
  for (const pkg of set.packages) {
    const missing = pkg.needs.filter((a) => !probes[a]?.ok);
    if (missing.length === 0) {
      runnable.push(pkg);
    } else {
      skipped.push({ pkg, missing });
    }
  }

  for (const { pkg, missing } of skipped) {
    log(`SKIP ${pkg.kind}: 缺 ${missing.join(" + ")} 的构建工具`);
    for (const a of missing) {
      log(`      ${a}: ${probes[a].reason}`);
      log(`      补装: ${probes[a].hint}`);
    }
  }

  if (runnable.length === 0) {
    console.error(
      `\n[build-win-all] FATAL: 没有任何一个 Windows 包可以构建（${set.packages
        .map((p) => p.kind)
        .join(", ")} 全部缺工具）。`,
    );
    console.error(`  这台机器上没有任何可用的 MSVC / rustup target 组合。`);
    console.error(`  先按上面的补装提示装好工具链，或确认这台机器是否适合做 Windows 构建。`);
    process.exit(1);
  }

  // 显式钉死单个架构时，不需要"跳过"的叙事 —— 那就是用户要的。
  if (runnable.length !== set.packages.length) {
    log(
      `→ will build ${runnable.map((p) => p.kind).join(", ")} ` +
        `(skipped ${skipped.length})`,
    );
  }

  // ── 2. 已构建的先跳过（顺序之外再加一层省时）───────────────────────────
  const todo = runnable.filter((p) => !shouldSkipBuilt(version, p.kind, args.force, baseline));
  const reused = runnable.length - todo.length;

  // ── 3. 按固定顺序执行 ──────────────────────────────────────────────────
  const order = WIN_PACKAGE_ORDER.filter((k) => todo.some((p) => p.kind === k));
  for (const kind of order) {
    log(`── ${kind} ${"─".repeat(Math.max(0, 56 - kind.length))}`);
    if (kind === "universal") {
      // universal 的 Phase 1 是 ARM64 交叉，带 CLAWDAO_ALLOW_WIN_CROSS 让
      // build-win.mjs 跳过它自己的 host/target 一致性守卫（那道守卫的
      // "跨架构一定要 zigbuild" 前提已被 2026-10-14 的实测证伪）。
      runScript([path.join(__dirname, "build-win-universal.mjs")]);
    } else {
      runScript([path.join(__dirname, "build-win.mjs"), "--arch", kind]);
    }
  }

  // ── 4. 收尾自检 + 汇报 ─────────────────────────────────────────────────
  const report = [];
  for (const pkg of runnable) {
    const state = version ? alreadyBuiltWin(version, pkg.kind, baseline) : { built: false, found: null };
    report.push({
      kind: pkg.kind,
      ok: state.built,
      file: state.found,
      sizeMB: state.items?.[0]?.sizeMB ?? null,
      note: state.built ? null : state.exists ? "产物比源码旧" : "产物缺失",
    });
  }

  console.log(`\n[build-win-all] ── summary ──`);
  for (const r of report) {
    console.log(
      `  ${r.ok ? "✓" : "✗"} ${r.kind.padEnd(9)} ${(r.file ?? "(none)").padEnd(34)} ` +
        `${r.ok ? `${r.sizeMB} MB` : r.note}`,
    );
  }
  for (const { pkg, missing } of skipped) {
    console.log(`  – ${pkg.kind.padEnd(9)} (skipped: 缺 ${missing.join(" + ")} 的工具)`);
  }
  console.log(`\n[build-win-all] 产物目录: release/${version ?? "<version>"}/`);
  console.log(
    `[build-win-all] ✓ ${report.filter((r) => r.ok).length} package(s) ready` +
      (reused ? ` (${reused} reused)` : "") +
      (skipped.length ? `, ${skipped.length} skipped` : ""),
  );

  const notReady = report.filter((r) => !r.ok);
  if (notReady.length > 0) {
    console.error(
      `\n[build-win-all] FATAL: ${notReady
        .map((r) => r.kind)
        .join(", ")} 报告构建完成但产物不可用。上面的构建日志里应该有真实原因。`,
    );
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(`\n[build-win-all] ERROR: ${err.message}\n`);
  process.exit(2);
}
