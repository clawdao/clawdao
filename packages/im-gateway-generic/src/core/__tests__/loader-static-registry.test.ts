/**
 * 适配器注册表的**形态守卫** —— v1.0.34 plan 096 W3。
 *
 * ── 为什么需要它（真实事故链）────────────────────────────────────────────
 *
 * 生产 .app 里的 IM sidecar 走**自包含 bundle**（零 node_modules）。而旧版
 * loader 用的是**计算型**动态 import：
 *
 * ```ts
 * await import(`../adapters/${platform}.js`)
 * ```
 *
 * 计算型 specifier **无法被静态分析** ⇒ 打包器**不会把任何适配器打进产物**
 * ⇒ 生产运行时报 `Cannot find module '../adapters/feishu.js'`，
 * 每个平台都**静默退化成 stub**（用户看不到任何报错，只是"连上了但没反应"）。
 *
 * 实测（隔离目录跑 bundle）复现过：
 * ```
 * [IMGateway] ❌ Failed to load adapter for platform: feishu — Cannot find module '../adapters/feishu.js'
 * ```
 *
 * ⚠️ 这个坑**单测抓不到**（单测跑的是 `src/`，不是 bundle），
 *    所以这里守的是**注册表本身**的形状：
 *    ① 每个已实现的适配器都必须登记（漏登记 = 静默 stub）；
 *    ② 每条登记都必须**真的能 import 成功**（不是空壳）。
 *
 * ⭐ 刻意**不扫源码找计算型 import**：读源码的守卫必须先剥注释，
 *    而 loader.ts 的注释里就写着那个"反面示例" ⇒ 正则/朴素匹配必然误报。
 *    真正的兜底在**构建期**：`scripts/bundle-im-gateway-sidecar.mjs` 用
 *    esbuild 的 metafile 断言「全部适配器都进了包」—— 那是结构级证据，
 *    没有注释误报问题。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { __adapterModules } from '../loader.js';

const here = dirname(fileURLToPath(import.meta.url));
const adaptersDir = join(here, '..', '..', 'adapters');

/** 已实现的适配器文件（不含 .d.ts）。 */
const adapterFiles = readdirSync(adaptersDir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
  .map((f) => f.replace(/\.ts$/, ''));

describe('loader — 静态适配器注册表', () => {
  it('每个已实现的适配器都已登记（漏登记 = 静默 stub）', () => {
    for (const name of adapterFiles) {
      assert.ok(
        name in __adapterModules,
        `适配器 ${name}.ts 未登记进 ADAPTER_MODULES ⇒ 生产 bundle 里会缺它，` +
          `运行时报 "Cannot find module '../adapters/${name}.js'" 并退化成 stub`
      );
    }
  });

  it('注册表里的每一条都能真的 import 成功', async () => {
    for (const [platform, loader] of Object.entries(__adapterModules)) {
      const mod = await loader();
      assert.ok(
        mod && typeof mod === 'object',
        `平台 ${platform} 的适配器模块加载结果不是对象`
      );
      assert.ok(
        mod.default,
        `平台 ${platform} 的适配器模块没有 default 导出`
      );
    }
  });

  it('未登记的平台走 stub（而不是抛异常）', async () => {
    const { loadAdapter } = await import('../loader.js');
    const adapter = await loadAdapter('this-platform-does-not-exist-anywhere');
    assert.ok(adapter, '未知平台应回退到 stubAdapter，而不是抛错');
    assert.equal(adapter.name, 'stub', '未知平台应回退到 stubAdapter');
  });
});
