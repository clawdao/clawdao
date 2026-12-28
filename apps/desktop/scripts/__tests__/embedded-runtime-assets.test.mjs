import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, beforeEach, describe, it } from 'node:test';

import { stageBundledRuntimeAssets, listBundledRuntimeAssets } from '../lib/embedded-runtime-assets.cjs';
import { stripComments } from './helpers/strip-comments.mjs';

// 仓库根（本文件在 apps/desktop/scripts/__tests__/ 下）。
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const WASM_REL = 'deps/node_modules/@silvia-odwyer/photon-node/photon_rs_bg.wasm';

let serviceDir;

beforeEach(() => {
  serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedded-runtime-assets-'));
});

after(() => {
  // 临时目录由系统清理；这里不递归删，避免误删。
});

describe('stageBundledRuntimeAssets', () => {
  it('把图片处理引擎的 wasm 放到 launcher 同目录（bin/）', () => {
    const src = path.join(serviceDir, WASM_REL);
    fs.mkdirSync(path.dirname(src), { recursive: true });
    fs.writeFileSync(src, 'wasm-bytes');

    const result = stageBundledRuntimeAssets(serviceDir);

    assert.deepEqual(result, { staged: ['image-engine-wasm'], missing: [] });
    const target = path.join(serviceDir, 'bin', 'photon_rs_bg.wasm');
    assert.equal(fs.readFileSync(target, 'utf8'), 'wasm-bytes');
  });

  it('源文件缺失时让构建失败（缺资源 = 产物必坏）', () => {
    assert.throws(
      () => stageBundledRuntimeAssets(serviceDir),
      /image-engine-wasm/,
    );
  });

  it('required=false 时只报告缺失，不抛错', () => {
    const result = stageBundledRuntimeAssets(serviceDir, { required: false });
    assert.deepEqual(result, { staged: [], missing: ['image-engine-wasm'] });
  });

  it('deps 被裁剪、只剩顶层 node_modules 时仍能找到源文件', () => {
    const src = path.join(serviceDir, 'node_modules', '@silvia-odwyer', 'photon-node', 'photon_rs_bg.wasm');
    fs.mkdirSync(path.dirname(src), { recursive: true });
    fs.writeFileSync(src, 'hoisted');

    const result = stageBundledRuntimeAssets(serviceDir);

    assert.equal(result.missing.length, 0);
    assert.equal(fs.readFileSync(path.join(serviceDir, 'bin', 'photon_rs_bg.wasm'), 'utf8'), 'hoisted');
  });
});

describe('清单与 SDK 查找位保持一致', () => {
  it('每条资源都落在 bin/（= 捆绑 bun 所在目录 = SDK 的回退查找位）', () => {
    for (const asset of listBundledRuntimeAssets()) {
      assert.equal(path.dirname(asset.target), 'bin', `${asset.id} 必须放在 bin/ 下`);
    }
  });

  it('SDK 的图片引擎仍按「可执行文件同目录」回退查找 wasm', () => {
    // 量具读的是**真实 SDK 文件**：上游若改了查找位，本测试会变红，
    // 提醒同步调整清单里的 target（而不是让安装包悄悄再丢一次图片）。
    const photonJs = path.join(
      REPO_ROOT, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'utils', 'photon.js',
    );
    assert.ok(fs.existsSync(photonJs), `找不到 SDK 文件：${photonJs}`);
    const code = stripComments(fs.readFileSync(photonJs, 'utf8'));
    assert.match(code, /path\.join\(execDir,\s*WASM_FILENAME\)/);
    const execDirSource = code.match(/execDir\s*=\s*path\.dirname\(([^)]+)\)/);
    assert.ok(execDirSource, 'SDK 应从某个路径推导 execDir');
    assert.equal(execDirSource[1], 'process.execPath');
  });
});

describe('构建流水线接线', () => {
  it('编译产物之后、裁剪依赖之前调用 stageBundledRuntimeAssets', () => {
    const script = path.join(REPO_ROOT, 'apps', 'desktop', 'scripts', 'ci', 'setup-embedded-services.cjs');
    const code = stripComments(fs.readFileSync(script, 'utf8'));
    const compile = code.indexOf('setupServiceSource(service);');
    const stage = code.indexOf('stageBundledRuntimeAssets(service.dir)');
    const dropDeps = code.indexOf('dropDepsForProductionBundleStep(service);');
    assert.ok(compile >= 0, '找不到 setupServiceSource(service)');
    assert.ok(stage > compile, 'stageBundledRuntimeAssets 必须在编译产物之后调用');
    assert.ok(dropDeps > stage, 'stageBundledRuntimeAssets 必须在 dropDepsForProductionBundleStep 之前调用');
    assert.ok(code.includes("require('../lib/embedded-runtime-assets.cjs')"));
  });
});
