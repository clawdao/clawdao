#!/usr/bin/env node
/**
 * scripts/bundle-server-runtime.mjs — 把 模块总线打成自包含 bundle
 * （v1.0.34 plan 096 W4）
 *
 * 产物：`apps/desktop/src-tauri/resources/server-runtime/run.mjs`
 *
 * ## 为什么必须有
 *
 * IM 侧链路里，**出站方向**（ClawDao → IM）必须经过 模块总线：
 *
 * ```text
 * web → invoke('send_module_event') → Rust DaoBus → ws://127.0.0.1:18790/ws
 *     → sidecar → IM 平台
 * ```
 *
 * 18790 = `@proj-airi/server-runtime` 的端口。而 `lib.rs` 原本的注释写着
 * 「production 当前不打包 server-runtime，预期 None」⇒ **打包版根本没有总线**
 * ⇒ IM 能收消息（sidecar stdout 那条路）但**回不回得去**。
 *
 * ⇒ 本轮把它打进 .app，由 Rust 用**同一个** JS 运行时（打包 bun）拉起。
 *
 * ## ⚠️ `--conditions=bun` 必须带
 *
 * `crossws` 有 `bun` / `node` 两套 adapter，node 版带运行期守卫：
 *   `if ("Deno" in globalThis || "Bun" in globalThis) throw new Error(...)`
 * 不带条件 ⇒ 打包选了 node adapter ⇒ 在 bun 上直接炸：
 *   `[crossws] Using Node.js adapter in an incompatible environment.`
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { bundleSelfContained } from './lib/bundle-selfcontained.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const entry = path.join(
  repoRoot,
  'node_modules',
  '@proj-airi',
  'server-runtime',
  'dist',
  'bin',
  'run.mjs'
);
const outfile = path.join(
  repoRoot,
  'apps',
  'desktop',
  'src-tauri',
  'resources',
  'server-runtime',
  'run.mjs'
);

if (!existsSync(entry)) {
  console.error(
    `[bundle-server-runtime] ❌ 找不到 ${entry}\n` +
      `        ⇒ @proj-airi/server-runtime 没装（它是 packages/web 的依赖），先跑 yarn install。`
  );
  process.exit(1);
}

const res = await bundleSelfContained({
  entry,
  outfile,
  label: 'server-runtime',
  // 关键：与真实运行时（bun）对齐，否则 crossws 会选到 node adapter。
  conditions: ['bun'],
});

console.log(
  `[bundle-server-runtime] ✓ resources/server-runtime/run.mjs — ` +
    `0 external imports, ${res.sizeKb} KB`
);
