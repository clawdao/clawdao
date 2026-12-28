#!/usr/bin/env node
/**
 * Cross-platform before-dev helper:
 *   1. Kill the process on the Vite dev port — **only if it is our own vite**
 *      (see `scripts/lib/port-occupant.mjs` for why and how).
 *   2. Spawn Vite directly via Node (bypassing yarn/cmd on Windows
 *      to avoid spurious exit-code issues with nested shells).
 *
 * Works on macOS, Linux, and Windows.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { killPortIfOwned, OWNER_MARKER } from './lib/port-occupant.mjs';

const require = createRequire(import.meta.url);
/** dev server 端口（可用第一个命令行参数覆盖 ⇒ 守卫能拿临时端口真跑一遍）。 */
const PORT = Number.parseInt(process.argv[2] ?? '', 10) || 6001;

/**
 * ⭐ **只杀自家 vite**（2026-10-23 决策，2026-10-24 补齐 Windows）—— 理由同 `kill-port.mjs`：
 * 端口上可能是**别人的**服务（X11 display :1 = 6001）⇒ 杀任何占用者
 * 就是「dev 杀别人」⇒ 只杀自家 vite，其余放过（Vite 随后会因 strictPort 明确报错）。
 */
killPortIfOwned({ port: PORT, marker: OWNER_MARKER, log: (msg) => console.log(msg) });

// Resolve the absolute path to Vite's CLI entry via Node's module resolution
// (works regardless of whether vite lives in the workspace root node_modules
// or in a nested node_modules).
//
// `require.resolve('vite/package.json')` works today because Vite's
// `exports` field still allows the subpath, but a tightening (e.g.
// matching what `@proj-airi/server-runtime@0.9.0` already does — only
// `.` and `./server` are public) would break this script the same way
// it broke `dev-server.mjs` §4.5 (silent ECONNREFUSED on the 18790 bus,
// IM replies stuck in "发送中"). Resolve the main entry and walk up
// to the package root so the answer is robust against any `exports`
// policy.
function resolvePackageDir(pkgName) {
  try {
    const pkgJsonPath = require.resolve(`${pkgName}/package.json`);
    return dirname(pkgJsonPath);
  } catch {
    const mainPath = require.resolve(pkgName);
    let dir = dirname(mainPath);
    while (dir !== dirname(dir)) {
      if (existsSync(join(dir, 'package.json'))) return dir;
      dir = dirname(dir);
    }
    throw new Error(
      `Could not locate package.json for ${pkgName} starting from ${mainPath}`,
    );
  }
}

const vitePkgDir = resolvePackageDir('vite');
const viteBin = join(vitePkgDir, 'bin', 'vite.js');

// Spawn Node directly with the vite script.  No shell = no cmd.exe on Windows,
// which eliminates the spurious exit-code issues caused by cmd.exe process-group
// semantics when Tauri monitors the BeforeDevCommand.
const child = spawn(process.execPath, [viteBin], {
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});

process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
