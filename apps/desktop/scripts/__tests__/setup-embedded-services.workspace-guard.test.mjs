#!/usr/bin/env node
/**
 * `assertServiceNotYarnWorkspace()` 的行为守卫（plan 191）。
 *
 * 这是**第二道门**：即使有人把根 `workspaces` 改回 `packages/*` 通配，
 * `setup-embedded-services` 也必须在做任何安装之前直接失败，而不是让
 * 「判据收紧 + 自愈」（`cc570caa`）把问题盖过去 —— 自愈只是让构建能过，
 * 没解决「yarn 拥有这棵树」这件事（每次 `yarn install` 仍会毁树）。
 *
 * 判据与生产代码共用同一份实现（`listYarnWorkspaceDirs` /
 * `isServiceYarnWorkspaceMember`），测试只负责喂不同的清单形状。
 */

import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const {
  isServiceYarnWorkspaceMember,
  assertServiceNotYarnWorkspace,
  listYarnWorkspaceDirs,
} = require('../ci/setup-embedded-services.cjs');

let root;

/** 造一个假仓库根：`root/package.json` + 若干带 package.json 的目录。 */
function makeRepo(workspaces, dirs) {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ private: true, workspaces }, null, 2));
  for (const rel of dirs) {
    const abs = path.join(root, rel);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, 'package.json'), JSON.stringify({ name: rel.replace(/\//g, '-') }));
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-guard-'));
});

after(() => {
  // 临时目录交给系统清理，避免在这里递归删错路径。
});

describe('listYarnWorkspaceDirs / isServiceYarnWorkspaceMember', () => {
  it('显式列表与通配都按「目录里有 package.json」判定', () => {
    makeRepo(['apps/*', 'packages/agent-sdk'], ['apps/desktop', 'packages/agent-sdk', 'packages/no-pkg']);
    fs.rmSync(path.join(root, 'packages', 'no-pkg', 'package.json')); // 目录存在但没有 package.json

    const dirs = listYarnWorkspaceDirs(root).map((d) => path.relative(root, d)).sort();
    assert.deepEqual(dirs, ['apps/desktop', 'packages/agent-sdk']);
  });

  it('非成员：不认为是 workspace，且断言放行（不抛错）', () => {
    makeRepo(['apps/*', 'packages/agent-sdk'], ['apps/desktop', 'packages/agent-sdk', 'packages/clawdao']);

    const serviceDir = path.join(root, 'packages', 'clawdao');
    assert.equal(isServiceYarnWorkspaceMember(serviceDir, root), false);
    assert.doesNotThrow(() => assertServiceNotYarnWorkspace(serviceDir, root));
  });

  it('🔒 事故配置：`packages/*` 通配命中服务目录 ⇒ 断言必须抛错', () => {
    // 变异自证：这就是 2026-12-13 之前的根 workspaces 写法。
    makeRepo(['apps/*', 'packages/*'], ['apps/desktop', 'packages/clawdao']);

    const serviceDir = path.join(root, 'packages', 'clawdao');
    assert.equal(isServiceYarnWorkspaceMember(serviceDir, root), true);
    assert.throws(
      () => assertServiceNotYarnWorkspace(serviceDir, root),
      (err) => {
        assert.match(err.message, /workspaces/);
        assert.match(err.message, /191/);
        assert.match(err.message, /deps\/node_modules/);
        return true;
      },
    );
  });

  it('显式列表点名服务目录也一样要拦（换个写法不构成豁免）', () => {
    makeRepo(['apps/*', 'packages/agent-sdk', 'packages/clawdao'], [
      'apps/desktop',
      'packages/agent-sdk',
      'packages/clawdao',
    ]);
    assert.throws(() => assertServiceNotYarnWorkspace(path.join(root, 'packages', 'clawdao'), root));
  });

  it('路径归一：`./`、尾斜杠、重复分隔符都不影响判定', () => {
    makeRepo(['apps/*', 'packages/*'], ['packages/clawdao']);
    const weird = path.join(root, 'packages', 'clawdao') + path.sep;
    assert.equal(isServiceYarnWorkspaceMember(weird, root), true);
    assert.equal(isServiceYarnWorkspaceMember(path.join(root, '.', 'packages', 'clawdao'), root), true);
  });

  it('没有 workspaces 字段 / package.json 不存在 ⇒ 视为非成员（不抛错）', () => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'x' }));
    const serviceDir = path.join(root, 'packages', 'clawdao');
    fs.mkdirSync(serviceDir, { recursive: true });
    assert.deepEqual(listYarnWorkspaceDirs(root), []);
    assert.doesNotThrow(() => assertServiceNotYarnWorkspace(serviceDir, root));

    const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-guard-empty-'));
    assert.deepEqual(listYarnWorkspaceDirs(emptyRoot), []);
  });

  it('支持 `workspaces.packages` 的写法（yarn 也接受对象形式）', () => {
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ private: true, workspaces: { packages: ['packages/*'] } }),
    );
    fs.mkdirSync(path.join(root, 'packages', 'clawdao'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', 'clawdao', 'package.json'), '{}');
    assert.equal(isServiceYarnWorkspaceMember(path.join(root, 'packages', 'clawdao'), root), true);
  });
});
