#!/usr/bin/env node
/**
 * local-build-and-release.cjs — 本地一键「改版本 → 打包(Mac 公证) → 上传 → manifest」
 *
 * 薄编排层：不含任何构建/上传/签名实现，全部委托给 docs/guides/2-build-and-release.md
 * 记录的规范命令（root package.json 里的 yarn 脚本）。规范顺序（§2）：
 *
 *   改根 package.json → yarn sync-version → yarn build [--notarization]
 *     → yarn upload-release → yarn generate-manifest --sign --upload
 *
 * ⭐ plan 161 §6.1 —— 「发布 ≠ 全量」：
 *   `generate-manifest` **默认不上传根清单**（`latest-<target>.json`，
 *   客户端的唯一入口）⇒ 本脚本跑完，**客户端不会**收到更新提示。
 *   ⇒ 全量放量的那一步是**单独**的一步（发布负责人手动执行）：
 *       yarn promote-release --version <x.y.z>
 *   （官网 publish + 灰度放量跑完之后才执行；提升只是复制已签名的清单，
 *     **不需要** minisign 私钥。）
 *
 * 发布前请先跑一次体检（抓重构引入的语法/缺脚本/缺 env）：
 *   yarn release:verify
 *
 * 用法:
 *   node scripts/local-build-and-release.cjs --version 1.0.26     # 完整发布（改版本→...→manifest）
 *   node scripts/local-build-and-release.cjs                      # 用当前版本发布
 *   node scripts/local-build-and-release.cjs --version 1.0.26 --no-notarization
 *   node scripts/local-build-and-release.cjs --build-only         # 只到打包，不上传/不 manifest
 *   node scripts/local-build-and-release.cjs --upload-only        # 只上传+manifest（产物已在 release/<v>/）
 *   node scripts/local-build-and-release.cjs --skip-verify        # 跳过发布前体检
 *   node scripts/local-build-and-release.cjs --dry-run            # 只打印将执行的命令
 *
 * 环境变量（上传/签名/公证必需）见 docs/guides/2-build-and-release.md §10，
 * 配在 .env.production.local（.gitignore 保护）。发布前 `yarn release:verify` 会逐项查。
 */

const { execSync, spawnSync } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const REPO_ROOT = path.resolve(__dirname, "..");
const ROOT_PKG = path.join(REPO_ROOT, "package.json");

// ── 参数 ──
const args = process.argv.slice(2);
const BUILD_ONLY = args.includes("--build-only");
const UPLOAD_ONLY = args.includes("--upload-only");
const DRY_RUN = args.includes("--dry-run");
const SKIP_VERIFY = args.includes("--skip-verify");
const NO_NOTARIZE = args.includes("--no-notarization");
const versionIdx = args.indexOf("--version");
const USER_VERSION = versionIdx >= 0 ? args[versionIdx + 1] : null;
// --force: rebuild every mac arch even if release/<v>/<arch>.dmg exists
// (passed through to `yarn build --force`, which build-desktop.mjs
// converts to CLAWDAO_FORCE_BUILD=1). Use for force-rebuild, e.g.
//   yarn release --version 1.0.29 --force
const FORCE_REBUILD = args.includes("--force");

const hostPlatform = os.platform();
// upload-release / verify 用的平台名
const uploadPlatform =
  hostPlatform === "darwin" ? "mac" : hostPlatform === "win32" ? "win" : "linux";
// Mac 默认开公证（用户诉求：「打包(Mac 有公证)」），--no-notarization 可关
const notarize = uploadPlatform === "mac" && !NO_NOTARIZE;

// ── 辅助 ──
function run(cmd, label, opts = {}) {
  console.log(`  $ ${cmd}`);
  if (DRY_RUN) {
    console.log(`    [DRY-RUN] 跳过`);
    return;
  }
  try {
    execSync(cmd, {
      cwd: opts.cwd || REPO_ROOT,
      stdio: "inherit",
      shell: true,
      timeout: opts.timeout || 0,
      env: { ...process.env, ...opts.env },
    });
    console.log(`  ✓ ${label}`);
  } catch (err) {
    console.error(`\n  ✗ ${label} 失败: ${err.message}`);
    console.error(`  流程中止。修复后可用 --upload-only / --build-only 从断点续跑。`);
    process.exit(1);
  }
}
function step(n, label) {
  console.log(`\n━━━ [步骤 ${n}] ${label} ━━━`);
}
function readRootVersion() {
  return JSON.parse(fs.readFileSync(ROOT_PKG, "utf8")).version;
}

// ── 步骤 0: 改版本号 ──
// root package.json 是唯一 source of truth；写它 + yarn sync-version 散播到
// desktop package.json / tauri.conf.json / Cargo.toml。sync-version 不是 build
// 钩子，必须显式跑（见 doc §2「顺序约束」）。
if (!UPLOAD_ONLY && USER_VERSION) {
  step(0, `改版本号 → ${USER_VERSION}`);
  const current = readRootVersion();
  if (current === USER_VERSION) {
    console.log(`  root package.json 已是 ${USER_VERSION}，无需改写`);
  } else if (DRY_RUN) {
    console.log(`  [DRY-RUN] 会把 package.json ${current} → ${USER_VERSION}`);
  } else {
    const pkg = JSON.parse(fs.readFileSync(ROOT_PKG, "utf8"));
    pkg.version = USER_VERSION;
    fs.writeFileSync(ROOT_PKG, JSON.stringify(pkg, null, 2) + "\n");
    console.log(`  ✓ package.json ${current} → ${USER_VERSION}`);
  }
  run("yarn sync-version", "sync-version（散播到 tauri.conf / Cargo.toml）");
}

const version = USER_VERSION || readRootVersion();

console.log(`\n═══════════════════════════════════════════`);
console.log(`  ClawDao 一键发布`);
console.log(`  版本: ${version}   平台: ${uploadPlatform}   公证: ${notarize}   DRY_RUN: ${DRY_RUN}`);
console.log(`═══════════════════════════════════════════`);

// ── 步骤 1: 发布前体检 ──
if (!SKIP_VERIFY) {
  step(1, "发布前体检 (verify-release-flow)");
  const notarizeFlag = notarize ? "" : " --no-notarization";
  run(
    `node scripts/verify-release-flow.mjs --platform ${uploadPlatform}${notarizeFlag}`,
    "体检通过"
  );
}

// ── 步骤 1.5: WSL2 + shared-FS pre-staging ──
//
// On WSL2 with the project on /mnt/c (Windows NTFS via 9P), even
// when the JavaScript-level WSL2 guard in build-desktop.mjs is in
// place, the user's PATH may resolve `yarn` to the Windows-side
// nvm4w binary first, which then runs the build script with a
// different node and bypasses the guard. To make the routing
// bulletproof, do the staging here at the outermost layer: if
// we're on WSL2 + /mnt/c, run the build from
// `~/projects/clawdao-linux-build` (ext4) instead of from
// /mnt/c/.../clawdao.
//
// This is no-op on native Linux, macOS, and Windows: `isWSL2` is
// false there so the function returns the original cwd unchanged.
function preStageForWSL2() {
  if (process.platform !== "linux") {
    return { buildCwd: REPO_ROOT, didStage: false };
  }
  let isWSL2 = false;
  try {
    const ver = fs.readFileSync("/proc/version", "utf8");
    isWSL2 = /microsoft|wsl/i.test(ver);
  } catch {
    return { buildCwd: REPO_ROOT, didStage: false };
  }
  if (!isWSL2) return { buildCwd: REPO_ROOT, didStage: false };
  if (!REPO_ROOT.startsWith("/mnt/") &&
      !REPO_ROOT.startsWith("/media/") &&
      !REPO_ROOT.startsWith("/host/")) {
    // WSL2 but project is already on native FS — no staging needed.
    return { buildCwd: REPO_ROOT, didStage: false };
  }
  // WSL2 + /mnt/c (or similar 9P mount) → stage to native ext4.
  const stagingDir = path.join(os.homedir(), "projects", "clawdao-linux-build");
  console.log(`[pre-stage] WSL2 + shared FS detected; staging to ${stagingDir}`);
  fs.mkdirSync(path.dirname(stagingDir), { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  const rsyncArgs = [
    "-a", "--delete",
    "--exclude=node_modules",
    "--exclude=target",
    "--exclude=release",
    "--exclude=.git",
    "--exclude=*.log",
    "--exclude=.DS_Store",
    `${REPO_ROOT}/`,
    `${stagingDir}/`,
  ];
  const r = spawnSync("rsync", rsyncArgs, { stdio: "inherit" });
  if (r.status !== 0) {
    console.warn(`[pre-stage] rsync failed (exit ${r.status}); falling back to cp -a`);
    spawnSync("cp", ["-aT", REPO_ROOT, stagingDir], { stdio: "inherit" });
  }
  // Re-install deps in the staged dir. We excluded `node_modules`
  // from rsync (the workspace symlinks can't survive a 9P copy), so
  // we have to regenerate them. yarn's cache means an incremental
  // install here is usually <10s; cold cache ~30-60s. This also
  // catches the case where the user added a new dep in /mnt/c/...
  // since the last pre-stage and the staging dir is now stale.
  console.log(`[pre-stage] yarn install in ${stagingDir} (deps must be on ext4 for workspace symlinks to resolve)`);
  const installR = spawnSync("yarn", ["install"], {
    cwd: stagingDir,
    stdio: "inherit",
    env: process.env,
  });
  if (installR.status !== 0) {
    console.error(`[pre-stage] yarn install failed (exit ${installR.status})`);
    process.exit(installR.status ?? 1);
  }
  // Run the toolchain bootstrap if any of these are missing:
  //   - rustup nightly (apt rustc 1.75 can't read Cargo.lock v4)
  //   - minisign (generate-manifest --sign needs it)
  //   - rsync (the wrapper needs it for cross-arch staging)
  //
  // vm-bootstrap.sh is idempotent: it only installs what's missing,
  // so a re-run on a warm VM is <2s. We invoke it here (instead of
  // delegating to the build-linux-vm.mjs wrapper) because pre-staging
  // changes the project cwd to native FS, so build-desktop.mjs's
  // WSL2 guard sees a non-/mnt repoRoot and stops delegating to the
  // wrapper — the build then has to find its own way to the
  // toolchain, and this is the cleanest place to do it.
  const bootstrap = path.join(REPO_ROOT, "scripts", "lib", "vm-bootstrap.sh");
  if (fs.existsSync(bootstrap)) {
    const needBootstrap =
      !hasBin("minisign") ||
      !hasBin("cargo") ||
      needsRustupNightly(stagingDir);
    if (needBootstrap) {
      console.log(`[pre-stage] Calling vm-bootstrap.sh (apt + rustup + minisign + rsync — all idempotent)...`);
      const r = spawnSync("bash", [bootstrap], {
        cwd: stagingDir,
        stdio: "inherit",
        env: process.env,
      });
      if (r.status !== 0) {
        console.warn(`[pre-stage] vm-bootstrap.sh exited ${r.status} — continuing, build may fail if a critical tool is missing`);
      }
    } else {
      console.log(`[pre-stage] Toolchain check OK (minisign + rustc/cargo all on PATH, Cargo.lock v3 or rustc ≥ 1.81)`);
    }
    // vm-bootstrap.sh sources ~/.cargo/env inside its own subshell
    // (and persists to ~/.bashrc, but that's only read by interactive
    // bash). It exits without leaving rustup nightly on the parent
    // process's PATH, so the subsequent `yarn build` step would still
    // find the apt cargo (1.75 on Ubuntu 24.04) and hit the
    // Cargo.lock v4 error. Re-source the env here so the spawned
    // tauri build picks up the nightly toolchain.
    const cargoEnv = path.join(os.homedir(), ".cargo", "env");
    if (fs.existsSync(cargoEnv)) {
      try {
        // `set -a; source <file>; set +a` exports every variable the
        // env file defines. vm-bootstrap.sh's env file looks like:
        //   export PATH="/root/.cargo/bin:${PATH}"
        //   export CARGO_HOME="/root/.cargo"
        const envOut = spawnSync("bash", [
          "-c",
          `set -a; . ${JSON.stringify(cargoEnv)}; set +a; env`,
        ], { encoding: "utf8" });
        if (envOut.status === 0 && envOut.stdout) {
          for (const line of envOut.stdout.split("\n")) {
            const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
            if (m) process.env[m[1]] = m[2];
          }
          const cargoBin = path.join(os.homedir(), ".cargo", "bin");
          if (fs.existsSync(cargoBin)) {
            // Belt-and-suspenders: also prepend the cargo bin dir
            // to PATH, in case the env file didn't set PATH or
            // .cargo/env was empty for some reason.
            process.env.PATH = `${cargoBin}${path.delimiter}${process.env.PATH || ""}`;
          }
          // Pick up nvm's installed node too, since vm-bootstrap.sh
          // installed Linux node 22 via nvm. Without this, `yarn`
          // (called later via shell) might fall back to a Windows
          // .exe on 9P which has the EISDIR stdout bug.
          const nvmNodeRoot = path.join(os.homedir(), ".nvm", "versions", "node");
          if (fs.existsSync(nvmNodeRoot)) {
            try {
              const versions = fs.readdirSync(nvmNodeRoot).sort().reverse();
              for (const v of versions) {
                const bin = path.join(nvmNodeRoot, v, "bin");
                if (fs.existsSync(bin)) {
                  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH || ""}`;
                  break;
                }
              }
            } catch {
              // ignore
            }
          }
          const newCargo = spawnSync("bash", ["-c", "command -v cargo"], { encoding: "utf8" });
          const newRustc = spawnSync("bash", ["-c", "command -v rustc"], { encoding: "utf8" });
          console.log(
            `[pre-stage] After env reload: cargo=${newCargo.stdout?.trim() ?? "?"} rustc=${newRustc.stdout?.trim() ?? "?"}`,
          );
        }
      } catch (e) {
        console.warn(`[pre-stage] failed to source cargo env: ${e.message}`);
      }
    }
  }
  return { buildCwd: stagingDir, didStage: true };
}

function hasBin(bin) {
  const r = spawnSync("bash", ["-c", `command -v ${bin}`], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0;
}

function needsRustupNightly(stagingDir) {
  try {
    const lock = fs.readFileSync(path.join(stagingDir, "Cargo.lock"), "utf8");
    if (!/^version = 4/m.test(lock)) return false;
    const r = spawnSync("rustc", ["--version"], { encoding: "utf8" });
    const m = r.stdout?.match(/rustc (\d+)\.(\d+)/);
    if (!m) return true; // can't determine — assume we need nightly
    const major = parseInt(m[1], 10);
    const minor = parseInt(m[2], 10);
    return major < 1 || (major === 1 && minor < 81);
  } catch {
    return false;
  }
}

const { buildCwd: BUILD_CWD, didStage: DID_STAGE } = preStageForWSL2();
// Track the original REPO_ROOT so that post-build artifact
// collection / S3 upload still points at the source tree.
const ORIGINAL_REPO_ROOT = REPO_ROOT;

// ── 步骤 2: 打包（Mac 附带公证）──
if (!UPLOAD_ONLY) {
  step(2, `打包${notarize ? "（+ Apple 公证）" : ""}`);
  // If WSL2 pre-staging moved the project to BUILD_CWD, run the
  // build there. Otherwise (native Linux / Mac / Windows) run
  // from the original REPO_ROOT.
  const buildCwd = DID_STAGE ? BUILD_CWD : REPO_ROOT;
  // Mac with --notarization runs arm64 + x64 + universal back-to-back
  // and each arch goes through notarize-macos.sh. As of the polling
  // refactor, notarize-macos.sh no longer relies on `notarytool submit
  // --wait` (which used to block forever during Apple's CloudKit lag and
  // got killed by this outer execSync 60-min timeout as
  // `spawnSync /bin/sh ETIMEDOUT`). Instead it submits without --wait
  // and polls `notarytool info <id>` for up to 60 × 30–60s ≈ 55 min per
  // notarize, with `notarytool info <id>` returning `status: Accepted`
  // / `Invalid` / `In Progress` each tick. With 3 archs the worst-case
  // notarize budget is ~3 h, so this outer 4 h is a safety net for the
  // *build* (compile + codesign + dmg) only — the notarize part has its
  // own bounded retry. Linux/Windows single-arch (no notarize) finishes
  // in <20 min in practice; their effective cap is unchanged. Override
  // with $CLAWDAO_RELEASE_BUILD_TIMEOUT_MS if you need a tighter
  // ceiling (e.g. CI watchdog).
  const buildTimeoutMs = Number(
    process.env.CLAWDAO_RELEASE_BUILD_TIMEOUT_MS || 14_400_000,
  );
  // 先清理再打包："只要不是 skip 就删旧包全新打包"。clean-and-rebuild 用
  // 与 build-mac 同一套 alreadyBuilt 判定：产物齐全的 arch 会保留（稍后
  // build 直接跳过），缺产物的 arch 先删旧包。三个 arch 全齐时它整个早退，
  // 连 dist/sidecar 都不清 —— 即"是 skip 就不删"。
  //
  // `--notarization` 必须一起传：这次要的是"能发布的包"，没有公证票据的产物
  // 不算已构建 —— 否则清理保留它、build 又重打，两边的 skip 判定互相矛盾。
  run(
    `node apps/desktop/scripts/ci/clean-and-rebuild.mjs --clean-only${notarize ? " --notarization" : ""}${FORCE_REBUILD ? " --force" : ""}`,
    "清理旧包（clean:build --clean-only）",
    { cwd: buildCwd }
  );
  run(
    `yarn build${notarize ? " --notarization" : ""}${FORCE_REBUILD ? " --force" : ""}`,
    `yarn build${notarize ? " --notarization" : ""}${FORCE_REBUILD ? " --force" : ""}`,
    { timeout: buildTimeoutMs, cwd: buildCwd }
  );
  // Explicit inter-step banner. `run()` already prints `  ✓ ...`
  // on success, but the next line in the terminal is `━━━ [步骤 3] ...`
  // which can scroll off in a busy log tail. The blank line + summary
  // makes the transition unmissable and signals that the build +
  // notarize phase is genuinely done (so the user knows it's safe to
  // close the terminal / kill -9 if upload hangs, without losing the
  // notarized .dmg already on disk).
  console.log("");
  console.log(`  → 打包${notarize ? " + 公证" : ""} 完成。下一步：上传产物到 S3 + 签名 manifest。`);
}

// ── 步骤 2.5: 产物回填（仅 WSL2 pre-stage 命中时） ──
//
// If we staged the project to BUILD_CWD (native ext4) for the build
// to succeed, the artifacts (target/release/bundle/, release/) live
// in BUILD_CWD, not the source repo. Step 3 (upload) and the user-
// facing "产物: release/<v>/" printout at the end of the script
// both expect artifacts at REPO_ROOT, so rsync them back now. The
// rsync is incremental (only changed files); on a hot rerun it's
// a few seconds.
if (DID_STAGE && !BUILD_ONLY) {
  step(2.5, "产物回填（WSL2 staging → 原 repo）");
  const stagedBundle = path.join(BUILD_CWD, "target", "release", "bundle");
  const origBundle = path.join(ORIGINAL_REPO_ROOT, "target", "release", "bundle");
  if (fs.existsSync(stagedBundle)) {
    console.log(`  rsync ${stagedBundle}/ → ${origBundle}/`);
    fs.mkdirSync(origBundle, { recursive: true });
    spawnSync("rsync", ["-a", `${stagedBundle}/`, `${origBundle}/`], { stdio: "inherit" });
  }
  const stagedRelease = path.join(BUILD_CWD, "release");
  const origRelease = path.join(ORIGINAL_REPO_ROOT, "release");
  if (fs.existsSync(stagedRelease)) {
    console.log(`  rsync ${stagedRelease}/ → ${origRelease}/`);
    fs.mkdirSync(origRelease, { recursive: true });
    spawnSync("rsync", ["-a", `${stagedRelease}/`, `${origRelease}/`], { stdio: "inherit" });
  }
}

// ── 步骤 3: 上传产物到 S3 ──
if (!BUILD_ONLY) {
  step(3, "上传产物到 S3");
  run(
    `yarn upload-release --platform ${uploadPlatform} --version ${version}${DRY_RUN ? " --dry-run" : ""}`,
    "upload-release",
    { timeout: 600_000 }
  );
}

// ── 步骤 4: 生成并上传 manifest（签名）──
// 发版必须 --sign，否则客户端拒绝更新（doc §3 表）。
//
// ⭐ plan 161 §6.1 —— 这里**只**产出「每版本清单」（`<prefix>/<version>/latest-*.json`）。
//   根清单（客户端唯一入口）**不上传** ⇒ 官网没 publish、灰度没配 ⇒ 客户端不弹更新。
//   全量放量的那一步：`yarn promote-release --version <x.y.z>`（手动，不在发版流程里）。
if (!BUILD_ONLY) {
  step(4, "生成并上传 manifest（minisign 签名）");
  run(
    `yarn generate-manifest --version ${version} --sign --upload${DRY_RUN ? " --dry-run" : ""}`,
    "generate-manifest --sign --upload",
    { timeout: 600_000 }
  );
  console.log(
    `  ℹ️ 根清单**未**上传（发布门）—— 全量放量请另跑：yarn promote-release --version ${version}`,
  );
}

// ── 步骤 5: 推送产物到 GH Pages fallback mirror ──
//
// 弥补 GH Actions CI 不可用时（用量上限、访问中断、macOS-latest billing
// 超限等场景）的 fallback 路径——手动 `yarn release` 也产一份到
// `github.com/clawdao/clawdao-releases` 的 GH Pages 镜像（与 S3 主镜像
// 并列，Tauri 2 客户端通过 endpoints[] 顺序回退）。
//
// 前置条件：`.env.production.local` 里必须有
//   CLAWDAO_GH_RELEASES_TOKEN=<GH App PEM 全文（含 BEGIN/END 行）>
// 或（推荐）`CLAWDAO_GH_RELEASES_TOKEN_FILE=/path/to/<token>.pem`
//   CLAWDAO_GH_RELEASES_REPO=clawdao/clawdao-releases  (optional, 默认就是这个)
// 缺 token 时 skip 并提示（exit 0，不阻塞主流程）—— 大多数 dev box
// 只发 S3 不发 GH Pages，token 不是必需；CI 是另一个 channel，会自己
// 跑这条 step。
//
// 推荐用 file 方式：PEM 多行 + 含 `-----BEGIN/END-----`，.env 格式
// (dotenv) 不支持多行 value，强行 echo 进去会被解析破坏或触发 shell
// 转义问题。独立 .pem 文件 + chmod 600 是最干净的方式。
if (!BUILD_ONLY) {
  step(5, "推送产物到 GH Pages fallback mirror");
  const tokenFile = process.env.CLAWDAO_GH_RELEASES_TOKEN_FILE;
  if (tokenFile && !process.env.CLAWDAO_GH_RELEASES_TOKEN) {
    if (!fs.existsSync(tokenFile)) {
      console.log(
        `  ⊘ CLAWDAO_GH_RELEASES_TOKEN_FILE=${tokenFile} but file not found — skipping.`,
      );
    } else {
      process.env.CLAWDAO_GH_RELEASES_TOKEN = fs.readFileSync(tokenFile, "utf8").trim();
      console.log(
        `  ✓ Token loaded from file: ${tokenFile} (${process.env.CLAWDAO_GH_RELEASES_TOKEN.length} chars)`,
      );
    }
  }
  if (!process.env.CLAWDAO_GH_RELEASES_TOKEN) {
    console.log(
      "  ⊘ CLAWDAO_GH_RELELES_TOKEN not set in process.env (or via CLAWDAO_GH_RELEASES_TOKEN_FILE) — skipping GH Pages mirror push."
    );
    console.log(
      "    To enable, point CLAWDAO_GH_RELEASES_TOKEN_FILE at a 0600 .pem:"
    );
    console.log("      echo 'CLAWDAO_GH_RELEASES_TOKEN_FILE=~/.clawdao/gh-app-clawdao-releases.pem' >> .env.production.local");
    console.log("      chmod 600 ~/.clawdao/gh-app-clawdao-releases.pem");
    console.log("    The token must have contents:write on clawdao/clawdao-releases.");
  } else {
    run(
      `yarn publish-clawdao-releases --platform ${uploadPlatform} --version ${version}${DRY_RUN ? " --dry-run" : ""}`,
      "publish-clawdao-releases",
      // ⚠️ 2026-11-30 —— 600 s（10 min）对这一步**太紧**。
      //   镜像仓把产物当 git blob 存 ⇒ 这一步要**上传**几百 MB
      //   （1.0.37 mac ≈ 375 MB）⇒ 慢链路上 10 min 不够，
      //   超时表现为 `spawnSync /bin/sh ETIMEDOUT`（2026-11-30 实际踩到）。
      //   克隆本身已改成部分克隆（秒级）⇒ 这里的时间全是上传。
      { timeout: 30 * 60_000 }
    );
  }
}

// ── 完成 ──
console.log(`\n═══════════════════════════════════════════`);
console.log(`  ✅ 完成！版本 ${version}（${uploadPlatform}${notarize ? " + 公证" : ""}）`);
const releaseDir = path.join(REPO_ROOT, "release", version);
if (fs.existsSync(releaseDir)) {
  console.log(`  产物: release/${version}/`);
  for (const f of fs.readdirSync(releaseDir)) console.log(`    ${f}`);
}
console.log(`═══════════════════════════════════════════`);
console.log(`  🔒 根清单**未**提升（发布门，plan 161 §6.1）`);
console.log(`     · 官网 publish + 灰度放量之后，再手动执行：`);
console.log(`         yarn promote-release --version ${version}`);
console.log(`     · 在那之前，客户端**不会**收到该版本的更新提示。`);
console.log(`═══════════════════════════════════════════\n`);
