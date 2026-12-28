#!/usr/bin/env node
/**
 * scripts/find-orphan-exports.mjs — 孤儿导出检测 (v1.0.34+)
 *
 * 设计目标：扫出 "被 export 但 0 import" 的符号。背景见
 *   docs/architecture/agent-asset-storage-paradigm.md §5
 *
 * 之所以需要这个脚本：v1.0.34 一次性清掉了 12 个孤儿文件 ~1,500 行死代码
 * （marketplace-browser / AgentHub / MarketBrowser / cowork slice 等）。
 * 这种 "历史重写残留" 总会反复出现，需要一个低成本的 CI 检查兜底。
 *
 * 扫描范围：
 *   packages/web/src/ 下的 .ts/.tsx（plan 076 S1.3 前端迁出 apps/desktop）
 *   packages/ 下的 .ts/.tsx
 *
 * 排除项（合理孤儿，不报警）：
 *   - export default（无法 grep 跟踪 import，保守跳过）
 *   - index.ts / barrel 文件（re-export 本身就是设计意图）
 *   - type / interface（type-only 引用如 `import { X }` 在编译后擦除，保守跳过）
 *   - 名字以 `_` 开头（约定内部用）
 *   - 在 `scripts/find-orphan-exports.allowlist` 白名单里的符号
 *
 * 用法：
 *   node scripts/find-orphan-exports.mjs            # 默认: 仅警告（exit 0）
 *   node scripts/find-orphan-exports.mjs --strict   # 有孤儿就 exit 1
 *   node scripts/find-orphan-exports.mjs --json     # JSON 输出（CI 用）
 *   node scripts/find-orphan-exports.mjs --help
 *
 * 与 preflight 的关系：
 *   本脚本独立运行，不与 preflight-build 绑定。CI 在 PR 阶段跑 --strict，
 *   本地 dev 可选运行看趋势。preflight-build 仍然负责 dist / sidecar 同步。
 */

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ── Args ───────────────────────────────────────────────────────────────
const args = new Set(process.argv.slice(2));
const STRICT = args.has('--strict');
const JSON_OUT = args.has('--json');
const HELP = args.has('--help') || args.has('-h');

if (HELP) {
  console.log('Usage: node scripts/find-orphan-exports.mjs [--strict] [--json] [--help]');
  process.exit(0);
}

// ── Config ─────────────────────────────────────────────────────────────
// ⭐ plan 076 S1.3：前端搬到 `packages/web/` ⇒ 它**已经落在** `packages/` 组里。
//   ⭐ 再显式列一遍会造成**双扫**（同一个文件出现两次 ⇒ 孤儿数翻倍：
//     实测 278 → 544，恰好翻倍）⇒ 这里只留 `packages/` 一个根。
const SCAN_ROOTS = [
  path.join(ROOT, 'packages'),
];
/**
 * ⭐ plan 076 S1.1：`packages/clawdao/` 是**服务入口**，不是库。
 *
 * 它的 export 大多是「给运行时用」的（launcher 注册路由、Pi SDK 调用的钩子、
 * 扩展工具的入口）—— **没有任何地方 import 它们** ⇒ 本脚本会把它们全判成
 * 「孤儿」（实测：278 → 548，多出来的 270 条全是核心主程序的 export）。
 *
 * ⇒ 排除掉。判据的依据是**角色**（服务入口 vs 可复用库），不是「文件多」。
 */
const SKIP_REL_ROOTS = new Set([
  path.join('packages', 'clawdao'),
]);
const EXTENSIONS = new Set(['.ts', '.tsx']);
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  '.git',
  '__tests__',
  '__mocks__',
  'coverage',
]);

// 允许的孤儿：grep 无法跟踪的语义性 export
const ALWAYS_SKIP_NAMES = new Set([
  // React 入口约定
  'default',
  // test utilities may export without consumers
  'setupTests',
  'teardownTests',
  // plugin / schema 入口
  'config',
  'manifest',
]);

const ALLOWLIST_PATH = path.join(__dirname, 'find-orphan-exports.allowlist');

// ── Helpers ────────────────────────────────────────────────────────────
function* walk(dir, { skipTests = true } = {}) {
  // ⭐ 跳过「服务入口」类包（见 SKIP_REL_ROOTS 的说明）
  //   注意是「**在**这些根**之下**」—— walk 会逐层下降，只比路径相等是不够的。
  const relDir = path.relative(ROOT, dir).split(path.sep).join('/');
  for (const skipRoot of SKIP_REL_ROOTS) {
    if (relDir === skipRoot || relDir.startsWith(`${skipRoot}/`)) return;
  }
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      // Don't skip __tests__ when scanning for usages — tests import
      // production symbols, and those references should count as
      // "not an orphan".
      if (skipTests && entry.name === '__tests__') continue;
      if (entry.name !== '__tests__') continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full, { skipTests });
    } else if (EXTENSIONS.has(path.extname(entry.name))) {
      yield full;
    }
  }
}

/**
 * Extract named exports from file content. Skips re-exports.
 *
 * Captures:
 *   export const X / let X / var X
 *   export function X / async function X
 *   export class X
 *   export interface X / type X
 *   export { X, Y as Z }
 *   export const X = ..., Y = ...    (multi-var — picks all)
 *
 * Skips:
 *   export * from ...
 *   export { default } from ...
 *   export type { X } from ...
 */
function extractExports(content) {
  const exports = new Map(); // name → 'value' | 'type'
  const lines = content.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();

    // skip re-exports
    if (/^export\s*\*\s*from/.test(trimmed)) continue;
    if (/^export\s*\{[^}]*\}\s*from/.test(trimmed)) continue;
    if (/^export\s+type\s*\{/.test(trimmed)) continue;

    // export interface X | export type X  →  type-only (skip — tsc erases)
    let m = trimmed.match(/^export\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)\b/);
    if (m) {
      exports.set(m[1], 'type');
      continue;
    }

    // export const X = ... | export let X | export var X
    m = trimmed.match(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/);
    if (m) {
      exports.set(m[1], 'value');
      continue;
    }

    // export function X(...) | export async function X(...)
    m = trimmed.match(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\b/);
    if (m) {
      exports.set(m[1], 'value');
      continue;
    }

    // export class X
    m = trimmed.match(/^export\s+class\s+([A-Za-z_$][\w$]*)\b/);
    if (m) {
      exports.set(m[1], 'value');
      continue;
    }

    // export { X, Y as Z }  →  value
    m = trimmed.match(/^export\s*\{([^}]+)\}/);
    if (m) {
      const names = m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0].trim());
      for (const n of names) {
        if (n && /^[A-Za-z_$][\w$]*$/.test(n)) {
          // explicit `export type { X }` was already skipped above
          exports.set(n, exports.get(n) ?? 'value');
        }
      }
    }
  }
  return exports;
}

/**
 * Search the codebase for a symbol usage. Excludes the declaring file
 * and declarations themselves. Looks for the symbol as a word in
 * import / import type statements, type annotations, and value references.
 *
 * Heuristic: a simple grep for `\b<symbol>\b` across all .ts/.tsx files
 * outside the declaration site. False positives possible (e.g. comments,
 * unrelated identifiers with the same name in different modules). The
 * allowlist is the escape hatch.
 */
function findUsages(symbol, declaringFile, declaringContent) {
  // First: is the symbol referenced within its own declaring file?
  // Props interfaces / hook result types are typically consumed by a
  // sibling export in the same file — these aren't real orphans.
  const localBoundary = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  if (declaringContent && localBoundary.test(declaringContent)) {
    // strip the declaration line itself before testing — we want to know
    // if any OTHER line in the file references the symbol.
    const stripped = declaringContent
      .split('\n')
      .filter((line) => !new RegExp(`^export\\s+.*\\b${symbol}\\b`).test(line.trim()))
      .join('\n');
    if (localBoundary.test(stripped)) {
      // symbol is consumed within its declaring file → not an orphan
      return 1;
    }
  }

  // Then: search the rest of the codebase (including __tests__).
  for (const root of SCAN_ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root, { skipTests: false })) {
      if (path.resolve(file) === path.resolve(declaringFile)) continue;
      let content;
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      if (localBoundary.test(content)) {
        return 1;
      }
    }
  }
  return 0;
}

function loadAllowlist() {
  if (!existsSync(ALLOWLIST_PATH)) return new Set();
  const lines = readFileSync(ALLOWLIST_PATH, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  return new Set(lines);
}

// ── Main ───────────────────────────────────────────────────────────────
function main() {
  const exports = []; // [{ name, file }]
  const filesSeen = [];

  for (const root of SCAN_ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      filesSeen.push(file);
      let content;
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const basename = path.basename(file);
      const isBarrel = basename === 'index.ts' || basename === 'index.tsx';

      const names = extractExports(content);
      for (const [name, kind] of names) {
        if (ALWAYS_SKIP_NAMES.has(name)) continue;
        if (name.startsWith('_')) continue;
        // type-only exports: tsc erases `import type { X }` so grep
        // can't follow them. Skipping is conservative — false negatives
        // (type-only orphans) are caught by tsc itself.
        if (kind === 'type') continue;
        exports.push({ name, file: path.relative(ROOT, file), isBarrel, content });
      }
    }
  }

  const allowlist = loadAllowlist();
  const orphans = [];

  for (const { name, file, isBarrel, content } of exports) {
    if (allowlist.has(`${file}::${name}`)) continue;
    if (allowlist.has(name)) continue;

    const usages = findUsages(name, path.join(ROOT, file), content);
    if (usages === 0) {
      orphans.push({ name, file, isBarrel });
    }
  }

  // ── Output ──────────────────────────────────────────────────────────
  if (JSON_OUT) {
    console.log(JSON.stringify({ orphans, scanned: filesSeen.length }, null, 2));
  } else if (orphans.length === 0) {
    console.log(`✅ find-orphan-exports: scanned ${filesSeen.length} files, 0 orphans.`);
  } else {
    console.log(`⚠️  find-orphan-exports: ${orphans.length} orphans found (scanned ${filesSeen.length} files):\n`);
    for (const { name, file, isBarrel } of orphans) {
      const tag = isBarrel ? ' [barrel]' : '';
      console.log(`  • ${name}${tag}  ←  ${file}`);
    }
    console.log(`\n→ Delete the symbol or add it to scripts/find-orphan-exports.allowlist (one entry per line, format: 'path/to/file.ts::SymbolName' or just 'SymbolName').`);
  }

  if (STRICT && orphans.length > 0) {
    process.exit(1);
  }
}

main();
