/**
 * scripts/lib/bundle-selfcontained.mjs — 「自包含 bundle」构建器（v1.0.34 plan 096 W3/W4）
 *
 * ## 背景
 *
 * 打包版 .app 里**没有任何 node_modules**（`find /Applications/ClawDao.app
 * -name node_modules` 为空）。凡是产物里有裸 `import 'ws'` 这类**外部依赖**，
 * 运行期必然 `ERR_MODULE_NOT_FOUND`。
 *
 * ⚠️ 本机 bun 的 **auto-install** 会从 `~/.bun/install/cache`（或 npm 现取）
 * 兜底 ⇒ 本机"能跑"是假象：首次运行要联网、慢、往用户家目录写东西、
 * 行为不确定 ⇒ 生产必须**零外部依赖**。
 *
 * ## 这个库做什么
 *
 * 1. 用 esbuild 把入口打成**单文件 ESM bundle**（依赖全部内联）。
 * 2. **自证**（构建失败即报错，不靠"看产物像不像对"）：
 *    - 产物**不允许**任何非内置的 external import；
 *    - `requireInputs` 指定的**全部**输入文件必须进包
 *      （防「动态 import 的东西没进包」这类静默事故）。
 *
 * ## ⚠️ `--conditions=bun` 是必须的，不是可选
 *
 * esbuild 会**压平条件导出**（package.json `exports` map）。
 * `crossws` 有 `bun` / `node` 两套 adapter，node 版带运行期守卫：
 *
 * ```js
 * if ("Deno" in globalThis || "Bun" in globalThis)
 *   throw new Error("[crossws] Using Node.js adapter in an incompatible environment.");
 * ```
 *
 * 不带 `--conditions=bun` ⇒ 打包时选了 node adapter ⇒ 在 bun 上直接炸。
 * ⇒ 条件必须与**真实运行时**一致。
 */

import { build } from 'esbuild';
import { builtinModules } from 'node:module';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
]);

/**
 * @param {object} opts
 * @param {string} opts.entry            入口文件（绝对路径）
 * @param {string} opts.outfile          产物路径（绝对路径）
 * @param {string} [opts.label]          日志标签
 * @param {string[]} [opts.conditions]   解析条件（默认 ['bun']）
 * @param {string[]} [opts.requireInputs] 必须出现在 metafile 里的输入（路径后缀）
 * @param {Record<string,string>} [opts.define]
 */
export async function bundleSelfContained({
  entry,
  outfile,
  label = 'bundle',
  conditions = ['bun'],
  requireInputs = [],
  define = {},
}) {
  if (!existsSync(entry)) {
    throw new Error(`[${label}] entry not found: ${entry}`);
  }
  mkdirSync(dirname(outfile), { recursive: true });

  const result = await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    conditions,
    metafile: true,
    legalComments: 'none',
    sourcemap: false,
    define,
    logLevel: 'warning',
  });

  const meta = result.metafile;

  // ── 自证 1：指定输入必须全部进包 ─────────────────────────────────
  const bundledInputs = Object.keys(meta.inputs).map((k) => k.split('\\').join('/'));
  const missing = requireInputs.filter(
    (req) => !bundledInputs.some((i) => i.endsWith(req))
  );
  if (missing.length > 0) {
    throw new Error(
      `[${label}] ❌ 以下输入没有进包: ${missing.join(', ')}\n` +
        `        ⇒ 大概率是源码用了**计算型** dynamic import（打包器无法静态分析）。`
    );
  }

  // ── 自证 2：不允许非内置外部依赖 ─────────────────────────────────
  const externals = Object.values(meta.outputs)
    .flatMap((o) => o.imports)
    .filter((i) => i.external)
    .map((i) => i.path);
  const nonBuiltin = [...new Set(externals)].filter((p) => !BUILTINS.has(p));
  if (nonBuiltin.length > 0) {
    throw new Error(
      `[${label}] ❌ 产物仍有非内置外部依赖: ${nonBuiltin.join(', ')}\n` +
        `        ⇒ 生产 .app 里没有 node_modules，非内置外部依赖必然运行期炸。`
    );
  }

  const sizeKb = (statSync(outfile).size / 1024).toFixed(0);
  return {
    outfile,
    bytes: statSync(outfile).size,
    sizeKb,
    inputs: bundledInputs.length,
    requireInputsOk: requireInputs.length,
  };
}

/**
 * `ws` 的两个**可选**原生加速器开关。
 *
 * 本仓没装 `bufferutil` / `utf-8-validate` ⇒ esbuild 会把它们留成**外部
 * require**（产物里残留运行期可能找不到的裸 specifier）。ws 自己用
 * try/catch 包着（失败就退纯 JS 回退），所以不致命；但我们要的是**零外部
 * 依赖**的干净产物 ⇒ 直接 define 掉这两个开关。
 *
 * ⚠️ 两个开关名**不一样**（ws 自己的坑）：
 *   - `WS_NO_BUFFER_UTIL`    → ws/lib/buffer-util.js
 *   - `WS_NO_UTF_8_VALIDATE` → ws/lib/validation.js（注意是 UTF_8_VALIDATE）
 */
export const WS_OPTIONAL_NATIVE_OFF = {
  'process.env.WS_NO_BUFFER_UTIL': '"1"',
  'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
};
