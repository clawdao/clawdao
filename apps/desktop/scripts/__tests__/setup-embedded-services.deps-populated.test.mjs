#!/usr/bin/env node
/**
 * `deps/` 依赖树「是否真的装好」的判据守卫。
 *
 * ## 锁住的真机事故（2026-12-13，v1.0.39 发版构建）
 *
 * `yarn build` → `build-desktop.mjs`：
 *
 *   1. Step 1 先跑 `yarn install`；
 *   2. Step 3 才跑 `setup-embedded-services.cjs`（bun install + launcher bundle）。
 *
 * yarn v1 把 `packages/clawdao` 当 workspace 管理它的 `node_modules/`，
 * 而那是一个指向 `deps/node_modules/` 的符号链接 ⇒ yarn **顺着链接写进去**，
 * 按根 store 的 hoist 结果裁剪整棵树：根 `node_modules` 里已有同版本的包
 * 全被删掉，只剩与根版本冲突的少数包（实测 8 个声明依赖只剩 `pino@9.14.0`
 * 和它的两个传递依赖）。
 *
 * 旧判据是「**只要有一个**声明依赖的目录存在就算装好」⇒ 看到 `pino` 就跳过
 * `bun install` ⇒ `bun build` 用残树、plan 189 的
 * `photon_rs_bg.wasm`（pi-coding-agent 的传递依赖）随被删的包一起消失
 * ⇒ 构建死在 `stageBundledRuntimeAssets()`，而报错只说「请重新安装依赖」，
 * 重装又会被下一次 `yarn install` 再抹掉。
 *
 * 现判据：**每一个**声明的直接依赖都必须在顶层存在。根依赖在 bun 的
 * hoisted linker 下必然落顶层（版本冲突只会让*传递*依赖嵌套），所以不会误报；
 * 万一误报，代价只是一次重装（慢）；漏报的代价是坏产物。
 */

import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { isDepsPopulated, findMissingDeclaredDeps } = require('../ci/setup-embedded-services.cjs');

// 与 `packages/clawdao/deps/package.json`（生产清单）同形：一个作用域包 +
// 几个裸包，覆盖两种 on-disk 布局。
const DECLARED = {
  '@earendil-works/pi-coding-agent': '1.3.0',
  croner: '^10.0.1',
  hono: '^4.7.11',
  pino: '^9.6.0',
  zod: '^4.4.3',
};

let root;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'deps-populated-'));
});

after(() => {
  // 临时目录交给系统清理，避免在这里递归删错路径。
});

/** 在 node_modules 下造出某个包目录（`@scope/name` 会被展开成两段）。 */
function touchPackage(nmPath, name) {
  const pkgDir = path.join(nmPath, ...name.split('/'));
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), '{"name":"' + name + '"}');
  return pkgDir;
}

/** 造一棵「bun 装好的」完整树。 */
function makeCompleteTree() {
  const nmPath = path.join(root, 'deps', 'node_modules');
  fs.mkdirSync(nmPath, { recursive: true });
  for (const name of Object.keys(DECLARED)) touchPackage(nmPath, name);
  return nmPath;
}

describe('findMissingDeclaredDeps / isDepsPopulated', () => {
  it('整棵树完整时判为已装好', () => {
    const nmPath = makeCompleteTree();
    assert.deepEqual(findMissingDeclaredDeps(nmPath, DECLARED), []);
    assert.equal(isDepsPopulated(nmPath, DECLARED), true);
  });

  it('🔒 事故回归：yarn 改写后只剩 pino（+ 传递依赖）时必须判为不完整', () => {
    // 复刻真机现场：根 store 已满足的包被删掉，只剩与根版本冲突的 pino。
    const nmPath = path.join(root, 'deps', 'node_modules');
    fs.mkdirSync(nmPath, { recursive: true });
    touchPackage(nmPath, 'pino');
    touchPackage(nmPath, 'pino-abstract-transport'); // 传递依赖
    touchPackage(nmPath, 'thread-stream');

    // 旧判据（任一个存在即通过）会在这里放行 —— 这正是事故本身。
    assert.equal(isDepsPopulated(nmPath, DECLARED), false);
    assert.deepEqual(findMissingDeclaredDeps(nmPath, DECLARED).sort(), [
      '@earendil-works/pi-coding-agent',
      'croner',
      'hono',
      'zod',
    ]);
  });

  it('每一个声明依赖都是判据：删掉任何一个都不通过（变异自证）', () => {
    const nmPath = makeCompleteTree();
    for (const name of Object.keys(DECLARED)) {
      const pkgDir = path.join(nmPath, ...name.split('/'));
      const moved = `${pkgDir}.moved`;
      fs.renameSync(pkgDir, moved);
      try {
        assert.equal(
          isDepsPopulated(nmPath, DECLARED),
          false,
          `缺少 ${name} 时不得判为已装好`,
        );
        assert.deepEqual(findMissingDeclaredDeps(nmPath, DECLARED), [name]);
      } finally {
        fs.renameSync(moved, pkgDir);
      }
    }
    // 还原后必须重新变绿，证明上面的红不是环境问题。
    assert.equal(isDepsPopulated(nmPath, DECLARED), true);
  });

  it('目录不存在 / 是空目录：判为未装，并列出全部声明依赖', () => {
    const missingPath = path.join(root, 'deps', 'node_modules');
    assert.equal(isDepsPopulated(missingPath, DECLARED), false);
    assert.deepEqual(findMissingDeclaredDeps(missingPath, DECLARED).sort(), Object.keys(DECLARED).sort());

    fs.mkdirSync(missingPath, { recursive: true });
    assert.equal(isDepsPopulated(missingPath, DECLARED), false);
    assert.deepEqual(findMissingDeclaredDeps(missingPath, DECLARED).sort(), Object.keys(DECLARED).sort());
  });

  it('node_modules 是个文件不是目录时也判为未装', () => {
    const nmPath = path.join(root, 'deps', 'node_modules');
    fs.mkdirSync(path.dirname(nmPath), { recursive: true });
    fs.writeFileSync(nmPath, 'not a directory');
    assert.equal(isDepsPopulated(nmPath, DECLARED), false);
  });

  it('作用域包只看 node_modules/@scope/name，不因 @scope 父目录存在就放行', () => {
    const nmPath = path.join(root, 'deps', 'node_modules');
    fs.mkdirSync(path.join(nmPath, '@earendil-works'), { recursive: true });
    // 其它裸包都造好，只差作用域包本体。
    for (const name of Object.keys(DECLARED)) {
      if (name.startsWith('@')) continue;
      touchPackage(nmPath, name);
    }
    assert.deepEqual(findMissingDeclaredDeps(nmPath, DECLARED), [
      '@earendil-works/pi-coding-agent',
    ]);
  });

  it('没有声明依赖时视为已装（install 是 no-op）', () => {
    const nmPath = path.join(root, 'deps', 'node_modules');
    fs.mkdirSync(nmPath, { recursive: true });
    assert.deepEqual(findMissingDeclaredDeps(nmPath, {}), []);
    assert.equal(isDepsPopulated(nmPath, {}), true);
  });
});
