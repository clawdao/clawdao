#!/usr/bin/env node
/**
 * Cross-platform Tauri Windows build wrapper with explicit arch.
 *
 * Usage:
 *   node scripts/ci/build-win.mjs              # default x64
 *   node scripts/ci/build-win.mjs --arch x64
 *   node scripts/ci/build-win.mjs --arch arm64
 *
 * Tauri 2 on Windows uses MSVC by default. The runner must have:
 *   - Visual Studio 2022 Build Tools (cl.exe, link.exe, rc.exe)
 *   - rustup target x86_64-pc-windows-msvc or aarch64-pc-windows-msvc
 *
 * Exit codes:
 *   0 — success
 *   1 — unsupported arch
 *   2 — host/arch mismatch (Tauri can't cross-compile)
 *   3 — required tool missing
 *   4 — tauri build failed
 */

import { execSync, spawn, spawnSync } from "node:child_process";
import fs, { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// Side-effect import: loads .env / .env.local / .env.production /
// .env.production.local into process.env so the spawned `yarn tauri
// build` sees the same UPDATER_KEY_B64 / UPDATER_KEY_PASSWORD values
// a developer would expect. See load-build-env.mjs for loading order.
import "./load-build-env.mjs";
// Side-effect import: translates UPDATER_KEY_B64 (just loaded) into
// TAURI_SIGNING_PRIVATE_KEY (+ UPDATER_KEY_PASSWORD →
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD). Without this, Tauri 2 sees the
// embedded `tauri.conf.json -> updater.pubkey` but no private key in
// the env and aborts after a successful Rust compile with:
//   "A public key has been found, but no private key. Make sure to
//    set `TAURI_SIGNING_PRIVATE_KEY` environment variable."
// (the Mac path also imports this in build-mac.mjs, and
// build-desktop.mjs; this brings the Windows wrapper in lockstep.)
// Skips with a warning if UPDATER_KEY_B64 is unset, so a keyless
// local build still works (Tauri will simply not sign the manifest).
import "./load-updater-key.mjs";
import {
  archLabelsForTriple,
  alreadyBuiltWin,
  newestShippedInput,
  readConfigVersion,
} from "../lib/release-artifacts.mjs";
import { cleanBeforeBuild } from "../lib/build-clean.mjs";
import { detectHostArch as detectHostArchShared } from "../lib/host-arch.mjs";
import { findBuildOutputLocks, formatBuildLockWarning } from "../lib/build-lock-check.mjs";
import { msvcEnvForChild, resolveMsvcEnv } from "../lib/msvc-env.mjs";
import { describeHomepage, homepageConfigFile } from "../lib/homepage.mjs";
import { assertPeArch } from "../lib/pe-arch.mjs";
import { TAURI_TARGET_DIR, TAURI_BUNDLE_DIR_TRIPLE, REPO_ROOT } from "../lib/tauri-paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");

const ARCHS = {
  x64: {
    triple: "x86_64-pc-windows-msvc",
    rustupTarget: "x86_64-pc-windows-msvc",
    peArch: "x64",
    // MSVC component needed to link for this target.
    msvcComponent: "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
  },
  arm64: {
    triple: "aarch64-pc-windows-msvc",
    rustupTarget: "aarch64-pc-windows-msvc",
    peArch: "ARM64",
    msvcComponent: "Microsoft.VisualStudio.Component.VC.Tools.ARM64",
  },
};

/** Rust crate 名 = 产物文件名（apps/desktop/src-tauri/Cargo.toml 的 [package].name）。 */
const BINARY_STEM = "clawdao";

function parseArgs() {
  const args = process.argv.slice(2);
  let arch = null;
  let tauriConfig = null;
  let noBundle = false;
  let noConsolidate = false;
  let force = false;
  let renameInstaller = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--arch" && args[i + 1]) {
      arch = args[++i];
    } else if (args[i] === "--tauri-config" && args[i + 1]) {
      // JSON/JSON5/TOML fragment merged into tauri.conf.json by
      // `tauri build --config`. build-win-universal.mjs uses this to inject
      // the `embedded/arch` resource dir (the ARM64 twins) into the x64
      // package without hardcoding it in tauri.conf.json — a static entry
      // would make a plain `yarn build:win:x64` fail whenever that
      // build-time-only dir happens to be absent.
      tauriConfig = args[++i];
    } else if (args[i] === "--no-bundle") {
      noBundle = true;
    } else if (args[i] === "--no-consolidate") {
      noConsolidate = true;
    } else if (args[i] === "--force" || args[i] === "--force-build") {
      force = true;
    } else if (args[i] === "--rename-installer" && args[i + 1]) {
      // 产物落地后、consolidate 之前改名。Tauri 2 没有任何配置面能改安装包名
      // （schema 里 fileName 出现 0 次），所以这是唯一可行的做法 ——
      // 详见 renameBuiltInstaller() 的头注释。
      renameInstaller = args[++i];
    }
  }
  return { arch, tauriConfig, noBundle, noConsolidate, force, renameInstaller };
}

function detectHostArch() {
  // 宿主架构以 rustc 的 host triple 为准，见 lib/host-arch.mjs。
  // 旧写法 `process.arch === "arm64"` 在 x64 Node 跑于 ARM64 Windows 模拟层
  // 的机器上恒为 false，于是 `--arch x64` 被误判成"本机架构"放行，
  // 实际却是 ARM64 → x64 的反向交叉（没有 zigbuild 根本编不出来）。
  const host = detectHostArchShared();
  return host.arch;
}

function ensureRustupTarget(target) {
  try {
    const installed = execSync(`rustup target list --installed`, { stdio: "pipe" })
      .toString()
      .trim();
    if (!installed.split(/\s+/).includes(target)) {
      console.log(`[build-win] Installing rustup target ${target}...`);
      execSync(`rustup target add ${target}`, { stdio: "inherit" });
    }
  } catch (error) {
    console.error(`[build-win] rustup not found or target install failed: ${error.message}`);
    console.error(`  Install Rust via https://rustup.rs`);
    process.exit(3);
  }
}

function checkMsvc(arch) {
  // Best-effort: on Windows, look for the MSVC toolset that can actually
  // LINK for the requested target. Checking only the x86.x64 component
  // (what this used to do unconditionally) lets an ARM64 build sail past
  // preflight and then die 30 minutes later inside cargo with a cryptic
  // "link.exe not found" — so the component is per-arch now.
  const component = ARCHS[arch].msvcComponent;
  try {
    const vswhere = "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe";
    execSync(`"${vswhere}" -latest -products * -requires ${component} -property installationPath`, { stdio: "ignore" });
  } catch {
    console.warn(
      `[build-win] WARNING: MSVC toolset for ${arch} not detected (${component}).`
    );
    console.warn(`  Install from https://visualstudio.microsoft.com/downloads/ (Build Tools for Visual Studio 2022)`);
    console.warn(`  In the installer, tick the "${arch === "arm64" ? "MSVC v143 ARM64 build tools" : "MSVC v143 x64/x86 build tools"}" workload.`);
  }
}

function runTauriBuild(arch, args = parseArgs()) {
  const cfg = ARCHS[arch];
  // 生产裁剪：`bin/launcher.js` 已内联整个模块图，`deps/node_modules` 的
  // ~1.16 万个文件是纯死重。设 process.env（不是 spawn 的 env）是因为
  // 真正执行 setup-embedded-services.cjs 的是 Tauri 的 beforeBuildCommand，
  // 它继承本进程的 env。`yarn dev:desktop` 不经过本脚本。
  process.env.CLAWDAO_BUNDLE_PRUNE_DEPS = "1";
  // 默认只出 NSIS。历史上（v1.0.28）的原因是 WiX 3.14 的 32 位链接器
  // 处理不了 resources/embedded/agent-server 的万级文件，light.exe 直接
  // OOM，表现为 Tauri 2 的误导性报错「failed to run light.exe」。
  //
  // ⚠ 2026-10-14 实测：那个阻塞**已经消失**。发布裁剪（上面的
  // CLAWDAO_BUNDLE_PRUNE_DEPS=1）把进包文件数从 ~10,200 降到 136，
  // 同一个 32 位 light.exe 一次通过，打出了合法的 53.6 MiB MSI。
  // 见 docs/guides/windows-installer-strategy.md §3.2。
  //
  // 但**默认仍保持 nsis**：迁 MSI 的全部理由是"可能降低杀软误报"，这条
  // 至今只有社区反馈、没有 ClawDao 实测，而且 MSI 的安装 / 覆盖升级 /
  // 卸载 / 静默安装四条路径一条都没在真机上验证过。把没验证过的安装器
  // 推给用户，代价是"用户升级失败"——比误报严重得多。
  //
  // `CLAWDAO_BUILD_WIN_BUNDLES` 覆盖目标格式，就是给 MSI 可行性实测留的口子
  // （docs/guides/windows-installer-strategy.md §4 阶段 1）。刻意做成 env
  // 而不是 flag —— 因为**必须经由本脚本跑**才能拿到 MSVC 环境注入：
  // ring 的 build.rs 在 win-arm64 上强制用 clang 编 C 代码，clang 要认得
  // `--target=aarch64-pc-windows-msvc` 的头文件/库布局就必须拿到
  // INCLUDE/LIB/Path。绕开本脚本直接手敲 `tauri build` 会在编译二十多分钟后
  // 以 `fatal error: 'assert.h' file not found` 收场（本轮真踩过）。
  const bundles = process.env.CLAWDAO_BUILD_WIN_BUNDLES || "nsis";
  const tauriArgs = ["tauri", "build", "--target", cfg.triple, "--bundles", bundles];
  if (args.tauriConfig) tauriArgs.push("--config", args.tauriConfig);
  // 官网地址（安装器欢迎页侧栏里显示的那一行）：默认取
  // tauri.conf.json 的 bundle.homepage，构建时可用 CLAWDAO_HOMEPAGE 覆盖。
  // `--config` 支持多次且按顺序合并 ⇒ 这个片段只覆盖 bundle.homepage，
  // 不影响别的键（bundle.resources 等）。
  //
  // ⚠⚠ 片段**必须走文件**（相对路径），不能内联 JSON —— Windows 上本脚本
  //   spawn('yarn', …, { shell: true }) 会经过 cmd.exe，cmd 会把内联 JSON 里
  //   的双引号全吃掉 ⇒ tauri 收到 `{bundle:{homepage:https://limschain.com}}`
  //   ⇒ "failed to parse config … as JSON: key must be a string"（2026-10-24 实测）。
  //   详见 scripts/lib/homepage.mjs 的文件头注释。
  const homepageConfigPath = homepageConfigFile({ cwd: workspaceRoot });
  if (homepageConfigPath) tauriArgs.push("--config", homepageConfigPath);
  console.log(`[build-win] ${describeHomepage()}`);
  // The ARM64 phase of build-win-universal.mjs only needs the compiled
  // `clawdao.exe`; letting NSIS compress the 400MB embedded payload into
  // an installer we immediately throw away costs several minutes for
  // nothing.
  if (args.noBundle) tauriArgs.push("--no-bundle");
  console.log(`[build-win] Running: yarn ${tauriArgs.join(" ")}`);
  // MSVC 开发环境：`ring` 的 build.rs 在 win-arm64 上**强制用 clang** 编 C
  // 代码（build.rs:562 那句 FIXME），而 clang 要认得
  // `--target=aarch64-pc-windows-msvc` 的头文件/库布局就必须拿到 MSVC 的
  // INCLUDE/LIB/Path。普通终端里没有这些 → `assert.h file not found`，
  // 且要等编译 20~40 分钟才炸。这里解析一次并注入；解析失败不阻断
  // （这台机器若本来就有可用 clang+SDK 就别弄坏它），只打警告。
  // 详见 lib/msvc-env.mjs。
  const { env: msvcEnv, msvc } = msvcEnvForChild({ arch });
  if (msvc.skipped === "already-initialized") {
    console.log(`[build-win] MSVC env: already initialized (INCLUDE/LIB present).`);
  } else if (msvc.ok) {
    console.log(`[build-win] MSVC env: injected from ${msvc.vcvars}`);
  } else {
    console.warn(
      `\n[build-win] ⚠ 未能初始化 MSVC 开发环境：${msvc.reason ?? "未知原因"}\n` +
        `  若构建在 ring（clang）处报 \`assert.h file not found\`，就是这里。\n`,
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn("yarn", tauriArgs, {
      cwd: workspaceRoot,
      stdio: "inherit",
      // CLAWDAO_BUN_TARGET_TRIPLE → setup-embedded-services.cjs (spawned by
      // Tauri's beforeBuildCommand) downloads the bun matching the BUILD
      // target instead of the host's os.arch(). Without it, an x64 build on
      // an ARM64 Windows VM pulls bun-windows-aarch64 and ships it inside an
      // x64 installer: ClawDao.exe launches, then every agent-server spawn
      // dies with ERROR_BAD_EXE_FORMAT. build-mac.mjs has exported this since
      // the "stale arm64 bun in x86_64 .app" bug; Windows never got the fix.
      //
      // CLAWDAO_BUILD_WIN_TARGET → check-toolchain.mjs, which runs FIRST in
      // beforeBuildCommand and re-derives the target from the environment.
      //
      // ⚠ 这条是 v1.0.32 fix-03 之后才必须的。此前 preflight 算出来的 plan
      // 和本脚本要打的 triple 恰好一致（默认 auto-arm64 / default 都落到同
      // 一个值），所以看不出来；改成"默认永远 x86_64"之后，`--arch arm64`
      // 会被自己的 preflight 拦住并报
      // 「rustup target add x86_64-pc-windows-msvc」——为一个明确不要的架构
      // 装 target。
      //
      // 顺带一提：preflight 读不到 CLI 的 `--target`，它只看 env。所以凡是
      // 绕过 build-win.mjs 直接手敲 `tauri build --target ...` 的做法，都
      // 必须同时设这个变量，否则 preflight 与实际产物会对不上。
      env: {
        ...msvcEnv,
        CLAWDAO_BUN_TARGET_TRIPLE: cfg.triple,
        CLAWDAO_BUILD_WIN_TARGET: arch,
      },
      shell: process.platform === "win32",
    });
    child.once("exit", (code) => {
      if (code === 0) {
        try {
          verifyBuiltExeArch(arch, cfg);
          // bun 只在**真的出包**时才断言：--no-bundle 那一趟 target/ 里未必
          // 有 resources 副本，universal 的 bun 由 Phase 2 单独把关。
          if (!args.noBundle) verifyBundledBunArch(arch, cfg);
          resolve();
        } catch (error) {
          reject(error);
        }
      } else {
        reject(new Error(`tauri build exited with code ${code}`));
      }
    });
    child.once("error", reject);
  });
}

/**
 * 打包后断言 `target/<triple>/release/embedded/agent-server/bin/bun.exe` 的 PE machine。
 *
 * **为什么主程序对了还不够**：一个 Windows 安装包会带**两个**按架构分发的二进制 ——
 * Tauri 主程序 `clawdao.exe` 和内嵌服务运行时 `bun.exe`。两者架构必须一致，
 * 而它们**由两条完全不同的路径**产生：
 *   - clawdao.exe ← cargo（`--target` 说了算）
 *   - bun.exe     ← setup-embedded-services.cjs（`CLAWDAO_BUN_TARGET_TRIPLE` 说了算）
 *
 * 2026-10-15 实测踩过：ARM64 宿主上编 ARM64 包，clawdao.exe 确实是 ARM64
 * (0xAA64)，但 bun.exe 是上一次 x64 构建留在 resources/ 里、被原样拷进来的 x64。
 * 用户装得上、ClawDao.exe 也起得来，**第一次跑 agent 任务时**内嵌 bun 才以
 * `ERROR_BAD_EXE_FORMAT` 崩 —— 比主程序架构错还难查，因为启动阶段一切正常。
 *
 * 根因在 setup-embedded-services.cjs 的 `readBinaryArch()` 当时没有 PE 分支，
 * Windows 上恒返回 'unknown'，把重下载守卫短路掉了（已修）。
 * 这道断言是第二道闸：上游再出同类问题，这里必须响亮地失败。
 *
 * `--no-bundle`（universal 的 Phase 1）跳过：那一趟不产出安装包，Tauri 未必
 * 复制 resources 到 target/，bun 由 build-win-universal 的 Phase 2 单独断言。
 */
function verifyBundledBunArch(arch, cfg) {
  // 2026-12-31 CI 实测：Tauri v2 的 NSIS 打包**直接从源路径取资源**
  // （NSIS 日志可见 `File: ...\packages\clawdao\bin\bun.exe`），不会把
  // resources 复制到 `target/<triple>/release/embedded/`——那个 target
  // 布局只在本地有陈旧遗留时才存在，干净 runner 上必然 ENOENT。
  // ⇒ 断言对象改为**真正进包的权威源** `packages/clawdao/bin/bun.exe`
  //   （repo 槽位；setup-embedded-services 把它按 CLAWDAO_BUN_TARGET_TRIPLE
  //   落地，NSIS 从这里取文件）。target 布局若存在则优先检查（兼容旧链）。
  const repoSlot = path.join(
    workspaceRoot,
    "..",
    "..",
    "packages",
    "clawdao",
    "bin",
    "bun.exe",
  );
  const targetSlot = path.join(
    TAURI_TARGET_DIR,
    cfg.triple,
    "release",
    "embedded",
    "agent-server",
    "bin",
    "bun.exe",
  );
  const bun = fs.existsSync(targetSlot) ? targetSlot : repoSlot;
  const actual = assertPeArch(bun, cfg.peArch, {
    context: `[build-win] FATAL: bundled bun.exe arch mismatch (checked ${
      bun === targetSlot ? "target copy" : "repo slot"
    })`,
    hint:
      `The installer would ship ClawDao.exe as ${cfg.peArch} with a bun.exe of another ` +
      `arch — it installs and launches, then every agent task dies with ` +
      `ERROR_BAD_EXE_FORMAT.\n` +
      `  Root cause is almost always a stale bun left in ` +
      `packages/clawdao/bin/ by a previous build for the other arch.\n` +
      `  Fix: delete packages/clawdao/bin/bun.exe ` +
      `and re-run, or set FORCE_SETUP=1 to force a re-download.`,
  });
  console.log(
    `[build-win] ✓ bundled bun.exe arch = ${actual.arch} (matches --arch=${arch}, ` +
      `source=${bun === targetSlot ? "target copy" : "repo slot"})`,
  );
  return actual;
}

/**
 * 把这一趟产出的 NSIS 安装包改名，**在 consolidate 之前**。
 *
 * ── 为什么需要它（2026-10-15）──────────────────────────────────────────
 *
 * `build-win-universal.mjs` 的 universal 包外层二进制是 x64，所以 Tauri 默认
 * 命名会给出 `ClawDao_<v>_x64-setup.exe` —— 与真正的 x64 包**逐字同名**。
 * 两个不同的二进制抢一个文件名，`release/<version>/` 里只会活下来一个，
 * 而没有人知道自己拿到的是哪一个。
 *
 * ── 为什么不能靠配置 ───────────────────────────────────────────────────
 *
 * 曾经的方案是在 `--config` 片段里写 `bundle.fileName`。
 * **Tauri 2.11 根本没有这个字段** —— 整个 `config.schema.json` 里
 * `fileName` 出现 **0** 次（`BundleConfig` 的 19 个字段里没有它），
 * 于是 CLI 直接拒收整个配置：
 *
 *   Error `"tauri.conf.json"` error on `bundle`:
 *   Additional properties are not allowed ('fileName' was unexpected)
 *
 * 安装包名是 Rust bundler 写死的，**没有任何配置面可以改**。
 * 所以只能在产物落地之后自己改名。
 *
 * ── 为什么必须早于 consolidate ─────────────────────────────────────────
 *
 * `consolidate-bundles.mjs` 只做"复制"，它在 `runConsolidate()` 里跑。
 * 改名的时机必须在这之前 —— 等复制进 `release/<version>/` 再改，就会先
 * 用 universal 的内容覆盖掉那里已有的真 x64 包，然后再改名，两个包都没了。
 *
 * @param {string} triple  本次构建的 target triple
 * @param {string} template  目标文件名模板，支持 {version}；不含 `.exe`
 *                          时按 Tauri 的惯例补 `-setup.exe`
 * @param {string} version  版本号（省略则读 tauri.conf.json）
 * @returns {string} 改名后的绝对路径
 */
function renameBuiltInstaller(triple, template, version = readConfigVersion()) {
  const nsisDir = path.join(TAURI_BUNDLE_DIR_TRIPLE(triple), "nsis");
  if (!fs.existsSync(nsisDir)) {
    throw new Error(`[build-win] cannot rename installer: ${nsisDir} does not exist`);
  }
  const installers = fs
    .readdirSync(nsisDir)
    .filter((f) => f.toLowerCase().endsWith(".exe"));
  if (installers.length === 0) {
    throw new Error(
      `[build-win] cannot rename installer: no .exe found in ${nsisDir}. ` +
        `Tauri did not produce an NSIS installer for ${triple}.`,
    );
  }
  if (installers.length > 1) {
    throw new Error(
      `[build-win] cannot rename installer: ${nsisDir} holds ${installers.length} .exe files ` +
        `(${installers.join(", ")}). Refusing to guess which one is "the" installer — ` +
        `a wrong pick would rename an unrelated file.`,
    );
  }
  const from = path.join(nsisDir, installers[0]);
  // productName 从 tauri.conf.json 读，不写死 —— 改名只是把 Tauri 自己的
  // "{productName}_{version}_{arch}" 模板里的 arch 段换掉，productName 必须
  // 与 Tauri 用的是同一个值，否则改出来的名字对不上命名习惯。
  let productName = "ClawDao";
  let cfgVersion = version;
  try {
    const conf = JSON.parse(
      fs.readFileSync(
        path.join(workspaceRoot, "src-tauri", "tauri.conf.json"),
        "utf8",
      ),
    );
    productName = conf.productName ?? productName;
    cfgVersion = version ?? conf.version ?? null;
  } catch {
    /* 用默认值；下面的 {version} 为 null 时会显式失败而不是悄悄改名成空串 */
  }
  if (!cfgVersion) {
    throw new Error(
      `[build-win] cannot rename installer: version is unknown (tauri.conf.json unreadable). ` +
        `Refusing to produce a name with an empty version segment.`,
    );
  }
  const name = template
    .replace(/\{version\}/g, cfgVersion)
    .replace(/\{productName\}/g, productName);
  const to = path.join(nsisDir, name.toLowerCase().endsWith(".exe") ? name : `${name}-setup.exe`);
  if (path.resolve(from) === path.resolve(to)) return from;
  fs.renameSync(from, to);
  console.log(
    `[build-win] renamed installer: ${installers[0]} → ${path.basename(to)} ` +
      `(so it can't collide with another package's name)`,
  );
  return to;
}

/**
 * 打包后断言 `target/<triple>/release/clawdao.exe` 的 PE machine 字段。
 *
 * 这是整条链上最后一道闸，也是唯一一道能拦住"在 ARM64 Windows VM 上执行
 * `yarn build` 却拿到 ARM64 包"的关卡——那种错包在 NSIS 阶段完全合法
 * （setup.exe 是 32 位 stub），一路静默装到用户 Intel 机器上才炸成
 * 「此应用无法在你的电脑上运行」。对偶于 build-mac.mjs 的
 * verifyBundledBunArch()，成本约 1ms（两次 64 字节读）。
 */
function verifyBuiltExeArch(arch, cfg) {
  const exe = path.join(TAURI_TARGET_DIR, cfg.triple, "release", `${BINARY_STEM}.exe`);
  const actual = assertPeArch(exe, cfg.peArch, {
    context: `[build-win] FATAL: built executable arch mismatch`,
    hint:
      `Root cause is almost always an ARM64 Windows build host: build-desktop.mjs's win32 path ` +
      `runs \`tauri build\` with no --target, so the host CPU silently decides the product arch. ` +
      `Use \`yarn build:win:x64\` (this script) instead of \`yarn build\` / \`yarn release\`. ` +
      `If you really are on an ARM64 host, build x64 on an x64 host — MSVC ARM64 cross-tools ` +
      `let an x64 Windows box produce ARM64, not the other way round.`,
  });
  console.log(`[build-win] ✓ ClawDao.exe arch = ${actual.arch} (matches --arch=${arch})`);
  return actual;
}

/**
 * Skip-if-already-built，与 build-mac.mjs 的 reuseExistingBuilt 同一套语义。
 *
 * 为什么 Windows 现在也需要它：默认打包从 1 个包变成 3 个（build-win-all.mjs），
 * 一次完整发布是 ~3 倍编译时间。没有这道判定，`yarn release` 的第二次运行
 * ——哪怕源码一个字没改——也会把三个包全部重打一遍，而 release 的语义是
 * "没变化就别重打"。
 *
 * 必须放在 cleanBeforeBuild **之前**：清理删掉的正是这里打算复用的文件。
 * 判定用的是 lib/release-artifacts.mjs 的 alreadyBuiltWin，clean-and-rebuild.mjs
 * 的发布前清理用的是同一个函数 —— 两边不可能对"这个包要不要重打"给出不同答案。
 *
 * `--no-bundle` 调用方（universal 的 Phase 1）**不参与**这条判定：那一趟要的
 * 是 `target/<triple>/release/clawdao.exe`，不是 release/ 里的安装包。
 */
function reuseExistingBuilt(arch, args) {
  if (args.noBundle) return false;
  if (args.force || process.env.CLAWDAO_FORCE_BUILD === "1") return false;
  const version = readConfigVersion();
  if (!version) return false;
  const state = alreadyBuiltWin(version, arch);
  if (!state.built) {
    if (state.stale) {
      const newest = newestShippedInput();
      console.log(
        `[build-win] ↻ ${arch} 旧包比 ${newest?.rel ?? "进包源文件"} 旧 → 删旧包重打`,
      );
    }
    return false;
  }
  console.log(
    `[build-win] ↷ ${arch} 已是最新（${state.items[0].name}, ${state.items[0].sizeMB} MB）→ 跳过` +
      `（--force 强制重打）`,
  );
  return true;
}

/**
 * 这一趟产出的安装包在 `release/<version>/` 里带哪个 **arch 段**。
 *
 * ⭐⭐ **按「产出叫什么」，不按「用什么 arch 编」**（2026-10-22 实测）。
 *
 * universal 的 Phase 3 用 `--arch x64` 编（外层二进制就是 x64），但它靠
 * `--rename-installer "{productName}_{version}_universal"` 改名 ⇒ 产出叫
 * **universal**，不是 x64。
 *
 * ⇒ 清理必须按 **universal** 标签来 ⇒ 否则会把 `release/<version>/` 里
 *   **真正的 x64 安装包**删掉（实测：跑一趟 universal，x64 的产物就没了）。
 *
 * @param {{renameInstaller?: string|null}} args
 * @param {string} triple
 * @returns {string[]} 标签数组（空数组 = 不匹配任何东西 = 不删）
 */
function outputLabelsFor(args, triple) {
  const renameTemplate = args && args.renameInstaller;
  if (!renameTemplate) return archLabelsForTriple(triple);
  // 模板形如 "{productName}_{version}_universal" ⇒ 取最后一段（arch 段）
  const token = String(renameTemplate).split(/[._-]/).filter(Boolean).pop();
  if (!token) return archLabelsForTriple(triple);
  const renamed = archLabelsForTriple(token);
  // 认不出这个 token ⇒ 宁可**不删**（误删别人的产物比留个旧包更糟）
  return renamed.length ? renamed : [];
}

async function main() {
  if (process.platform !== "win32") {
    console.error(
      `[build-win] This script must run on Windows. Current host: ${process.platform}.`
    );
    console.error(`  Tauri cannot cross-compile; use a native Windows runner.`);
    process.exit(2);
  }

  // Preflight: refuse to build on projected / virtual filesystems (psf,
  // OneDrive, etc.) where yarn workspace symlinks will fail with EISDIR.
  // Runs `node scripts/check-build-env.mjs` from the monorepo root.
  runPreflightCheck();

  const args = parseArgs();
  const arch = args.arch || "x64";
  const cfg = ARCHS[arch];
  if (!cfg) {
    console.error(`[build-win] Unsupported arch: ${arch}. Use one of: ${Object.keys(ARCHS).join(", ")}`);
    process.exit(1);
  }

  // Step 0 — 已经有新鲜产物就什么都不做（--force / CLAWDAO_FORCE_BUILD=1 覆盖）。
  if (reuseExistingBuilt(arch, args)) return;

  // ── 跨架构构建的判据 ──────────────────────────────────────────
  // MSVC **双向都能交叉，而且都不需要 cargo-zigbuild**：
  //   x64 host → arm64 target：VS 的 "MSVC v143 ARM64 build tools"
  //     （Hostx64 目录下的 arm64 目标工具集，在 x64 上原生运行）。
  //   arm64 host → x64 target：Hostx64 交叉工具集
  //     （x64 工具在 ARM64 Windows 上经系统模拟层跑）。
  //
  // ⚠ 2026-10-14 之前，这里对"非本机架构"是**无条件拒绝**，并断言
  // "Tauri cannot cross-compile Windows without cargo-zigbuild"。
  // 那条前提是错的，实测已证伪：ARM64 Windows VM 上
  // `CLAWDAO_ALLOW_WIN_CROSS=1 yarn build:win:x64` 用 881 秒编出
  // ClawDao_1.0.32_x64-setup.exe，clawdao.exe 的 PE machine = 0x8664，
  // 全程 417+ crate、0 错误，`ring` 也正常（它只在 win-arm64 **宿主**
  // 强制 clang，而 `vcvarsall x64` 提供的 INCLUDE/LIB 正好够用）。
  //
  // 所以判据从"是不是跨架构"改成"**目标架构的 MSVC 工具装了没有**"：
  // `resolveMsvcEnv({ arch })` 只有在 `vcvarsall <arg>` 真的把 INCLUDE/LIB
  // 设好时才 ok —— 它本身就是一次精确的能力探测。缺工具要**早**报，
  // 别让人白等半小时编译才发现。
  const hostArch = detectHostArch();
  if (arch !== hostArch && !process.env.CLAWDAO_ALLOW_WIN_CROSS) {
    // ⚠ `resolveMsvcEnv` **直接返回结果对象**（{ok, vars, vcvars, ...}），
    // 只有 `msvcEnvForChild` 才返回 {env, msvc}。写成
    // `const { msvc } = resolveMsvcEnv(...)` 会让 msvc 恒为 undefined，
    // 然后 `msvc.ok` 直接抛 "Cannot read properties of undefined" ——
    // 守卫测试只查"出现过 resolveMsvcEnv({ arch })"是抓不到这种形状错误的，
    // 所以下面那条测试断言的是**赋值形态**而不只是出现。
    const msvc = resolveMsvcEnv({ arch });
    if (msvc.ok) {
      const from = msvc.skipped ?? msvc.vcvars ?? "当前 MSVC 环境";
      console.log(
        `[build-win] ${hostArch} host → ${arch} target: MSVC 交叉工具已就绪（${from}）。`,
      );
    } else {
      console.error(`[build-win] Requested --arch ${arch} but host is ${hostArch}.`);
      console.error(`  目标架构的 MSVC 工具不可用：${msvc.reason ?? "未知原因"}`);
      console.error(`  装它：VS Installer → Individual components →`);
      console.error(`    "${ARCHS[arch].msvcComponent}"`);
      console.error(`  然后重跑，或设 CLAWDAO_ALLOW_WIN_CROSS=1 跳过本检查。`);
      process.exit(2);
    }
  }

  console.log(`[build-win] Target: ${arch} (${cfg.triple})`);

  // ── 构建输出锁占用检查（必须在任何编译之前）──────────────────────
  // 2026-10-22 实测：`yarn build:win:universal` 在**桌面端还开着**的时候跑，
  // 会在**几十分钟后**以一条与真实原因毫无关系的报错收场：
  //   `另一个程序正在使用此文件，进程无法访问。 (os error 32)`
  // 真因：跑着的桌面端 sidecar 执行着
  // `target/<triple>/release/embedded/agent-server/bin/bun.exe`，而它与仓库暂存的
  // `packages/clawdao/bin/bun.exe` 是**同一个文件**（硬链接）⇒ 构建要换架构、
  // 要覆盖那个暂存文件时撞上 ERROR_SHARING_VIOLATION。
  //
  // ⭐ `build-win-all.mjs` 早就有这道预检（见它的 step 0），但**单架构入口**
  //   （`yarn build:win:arm64` / `:x64` / `:universal`）没有 ⇒ 这条坑只在
  //   单架构路线上踩得到。
  {
    const locks = findBuildOutputLocks({ repoRoot: REPO_ROOT, triples: [cfg.triple] });
    if (locks.length > 0) {
      console.error(`\n${formatBuildLockWarning(locks, [cfg.triple])}\n`);
      process.exit(1);
    }
  }

  // 打包前清理（与 build-mac 同一步，实现在 lib/build-clean.mjs）：本 triple 的
  // tauri bundle + release/<version>/ 里本 arch 的旧安装包。win 没有解包目录，
  // subdir 不传。以前这步只有 mac 有，win/linux 的旧 .exe 会被 consolidate
  // 当成这一轮的产物留在 release/ 里。
  //
  // ⭐⭐ **`--no-bundle` 阶段不许清 release/<version>/ 里的安装包**
  //   （2026-10-22 实测的真 bug）：
  //   `build-win-universal.mjs` 的 arm64 段跑的是
  //   `build-win.mjs --arch arm64 --no-bundle --no-consolidate` ——
  //   它**只**要编译出来的 exe（拿去当 universal 包里的 `embedded/arch/` 资源），
  //   **根本不产出安装包**。
  //   ⇒ 但清理步骤照样跑 ⇒ 把 `release/<version>/` 里**真正的 arm64 安装包**
  //     删了 ⇒ 然后 universal 那一段还可能失败 ⇒ 净效果 =
  //     「arm64 的产物没了，自己也没产出」。（实测：21:12 打好的 arm64
  //     NSIS+MSI，21:39 跑完 universal 后 release/1.0.33/ 里只剩 x64。）
  //
  // ⭐⭐⭐ **清理标签必须按「这一趟产出叫什么」，而不是按「用什么 arch 编」**
  //   （2026-10-22 实测的第三处同族问题）：
  //   universal 的 **Phase 3** 用 `--arch x64` 编（外层二进制就是 x64），
  //   但它产出的是 **`_universal` 包**（靠 `--rename-installer` 改名）。
  //   ⇒ 若按 x64 标签清理，就会把 `release/<version>/` 里**真正的 x64 安装包**
  //     删掉，然后产出一个 `_universal` 包 ⇒ **x64 的产物就这么没了**
  //     （实测：21:35 打好的 x64 NSIS+MSI，22:40 跑 universal 时被删）。
  //
  //   ⇒ 所以：一旦这一趟会改名（`--rename-installer`），清理标签就用**改名后的
  //     arch 段**；只有「产出名就是默认名」时才按编译 arch 清。
  cleanBeforeBuild({
    workspaceRoot,
    tag: "build-win",
    triple: cfg.triple,
    labels: outputLabelsFor(args, cfg.triple),
    skipReleaseClean: args.noBundle,
  });

  checkMsvc(arch);
  ensureRustupTarget(cfg.rustupTarget);

  try {
    await runTauriBuild(arch, args);
  } catch (error) {
    console.error(`[build-win] tauri build failed: ${error.message}`);
    process.exit(4);
  }

  if (args.noBundle) {
    // ARM64 phase of build-win-universal.mjs: we only wanted the compiled
    // `clawdao.exe` to stage as a resource. No installer, no consolidate.
    console.log(`[build-win] ✓ ${arch} compiled (--no-bundle; skipping consolidate).`);
    console.log(`[build-win] Binary: target/${cfg.triple}/release/${BINARY_STEM}.exe`);
    return;
  }

  console.log(`[build-win] ✓ ${arch} build complete.`);
  console.log(`[build-win] Bundle output: target/${cfg.triple}/release/bundle/ (relative to repo root)`);

  // 改名必须在 consolidate **之前** —— consolidate 是"复制"，等它把文件
  // 复制进 release/<version>/ 再改，就会先用 universal 的内容覆盖掉那里
  // 已有的真 x64 包，然后再改名，两个包一起没。
  if (args.renameInstaller) {
    try {
      renameBuiltInstaller(cfg.triple, args.renameInstaller);
    } catch (error) {
      console.error(`[build-win] rename installer failed: ${error.message}`);
      process.exit(6);
    }
  }

  // Mirror build-desktop.mjs: auto-consolidate per-arch bundle output
  // into release/<version>/. Otherwise the README documented flow
  // (`yarn build:win:x64` → `yarn generate-manifest` → `yarn upload-release`)
  // breaks because release/<version>/ stays empty until the user manually
  // runs `node consolidate-bundles.mjs --version X.Y.Z`. Users should
  // never need to know that script exists; consolidate is an internal
  // step. consolidate-bundles.mjs auto-detects version from the embedded
  // tauri.conf.json when --version is omitted.
  try {
    await runConsolidate();
  } catch (error) {
    console.error(`[build-win] consolidate-bundles failed: ${error.message}`);
    process.exit(5);
  }
  console.log(`[build-win] ✓ consolidated to release/<version>/`);
}

// Auto-consolidate target/<triple>/release/bundle/ into release/<version>/.
// See build-mac.mjs for the rationale; the same logic applies on Windows.
function runConsolidate() {
  const consolidateScript = path.join(__dirname, "consolidate-bundles.mjs");
  console.log(`[build-win] Auto-consolidating bundle into release/<version>/...`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [consolidateScript], {
      cwd: workspaceRoot,
      stdio: "inherit",
      env: { ...process.env },
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`consolidate-bundles.mjs exited with code ${code ?? "unknown"}`));
    });
  });
}

main().catch((error) => {
  console.error(`[build-win] Error: ${error.message}`);
  process.exit(2);
});

// ── helpers ────────────────────────────────────────────────────────

function runPreflightCheck() {
  // Resolve the monorepo root. build-win.mjs lives at
  // apps/desktop/scripts/ci/, so root is 4 levels up.
  const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const checkScript = path.join(repoRoot, "scripts", "check-build-env.mjs");
  if (!existsSync(checkScript)) {
    console.warn(
      `[build-win] ⚠ preflight script not found at ${checkScript}; skipping`,
    );
    return;
  }
  console.log(`[build-win] Running preflight: node ${path.relative(repoRoot, checkScript)}`);
  const r = spawnSync(process.execPath, [checkScript], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (r.status !== 0) {
    console.error(
      `[build-win] Preflight failed (exit ${r.status}). Refusing to build on unsupported filesystem.`,
    );
    console.error(
      `  See docs/guides/multi-platform-vm-dev.md for VM-based alternatives.`,
    );
    process.exit(r.status || 1);
  }
}
