#!/usr/bin/env node
/**
 * `scripts/lib/workspace-globs.cjs` 的守卫 —— 以及「不许再长出第二份展开实现」。
 *
 * ## 锁住的事故（2026-12-13，`yarn release`）
 *
 * plan 191 把根 `workspaces` 从通配（`packages/*`）改成**显式列表**（把
 * `packages/clawdao` 摘出去）之后，`yarn release` 立刻崩在 preflight：
 *
 *   Error: EISDIR: illegal operation on a directory, read
 *       at scripts/preflight-build.mjs:105
 *
 * 真因：preflight 与 clean-workspaces 各自有一份 `expandWorkspace()`，
 * 写法都是 `if (!glob.includes('*')) return [glob];` —— 显式条目返回的是
 * **目录**，调用方却把它当 package.json 去 `readFileSync` ⇒ EISDIR。
 * 三份实现（preflight / clean / setup-embedded-services）各自漂移，谁都没覆盖
 * 「显式条目」这一形状 ⇒ 收敛成 `scripts/lib/workspace-globs.cjs` 一份。
 *
 * ## 为什么这个测试住在 apps/desktop/scripts/__tests__/
 *
 * 根 `scripts/` 没有接进任何测试 runner；这里（`node --test scripts/__tests__/*.test.mjs`）
 * 是 CI 唯一会跑 `node --test` 的地方 ⇒ 放这里才真的会被执行。
 */

import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stripComments } from './helpers/strip-comments.mjs';

const require = createRequire(import.meta.url);
const { readWorkspaceGlobs, expandWorkspaceDirs, expandWorkspacePkgJsons } = require(
  '../../../../scripts/lib/workspace-globs.cjs',
);

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

let root;

/** 造一个假仓库根：`package.json`（可带 workspaces）+ 若干包目录。 */
function makeRepo(workspaces, dirs, { withPkgJson = true } = {}) {
  const pkg = { private: true };
  if (workspaces !== undefined) pkg.workspaces = workspaces;
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2));
  for (const rel of dirs) {
    const abs = path.join(root, rel);
    fs.mkdirSync(abs, { recursive: true });
    if (withPkgJson) fs.writeFileSync(path.join(abs, 'package.json'), JSON.stringify({ name: rel }));
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-globs-'));
});

after(() => {
  // 临时目录交给系统清理。
});

describe('expandWorkspaceDirs / expandWorkspacePkgJsons', () => {
  it('🔒 事故回归：显式条目必须返回 package.json 路径，不是目录（EISDIR 防线）', () => {
    makeRepo(['apps/*', 'packages/web'], ['apps/desktop', 'packages/web']);

    const dirs = expandWorkspaceDirs(root).map((d) => path.relative(root, d)).sort();
    assert.deepEqual(dirs, ['apps/desktop', 'packages/web']);

    const pkgJsons = expandWorkspacePkgJsons(root);
    const rels = pkgJsons.map((p) => path.relative(root, p)).sort();
    assert.deepEqual(rels, ['apps/desktop/package.json', 'packages/web/package.json']);

    // 承重：每一条都必须**真的能当文件读**（旧实现这里会 EISDIR）。
    for (const p of pkgJsons) {
      assert.doesNotThrow(() => JSON.parse(fs.readFileSync(p, 'utf8')), `读不了 ${p}`);
    }
  });

  it('通配只收「带 package.json 的直接子目录」', () => {
    makeRepo(['packages/*'], ['packages/a', 'packages/b']);
    fs.mkdirSync(path.join(root, 'packages', 'no-pkg'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', 'not-a-dir'), 'file');

    const rels = expandWorkspaceDirs(root).map((d) => path.relative(root, d)).sort();
    assert.deepEqual(rels, ['packages/a', 'packages/b']);
  });

  it('显式条目缺目录 / 缺 package.json ⇒ 跳过而不是抛错', () => {
    makeRepo(['packages/web', 'packages/gone'], ['packages/web']);
    fs.mkdirSync(path.join(root, 'packages', 'empty'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ workspaces: ['packages/web', 'packages/gone', 'packages/empty'] }),
    );

    const rels = expandWorkspaceDirs(root).map((d) => path.relative(root, d)).sort();
    assert.deepEqual(rels, ['packages/web']);
  });

  it('支持 yarn 的对象写法 `workspaces: { packages: [...] }`', () => {
    makeRepo({ packages: ['packages/*'] }, ['packages/web']);
    assert.deepEqual(readWorkspaceGlobs(root), ['packages/*']);
    assert.deepEqual(
      expandWorkspaceDirs(root).map((d) => path.relative(root, d)),
      ['packages/web'],
    );
  });

  it('没有 workspaces 字段 / package.json 不存在 ⇒ 空数组（不抛错）', () => {
    makeRepo(undefined, []);
    assert.deepEqual(readWorkspaceGlobs(root), []);
    assert.deepEqual(expandWorkspaceDirs(root), []);

    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-globs-empty-'));
    assert.deepEqual(readWorkspaceGlobs(empty), []);
    assert.deepEqual(expandWorkspacePkgJsons(empty), []);
  });

  it('忽略非字符串条目（清单写坏时不让整个 preflight 崩）', () => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ workspaces: [null, 42, 'apps/*'] }));
    fs.mkdirSync(path.join(root, 'apps', 'desktop'), { recursive: true });
    fs.writeFileSync(path.join(root, 'apps', 'desktop', 'package.json'), '{}');
    assert.deepEqual(readWorkspaceGlobs(root), ['apps/*']);
    assert.deepEqual(
      expandWorkspaceDirs(root).map((d) => path.relative(root, d)),
      ['apps/desktop'],
    );
  });
});

describe('真实仓库 + 不许再长出第二份实现', () => {
  it('真实根 package.json：每个成员都能当文件读（preflight 的第一步就是这个）', () => {
    const pkgJsons = expandWorkspacePkgJsons(REPO_ROOT);
    assert.ok(pkgJsons.length >= 6, `只展开出 ${pkgJsons.length} 个成员`);
    for (const p of pkgJsons) {
      const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
      assert.equal(typeof pkg.name, 'string', `${p} 没有 name`);
    }
    // plan 191：clawdao 被摘出去了，不许出现在成员里。
    assert.ok(
      !pkgJsons.some((p) => path.relative(REPO_ROOT, p) === path.join('packages', 'clawdao', 'package.json')),
      'packages/clawdao 又回 workspaces 了（见 plan 191）',
    );
  });

  for (const rel of ['scripts/preflight-build.mjs', 'scripts/clean-workspaces.mjs']) {
    it(`${rel}：用共享展开器，且不许再自己写一份「没 * 就原样返回」`, () => {
      const abs = path.join(REPO_ROOT, rel);
      const code = stripComments(fs.readFileSync(abs, 'utf8'));
      assert.match(
        code,
        /from\s+['"]\.\/lib\/workspace-globs\.cjs['"]/,
        `${rel} 没有 import 共享展开器 —— 两份实现会再次漂移（EISDIR 事故）`,
      );
      assert.doesNotMatch(
        code,
        /!\s*\w+\.includes\(\s*['"]\*['"]\s*\)\s*\)\s*return\s*\[\s*\w+\s*\]/,
        `${rel} 里又出现了「没有 * 就把条目原样返回」的旧写法`,
      );
      assert.match(code, /expandWorkspacePkgJsons\(/, `${rel} 必须真的调用共享展开器`);
    });
  }
});
