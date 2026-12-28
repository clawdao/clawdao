#!/usr/bin/env node
/**
 * ClawDao CLI 入口 —— 一个 npm 包 + 一条命令。
 *
 *   npm install -g @clawdao/clawdao
 *   clawdao gateway start      # 起 gateway + 托管前端 + 开浏览器
 *   clawdao desktop            # 可选：拉起 Tauri 壳
 *
 * ⭐ **为什么是 node 而不是 bun 当入口**：
 * npm 保证用户机器上有 node（`engines.node`），但**不保证**有 bun。
 * 真正的 CLI 实现跑在 bun 上（核心用 `Bun.serve` / `Bun.spawn`）⇒
 * 本文件用 node 做一层**极薄的 shim**：定位到 bun 二进制 → spawn 它 → 转发 stdio 与退出码。
 *
 * ⭐ **bun 二进制定位顺序**（plan 076 B1）：
 *   1. `CLAWDAO_BUN_BIN` 环境变量（显式覆盖，最高优先）
 *   2. `bun` npm 包的产物（消费者 `npm i -g` 时由 optionalDependencies + postinstall 铺好）
 *   3. 同目录 `bin/bun`（仓库内 Tauri 线下载的捆绑运行时）
 *   4. PATH 上的 `bun`
 *   5. 都找不到 ⇒ **明确报错并给安装指引**（不静默降级）
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(HERE, '..');
const require_ = createRequire(import.meta.url);

/** 在候选路径里找第一个存在且可执行的文件。 */
function firstExisting(candidates) {
  for (const c of candidates) {
    try {
      if (c && existsSync(c)) return c;
    } catch {
      /* 忽略：路径不可读不算候选 */
    }
  }
  return null;
}

/** `bun` npm 包在不同平台上的实际产物路径（跨平台差异较大，逐个试）。 */
function bunFromNpmPackage() {
  let pkgJson = null;
  try {
    pkgJson = require_.resolve('bun/package.json');
  } catch {
    return null;
  }
  const pkgDir = dirname(pkgJson);
  return firstExisting([
    join(pkgDir, 'bin', 'bun'),
    join(pkgDir, 'bin', 'bun.exe'),
    join(pkgDir, 'bin', 'bun', 'bun'),
    join(pkgDir, 'bin', 'bun', 'bun.exe'),
    join(pkgDir, 'bun'),
    join(pkgDir, 'bun.exe'),
  ]);
}

function resolveBun() {
  // 1. 显式覆盖
  if (process.env.CLAWDAO_BUN_BIN && existsSync(process.env.CLAWDAO_BUN_BIN)) {
    return { bin: process.env.CLAWDAO_BUN_BIN, from: 'CLAWDAO_BUN_BIN' };
  }
  // 2. `bun` npm 包（消费者安装路径）
  const fromNpm = bunFromNpmPackage();
  if (fromNpm) return { bin: fromNpm, from: 'bun npm package' };
  // 3. 仓库内捆绑运行时（Tauri 线下载的那份）
  const sibling = firstExisting([join(HERE, 'bun'), join(HERE, 'bun.exe')]);
  if (sibling) return { bin: sibling, from: 'bundled runtime' };
  // 4. PATH
  const pathDirs = (process.env.PATH || '').split(require_('node:path').delimiter);
  for (const dir of pathDirs) {
    if (!dir) continue;
    const hit = firstExisting([join(dir, 'bun'), join(dir, 'bun.exe')]);
    if (hit) return { bin: hit, from: 'PATH' };
  }
  return null;
}

function failWithGuidance() {
  process.stderr.write(
    [
      '',
      '❌ 找不到 Bun 运行时 —— ClawDao 的核心跑在 Bun 上。',
      '',
      '按你的安装方式，任选一条：',
      '',
      '  ① 重新安装本包（会带上对应平台的 bun 二进制）：',
      '       npm install -g @clawdao/clawdao',
      '',
      '  ② 手动装 Bun：https://bun.sh/docs/installation',
      '',
      '  ③ 或显式告诉 ClawDao bun 在哪：',
      '       export CLAWDAO_BUN_BIN=/path/to/bun',
      '',
      '',
    ].join('\n'),
  );
  process.exit(78); // EX_CONFIG
}

const bun = resolveBun();
if (!bun) failWithGuidance();

// CLI 的真正实现（TypeScript，跑在 bun 上）。
const CLI_ENTRY = join(PKG_ROOT, 'src', 'cli', 'index.ts');

const child = spawn(bun.bin, [CLI_ENTRY, ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: process.cwd(),
  env: {
    ...process.env,
    // 让核心知道自己跑在 npm 包形态下（路径解析、data dir 等据此切换）
    CLAWDAO_PKG_ROOT: PKG_ROOT,
    CLAWDAO_BUN_BIN: bun.bin,
  },
});

child.on('error', (err) => {
  process.stderr.write(`❌ 启动 Bun 失败（${bun.bin}，来源：${bun.from}）：${err.message}\n`);
  process.exit(70); // EX_SOFTWARE
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.stderr.write(`\n[clawdao] 被信号 ${signal} 终止\n`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});
