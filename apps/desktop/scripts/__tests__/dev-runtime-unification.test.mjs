/**
 * 「核心只有一条运行时」守卫（plan 076，2026-10-23）。
 *
 * ── 这条契约在守什么 ────────────────────────────────────────────────────
 *
 * ClawDao 的核心（agent-server sidecar）**是 Bun 应用**：`Bun.serve`（12 处）、
 * `Bun.spawn`（9 处）、`Bun.file`（3 处）、`import.meta.dir`。历史上 dev
 * 另开了一条「系统 node + `bin/launcher.node.js`」的运行时路径，于是：
 *
 *   - 要在 node 上跑就得长期 shim Bun API，每加一个 Bun API 就再炸一次；
 *   - 那条 node bundle **从未真正跑起来过** —— `src/server/launcher.ts` 的
 *     `isLauncherEntry()` 守卫用 `require('node:fs')`，而 esbuild 打成 ESM
 *     后 `require` 在 node 的 ESM 里必然抛
 *     `Dynamic require of "node:fs" is not supported` ⇒ 守卫恒 false ⇒
 *     `main()` 从不执行 ⇒ **进程静默退出 0** ⇒
 *     `agent-server failed health check (127.0.0.1:5291) within 15s`。
 *   - 那个「未公证 Bun 被 Gatekeeper attestation 卡住」的原始动机，
 *     已被 setup 脚本给 `bin/bun` 做 ad-hoc 签名化解 —— release 的 `.app`
 *     （**GUI 上下文**）用同一个捆绑 bun 起 sidecar 实测成功。
 *
 * ⇒ 三种形态（npm 包 / Tauri dev / Tauri release）现在**共用 bun**。
 *
 * ── 为什么是「剥注释再匹配」 ────────────────────────────────────────────
 *
 * 这条守卫的判据是**代码形状**（`cfg(dev)` / `launcher.node.js` 这些标识），
 * 而这些标识**必然出现在解释性注释里**（说明「为什么删掉了它」）。
 * ⇒ 必须先剥注释，否则守卫会被自己的文档说明绊倒 ⇒ 假红。
 * 反过来，剥注释后仍命中 ⇒ 那是真的还有代码在用它 ⇒ 真红。
 *
 * ── 判据清单 ────────────────────────────────────────────────────────────
 *
 *   G1 行为：`serviceStaleReason()` 不再要求 node bundle（真跑一次）。
 *   G2 静态：setup 脚本（剥注释）不再产 node bundle。
 *   G3 静态：Rust 的运行时解析函数体（剥注释）里没有 `cfg(dev)` 分支。
 *   G4 静态：全仓**代码**（剥注释，排除 docs/ 历史档案）不再引用 node bundle。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  listEmbeddedServices,
  serviceStaleReason,
} from '../lib/embedded-bundle-stale.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// scripts/__tests__ → scripts → apps/desktop
const DESKTOP_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');

/**
 * 剥掉 JS / Rust 源码里的注释，**用等长空格替换** ⇒ 偏移与行号不变。
 *
 * 为什么要处理字符串：注释符 `//` 与 `/*` 出现在字符串字面量里时不是注释。
 * 三个引号形态（`'` `"` `` ` ``）都要跟。
 *
 * ⚠️ Rust 的生命周期标注（`&'a str`）会让朴素的引号配对失配 —— 本守卫只对
 * **不含生命周期标注的文件**使用（Rust 那条判据另有专门实现，见下）。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < src.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 抽出 Rust 某个函数的**函数体**（大括号配对）。
 *
 * ⚠️ Rust 的字符串里有 `{}`，但 `resolve_runtime_paths` 的函数体里没有
 * 含花括号的字符串字面量；且本函数只在**该函数已不含生命周期标注**时使用。
 */
function extractRustFnBody(src, fnName) {
  const marker = `fn ${fnName}`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `Rust 文件里找不到 ${fnName}`);
  const braceStart = src.indexOf('{', start);
  assert.notEqual(braceStart, -1, `${fnName} 后面找不到 {`);
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(braceStart, i + 1);
    }
  }
  throw new Error(`${fnName} 的大括号没有配对`);
}

/** 仓库里「算代码」的文件（排除文档与历史档案）。 */
function codeFiles() {
  // ⚠ 必须用 `-z`：默认的 `git ls-files` 会把**非 ASCII 路径**按 C 转义加引号
  //   输出（core.quotePath）⇒ 那些路径在本集合里是转义形态 ⇒ 读文件失败 ⇒
  //   **真违规会被静默漏掉**。`-z` 是 NUL 分隔、不做任何转义，路径是原样。
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return out
    .split('\0')
    .filter(Boolean)
    .filter((f) => !f.startsWith('docs/'))
    .filter((f) => /\.(mjs|cjs|js|ts|tsx|rs|json|toml|sh)$/.test(f));
}

describe('核心只有一条运行时（bun）', () => {
  it('G1 行为：新鲜度判据不再要求 node bundle', () => {
    const services = listEmbeddedServices();
    assert.ok(services.length > 0, 'packages/clawdao 应该有 manifest.json');
    for (const svc of services) {
      const reason = serviceStaleReason(svc);
      assert.ok(
        reason !== 'node-bundle-missing',
        `node bundle 已退役，新鲜度判据不应再报它（实际：${reason}）`,
      );
      assert.ok(
        reason !== 'src-newer-than-node-bundle',
        `node bundle 已退役，新鲜度判据不应再报它（实际：${reason}）`,
      );
    }
  });

  it('G2 静态：setup 脚本不再产 node bundle', () => {
    const file = path.join(DESKTOP_ROOT, 'scripts', 'ci', 'setup-embedded-services.cjs');
    const code = stripComments(fs.readFileSync(file, 'utf8'));
    for (const forbidden of [
      'launcher.node.js',
      'setupNodeRuntime',
      'bun-shim',
      'bun-module-shim',
      'esbuild',
    ]) {
      assert.ok(
        !code.includes(forbidden),
        `setup-embedded-services.cjs 里仍有「${forbidden}」—— node 运行时已退役`,
      );
    }
  });

  it('G3 静态：Rust 运行时解析没有 dev/release 分叉', () => {
    const file = path.join(
      REPO_ROOT,
      'apps',
      'desktop',
      'src-tauri',
      'src',
      'services',
      'embedded.rs',
    );
    const raw = fs.readFileSync(file, 'utf8');
    const body = extractRustFnBody(raw, 'resolve_runtime_paths');
    const code = stripComments(body);
    assert.ok(
      !code.includes('cfg('),
      'resolve_runtime_paths 里还有 cfg(...) 分支 —— dev 与 release 又要分叉运行时了',
    );
    assert.ok(
      !code.includes('launcher.node.js'),
      'resolve_runtime_paths 里还指向 node bundle',
    );
  });

  it('G4 静态：全仓代码不再引用 node bundle', () => {
    // ⭐⭐⭐ **排除守卫自己**（2026-10-23 修）：
    //   本守卫的判据本身就是「文件里出现 `launcher.node.js` / `setupNodeRuntime`」
    //   ⇒ **这个字面量写在守卫自己的源码里** ⇒ 守卫扫到自己 ⇒ 自己把自己判负。
    //   ⇒ 表现是「G4 恒红」，且报错信息指向守卫文件本身 —— 极易被误读成
    //     「仓库里真的还有 node bundle 引用」（fix-19 §5.2 把它记成
    //     「HEAD 既有、与本次无关」，实际是**自指**⇒ 一直没人修）。
    //
    //   ⇒ 正确做法：扫描时**跳过本文件**（不是跳过整个 __tests__ 目录 ——
    //     别的测试文件里真的引用 node bundle 也是要报的）。
    //
    //   ⭐⭐ 跳过时必须**统一分隔符**（2026-10-24 修）：`path.relative` 在 Windows 上
    //     返回的是**反斜杠**（`apps\desktop\scripts\__tests__\dev-runtime-unification.test.mjs`），
    //     而 `codeFiles()` 返回的是 git 的**正斜杠**路径 ⇒ `rel === selfRel` 永远不成立
    //     ⇒ 守卫仍然扫到自己 ⇒ **G4 在 Windows 上恒红**（Linux/CI 上是绿的，
    //     所以这个自指一直没被发现 —— 与 fix-24 里 `check:doc-links` 的 CRLF 是同一个病：
    //     **Windows 上跑的闸门结论与 CI 不一致**）。
    //
    //   ⭐ 判据仍要能自证：G4 的价值在于「别处没有 node bundle」，
    //     跳过自己不影响这个结论 —— 自己那份是「判据的定义」，不是「被扫的对象」。
    const selfRel = path
      .relative(REPO_ROOT, fileURLToPath(import.meta.url))
      .split(path.sep)
      .join('/');
    const offenders = [];
    for (const rel of codeFiles()) {
      if (rel === selfRel) continue; // ⭐ 守卫自己：判据的字面量在这儿，不是违规
      const abs = path.join(REPO_ROOT, rel);
      let raw;
      try {
        raw = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      if (!/launcher\.node\.js|setupNodeRuntime/.test(raw)) continue;
      const code = stripComments(raw);
      if (/launcher\.node\.js|setupNodeRuntime/.test(code)) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `这些文件仍在**代码**里引用 node bundle：\n${offenders.join('\n')}`,
    );
  });
});
