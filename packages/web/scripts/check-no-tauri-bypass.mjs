#!/usr/bin/env node
/**
 * plan 076 W1.6 + **plan 090 W5** —— 「不许绕过集中 Tauri 抽象」的守卫。
 *
 * ## 为什么要有这条
 *
 * 迁移前，前端有 **50+ 个文件**直接 `import { invoke } from '@tauri-apps/api/core'`，
 * 绕开了 `services/tauri.ts` 这个集中抽象。
 *
 * ⇒ 后果：那些调用点在**浏览器形态下必然失败**（`window.__TAURI_INTERNALS__` 不存在
 *   ⇒ `invoke` 直接抛），而它们占前端命令面的很大一块 ⇒
 *   「浏览器是一等公民」这件事**光改命令表是改不成的**。
 *
 * ⭐ **单一机制原则**（coding-standards §10）：
 *   同一件事（调 Tauri）只能有**一条**路。
 *   `services/tauri.ts` 是那条路：Tauri 形态走原生，浏览器形态走 HTTP 代理 / 同页总线。
 *
 * ## ⭐⭐ plan 090 补的那一半：**事件面**
 *
 * 2026-11-05 用户实测：桌面端起在本机、另用浏览器开 `:6001` ⇒ 连弹 4 条
 * 「未捕获异常 / Promise 拒绝」，栈顶 `listen → transformCallback`。
 * 根因：**这条判据当时只写了 `/core`** ⇒ `@tauri-apps/api/event` 完全在射程外
 * ⇒ 24 个源码文件直连 `listen / emit / emitTo` ⇒ 浏览器里每次挂载必抛
 * （async ⇒ unhandledrejection ⇒ 崩溃采集 E3）。
 * ⇒ 本脚本的判据扩到 `/core` + `/event`。
 *
 * ## 判据
 *
 * 非测试源码里，**不允许**出现 `@tauri-apps/api/<subpath>`，除非：
 *   1. 该文件在本脚本的 ALLOWED 名单里**且**该 subpath 在它的允许集内（写明理由）；
 *   2. 该 subpath 属于 BASELINE（还没迁移的子面：`path` / `app`）**且**文件在
 *      基线清单里 ⇒ **不许新增**，但不要求本轮归零（仓内既有口径：基线快照 ≠ 归零）。
 *
 * 用法：node scripts/check-no-tauri-bypass.mjs
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(PKG_ROOT, 'src');

/** 允许直连的文件 ⇒ 允许的 subpath 集合 + 理由。 */
const ALLOWED = new Map([
  [
    'src/services/tauri.ts',
    {
      subpaths: new Set(['core', 'event']),
      reason:
        '**它就是那个集中抽象本身** —— 它必须直接拿原生 `invoke` / `listen`，' +
        '否则就是自己调自己。',
    },
  ],
  [
    'src/services/llm/tauriFetch.ts',
    {
      subpaths: new Set(['core']),
      reason:
        '需要 `Channel`（Tauri 专属的 IPC 通道类），没有 HTTP 等价物 ⇒ 无法抽象。' +
        '同文件的 `invoke` 已经走集中抽象。',
    },
  ],
  [
    'src/test-utils/tauri-mock.ts',
    {
      subpaths: new Set(['core', 'event']),
      reason:
        '测试辅助件：整个测试套的 `vi.mock` 就挂在**这一层** ⇒ ' +
        '它 mock 的正是这个原生面。',
    },
  ],
]);

/**
 * 还没迁移的子面（`path` / `app`）⇒ **基线快照**：只许这些文件，不许新增。
 *
 * ⚠️ 它们**不是**「已批准」，而是「本轮 scope 之外」（plan 090 §8 B-1）。
 *   浏览器形态下它们是 **reject**（多数调用点自带 try/catch）⇒ 不产生 E3；
 *   但**新增**一处直连就等于新增一个「浏览器里必 reject」的点 ⇒ 所以拦新增。
 */
const BASELINE = new Map([
  ['src/components/FileManager/index.tsx', new Set(['path'])],
  ['src/components/FileManager/GoToInput.tsx', new Set(['path'])],
  ['src/components/SettingsPanel/ModelTab.tsx', new Set(['app'])],
  ['src/services/workspace.ts', new Set(['path'])],
  ['src/services/storage.ts', new Set(['path'])],
  ['src/services/ffmpeg.ts', new Set(['path'])],
  ['src/services/autoEditExecutor.ts', new Set(['path'])],
  ['src/services/sync/syncExternalMemories.ts', new Set(['path'])],
  ['src/services/fs/directoryPicker.ts', new Set(['path'])],
  ['src/services/security/tool-approval-handler.ts', new Set(['path'])],
  ['src/stage/components/SceneSettings.tsx', new Set(['path'])],
  // `webview` / `webviewWindow` 是**窗口级**原生能力，浏览器里没有等价物，
  // 抽象不出来；两处都在 `isTauriMode()` / try-catch 保护下（不会产生
  // unhandledrejection），登记为基线即可（plan 090 §8 B-3）。
  ['src/apps/marketplace/ddn-hub-marketplace.tsx', new Set(['webviewWindow'])],
  ['src/hooks/useAttachmentPicker.ts', new Set(['webview'])],
]);

/** 测试文件不算「绕过」—— 它们本来就在 mock 这一层。 */
function isTestFile(rel) {
  return /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.(ts|tsx)$/.test(rel);
}

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
      walk(p, out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

/** `@tauri-apps/api/<subpath>` ⇒ subpath（只认真实代码行，注释行跳过）。 */
const SPECIFIER = /@tauri-apps\/api\/([A-Za-z][A-Za-z0-9-]*)/;

const violations = [];

for (const file of walk(SRC)) {
  const rel = relative(PKG_ROOT, file).split(sep).join('/');
  if (isTestFile(rel)) continue;

  const allowed = ALLOWED.get(rel);
  const baseline = BASELINE.get(rel);

  const src = readFileSync(file, 'utf8');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
    const m = SPECIFIER.exec(t);
    if (!m) return;
    const subpath = m[1];
    if (allowed?.subpaths.has(subpath)) return;
    if (baseline?.has(subpath)) return;
    violations.push({ file: rel, line: i + 1, text: t, subpath });
  });
}

if (violations.length) {
  console.error(`\n❌ ${violations.length} 处绕过集中 Tauri 抽象：\n`);
  for (const v of violations) {
    console.error(`   ${v.file}:${v.line}  @tauri-apps/api/${v.subpath}  ${v.text}`);
  }
  console.error(
    '\n修法：改成 `import { invoke / listen / emit / emitTo } from \'@/services/tauri\';`\n' +
      '  （那个模块在 Tauri 形态走原生，在浏览器形态走 HTTP 代理 / 同页事件总线 —— 一条路两种形态。）\n' +
      '  若确实需要 Tauri 专属能力（如 `Channel`），把它登记进本脚本的 ALLOWED 名单并写明理由。',
  );
  process.exit(1);
}

const allowedCount = ALLOWED.size;
const baselineCount = [...BASELINE.values()].reduce((n, s) => n + s.size, 0);
console.log(
  `✅ 没有绕过集中 Tauri 抽象的调用点` +
    `（${allowedCount} 个文件已登记例外 + ${baselineCount} 处 path/app 基线待迁移，均不许新增）。`,
);
