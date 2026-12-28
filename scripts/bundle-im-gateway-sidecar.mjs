#!/usr/bin/env node
/**
 * scripts/bundle-im-gateway-sidecar.mjs — 把 IM Gateway sidecar 打成自包含 bundle
 * （v1.0.34 plan 096 W3）
 *
 * 产物：`packages/im-gateway-generic/dist/bundle.mjs`
 *
 * 为什么必须有：生产 .app 的 `Resources/sidecars/im-gateway-generic/` 里
 * **只有 dist/**，全 app 范围没有任何 node_modules ⇒ tsc 产物
 * （`dist/index.js`，裸 `import 'ws'` / `'express'`）运行期必然
 * `ERR_MODULE_NOT_FOUND`。
 *
 * 由 `packages/im-gateway-generic` 的 `build` 脚本调用（`tsc && node
 * ../../scripts/bundle-im-gateway-sidecar.mjs`）⇒ 产物与 tsc 产物一起被
 * preflight 同步到 `src-tauri/resources/sidecars/im-gateway-generic/dist/`。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { bundleSelfContained, WS_OPTIONAL_NATIVE_OFF } from './lib/bundle-selfcontained.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = path.join(repoRoot, 'packages', 'im-gateway-generic');

const adaptersDir = path.join(pkgRoot, 'src', 'adapters');
// ⭐ 必须全部进包：老实现用**计算型** dynamic import
// `../adapters/${platform}.js` ⇒ 打包器无法静态分析 ⇒ **一个适配器都不进包**
// ⇒ 生产运行时报 `Cannot find module '../adapters/feishu.js'` 并静默退化成 stub。
const requireInputs = readdirSync(adaptersDir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
  .map((f) => `src/adapters/${f}`);

const res = await bundleSelfContained({
  entry: path.join(pkgRoot, 'src', 'index.ts'),
  outfile: path.join(pkgRoot, 'dist', 'bundle.mjs'),
  label: 'im-gateway',
  requireInputs,
  define: WS_OPTIONAL_NATIVE_OFF,
});

console.log(
  `[bundle-im-gateway] ✓ dist/bundle.mjs — ${res.requireInputsOk} adapters inlined, ` +
    `0 external imports, ${res.sizeKb} KB`
);
