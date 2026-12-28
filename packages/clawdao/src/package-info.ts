/**
 * **包身份事实** —— 包根 + 本库版本的**唯一**实现。
 *
 * ## 为什么单独一个模块
 *
 * 「这个包是什么、在哪、什么版本」原先有三份实现：
 * - `server/schema.ts` —— `resolvePackageRoot()`（向上找 `manifest.json`）
 * - `server/commands/host-info.ts` —— `getAppVersion()`（读 package.json）
 * - `cli/index.ts` —— ⭐ **把版本号写死**成 `'1.0.34'`
 *
 * ⇒ 写死那一份从 v1.0.35 到 v1.0.37 一直没更新 ⇒ `clawdao version`
 *   报的是**三个版本之前**的号（npm 消费者看到的是「装了个 1.0.37，CLI 说 1.0.34」）。
 *
 * ⇒ 现在只有这一份实现：**版本号从本库自己的 package.json 读**
 *   ⇒ 代码与库版本永远一致，不存在偏差（也就不需要谁记得手动改）。
 *
 * ## ⭐ 库版本 ≠ 桌面应用版本（两个不同的东西，别混）
 *
 * | 东西 | 版本号来源 | 谁在用 |
 * |---|---|---|
 * | 桌面应用（Tauri 壳） | Rust `CARGO_PKG_VERSION`（`Cargo.toml`，由 `scripts/sync-version.mjs` 同步） | 「关于」面板、更新检查 |
 * | 本库（`@clawdao/clawdao`） | **本文件**读的 package.json `version` | `clawdao version`、CLI 的 `--json`、sidecar 的 `get_app_version` |
 *
 * 正式发版时两者一致；灰度（`-rcN`）期间按既有约定**只有前者**带 rc 后缀
 * （root/desktop/tauri/cargo 四个位置），本库版本保持纯 x.y.z。
 *
 * ## 为什么包根不能写死层级
 *
 * 本包有**三种形态**，模块所在位置完全不同：
 * - **源码形态**（dev + CLI 入口）：`<root>/src/...` ⇒ 根在上一级
 * - **打包形态**（prod）：`<root>/bin/launcher.js`（bundle）⇒ 根也在上一级
 * - **npm 安装形态**：`<node_modules>/@clawdao/clawdao/` ⇒ 同上
 *
 * ⇒ 用「marker 向上找」：`manifest.json` 是**包自己的描述文件**，只有包根有它
 *   ⇒ 三种形态都对。写死层级就会「一边对一边错」，而错的那边 = 消费者机器。
 */

import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

/**
 * ⭐ 定位包根 —— 「向上找带 `manifest.json` 的那一层」。
 *
 * @returns 包根目录（`packages/clawdao/` 或 npm 安装目录）。
 */
export function resolvePackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  let dir = here;
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'manifest.json'))) return dir;
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  // 兜底：本模块在 `src/`（源码形态）或被打进 `bin/`（打包形态）⇒ 上一级就是包根。
  return resolve(here, '..');
}

/**
 * 本库自身的版本号 —— 读**包根 package.json** 的 `version`。
 *
 * ⭐ 代码里**不许**再出现写死的版本号 —— 一律走这里 ⇒ 不存在偏差。
 *
 * @returns `x.y.z`（或 `x.y.z-rcN`）形状的版本号；
 *   读不到 ⇒ `'0.0.0'`（与 `host-info` 的口径一致：`0.0.0` 一律被当成
 *   「**没读到**」，不是版本号）。
 */
export function getPackageVersion(): string {
  const pkgPath = join(resolvePackageRoot(), 'package.json');
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version.length > 0) return pkg.version;
  } catch {
    /* 读不动 ⇒ 下面兜底 */
  }
  return '0.0.0';
}
