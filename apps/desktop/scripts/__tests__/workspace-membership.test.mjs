#!/usr/bin/env node
/**
 * 「内嵌服务的依赖树**不归 yarn 管**」这条结构不变量的守卫。
 *
 * ## 为什么需要它（2026-12-13 真机事故，plan 189 §5 / plan 191）
 *
 * `packages/clawdao/node_modules` 是指向 `deps/node_modules/`（bun 按
 * `deps/bun.lock` 装的生产树）的符号链接。yarn v1 会把 workspace 的
 * `node_modules/` 当成自己管的目录，按根 store 的 hoist 结果做「精确清单 +
 * 删多余」⇒ **顺着链接把生产树剪成残树**（8 个声明依赖只剩 `pino` 与它的
 * 两个传递依赖），`photon_rs_bg.wasm` 随之消失，安装包里所有图片被丢。
 *
 * 结构修法：把 `packages/clawdao` 从根 `workspaces` 里摘出去（改成显式列表）。
 * 本文件守三件事：
 *
 *   ① `packages/clawdao` **不是** workspace 成员（摘出去这件事没被改回来）；
 *   ② `apps/*` 与**其它** `packages/*` **每一个**都是成员
 *      （显式列表最容易犯的错：新包漏登记 ⇒ 它的依赖静默不被安装）；
 *   ③ 两个 CI 工作流的 sidecar job **真的**调 `yarn setup:sidecar`
 *      （剥注释后匹配 —— 本仓已踩过「守卫读注释 ⇒ 恒绿」3 次）。
 *
 * ⚠️ 判据与生产代码共用**同一份** glob 展开逻辑（`listYarnWorkspaceDirs`），
 * 否则测试里的第二份实现会和真实行为漂移。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  listYarnWorkspaceDirs,
  isServiceYarnWorkspaceMember,
  NPM_CHANNEL_ONLY_DEPS,
} = require('../ci/setup-embedded-services.cjs');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const WORKSPACE_MEMBERS = new Set(listYarnWorkspaceDirs(REPO_ROOT));

/** 某个目录下所有带 package.json 的直接子目录（绝对路径）。 */
function childPackages(parentRel) {
  const parent = path.join(REPO_ROOT, parentRel);
  if (!fs.existsSync(parent)) return [];
  return fs
    .readdirSync(parent)
    .map((name) => path.join(parent, name))
    .filter((abs) => {
      try {
        return fs.statSync(abs).isDirectory() && fs.existsSync(path.join(abs, 'package.json'));
      } catch {
        return false;
      }
    });
}

/** 剥掉整行 YAML 注释（`#` 出现在行首空白之后）。 */
function stripYamlComments(src) {
  return src.replace(/^[ \t]*#.*$/gm, '');
}

describe('workspaces 成员集合（plan 191 的结构不变量）', () => {
  it('防空抽：真的解析出了成员（否则下面每一条断言都恒真）', () => {
    assert.ok(WORKSPACE_MEMBERS.size >= 6, `只解析出 ${WORKSPACE_MEMBERS.size} 个 workspace 成员`);
    assert.ok(isServiceYarnWorkspaceMember(path.join(REPO_ROOT, 'packages', 'web'), REPO_ROOT));
  });

  it('🔒 事故根因守卫：packages/clawdao **不许**是 yarn workspace 成员', () => {
    const serviceDir = path.join(REPO_ROOT, 'packages', 'clawdao');
    assert.equal(
      isServiceYarnWorkspaceMember(serviceDir, REPO_ROOT),
      false,
      'packages/clawdao 又在 workspaces 里了：yarn install 会顺着 node_modules 符号链接\n' +
        '剪掉 deps/node_modules（生产树）⇒ 安装包里的 wasm 等运行时资源消失。\n' +
        '见 docs/plans/v1/v1.0.39/191-sidecar-deps-not-yarn-managed.md',
    );
  });

  it('其它 package 一个都不能漏登记（显式列表的代价要由判据兜住）', () => {
    const missing = [];
    for (const rel of ['apps', 'packages']) {
      for (const abs of childPackages(rel)) {
        if (path.relative(REPO_ROOT, abs) === path.join('packages', 'clawdao')) continue;
        if (!WORKSPACE_MEMBERS.has(abs)) missing.push(path.relative(REPO_ROOT, abs));
      }
    }
    assert.deepEqual(
      missing,
      [],
      '这些包有 package.json 却不是 yarn workspace 成员 ⇒ 根 `yarn install` 不会装它们的依赖。\n' +
        '把它们加进根 package.json 的 workspaces（或确认它们真的不该装依赖）。',
    );
  });

  it('每个成员都真实存在且带 package.json（防止名单里留死路径）', () => {
    for (const abs of WORKSPACE_MEMBERS) {
      assert.ok(fs.existsSync(path.join(abs, 'package.json')), `workspace 成员不存在：${abs}`);
    }
  });
});

describe('CI 接线守卫：sidecar 依赖必须由自己的安装器装', () => {
  const WORKFLOWS = ['test.yml', 'windows-test.yml'];

  for (const file of WORKFLOWS) {
    it(`${file}：sidecar job 真的跑了 yarn setup:sidecar（剥注释后匹配）`, () => {
      const abs = path.join(REPO_ROOT, '.github', 'workflows', file);
      assert.ok(fs.existsSync(abs), `工作流不存在：${abs}`);

      const code = stripYamlComments(fs.readFileSync(abs, 'utf8'));
      assert.match(
        code,
        /run:\s*yarn\s+setup:sidecar/,
        `${file} 里没有 \`run: yarn setup:sidecar\` —— sidecar 的依赖没人装了。\n` +
          '（注释里写了不算：本判据先剥注释再匹配。）',
      );
      assert.match(
        code,
        /name:\s*Install sidecar deps/,
        `${file} 里找不到名字含 "Install sidecar deps" 的步骤 —— 接线可能被改名/删除。`,
      );
    });
  }
});

describe('canonical bun.lock 守卫（2026-12-18：plan 196 升级 pi 包忘了同步锁文件 ⇒ release 当场挂）', () => {
  const SERVICE_DIR = path.join(REPO_ROOT, 'packages', 'clawdao');

  /** `bun.lock` 是带尾逗号的文本 lockfile（JSONC 风味）⇒ 剥掉尾逗号再当 JSON 读。 */
  function readBunLock(abs) {
    const raw = fs.readFileSync(abs, 'utf8');
    return JSON.parse(raw.replace(/,(\s*[}\]])/g, '$1'));
  }

  it('packages/clawdao/bun.lock 的 workspace deps 与生产清单一致', () => {
    const srcPkg = JSON.parse(fs.readFileSync(path.join(SERVICE_DIR, 'package.json'), 'utf8'));
    const expected = { ...(srcPkg.dependencies || {}) };
    for (const dep of NPM_CHANNEL_ONLY_DEPS) delete expected[dep];

    const lock = readBunLock(path.join(SERVICE_DIR, 'bun.lock'));
    const actual = lock.workspaces?.['']?.dependencies ?? {};

    assert.deepEqual(
      actual,
      expected,
      'packages/clawdao/bun.lock 与 packages/clawdao/package.json 脱节 ⇒\n' +
        '`yarn release` → preflight → `bun install --production --frozen-lockfile`\n' +
        '会报 `lockfile had changes, but lockfile is frozen`。\n' +
        '改过 packages/clawdao/package.json 的依赖后，必须重生成 bun.lock —— 注意\n' +
        '它要对齐的是**生产清单**（去掉 ' +
        NPM_CHANNEL_ONLY_DEPS.join('/') +
        ' 这条 npm 渠道专用依赖），不是源 package.json 全量。',
    );
  });
});
