'use strict';

/**
 * workspace-globs.cjs —— 展开根 `package.json` 的 `workspaces`（**唯一实现**）。
 *
 * ## 为什么需要它（2026-12-13 真机事故）
 *
 * `workspaces` 从通配（`packages/*`）改成**显式列表**（plan 191：把
 * `packages/clawdao` 摘出去，否则 yarn 会顺着 `node_modules` 符号链接剪掉
 * bun 的生产依赖树）之后，`yarn release` 当场崩在 preflight：
 *
 *   Error: EISDIR: illegal operation on a directory, read
 *       at scripts/preflight-build.mjs:105
 *
 * 原因：preflight 与 clean-workspaces 各自有一份 `expandWorkspace()`，都是
 * 「没有 `*` 就原样返回」⇒ 显式条目的返回值是**目录**，调用方却把它当
 * package.json 去 `readFileSync` ⇒ EISDIR。
 *
 * 两份实现、同一种盲区 —— 所以这里收敛成一份，两处都只用它。
 *
 * ## 契约
 *
 * - 通配（`apps/*`）：只列**带 `package.json` 的直接子目录**。
 * - 显式（`packages/web`）：目录存在且带 `package.json` 才算；否则跳过
 *   （不抛错 —— 缺目录是「还没装/已删除」，不是清单写错）。
 * - 支持 yarn 的两种写法：`workspaces: [...]` 与 `workspaces: { packages: [...] }`。
 * - 返回**绝对路径**；顺序 = 清单顺序 × 目录字典序（确定性）。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 读出清单里的 globs（数组形式 / `{ packages }` 对象形式都认）。 */
function readWorkspaceGlobs(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  let workspaces;
  try {
    workspaces = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).workspaces;
  } catch {
    return [];
  }
  const globs = Array.isArray(workspaces)
    ? workspaces
    : workspaces && Array.isArray(workspaces.packages)
      ? workspaces.packages
      : [];
  return globs.filter((g) => typeof g === 'string');
}

/**
 * 展开成 workspace **目录**的绝对路径。
 *
 * @param {string} rootDir 仓库根（含 package.json 的那一层）
 * @param {string[]} [globs] 省略则读 `rootDir/package.json`
 * @returns {string[]}
 */
function expandWorkspaceDirs(rootDir, globs = readWorkspaceGlobs(rootDir)) {
  const dirs = [];
  for (const glob of globs) {
    if (!glob.includes('*')) {
      const abs = path.resolve(rootDir, glob);
      if (fs.existsSync(path.join(abs, 'package.json'))) dirs.push(abs);
      continue;
    }
    // 本仓的实际用法只有单个尾段通配（`apps/*` / `packages/*`）：
    // 前缀是 `*` 之前的部分，命中项是它的直接子目录。
    const [prefix] = glob.split('*');
    const parent = path.resolve(rootDir, prefix);
    if (!fs.existsSync(parent)) continue;
    for (const name of fs.readdirSync(parent)) {
      const abs = path.join(parent, name);
      try {
        if (!fs.statSync(abs).isDirectory()) continue;
      } catch {
        continue;
      }
      if (fs.existsSync(path.join(abs, 'package.json'))) dirs.push(abs);
    }
  }
  return dirs;
}

/**
 * 展开成 workspace **package.json** 的绝对路径（给 preflight / clean 用）。
 *
 * ⚠️ 显式条目必须补上 `/package.json` —— 这正是 EISDIR 事故的修法。
 */
function expandWorkspacePkgJsons(rootDir, globs) {
  return expandWorkspaceDirs(rootDir, globs).map((dir) => path.join(dir, 'package.json'));
}

module.exports = { readWorkspaceGlobs, expandWorkspaceDirs, expandWorkspacePkgJsons };
