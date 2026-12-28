#!/usr/bin/env node
/**
 * build-win-universal.mjs — 打一个**同时兼容 x64 与 ARM64 Windows** 的
 * NSIS 安装包。
 *
 * ── 为什么需要它 ───────────────────────────────────────────────────────
 *
 * v1.0.32 之前 Windows 只有两条打包路径，都有问题：
 *   - `yarn build` / `yarn release` → build-desktop.mjs 不带 `--target`，
 *     宿主 CPU 静默决定产物架构（ARM64 Windows VM 上产出 ARM64 包）
 *   - `yarn build:win:x64` / `:arm64` → 架构受控，但要用户自己认得对，
 *     且**只有一个包**。用户拿错包时，NSIS 的 setup.exe 照样装完（它是
 *     32 位 x86 stub），失败推迟到启动那一刻，变成系统级弹窗
 *     「此应用无法在你的电脑上运行」—— 对终端用户零信息量。
 *
 * ── 为什么"单包双架构"在 Windows 上可行 ───────────────────────────────
 *
 * macOS 有 universal2（lipo 把两个 Mach-O slice 塞进一个文件，运行时按 CPU
 * 选）。**Windows 生态没有对应机制**——一个 PE 只有一个 Machine 字段。
 * 行业通行做法是：安装包里带两份二进制，**安装期由安装器按 CPU 选**。
 * 本脚本就是这条路线：
 *
 *   Phase 1  编译 aarch64-pc-windows-msvc，拿 clawdao.exe + bun.exe
 *   Phase 2  把它们复制成 .clawdao-staging/arch/{clawdao,bun}-arm64.exe
 *   Phase 3  编译 x86_64-pc-windows-msvc（这是"外层"二进制，也是 Tauri
 *            唯一会产出 NSIS 的 target），并把 embedded/arch 作为普通
 *            resource 一起打进去
 *   Phase 4  installer.nsh 的 customInstall 宏读 $PROCESSOR_ARCHITECTURE，
 *            ARM64 机器上把 arch/ 里的两份 Rename 到正式位置
 *
 * ── 体积代价（这是这条路可行的关键）──────────────────────────────────
 *
 * 实测 release/1.0.31/mac-x64/ClawDao.app 共 439MB，其中**只有 86MB
 * 跟架构有关**：
 *
 *   MacOS/clawdao (Tauri 主程序)                    17MB   ← 每 arch 一份
 *   Resources/.../agent-server/bin/bun              69MB   ← 每 arch 一份
 *   node_modules + deps (纯 JS / 资源)             325MB   ← 完全通用
 *
 * 而且 325MB 里唯一带原生模块的依赖 `@earendil-works/pi-tui` 在单个 npm
 * 包内就同时提供了 `win32-x64` 和 `win32-arm64` 两份 prebuild，不需要
 * 额外处理。所以双架构的净增是 ~86MB 原始体积（NSIS lzma 压缩后约
 * +30~40MB），相对 400MB 量级的安装包是可接受的。
 *
 * ── 前提：bun 必须有 Windows ARM64 版本 ───────────────────────────────
 *
 * 已验证 `bun-windows-aarch64.zip` 在 bun v1.4.x 官方镜像上存在（HTTP 200）。
 * 若上游哪天撤下这个 artifact，Phase 1 的 bun 断言会直接失败，而不是让
 * 一个装着 x64 bun 的 ARM64 包流到用户手上。
 *
 * ── 构建 host 要求 ───────────────────────────────────────────────────
 *
 * **一台 x64 Windows 机器就够了。** MSVC 提供 ARM64 build tools 组件，
 * 它在 x64 Windows 上以模拟方式运行并原生链接 aarch64-pc-windows-msvc
 * 产物 —— 这是"装个工具链"，不是"找个交叉编译器"。所以：
 *
 *   - 主 binary 在 x64 host 上原生编译（快）
 *   - ARM64 binary 在同一个 x64 host 上交叉编译（慢，但可接受）
 *
 * 反向（ARM64 host 编 x64）没有原生 MSVC 路径，需要 cargo-zigbuild。
 *
 * 前置条件：VS Installer → Individual components →
 *   "MSVC v143 ARM64 build tools"（Microsoft.VisualStudio.Component.VC.Tools.ARM64）
 *
 * ── 用法 ─────────────────────────────────────────────────────────────
 *
 *   node scripts/ci/build-win-universal.mjs
 *   node scripts/ci/build-win-universal.mjs --primary arm64   # 外层换 ARM64
 *   node scripts/ci/build-win-universal.mjs --skip-arm64      # 只跑 Phase 3
 *
 * 2026-10-15 起它也是 `yarn build` / `yarn release` 的默认组成部分之一：
 * build-win-all.mjs 按 universal → arm64 → x64 的顺序调用它和 build-win.mjs，
 * 一次命令产出全部三个包。上面三条命令仍然保留，供只想单独打这一包时使用。
 *
 * --primary arm64 的场景：只想服务 ARM64 用户（比如内部 Surface 试点）。
 * 默认 x64，因为它能靠 Windows 自带的 x64 模拟覆盖所有 x64 机器，
 * 而 ARM64 不能覆盖 x64 —— 注意这是**外层**的选择，与本包内含的
 * ARM64 二进制无关（那个始终会打进去）。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertPeArch } from "../lib/pe-arch.mjs";
import { describeHostArch, detectHostArch } from "../lib/host-arch.mjs";
import { TAURI_TARGET_DIR } from "../lib/tauri-paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// __dirname = apps/desktop/scripts/ci  →  workspaceRoot = apps/desktop
const workspaceRoot = path.resolve(__dirname, "..", "..");
// 仓库根（apps/desktop 的上两级）—— plan 076 S1.1 之后内嵌服务源码在 packages/clawdao/。
const repoRoot = path.resolve(workspaceRoot, "..", "..");

/**
 * ARM64 双胞胎的暂存目录，**相对 tauri.conf.json 的 cwd（src-tauri/）**。
 *
 * ⚠️ 这里**不能**放在 `resources/embedded/` 下面（2026-10-15 实测踩过）。
 *
 * `resources/embedded/` 是 `setup-embedded-services.cjs` 的**内嵌服务发现根**：
 * 它会把底下每个目录都当成一个服务，然后要求 `manifest.json`。暂存目录躺在这里
 * ⇒ 一次 universal 构建之后，**这个脚本自己就跑不动了**，而且坏在最开头：
 *
 *   [setup-embedded-services] FAILED: manifest.json not found at
 *     ...\resources\embedded\arch\manifest.json
 *
 * 之后任何一次构建（包括只想打个 x64 包）都会在 `main()` 第一步死掉。
 * 更糟的是：旧版构建留下的目录不会自己消失，所以搬走新代码还不够 ——
 * 已经跑过旧版的机器必须靠 `discoverServices()` 的"没有 manifest.json 就跳过"
 * 兜住（那一半也补上了）。
 *
 * 结论：**构建期暂存目录绝不能与服务发现根同盘**。
 * `.clawdao-staging/` 在 src-tauri 下但不在 resources 下：
 *   - Tauri 的 `bundle.resources` 按相对 src-tauri 的路径取资源，dot 目录没问题
 *   - 服务发现、新鲜度扫描、git 都碰不到它
 */
const ARCH_RESOURCE_DIR_REL = ".clawdao-staging/arch";
const ARCH_RESOURCE_DIR = path.join(workspaceRoot, "src-tauri", ...ARCH_RESOURCE_DIR_REL.split("/"));

/**
 * 装到 $INSTDIR 下的相对路径。必须与 installer.nsh 里 customInstall 宏
 * 写的路径逐字一致 —— 改这里就要同步改那里，否则 ARM64 机器上会
 * Rename 一个不存在的文件（静默失败，用户看到 x64 的 app 跑在 ARM 上）。
 */
const INSTALLED = {
  archDir: "embedded\\arch",
  clawdaoArm64: "embedded\\arch\\clawdao-arm64.exe",
  bunArm64: "embedded\\arch\\bun-arm64.exe",
  clawdao: "clawdao.exe",
  bun: "embedded\\agent-server\\bin\\bun.exe",
};

const TRIPLES = {
  x64: "x86_64-pc-windows-msvc",
  arm64: "aarch64-pc-windows-msvc",
};
const PE_ARCH = { x64: "x64", arm64: "ARM64" };

const BINARY_STEM = "clawdao";
/**
 * universal 安装包的目标文件名（Tauri 2 不允许配置，只能事后改）。
 *
 * 为什么必须与 x64 包区分：universal 的**外层二进制也是 x64**（Tauri 只为外层
 * target 产出 NSIS），默认命名会给出 `ClawDao_<v>_x64-setup.exe` ——
 * 与真正的 x64 包**逐字同名**。两个不同的二进制抢一个文件名，
 * `release/<version>/` 里只会活下来一个，而**没有人知道自己拿到的是哪一个**。
 *
 * 为什么只做首装包、不进自动更新通道：外层是 x64，开着
 * `createUpdaterArtifacts` 会产出一个指向它的 `latest-windows-x86_64.json`，
 * 等于让所有 Intel 用户的更新都被换成更大的 universal 包。而且 universal 的
 * 架构切换只在**安装期**发生（installer.nsh 的 customInstall），
 * 增量更新不会重跑那段钩子 —— 装了 universal 的 ARM64 用户会在更新时
 * 被换成 x64 包（mac 侧 expandUniversalMac 是同一套思路）。
 *
 * `{productName}` / `{version}` 由 build-win.mjs 的 renameBuiltInstaller()
 * 从 tauri.conf.json 展开；不含 `.exe`，那边会按 Tauri 惯例补 `-setup.exe`。
 */
const UNIVERSAL_INSTALLER_NAME = "{productName}_{version}_universal";

/** `tauri build --config` 片段的落点。gitignored，见 .gitignore。 */
const CONFIG_FRAGMENT = path.join(workspaceRoot, "src-tauri", "arch-resources.json");

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { primary: "x64", skipArm64: false, force: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--primary" && args[i + 1]) out.primary = args[++i];
    else if (args[i] === "--skip-arm64") out.skipArm64 = true;
    else if (args[i] === "--force" || args[i] === "--force-build") out.force = true;
  }
  return out;
}

function fail(message) {
  console.error(`[build-win-universal] FATAL: ${message}`);
  process.exit(1);
}

/**
 * 跑一次 build-win.mjs。返回其 exit code。
 *
 * 复用 build-win.mjs 而不是直接 spawn `tauri build`，是为了让 ARM64 阶段
 * 和 x64 阶段共享同一份 preflight / 清理 / rustup target / MSVC 检查 /
 * PE 架构断言 / consolidate 逻辑 —— 单架构路径与双架构路径的差异应该只有
 * "多打了一份资源"，不应该各写一遍。
 */
function runBuildWin(args, extraEnv = {}) {
  const argv = [path.join(__dirname, "build-win.mjs"), ...args];
  console.log(`\n[build-win-universal] ── ${args.join(" ")} ──\n`);
  const r = spawnSync(process.execPath, argv, {
    cwd: workspaceRoot,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (r.status !== 0) {
    fail(`build-win.mjs ${args.join(" ")} exited with code ${r.status}`);
  }
}

/** `target/<triple>/release/<stem>.exe` */
function builtExe(triple, stem = BINARY_STEM) {
  return path.join(TAURI_TARGET_DIR, triple, "release", `${stem}.exe`);
}

/**
 * 找到刚编出来的 ARM64 bun。
 *
 * 优先读 Tauri 复制到 target/ 的那一份（它就是即将被打进安装包的东西，
 * 是唯一权威来源）；`--no-bundle` 阶段理论上仍会做 resources 拷贝，但
 * 万一没有，退回共享资源目录 —— 那份是 setup-embedded-services.cjs 依据
 * CLAWDAO_BUN_TARGET_TRIPLE=aarch64-pc-windows-msvc 下载的，同样正确。
 */
function resolveArm64Bun() {
  // ⭐⭐ 2026-10-22 实测修：候选列表**跟着 plan 076 S1.1 的目录迁移更新过**，
  // 并且**每个候选都要自己验架构**。
  //
  // ① **新家**（权威来源）：内嵌服务源码就是 workspace 的 packages/clawdao/
  //    （= npm 包 @clawdao/clawdao）⇒ setup-embedded-services.cjs 把 bun 下载到
  //    packages/clawdao/bin/bun.exe（依据 CLAWDAO_BUN_TARGET_TRIPLE 选架构）。
  // ② Tauri 复制到 target/ 的那一份（即将被打进安装包的东西）。
  //
  // ⛔ **删掉了迁移前的旧路径**（src-tauri/resources/embedded/agent-server/bin/bun.exe）：
  //    那是 plan 076 S1.1 之前的位置，目录里躺着**历史遗留的 x64 bun** ——
  //    而 `--no-bundle` 阶段（只要编译产物）**不做 resources 拷贝** ⇒
  //    候选 ② 不存在时就落到这个旧文件 ⇒ 拿到 x64 的 bun ⇒
  //    Phase 2 的 PE 断言炸掉，报错还写着「Phase 1 produced a non-ARM64 bun」
  //    （指向了错误的阶段：真正的问题在候选列表，不在 Phase 1）。
  const candidates = [
    path.join(repoRoot, "packages", "clawdao", "bin", "bun.exe"),
    path.join(
      TAURI_TARGET_DIR,
      TRIPLES.arm64,
      "release",
      "embedded",
      "agent-server",
      "bin",
      "bun.exe",
    ),
  ];
  const found = [];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    found.push(c);
    // ⭐ 每个候选**当场**验架构 ⇒ 错架构的 bun 在这里就被指名，
    //   而不是等到 Phase 2 才炸出一句误导性的报错。
    try {
      assertPeArch(c, PE_ARCH.arm64, {
        context: "[build-win-universal] the ARM64 bun candidate is not ARM64",
        hint:
          "setup-embedded-services.cjs downloads bun per CLAWDAO_BUN_TARGET_TRIPLE.\n" +
          "  A stale bun of another arch is still sitting at this path — delete it and re-run,\n" +
          "  or set FORCE_SETUP=1 to force a re-download.",
      });
    } catch {
      // 这个候选不是 ARM64 ⇒ 继续找下一个（可能还有别的候选是对的）。
      continue;
    }
    return c;
  }
  return fail(
    "could not locate an ARM64 bun after Phase 1.\n" +
    "  Looked in:\n" +
    candidates.map((c) => "    " + c).join("\n") +
    (found.length
      ? "\n  (found but NOT arm64: " + found.join(", ") + ")"
      : "\n  (none of them exist)") +
    "\n  setup-embedded-services.cjs should have downloaded bun-windows-aarch64.zip."
  );
}

/**
 * Phase 2：把 ARM64 双胞胎放进资源树，并对两者做 PE 断言。
 *
 * 断言在这一步而不是"装完再说"，是因为如果 bun-windows-aarch64 这个
 * artifact 消失了，我们宁可在这里失败，也不要打出一个"主程序是 ARM64 但
 * 内嵌 bun 是 x64"的包 —— 那种包在 ARM 机器上能启动，然后在第一次跑
 * agent 任务时以 ERROR_BAD_EXE_FORMAT 崩掉，比架构不匹配难查得多。
 */
function stageArm64Resources() {
  const srcExe = builtExe(TRIPLES.arm64);
  const srcBun = resolveArm64Bun();

  assertPeArch(srcExe, PE_ARCH.arm64, {
    context: "[build-win-universal] Phase 1 produced a non-ARM64 ClawDao.exe",
    hint: "Check that build-win.mjs was invoked with --arch arm64.",
  });
  assertPeArch(srcBun, PE_ARCH.arm64, {
    context: "[build-win-universal] Phase 1 produced a non-ARM64 bun",
    hint:
      "setup-embedded-services.cjs downloads bun from `os.arch()` unless " +
      "CLAWDAO_BUN_TARGET_TRIPLE is set. build-win.mjs sets it — if you ran the " +
      "build any other way, the ARM64 phase silently got the host's bun.",
  });

  fs.mkdirSync(ARCH_RESOURCE_DIR, { recursive: true });
  const staged = [
    [srcExe, path.join(ARCH_RESOURCE_DIR, "clawdao-arm64.exe")],
    [srcBun, path.join(ARCH_RESOURCE_DIR, "bun-arm64.exe")],
  ];
  for (const [from, to] of staged) {
    fs.copyFileSync(from, to);
    const { size } = fs.statSync(to);
    console.log(
      `[build-win-universal] staged ${path.relative(workspaceRoot, to)} (${(size / 1048576).toFixed(1)} MB)`,
    );
  }
  return staged;
}

/**
 * 写 `tauri build --config` 片段，把 embedded/arch 加进 bundle.resources。
 *
 * 为什么不直接写进 tauri.conf.json：那是静态配置，而 embedded/arch 只在
 * 双架构构建时才存在。写死的话，每一次普通 `yarn build:win:x64` 都会因为
 * "resource path does not exist" 而失败。--config 是运行时合并，不影响
 * 单架构路径。
 *
 * ── 这里**不能**设安装包名：Tauri 2 没有这个配置面 ──────────────────────
 *
 * 本函数早先还写了 `fileName: "{productName}_{version}_universal"`，
 * 目的是让 universal 的安装包不与 x64 包同名（它们的**外层二进制都是 x64**，
 * Tauri 的默认命名会给出两个逐字相同的 `ClawDao_<v>_x64-setup.exe`）。
 *
 * **Tauri 2.11 根本没有 `bundle.fileName`** —— 整个 `config.schema.json` 里
 * `fileName` 出现 **0** 次，`BundleConfig` 的 19 个字段里没有它。
 * 于是 CLI 直接拒收整个配置（2026-10-15 实测）：
 *
 *   Error `"tauri.conf.json"` error on `bundle`:
 *   Additional properties are not allowed ('fileName' was unexpected)
 *
 * 而且这个错误出现在**配置校验**阶段 —— 比编译早，也就是每次 universal 构建
 * 都会立刻死在这里，一个包都出不来。
 *
 * 正解：改名放到产物落地之后做（`build-win.mjs` 的 `--rename-installer`，
 * 在 consolidate 之前执行）。安装包名由 Rust bundler 写死，
 * **没有任何配置面可以改**，只能在文件系统上动手。
 *
 * `createUpdaterArtifacts: false` 仍然是**配置面**上真实存在的字段
 * （`BundleConfig` 的 19 个字段之一），保留 —— 它关掉的是 universal
 * 抢走 x64 自动更新通道那件事，理由见 `UNIVERSAL_INSTALLER_NAME` 注释。
 */
function writeConfigFragment() {
  const fragment = {
    bundle: {
      // 首装包不参与自动更新通道，理由见 UNIVERSAL_INSTALLER_NAME 的注释。
      createUpdaterArtifacts: false,
      resources: {
        // 源路径相对 src-tauri/（Tauri 打包时 cwd 在这里），
        // 目标路径是安装后 $INSTDIR 下的位置，必须与 INSTALLED.archDir 一致。
        [ARCH_RESOURCE_DIR_REL]: "embedded/arch",
      },
    },
  };
  fs.writeFileSync(CONFIG_FRAGMENT, `${JSON.stringify(fragment, null, 2)}\n`, "utf8");
  console.log(
    `[build-win-universal] wrote tauri config fragment: ${path.relative(workspaceRoot, CONFIG_FRAGMENT)}`,
  );
  return CONFIG_FRAGMENT;
}

/** Phase 4 收尾自检：确认最终安装包该有的东西都在。 */
function report(primary) {
  const archDirExists = fs.existsSync(ARCH_RESOURCE_DIR);
  console.log(`\n[build-win-universal] ── summary ──`);
  console.log(`  primary (outer) arch : ${primary}  (${TRIPLES[primary]})`);
  console.log(`  embedded/arch staged : ${archDirExists ? "yes" : "NO — ARM64 machines will silently get the x64 binaries"}`);
  if (archDirExists) {
    for (const f of ["clawdao-arm64.exe", "bun-arm64.exe"]) {
      const p = path.join(ARCH_RESOURCE_DIR, f);
      const arch = assertPeArch(p, PE_ARCH.arm64, {
        context: `[build-win-universal] staged ${f} changed arch`,
      }).arch;
      console.log(`    ${f.padEnd(20)} ${arch}`);
    }
  }
  console.log(`  installer arch switch: scripts/installer.nsh → customInstall macro`);
  console.log(`  updater: NOT registered (createUpdaterArtifacts=false in the config fragment)`);
  console.log(`            → 首装包而已；自动更新继续走 x64 / arm64 各自的包`);
  console.log(`  expected install paths:`);
  console.log(`    $INSTDIR\\${INSTALLED.clawdao}`);
  console.log(`    $INSTDIR\\${INSTALLED.bun}`);
  console.log(`    (ARM64 copies staged at $INSTDIR\\${INSTALLED.archDir}\\)`);
  console.log(`\n[build-win-universal] ✓ universal Windows package ready in release/<version>/\n`);
}

function main() {
  if (process.platform !== "win32") {
    fail(
      `this script must run on Windows. Current host: ${process.platform}.\n` +
        `  Tauri cannot cross-compile Windows; use a native x64 Windows runner.`
    );
  }

  const args = parseArgs();
  if (!TRIPLES[args.primary]) {
    fail(`--primary must be one of: ${Object.keys(TRIPLES).join(", ")}`);
  }

  // 保守起见把构建产物目录写死检查一遍：CLAWDAO_BUN_TARGET_TRIPLE 存在
  // 拼错会导致 bun 静默回退到 os.arch()，而 PE 断言只能在**之后**兜住。
  // 宿主架构问 rustc（lib/host-arch.mjs）：x64 Node 跑在 ARM64 Windows 上时
  // process.arch 会撒谎，这条警告正是最需要它响的那台机器。
  const host = detectHostArch();
  if (host.arch !== "x64" && !args.skipArm64) {
    console.warn(
      `[build-win-universal] WARNING: host is ${describeHostArch(host)}. ` +
        `x64 → ARM64 via MSVC is the supported direction; ARM64 → x64 needs ` +
        `cargo-zigbuild. Expect the ARM64 phase to be very slow or fail.`
    );
  }

  if (args.force) process.env.CLAWDAO_FORCE_BUILD = "1";

  // ── Phase 1：ARM64 二进制 ──────────────────────────────────────────
  if (args.skipArm64) {
    console.log(`[build-win-universal] --skip-arm64: reusing the existing embedded/arch staging.`);
    if (!fs.existsSync(path.join(ARCH_RESOURCE_DIR, "clawdao-arm64.exe"))) {
      fail(`--skip-arm64 but ${ARCH_RESOURCE_DIR} has no clawdao-arm64.exe.`);
    }
  } else {
    // 交叉编译 ARM64 需要跳过 build-win.mjs 的 host/target 一致性守卫：
    // 那道守卫假设跨 arch 一定要 cargo-zigbuild，而 x64 → ARM64 走的是
    // MSVC 自带的 ARM64 build tools（见 build-win.mjs 的守卫注释）。
    // --no-bundle：这一阶段只要编译产物，NSIS 要压 400MB 的 embedded
    // payload 再丢掉不值得。
    runBuildWin(["--arch", "arm64", "--no-bundle", "--no-consolidate"], {
      CLAWDAO_ALLOW_WIN_CROSS: "1",
    });
    stageArm64Resources();
  }

  // ── Phase 3：主 binary（唯一会被 Tauri 打成 NSIS 的 target）─────────
  const fragment = writeConfigFragment();
  // ⚠ CLAWDAO_FORCE_BUILD=1 是**必需的**，不是保险起见。
  //
  // build-win.mjs 有 skip-if-already-built（2026-10-15 随三包一起加的）：
  // release/<version>/ 里若已有一个新鲜的 `ClawDao_<v>_x64-setup.exe`，
  // Phase 3 会被它判成"已是最新"直接跳过 —— 而 Phase 3 那一趟要的产物是
  // **universal**（fileName 被 config 片段改成了 `_universal-setup.exe`），
  // 它必须重新跑才能把刚暂存好的 `embedded/arch` 双胞胎打进包里。
  //
  // 症状极其隐蔽：Phase 3 静默跳过 → universal 包没产出 → 而 release/ 里
  // 那个旧的 universal 包因为「没被覆盖」看起来还是好的 → 用户拿到一个
  // 内嵌的是上一次编译的 ARM64 二进制的 universal 包。
  //
  // 真正的 skip 判定在上一层：build-win-all.mjs 已经判断过 universal 自己
  // 新不新鲜，不新鲜才会走到这里。
  runBuildWin(
    ["--arch", args.primary, "--tauri-config", fragment, "--rename-installer", UNIVERSAL_INSTALLER_NAME],
    {
      CLAWDAO_FORCE_BUILD: "1",
    },
  );

  report(args.primary);
}

main();
