#!/usr/bin/env node
/**
 * `preinstall` 守卫 —— plan 076 S1.8 / 风险 R1。
 *
 * ## 为什么需要它
 *
 * 根 `package.json` 原本是 `"preinstall": "node scripts/check-build-env.mjs"`。
 * 那个脚本在 Windows 上会检查**当前目录**是不是 OneDrive / UNC / 投影文件系统
 * （因为 yarn v1 的 workspace 软链接在这种 FS 上会炸）。而 `scripts/` 目录
 * **不在发布 tarball 内** ⇒ 如果这份 `package.json` 被带到一个不含 `scripts/`
 * 的环境里，`preinstall` 会因为「脚本不存在」而**直接安装失败**。
 *
 * 现状是根包 `private: true`（npm 拒发 private 包）⇒ 理论上它永远不会被装到
 * 消费者机器上。但「理论上」不是「结构上」——
 * 本守卫把这条前提变成**结构保证**：
 *
 *   - 找不到 `scripts/check-build-env.mjs` ⇒ **静默跳过**（exit 0），不失败；
 *   - 找得到 ⇒ 照常跑检查（仓库内的开发/打包体验不变）。
 *
 * ⭐ 另外，`@clawdao/clawdao`（真正发布的包）**不带任何生命周期脚本** ——
 *   这条由 `scripts/audit/npm-package-self-contained.mjs` 守卫（验收 A10）。
 *
 * 用法：node scripts/preinstall-guard.mjs
 */

import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK_SCRIPT = join(HERE, 'check-build-env.mjs');

if (!existsSync(CHECK_SCRIPT)) {
  // 不在仓库里（例如这个 package.json 被当作普通依赖安装）⇒ 不做任何事，也不失败。
  process.exit(0);
}

const r = spawnSync(process.execPath, [CHECK_SCRIPT], { stdio: 'inherit', cwd: resolve(HERE, '..') });
process.exit(r.status ?? 0);
