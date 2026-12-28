#!/usr/bin/env node
/**
 * scripts/clean-workspaces.mjs — 顶层 `yarn clean` 实现 (v1.0.29+)
 *
 * 设计目标: 用一条命令清掉所有 workspace + Tauri build 残留 + 嵌入服务
 * 的构建产物, 让 dev / build / release 任何一步踩到 stale cache 时都能
 * 30 秒回到干净状态.
 *
 * 用法:
 *   yarn clean              # 清理所有 workspace 的 dist/ + node_modules/.vite
 *   yarn clean --all        # --all 加: Tauri target/ + 嵌入服务 deps/bin + turbo cache
 *   yarn clean --dry        # 只打印, 不删
 *
 * 清什么:
 *   - 每个 package.json 里声明了 `clean` 脚本的 → 跑该脚本
 *     (3 个已声明: shared-types / shared-utils / desktop; 3 个补: agent-sdk /
 *      ddn-client-hub / im-gateway-generic)
 *   - 顶层 Tauri target/ (Rust 编译缓存, --all 才清)
 *   - packages/clawdao/deps (--all)
 *   - 顶层 turbo cache / node_modules/.cache (--all)
 *
 * 不清什么:
 *   - node_modules (yarn install 重建比 rm 快)
 *   - .git
 *   - 用户数据: ~/.clawdao/ / ~/ClawDao/ / workspace projects
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ⭐ 2026-12-13：workspaces 展开只有一份实现（scripts/lib/workspace-globs.cjs）。
// 本文件曾自己写一份 `expandWorkspace()`，且「没有 `*` 就原样返回」⇒ workspaces
// 改成显式列表后（plan 191）它把**目录**当 package.json 去解析 ⇒ 清理时会崩。
import { expandWorkspacePkgJsons } from './lib/workspace-globs.cjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const CLEAN_ALL = args.has('--all');
const DRY_RUN = args.has('--dry');

const RESET = '\x1b[0m', DIM = '\x1b[2m';
const RED = '\x1b[31m', GREEN = '\x1b[32m', YELLOW = '\x1b[33m', CYAN = '\x1b[36m';
const cc = (color, s) => `${color}${s}${RESET}`;

const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const allPkgJsons = expandWorkspacePkgJsons(repoRoot, rootPkg.workspaces ?? []);

console.log(cc(CYAN, `\n━━━ yarn clean${CLEAN_ALL ? ' --all' : ''}${DRY_RUN ? ' (dry)' : ''} ━━━`));
console.log(cc(DIM, `workspace globs: ${rootPkg.workspaces.join(', ')}`));
console.log();

let cleanedPkgs = 0;
let skippedPkgs = 0;
let failures = 0;

// ── 1. 每个 package 的 clean 脚本 ─────────────────────────────────
for (const pkgJson of allPkgJsons) {
  const rel = path.relative(repoRoot, pkgJson);
  const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'));
  if (!pkg.scripts?.clean) {
    skippedPkgs++;
    if (!DRY_RUN) {
      // 强制清 dist/ 即便 package 没声明 clean 脚本 — 老旧包不能成为死角
      const distDir = path.join(path.dirname(pkgJson), 'dist');
      if (existsSync(distDir)) {
        if (DRY_RUN) {
          console.log(cc(YELLOW, `  [dry] ${rel} → would rm dist/`));
        } else {
          console.log(cc(YELLOW, `  ${rel} → no clean script; forced rm dist/`));
          rmSync(distDir, { recursive: true, force: true });
        }
      }
    }
    continue;
  }
  if (DRY_RUN) {
    console.log(cc(DIM, `  [dry] ${rel} → yarn run clean`));
    continue;
  }
  const r = spawnSync('yarn', ['workspace', pkg.name, 'run', 'clean'], {
    cwd: repoRoot,
    shell: process.platform === 'win32',
    stdio: 'inherit',
  });
  if (r.status === 0) {
    cleanedPkgs++;
  } else {
    failures++;
    console.log(cc(RED, `  ✗ ${pkg.name} clean failed (exit ${r.status})`));
  }
}

// ── 2. apps/desktop 的 vite cache (即使 desktop clean 跑了, 也兜底) ─
const viteCache = path.join(repoRoot, 'apps/desktop/node_modules/.vite');
if (existsSync(viteCache) && !DRY_RUN) {
  console.log(cc(CYAN, `  apps/desktop → rm node_modules/.vite`));
  rmSync(viteCache, { recursive: true, force: true });
}

// ── 3. --all: 深层清理 ─────────────────────────────────────────
if (CLEAN_ALL) {
  const targets = [
    [path.join(repoRoot, 'target'), 'Tauri target/'],
    [path.join(repoRoot, 'packages/clawdao/deps'), 'core deps/'],
    [path.join(repoRoot, 'packages/clawdao/bin'), 'core bin/ (bundled runtime + launcher bundle)'],
    [path.join(repoRoot, 'packages/clawdao/node_modules/.cache'), 'core cache/'],
    [path.join(repoRoot, 'node_modules/.cache'), 'root node_modules/.cache'],
    [path.join(repoRoot, '.turbo'), 'turbo cache'],
    [path.join(repoRoot, 'packages/web/dist'), 'web dist/'],
    [path.join(repoRoot, 'apps/desktop/src-tauri/resources/sidecars/im-gateway-generic'), 'im-gateway-generic sidecar (will be rebuilt)'],
  ];
  for (const [target, label] of targets) {
    if (!existsSync(target)) continue;
    if (DRY_RUN) {
      console.log(cc(DIM, `  [dry] rm ${label}`));
    } else {
      console.log(cc(CYAN, `  rm ${label}`));
      rmSync(target, { recursive: true, force: true });
    }
  }
}

// ── Done ──────────────────────────────────────────────────────────
console.log();
if (failures > 0) {
  console.log(cc(RED, `✗ yarn clean had ${failures} failure(s)`));
  process.exit(1);
}
if (DRY_RUN) {
  console.log(cc(GREEN, `✓ dry-run complete (no changes)`));
} else {
  console.log(cc(GREEN, `✓ yarn clean complete (${cleanedPkgs} pkg${cleanedPkgs === 1 ? '' : 's'} cleaned, ${skippedPkgs} skipped${CLEAN_ALL ? ', --all extras done' : ''})`));
  console.log(cc(DIM, `  next: yarn install (if node_modules touched) → yarn build:shared → yarn dev:desktop`));
}
