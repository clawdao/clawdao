'use strict';

/**
 * embedded-runtime-assets.cjs — 把「编译产物运行时必须从磁盘读取、却无法被
 * 内联进 bundle」的资源，放到产物旁边。
 *
 * ## 为什么需要它
 *
 * `bin/launcher.js` 是 `bun build --target bun` 的产物，会把整张模块图内联。
 * 但有些依赖在**运行时**用 `fs.readFileSync` 读自己旁边的文件，典型就是
 * wasm。Bun 打包 CJS 模块时会把 `__dirname` **烘成构建机的绝对路径**，于是：
 *
 * ```
 * 打包机：/build/clawdao/packages/clawdao/deps/node_modules/<dep>/x.wasm   ← 烘进 launcher.js
 * 用户机：该路径不存在 ⇒ 读取 ENOENT ⇒ 依赖加载失败
 * ```
 *
 * 真机事故（2026-12，plan 189）：图片处理引擎的 wasm 就是这样丢的 ⇒ 安装包里
 * **所有图片**在进模型之前被替换成占位文字，而开发模式（非 bundle）完全正常，
 * 所以本地调试和单测都测不出来。
 *
 * ## 约定
 *
 * 依赖自己的回退查找位是「可执行文件同目录」——桌面形态下就是 `bin/`
 * （捆绑的 bun 就在那里）。所以这里统一把资源放到 `bin/` 下。
 *
 * 资源清单是**声明式**的：加新资源只扩表，不改流程。
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * 需要随编译产物一起落盘的运行时资源。
 * `sources` 按顺序找第一个存在的（相对 service 目录）；`target` 相对 service 目录。
 */
const RUNTIME_ASSETS = Object.freeze([
  {
    id: 'image-engine-wasm',
    sources: [
      'deps/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
      'node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm',
    ],
    target: 'bin/photon_rs_bg.wasm',
  },
]);

/**
 * 把清单里的资源放到产物旁边。
 *
 * @param {string} serviceDir service 根目录（含 `bin/` 与 `deps/`）
 * @param {object} [options]
 * @param {boolean} [options.required=true] 找不到源文件时是否抛错。
 *   构建流水线用 `true`（缺资源 = 产物必坏，应该在构建期就失败）。
 * @returns {{ staged: string[], missing: string[] }} 已落盘 / 缺失的资源 id
 */
function stageBundledRuntimeAssets(serviceDir, options = {}) {
  const required = options.required !== false;
  const staged = [];
  const missing = [];
  for (const asset of RUNTIME_ASSETS) {
    const source = asset.sources
      .map((rel) => path.join(serviceDir, rel))
      .find((candidate) => fs.existsSync(candidate));
    if (!source) {
      missing.push(asset.id);
      continue;
    }
    const target = path.join(serviceDir, asset.target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    staged.push(asset.id);
  }
  if (required && missing.length > 0) {
    throw new Error(
      `运行时资源缺失，无法生成可用的编译产物：${missing.join(', ')}。` +
        `请在 ${serviceDir} 重新安装依赖后重试（资源清单见 scripts/lib/embedded-runtime-assets.cjs）。`,
    );
  }
  return { staged, missing };
}

/** 供测试与守卫读取清单（只读副本）。 */
function listBundledRuntimeAssets() {
  return RUNTIME_ASSETS.map((asset) => ({
    id: asset.id,
    sources: [...asset.sources],
    target: asset.target,
  }));
}

module.exports = { stageBundledRuntimeAssets, listBundledRuntimeAssets };
