#!/usr/bin/env node
/**
 * scripts/preflight-build.mjs — build pipeline 自检 (v1.0.29+)
 *
 * 设计目标: 消灭 "改了代码但 dist 没被打包进去" 这类问题, 在用户跑
 *   yarn dev:desktop / yarn build:mac* / yarn release / yarn upload-release
 *   之前自动检测 + 自动重建所有 stale 的 workspace 包, 让 dist 永远是
 *   最新 src 的产物.
 *
 * 三个核心职责:
 *   1. **stale 检测** — 对每个声明了 `build` 脚本 + `dist/` 输出的 workspace,
 *      比较 `src/` 最新 mtime vs `dist/` 最新 mtime, 若 src 更新则标记 stale.
 *   2. **sidecar 同步** — `packages/im-gateway-generic/dist` 必须同步到
 *      `apps/desktop/src-tauri/resources/sidecars/im-gateway-generic/` (Bug E 根因).
 *   3. **强制重建** — `--rebuild` 模式无视 mtime, 无条件跑每个 workspace 的
 *      `build` 脚本. 用于依赖升级 / package.json 改了之后.
 *
 * 用法:
 *   node scripts/preflight-build.mjs             # 默认: 检测 + 重建 stale
 *   node scripts/preflight-build.mjs --dev       # dev 模式: 短超时 + 不校验 sidecar 复制 (留 setup-embedded-services 处理)
 *   node scripts/preflight-build.mjs --rebuild   # 强制全量重建
 *   node scripts/preflight-build.mjs --check     # 只检查不重建, 退出码报告状态
 *   node scripts/preflight-build.mjs --verbose   # 显示每个 package 的 mtime diff
 *
 * 与 setup-embedded-services.cjs 的关系:
 *   embedded agent-server 的 launcher.js 编译在 setup-embedded-services 内有
 *   自己的 mtime 检查 (setupServiceSource, 见 setup-embedded-services.cjs:1102+),
 *   本脚本不重复做, 但会在 preflight 末尾输出 "embedded agent-server 已就绪"
 *   标记, 让 setup-embedded-services 后续不会再触发不必要的重建.
 *
 * 不做的事 (YAGNI):
 *   - 不做 vite 缓存清理 (vite 自己有 cache invalidation)
 *   - 不做 Tauri cargo build (tauri 自己处理)
 *   - 不做 vendor 重下载 (setup-embedded-services 处理)
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync, rmSync, mkdirSync, cpSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ⭐ 2026-12-13：workspaces 展开只有一份实现（scripts/lib/workspace-globs.cjs）。
// 本文件曾自己写一份 `expandWorkspace()`，且「没有 `*` 就原样返回」⇒ workspaces
// 改成显式列表后（plan 191）它把**目录**当 package.json 读 ⇒ `yarn release`
// 当场 EISDIR。两份实现 = 两份盲区，已收敛。
import { expandWorkspacePkgJsons } from './lib/workspace-globs.cjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

// ── CLI args ─────────────────────────────────────────────────────
const args = new Set(process.argv.slice(2));
const MODE_DEV = args.has('--dev');
const MODE_REBUILD = args.has('--rebuild');
const MODE_CHECK = args.has('--check');
const MODE_VERBOSE = args.has('--verbose');

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';

const c = (color, s) => `${color}${s}${RESET}`;

// ── Load workspace globs from root package.json ───────────────────
// 展开逻辑在 `scripts/lib/workspace-globs.cjs`（显式条目 / 通配 / 对象写法都认）。
const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const workspaces = rootPkg.workspaces ?? [];
const allPkgJsons = expandWorkspacePkgJsons(repoRoot, workspaces);

/**
 * Identify which packages we care about: those with a `build` script
 * AND a directory that looks like it produces build artifacts (dist/
 * by default, or a path declared by the package's tsc outDir).
 *
 * Apps (e.g. apps/desktop) have `build` scripts but their primary output
 * is `dist/` produced by Vite — we don't rebuild them here, the app's own
 * build script handles it. We only rebuild PURE build outputs.
 *
 * Skip packages whose `main` field points to `src/` — those are
 * source-consumed (e.g. `@clawdao/ddn-client-hub` whose `main` is
 * `./src/index.ts`). Their `build: tsc` scripts may be aspirational /
 * broken (no tsconfig), and the consuming app imports the .ts directly.
 * Also skip packages without a tsconfig.json (broken build).
 */
const candidates = [];
const skippedNoDist = [];
for (const pkgJson of allPkgJsons) {
  const rel = path.relative(repoRoot, pkgJson);
  if (rel.startsWith('apps/')) continue; // apps build themselves
  const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
  const dir = path.dirname(pkgJson);
  if (!pkg.scripts?.build) continue;
  // Heuristic: only rebuild if the package's main entry actually points to dist/.
  const main = pkg.main ?? '';
  const exportsHasDist = JSON.stringify(pkg.exports ?? {}).includes('dist/');
  if (!main.includes('dist/') && !exportsHasDist) {
    skippedNoDist.push({ name: pkg.name, reason: `main=${main || '(none)'} points to src/` });
    continue;
  }
  // Broken-build guard: skip packages with `tsc` script but no tsconfig.
  if (pkg.scripts.build === 'tsc' && !existsSync(path.join(dir, 'tsconfig.json'))) {
    skippedNoDist.push({ name: pkg.name, reason: 'build=tsc but no tsconfig.json' });
    continue;
  }
  candidates.push({
    name: pkg.name,
    dir,
    pkgJson: rel,
    buildScript: pkg.scripts.build,
    srcDir: path.join(dir, 'src'),
    distDir: path.join(dir, 'dist'),
  });
}

// ── mtime helpers ────────────────────────────────────────────────
const SRC_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|node)$/;

/** Newest mtimeMs under `dir`, recursively, filtered by ext. 0 if dir missing. */
function newestMtimeMs(dir, extRe = SRC_EXT_RE) {
  if (!existsSync(dir)) return 0;
  let newest = 0;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        // skip nested node_modules / dist / .turbo / coverage to avoid noise
        if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.turbo' || ent.name === 'coverage' || ent.name.startsWith('.')) {
          continue;
        }
        stack.push(full);
      } else if (ent.isFile() && extRe.test(ent.name)) {
        try {
          const m = statSync(full).mtimeMs;
          if (m > newest) newest = m;
        } catch { /* ignore unreadable */ }
      }
    }
  }
  return newest;
}

/** Newest mtimeMs in dist/ (any file). 0 if dir missing. */
function newestDistMtimeMs(distDir) {
  if (!existsSync(distDir)) return 0;
  let newest = 0;
  const stack = [distDir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) {
        try {
          const m = statSync(full).mtimeMs;
          if (m > newest) newest = m;
        } catch { /* ignore */ }
      }
    }
  }
  return newest;
}

// ── Main loop ────────────────────────────────────────────────────
const start = Date.now();
const stale = [];
const fresh = [];

console.log(c(CYAN, `\n━━━ preflight-build  ${MODE_DEV ? '(dev)' : MODE_REBUILD ? '(rebuild)' : MODE_CHECK ? '(check only)' : ''} ━━━`));
console.log(c(DIM, `workspace globs: ${workspaces.join(', ')}`));
console.log(c(DIM, `candidates: ${candidates.length} packages with rebuildable build script`));
if (skippedNoDist.length > 0) {
  console.log(c(DIM, `skipped: ${skippedNoDist.length} (source-consumed, no dist needed)`));
  for (const s of skippedNoDist) {
    console.log(c(DIM, `  - ${s.name}: ${s.reason}`));
  }
}
console.log();

for (const c0 of candidates) {
  const srcMtime = newestMtimeMs(c0.srcDir);
  const distMtime = newestDistMtimeMs(c0.distDir);

  if (MODE_VERBOSE) {
    console.log(c(DIM, `  ${c0.name}: src=${new Date(srcMtime).toISOString() || '∅'} dist=${new Date(distMtime).toISOString() || '∅'}`));
  }

  const isStale =
    MODE_REBUILD ||
    distMtime === 0 ||
    (srcMtime > 0 && srcMtime > distMtime + 500); // 500ms grace for clock skew

  if (isStale) {
    const reason = distMtime === 0 ? 'dist missing' : MODE_REBUILD ? '--rebuild' : 'src newer than dist';
    stale.push({ ...c0, reason, srcMtime, distMtime });
  } else {
    fresh.push({ ...c0, srcMtime, distMtime });
  }
}

if (stale.length === 0) {
  console.log(c(GREEN, `✓ ${fresh.length} packages all fresh`));
} else {
  console.log(c(YELLOW, `⚠ ${stale.length} of ${fresh.length + stale.length} package(s) stale:`));
  for (const s of stale) {
    const ageSec = Math.round((Date.now() - s.srcMtime) / 1000);
    console.log(`  ${c(YELLOW, '●')} ${s.name}  ${c(DIM, `(${s.reason}, src age ${ageSec}s)`)}`);
  }
  console.log();
}

// ── Rebuild stale ────────────────────────────────────────────────
let rebuildFailed = false;
if (!MODE_CHECK && stale.length > 0) {
  console.log(c(CYAN, `Rebuilding ${stale.length} stale package(s)...`));
  for (const s of stale) {
    const t0 = Date.now();
    const result = spawnSync('yarn', ['workspace', s.name, 'run', 'build'], {
      cwd: repoRoot,
      // ponytail: shell:true on Windows resolves yarn via yarn.cmd shim —
      // Node 22 on macOS/Linux works without shell but cost is one extra fork.
      shell: process.platform === 'win32',
      stdio: 'inherit',
      env: process.env,
    });
    const dt = ((Date.now() - t0) / 1000).toFixed(2);
    if (result.status !== 0) {
      console.log(c(RED, `✗ ${s.name} build FAILED in ${dt}s (exit ${result.status})`));
      rebuildFailed = true;
      break;
    }
    console.log(c(GREEN, `✓ ${s.name} rebuilt in ${dt}s`));
  }
}

// ── sidecar sync: im-gateway-generic dist → Tauri resources ─────
const IM_PKG_DIR = path.join(repoRoot, 'packages/im-gateway-generic');
const IM_DIST = path.join(IM_PKG_DIR, 'dist');
// ponytail: v1.0.29.4 fix — `im_gateway.rs::resolve_sidecar_path` looks
// for `<resource_dir>/sidecars/im-gateway-generic/dist/index.js` (with the
// `dist/` subdir preserved). The previous copy target was
// `apps/desktop/src-tauri/resources/sidecars/im-gateway-generic/` (root),
// which meant `dist/index.js` was flattened to `index.js` at the root and
// the sidecar couldn't be loaded from the resource_dir — production .app fell
// back to cwd-walk (works in dev only). `dev-server.mjs:131-141` already
// mirrors to the correct `.../sidecar/dist/` path; this aligns preflight
// with that contract so prod and dev agree on the layout.
const IM_SIDECAR = path.join(repoRoot, 'apps/desktop/src-tauri/resources/sidecars/im-gateway-generic/dist');

function syncImGatewaySidecar() {
  // Bug E (v1.0.29 multi-session review) — 飞书/微信 IM 不工作真因.
  // v2 src 已是 PlatformAdapter 但 Tauri bundled dist 仍是 v1, 因为
  // desktop build 链没把 im-gateway-generic 的 dist 同步进 sidecar/.
  // 这一段补完这条链: 不依赖 beforeBuildCommand 里的 `cp -R` (那条很容易
  // 在重构里被改/删, 历史上出过 3 次), 改成强制每次 preflight 都校验.
  if (!existsSync(IM_DIST)) {
    if (MODE_CHECK) {
      console.log(c(RED, `✗ im-gateway-generic dist missing at ${path.relative(repoRoot, IM_DIST)}`));
      rebuildFailed = true;
      return;
    }
    console.log(c(YELLOW, `⚠ ${path.relative(repoRoot, IM_DIST)} missing, building package first...`));
    const r = spawnSync('yarn', ['workspace', '@clawdao/im-gateway-generic', 'run', 'build'], {
      cwd: repoRoot,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    });
    if (r.status !== 0) {
      rebuildFailed = true;
      return;
    }
  }

  const distMtime = newestDistMtimeMs(IM_DIST);
  const sidecarMtime = existsSync(IM_SIDECAR) ? newestDistMtimeMs(IM_SIDECAR) : 0;
  const needSync = distMtime === 0 || distMtime > sidecarMtime + 500;

  if (MODE_DEV && !needSync) {
    // dev 模式: sidecar 由 setup-embedded-services 内重建, 这里不重复
    console.log(c(DIM, `  im-gateway-generic sidecar: in sync (dev: skip)`));
    return;
  }

  if (!needSync) {
    console.log(c(GREEN, `✓ im-gateway-generic sidecar in sync`));
    return;
  }

  console.log(c(CYAN, `⟳ syncing im-gateway-generic dist → sidecar/`));
  // ponytail: use Node built-in fs.rmSync/cpSync instead of shell `rm`/`cp -R`
  // — Windows cmd has no native rm/cp, and Git Bash presence is host-dependent.
  // fs APIs are cross-platform + recursive + force in one call.
  try {
    rmSync(IM_SIDECAR, { recursive: true, force: true });
    mkdirSync(IM_SIDECAR, { recursive: true });
    cpSync(IM_DIST, IM_SIDECAR, { recursive: true, dereference: true });
  } catch (e) {
    console.log(c(RED, `✗ sidecar sync failed: ${e.message}`));
    rebuildFailed = true;
    return;
  }
  console.log(c(GREEN, `✓ im-gateway-generic sidecar synced`));
}

console.log();
console.log(c(CYAN, `━━━ sidecar sync ━━━`));
syncImGatewaySidecar();

// ── 模块总线 bundle（v1.0.34 plan 096 W4）─────────────────────
//
// IM 的**出站**方向（ClawDao → IM）必须经过 模块总线
// （ws://127.0.0.1:18790/ws）。而 `lib.rs` 原本的注释写着
// 「production 当前不打包 server-runtime，预期 None」⇒ 打包版根本没有
// 总线 ⇒ IM 能收消息但**回不回得去**。
//
// 这里把 `@proj-airi/server-runtime` 打成自包含 bundle，放进
// `src-tauri/resources/server-runtime/run.mjs`，由 Rust 用**同一个**
// JS 运行时（打包 bun）拉起 ⇒ dev / release 行为一致。
console.log();
console.log(c(CYAN, `━━━ the bus module bus bundle ━━━`));
const serverRuntimeBundleScript = path.join(repoRoot, 'scripts', 'bundle-server-runtime.mjs');
if (existsSync(serverRuntimeBundleScript)) {
  const r = spawnSync(process.execPath, [serverRuntimeBundleScript], {
    cwd: repoRoot,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.log(c(RED, `✗ server-runtime bundle FAILED (exit ${r.status})`));
    rebuildFailed = true;
  }
} else {
  console.log(c(DIM, `  skipped: bundle-server-runtime.mjs not found`));
}

console.log();
console.log(c(CYAN, `━━━ agent-server bundle ━━━`));
// ponytail: the Rust runtime spawns the compiled `bin/launcher.js`
// produced by setup-embedded-services.cjs — never the .ts sources.
// If src/ is newer than the bundle,
// plan 044 / 045 / 046 fixes (update_plan registration, skill
// injection, etc.) silently don't reach the sidecar. Force a
// rebuild before any tauri build / dev / release.
// dev-server.mjs also does this on `tauri dev` startup (line 79-117),
// but preflight covers `yarn preflight` standalone + non-dev paths.
const setupEmbeddedScript = path.join(repoRoot, 'apps/desktop/scripts/ci/setup-embedded-services.cjs');
if (existsSync(setupEmbeddedScript)) {
  const r = spawnSync(process.execPath, [setupEmbeddedScript], {
    cwd: path.join(repoRoot, 'apps/desktop'),
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.log(c(RED, `✗ agent-server bundle rebuild FAILED (exit ${r.status})`));
    rebuildFailed = true;
  }
} else {
  console.log(c(DIM, `  skipped: setup-embedded-services.cjs not found at ${path.relative(repoRoot, setupEmbeddedScript)}`));
}

// ── toolchain check ─────────────────────────────────────────────
// ponytail: v1.0.31 — 工具链自检提前到 preflight。
// 之前 minisign / MSVC / rustup target 这类"平时用不到、缺了当场炸"的依赖
// 要等 tauri 的 beforeBuildCommand 跑到最后一步才暴露，通常已经过去几十分钟
// （2026-10-03 的 yarn build:win:x64 就挂在 verify-updater-key 上）。
// check-toolchain.mjs 只在"缺了必定失败"的项上返回非零，条件性工具
// （minisign / zigbuild / python）默认只警告，避免把不签名的本地构建也卡住。
const toolchainScript = path.join(repoRoot, 'scripts', 'check-toolchain.mjs');
if (existsSync(toolchainScript)) {
  const tr = spawnSync(process.execPath, [toolchainScript], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (tr.stdout) process.stdout.write(tr.stdout);
  if (tr.status !== 0) {
    console.log(c(RED, `  ✗ 工具链自检未通过 (exit ${tr.status})`));
    console.log(c(DIM, '  缺的工具和安装命令见上面输出，或读 docs/guides/dev-environment-prerequisites.md'));
    rebuildFailed = true;
  }
  console.log();
}

// ── Done ─────────────────────────────────────────────────────────
const dt = ((Date.now() - start) / 1000).toFixed(2);
console.log();
if (rebuildFailed) {
  console.log(c(RED, `✗ preflight FAILED in ${dt}s`));
  process.exit(1);
}
console.log(c(GREEN, `✓ preflight OK in ${dt}s — ${fresh.length + stale.length} packages checked (${stale.length} ${MODE_CHECK ? 'stale' : 'rebuilt'}), sidecar in sync, agent-server bundle rebuilt`));
