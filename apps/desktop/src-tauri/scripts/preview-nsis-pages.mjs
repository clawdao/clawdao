#!/usr/bin/env node
'use strict';

/**
 * Builds the **runnable** preview of the Windows installer pages.
 *
 * WHY
 *   `tauri build` for Windows takes ~30 minutes, so you cannot iterate on
 *   the installer's look & feel through it. This compiles
 *   scripts/nsis-preview-harness.nsi (which includes the real
 *   scripts/installer.nsh, so the pages are exactly the ones that ship)
 *   into a ~100 KB stub in the OS temp dir. Double-click it and click
 *   through the wizard.
 *
 *   The install section of the preview does nothing: no preflight, no file
 *   copying, no registry writes. It installs into %TEMP%\clawdao-nsis-preview.
 *
 * Usage:
 *   node apps/desktop/src-tauri/scripts/preview-nsis-pages.mjs
 *
 * Exit codes: 0 = built (the path is printed), 1 = compile error,
 *             2 = no NSIS compiler found.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ⚠ 必须加载 .env —— 否则预览里的官网永远取不到 .env.production.local 里的
//   CLAWDAO_HOMEPAGE（2026-10-24 用户实测：设了环境变量却"不起作用"
//   的真正原因就是这个脚本没加载 .env）。
import '../../scripts/ci/load-build-env.mjs';
import { resolveHomepage } from '../../scripts/lib/homepage.mjs';

const SRC_TAURI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = path.join(SRC_TAURI, 'scripts', 'nsis-preview-harness.nsi');
// Timestamp in the file name: a preview that is still open would otherwise
// lock the output file and break the next build ("Can't open output file").
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const OUTPUT = path.join(os.tmpdir(), `clawdao-nsis-preview-${stamp}.exe`);

/** Every location NSIS has been observed at, newest layout first. */
function candidateMakensisPaths() {
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    path.join(localAppData, 'tauri', 'NSIS', 'makensis.exe'),
    path.join(localAppData, 'tauri', 'NSIS', 'Bin', 'makensis.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'NSIS', 'makensis.exe'),
  ].filter(Boolean);
}

function findMakensis() {
  for (const candidate of candidateMakensisPaths()) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function main() {
  if (process.platform !== 'win32') {
    console.error('[preview-nsis-pages] only runs on Windows (NSIS is a Windows toolchain)');
    return 2;
  }
  if (!fs.existsSync(HARNESS)) {
    console.error(`[preview-nsis-pages] harness missing: ${HARNESS}`);
    return 2;
  }

  const makensis = findMakensis();
  if (!makensis) {
    console.error(
      '[preview-nsis-pages] no NSIS found in %LOCALAPPDATA%\\tauri\\NSIS ' +
        '(a `tauri build` on Windows fetches one)',
    );
    return 2;
  }

  // NSIS resolves relative !include / File paths against the directory of
  // the *top-level script*, so the harness must be compiled with
  // apps/desktop/src-tauri as the working directory.
  //
  // The homepage is injected from the same resolver the real build uses
  // (tauri.conf.json's bundle.homepage / CLAWDAO_HOMEPAGE), so the preview
  // shows exactly the URL the shipped installer would show.
  const homepage = resolveHomepage().value;
  const result = spawnSync(
    makensis,
    ['/V3', `-DHOMEPAGE=${homepage}`, `-DPREVIEW_OUTFILE=${OUTPUT}`, HARNESS],
    {
      cwd: SRC_TAURI,
      encoding: 'utf8',
    },
  );
  const output = `${result.stdout || ''}${result.stderr || ''}`;

  if (result.status !== 0) {
    console.error('[preview-nsis-pages] FAILED — the preview does not compile:');
    console.error(output.trim());
    return 1;
  }

  console.log('[preview-nsis-pages] preview built:');
  console.log(`  ${OUTPUT}`);
  console.log('  run it and click through: 欢迎安装 → 安装前必读 → 安装位置 → 安装');
  console.log('  (the pages also write what they created into %TEMP%\\clawdao-page-debug.txt)');
  cleanupOldPreviews();
  return 0;
}

function cleanupOldPreviews() {
  // Best effort: drop yesterday's preview stubs (the current one is kept).
  try {
    const tmp = os.tmpdir();
    for (const file of fs.readdirSync(tmp)) {
      if (!/^clawdao-nsis-preview-\d+\.exe$/.test(file)) continue;
      if (path.join(tmp, file) === OUTPUT) continue;
      try {
        fs.rmSync(path.join(tmp, file));
      } catch {
        // Still running — leave it alone.
      }
    }
  } catch {
    // Not worth failing the build over.
  }
}

try {
  process.exitCode = main();
} catch (error) {
  console.error('[preview-nsis-pages] FAILED:', error);
  process.exitCode = 1;
}
// NOTE: the built stub is intentionally NOT deleted — it is the artefact the
// user is supposed to run. (The compile guard deletes its own stub.)
