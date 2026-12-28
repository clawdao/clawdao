#!/usr/bin/env node
/**
 * verify-release-flow.mjs — 发布流程静态体检（不编译、不上传）
 *
 * 在每次「打包发布」之前跑一次，专门抓「重构之后」引入的 4 类问题：
 *   缺（脚本/工具/env 少了）、多（beforeBuildCommand 引用了不存在的脚本）、
 *   错（脚本语法炸了，例如 notarize-macos.sh 的 if/fi 不配对）、
 *   漂（版本号三处不同步）。
 *
 * 只做**静态**检查，秒级返回，安全可反复跑：
 *   1. 所有发布脚本 `node --check` / `bash -n` 语法过关
 *   2. tauri.conf.json：updater pubkey 非空 + createUpdaterArtifacts:true +
 *      beforeBuildCommand 引用的脚本都存在
 *   3. 版本号三处同步（sync-version --check）
 *   4. 构建工具就位（node/yarn/rustc/cargo/minisign；公证需 xcrun；universal 需 zig）
 *   5. 发布 env 就位（S3 凭据 + updater key + Apple 公证凭据）—— 只查有没有，绝不打印值
 *
 * 用法:
 *   node scripts/verify-release-flow.mjs                    # 按 host 平台全量体检
 *   node scripts/verify-release-flow.mjs --no-notarization  # 跳过 Apple 公证相关检查
 *   node scripts/verify-release-flow.mjs --syntax-only      # 只查语法+配置，不查 env/工具
 *   node scripts/verify-release-flow.mjs --platform mac
 *
 * 退出码: 0 = 全过；1 = 有硬失败（发布会炸，先修）
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DESKTOP = path.join(REPO_ROOT, "apps", "desktop");

// ── args ──
const argv = process.argv.slice(2);
const SYNTAX_ONLY = argv.includes("--syntax-only");
const NO_NOTARIZE = argv.includes("--no-notarization");
const platformIdx = argv.indexOf("--platform");
const hostPlatform =
  process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "linux";
const platform = platformIdx >= 0 ? argv[platformIdx + 1] : hostPlatform;
// 公证只在 mac 上有意义，且默认开启（除非 --no-notarization）
const notarize = platform === "mac" && !NO_NOTARIZE;

let failures = 0;
let warnings = 0;
const fail = (msg) => {
  failures++;
  console.error(`  ✗ ${msg}`);
};
const warn = (msg) => {
  warnings++;
  console.warn(`  ⚠ ${msg}`);
};
const ok = (msg) => console.log(`  ✓ ${msg}`);
const section = (t) => console.log(`\n━━━ ${t} ━━━`);

// ── 1. 脚本语法 ──
// 覆盖 doc/2-build-and-release.md 里发布路径上会被执行到的每个脚本。
const NODE_SCRIPTS = [
  "scripts/local-build-and-release.cjs",
  "scripts/verify-release-flow.mjs",
  "scripts/check-build-env.mjs",
  "apps/desktop/scripts/ci/build-desktop.mjs",
  "apps/desktop/scripts/ci/build-mac.mjs",
  "apps/desktop/scripts/ci/build-win-all.mjs",
  "apps/desktop/scripts/ci/consolidate-bundles.mjs",
  "apps/desktop/scripts/ci/load-build-env.mjs",
  "apps/desktop/scripts/ci/load-updater-key.mjs",
  "apps/desktop/scripts/ci/parse-notarization-flag.mjs",
  "apps/desktop/scripts/ci/setup-embedded-services.cjs",
  // strip-vendor-node-modules.cjs was removed in v1.0.26 along with
  // the openclaw vendor it was stripping (commit 6860feaa). Nothing
  // under apps/desktop/src-tauri/resources/embedded/ has a vendor
  // node_modules tree any more, so the strip is unnecessary.
  "apps/desktop/scripts/upload-release.mjs",
  "apps/desktop/scripts/generate-manifest.mjs",
  "apps/desktop/scripts/lib/sync-version.mjs",
  "apps/desktop/scripts/lib/inject-update-endpoint.mjs",
  "apps/desktop/scripts/lib/s3-client.mjs",
  "apps/desktop/scripts/lib/load-env.mjs",
  "apps/desktop/scripts/lib/tauri-paths.mjs",
];
const BASH_SCRIPTS = ["apps/desktop/scripts/ci/notarize-macos.sh"];

function checkSyntax() {
  section("1. 脚本语法");
  for (const rel of NODE_SCRIPTS) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      fail(`缺失脚本: ${rel}`);
      continue;
    }
    try {
      execSync(`node --check "${abs}"`, { stdio: "pipe" });
      ok(rel);
    } catch (e) {
      fail(`语法错误 ${rel}: ${(e.stderr || e.stdout || e.message).toString().trim().split("\n")[0]}`);
    }
  }
  for (const rel of BASH_SCRIPTS) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      fail(`缺失脚本: ${rel}`);
      continue;
    }
    // On Windows, the `bash` on PATH is almost always the WSL
    // launcher (`C:\WINDOWS\system32\bash.exe`, GNU bash 5.x for
    // aarch64-unknown-linux-gnu) and not Git Bash. WSL bash
    // interprets argv as Linux paths — backslashes are NOT
    // separators there, drive-letter colons get stripped, and the
    // whole Windows path collapses into one bogus filename that
    // doesn't exist on the Linux filesystem. The result is a
    // false "No such file or directory" for every Windows path,
    // even when the file is right there.
    //
    // We don't try to find / invoke Git Bash as a fallback because:
    //   1. The only entry in BASH_SCRIPTS today is `notarize-macos.sh`
    //      (a Mac-only script that never runs on Windows), so the
    //      check is meaningless noise on this host.
    //   2. The Windows-target repo convention is to write
    //      cross-platform shell as .ps1 (per AGENTS.md §Windows
    //      behavior), not .sh, so future BASH_SCRIPTS additions
    //      should also be Mac/Linux-only and equally safe to skip
    //      on Windows.
    //
    // If a future contributor adds a real Windows-runnable .sh
    // script to BASH_SCRIPTS, switch this branch to locate Git
    // Bash at the standard install path
    // (`C:\Program Files\Git\bin\bash.exe`) and call that.
    if (process.platform === "win32") {
      warn(`${rel} — bash 语法检查在 Windows 上跳过（WSL bash 不解析 Windows 路径；该脚本为 Mac/Linux 专属）`);
      continue;
    }
    try {
      // `bash -n <abs>`: pass the path as an argv element, not
      // interpolated into a shell string. Same argv-style rationale
      // as the tool check below — avoids any chance of a `;` / `&`
      // in the path being interpreted by the shell.
      execFileSync("bash", ["-n", abs], { stdio: "pipe" });
      ok(rel);
    } catch (e) {
      fail(`语法错误 ${rel}: ${(e.stderr || e.stdout || e.message).toString().trim().split("\n")[0]}`);
    }
  }
}

// ── 2. tauri.conf.json 配置 ──
function checkTauriConf() {
  section("2. tauri.conf.json 配置");
  const confPath = path.join(DESKTOP, "src-tauri", "tauri.conf.json");
  if (!fs.existsSync(confPath)) return fail(`缺失 ${path.relative(REPO_ROOT, confPath)}`);
  const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));

  const pubkey = conf?.plugins?.updater?.pubkey;
  if (pubkey && pubkey.length > 0) ok("updater.pubkey 已内嵌（客户端验签用）");
  else fail("plugins.updater.pubkey 为空 —— 客户端会拒绝所有更新");

  if (conf?.bundle?.createUpdaterArtifacts === true) ok("bundle.createUpdaterArtifacts: true（生成 .app.tar.gz）");
  else fail("bundle.createUpdaterArtifacts 非 true —— 不会生成 .app.tar.gz，自动更新 404");

  // beforeBuildCommand 引用的每个 `node <script>` 都要存在（重构最常漏这个）
  const before = conf?.build?.beforeBuildCommand || "";
  const refs = [...before.matchAll(/node\s+(scripts\/[^\s&|]+)/g)].map((m) => m[1]);
  if (refs.length === 0) warn("beforeBuildCommand 未引用任何 node 脚本（确认是否预期）");
  for (const r of refs) {
    const abs = path.join(DESKTOP, r);
    if (fs.existsSync(abs)) ok(`beforeBuildCommand → ${r} 存在`);
    else fail(`beforeBuildCommand 引用了不存在的脚本: ${r}`);
  }
}

// ── 3. 版本号同步 ──
function checkVersion() {
  section("3. 版本号同步 (root package.json 为准)");
  try {
    execSync("node apps/desktop/scripts/lib/sync-version.mjs --check --quiet", {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
    const v = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).version;
    ok(`三处版本号一致 (${v})`);
  } catch {
    warn("版本号有漂移 —— 发布脚本会在 build 前自动 sync（可忽略，但确认根 package.json 是目标版本）");
  }
}

// ── 4. 构建工具 ──
//
// `command -v` is a POSIX / bash builtin; on Windows cmd.exe has no
// such command, so the old hard-coded `execSync("command -v ...")`
// always failed there and every tool — even ones that are clearly
// on PATH like nvm4w's `node` — got reported as missing.
//
// Use the platform's native lookup:
//   - Windows: `where <bin>` (cmd.exe builtin; also a real .exe in
//     System32). `where` honors PATHEXT, so it also finds `.cmd`
//     wrappers (yarn.cmd, pnpm.cmd) that many Node.js toolchains
//     ship instead of raw binaries.
//   - POSIX:   `command -v <bin>` (POSIX-mandated, no extra dep).
//
// We use `execFileSync` so the bin name is passed as an argv element
// instead of being interpolated into a shell string — avoids any
// chance of an `;` / `&` in an unusual PATH entry (or a future
// platform check added with $(...)) being interpreted by the shell.
import { execFileSync } from "node:child_process";
function has(bin) {
  try {
    if (process.platform === "win32") {
      execFileSync("where", [bin], { stdio: "ignore" });
    } else {
      execFileSync("sh", ["-c", `command -v -- ${bin}`], { stdio: "ignore" });
    }
    return true;
  } catch {
    return false;
  }
}
function checkTools() {
  section("4. 构建工具");
  const required = ["node", "yarn", "rustc", "cargo"];
  for (const b of required) (has(b) ? ok : fail)(`${b}${has(b) ? "" : " 未找到"}`);

  // rustc/cargo 缺失时，给 clawdao-builder 容器一个可操作的提示：
  // rustup 故意不在 image 里 bake（避免每次 build 拉 150 MB + 镜像层频繁失效），
  // 由 /usr/local/bin/install-rustup 在容器首次启动时拉。
  if (!has("rustc") || !has("cargo")) {
    if (fs.existsSync("/usr/local/bin/install-rustup")) {
      warn(`rust 工具链缺失 —— 在容器内跑 \`install-rustup\`（约 3 min，会自动挑最快的国内镜像）`);
    } else {
      warn(`rust 工具链缺失 —— apt rustc 1.75 不够（需 ≥ 1.85 for edition2024）；裸机跑: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable --profile minimal --no-modify-path`);
    }
  }

  // minisign：generate-manifest --sign 用（发版必签）
  (has("minisign") ? ok : fail)(
    has("minisign") ? "minisign（manifest 签名用）" : "minisign 未找到 —— generate-manifest --sign 会失败（brew install minisign）"
  );

  if (notarize) {
    (has("xcrun") ? ok : fail)(
      has("xcrun") ? "xcrun（notarytool 公证用）" : "xcrun 未找到 —— 公证会失败（装 Xcode Command Line Tools）"
    );
    // mac 全量 build 含 universal，需要 cargo-zigbuild + zig
    const zb = has("cargo-zigbuild");
    const zig = has("zig");
    if (zb && zig) ok("cargo-zigbuild + zig（universal / 跨 arch 用）");
    else warn(`universal build 需 cargo-zigbuild + zig（缺: ${[!zb && "cargo-zigbuild", !zig && "zig"].filter(Boolean).join(", ")}）—— 只打 host arch 可忽略`);
  }
}

// ── 5. 发布 env（只查存在，绝不打印值）──
async function checkEnv() {
  section("5. 发布环境变量（只查有无，不打印值）");
  // 复用真正的 loader，避免与生产读取逻辑分叉
  try {
    await import("../apps/desktop/scripts/ci/load-build-env.mjs");
  } catch (e) {
    warn(`load-build-env 加载失败: ${e.message}`);
  }
  const present = (k) => !!(process.env[k] && process.env[k].length > 0);
  const group = (label, keys, { anyOf = null } = {}) => {
    if (anyOf) {
      const okAny = anyOf.some(present);
      (okAny ? ok : fail)(`${label}: ${anyOf.join(" 或 ")}${okAny ? "" : " 都缺失"}`);
      return;
    }
    for (const k of keys) (present(k) ? ok : fail)(`${label}: ${k}${present(k) ? "" : " 缺失"}`);
  };

  // 上传 S3（所有平台）
  group("S3 凭据", null, { anyOf: ["CLAWDAO_AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID"] });
  group("S3 凭据", null, { anyOf: ["CLAWDAO_AWS_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY"] });

  // updater 签名（发版必须）
  group("Updater 私钥", ["UPDATER_KEY_B64", "UPDATER_KEY_PASSWORD"]);

  // Apple 公证（仅 mac + 公证）
  if (notarize) {
    group("Apple 公证", [
      "APPLE_ID",
      "APPLE_APP_SPECIFIC_PASSWORD",
      "APPLE_TEAM_ID",
      "MACOS_CERT_P12",
      "MACOS_CERT_PASSWORD",
      "KEYCHAIN_PASSWORD",
    ]);
  }
}

// ── main ──
async function main() {
  console.log(`\n═══ 发布流程体检 ═══`);
  console.log(`  平台: ${platform}   公证: ${notarize}   模式: ${SYNTAX_ONLY ? "syntax-only" : "full"}`);

  checkSyntax();
  checkTauriConf();
  checkVersion();
  if (!SYNTAX_ONLY) {
    checkTools();
    await checkEnv();
  }

  console.log(`\n═══ 结果 ═══`);
  if (failures === 0) {
    console.log(`  ✅ 通过${warnings ? `（${warnings} 条警告，非阻断）` : ""}。可以发布。`);
    process.exit(0);
  } else {
    console.error(`  ❌ ${failures} 个硬失败${warnings ? ` + ${warnings} 警告` : ""} —— 先修再发布。`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`[verify-release-flow] 未预期错误: ${e.message}`);
  process.exit(1);
});
