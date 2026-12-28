#!/usr/bin/env node
'use strict';

/**
 * Compile-checks `scripts/installer.nsh` with the real NSIS compiler.
 *
 * WHY THIS EXISTS
 *   installer.nsh is only compiled by makensis during `tauri build`, deep
 *   into a Windows release build. Every error in it is therefore a *build*
 *   failure on whatever machine happens to run the build next — which is how
 *   a dead ARM64 branch (`$PROCESSOR_ARCHITECTURE` is not an NSIS constant,
 *   so it expanded to "" and the comparison was always false) survived for
 *   months without anyone noticing. This runs the same compiler in ~1s.
 *
 *   Run:  node apps/desktop/src-tauri/scripts/check-nsis-hooks.mjs
 *   Wire: add to `yarn preflight` if you want it enforced on every build.
 *
 * IT SKIPS (exit 0, with a printed reason) when:
 *   - not on Windows (makensis.exe is the only supported compiler here), or
 *   - no NSIS install is present. Tauri's CLI downloads one on demand to
 *     %LOCALAPPDATA%\tauri\NSIS; if that has never been fetched, there is
 *     nothing to compile against and a hard failure here would be noise.
 *
 * Exit codes: 0 = compiled (or skipped), 1 = compile errors, 2 = usage/env.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_TAURI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESS = path.join(SRC_TAURI, 'scripts', 'nsis-hooks-harness.nsi');
// NSIS resolves a relative OutFile against the *including script's* directory,
// not the CWD — so the stub would land in src-tauri/scripts/ where the next
// `tauri build` could mistake it for a stray artifact. `-O` overrides it into
// the OS temp dir instead.
const OUTPUT = path.join(os.tmpdir(), 'clawdao-nsis-hooks-harness.exe');

/** Every location NSIS has been observed at, newest layout first. */
function candidateMakensisPaths() {
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    path.join(localAppData, 'tauri', 'NSIS', 'makensis.exe'),
    path.join(localAppData, 'tauri', 'NSIS', 'Bin', 'makensis.exe'),
    // A system-wide NSIS install, if the developer has one.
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
    console.log('[check-nsis-hooks] skipped: makensis.exe is only wired up on Windows');
    return 0;
  }
  if (!fs.existsSync(HARNESS)) {
    console.error(`[check-nsis-hooks] harness missing: ${HARNESS}`);
    return 2;
  }

  const makensis = findMakensis();
  if (!makensis) {
    console.log(
      '[check-nsis-hooks] skipped: no NSIS found in %LOCALAPPDATA%\\tauri\\NSIS ' +
        '(a `tauri build` on Windows fetches one)',
    );
    return 0;
  }

  // Encoding trap, checked before the compiler does: NSIS reads a script
  // without a UTF-8 BOM in the build machine's ANSI code page. installer.nsh
  // contains Chinese UI strings, so on a non-zh-CN build host that silently
  // mangles them (or, as the harness .nsi shows, hard-fails with
  // "Bad text encoding"). Fail here with a useful message instead.
  const BOM = [0xef, 0xbb, 0xbf];
  for (const file of [path.join(SRC_TAURI, 'scripts', 'installer.nsh'), HARNESS]) {
    const head = [...fs.readFileSync(file).subarray(0, 3)];
    if (head.length < 3 || head.some((byte, i) => byte !== BOM[i])) {
      console.error(
        `[check-nsis-hooks] FAILED — ${path.relative(SRC_TAURI, file)} has no UTF-8 BOM. ` +
          'Re-save it as UTF-8 with BOM, otherwise NSIS mis-decodes the Chinese strings.',
      );
      return 1;
    }
  }

  // NSIS resolves relative !include / File paths against the *process* CWD
  // and rejects forward slashes, so the CWD has to be src-tauri. The script
  // itself is passed absolute — the harness deliberately lives one level
  // down, which is where the real installer.nsh lives too.
  // The harness's OutFile defaults to a path next to itself, so it has to be
  // redirected (see the !ifndef in the harness) or every run drops a ~100 KB
  // stub binary into src-tauri/scripts/.
  const result = spawnSync(makensis, ['/V3', `-DHARNESS_OUTFILE=${OUTPUT}`, HARNESS], {
    cwd: SRC_TAURI,
    encoding: 'utf8',
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;

  if (result.status !== 0) {
    console.error('[check-nsis-hooks] FAILED — installer.nsh does not compile:');
    console.error(output.trim());
    return 1;
  }

  // The harness intentionally omits WriteUninstaller and does not call the
  // StrFunc macros, so those two warning classes are expected. Anything else
  // (an unknown variable that silently expands to "", for instance) is a real
  // defect in the hook file and must fail the guard.
  const warnings = (output.match(/^\s*\d{4}:\s+(.+)$/gm) || [])
    .map((line) => line.trim())
    .filter((line) => !/^(6020|6010):/.test(line));
  if (warnings.length > 0) {
    console.error('[check-nsis-hooks] FAILED — unexpected makensis warnings:');
    for (const warning of warnings) console.error(`  ${warning}`);
    return 1;
  }

  console.log('[check-nsis-hooks] installer.nsh compiles OK');
  return 0;
}

function cleanup() {
  // The harness builds a throwaway stub exe. Leaving it behind would make
  // the next `tauri build` treat it as an accidental artifact.
  try {
    if (fs.existsSync(OUTPUT)) fs.rmSync(OUTPUT);
  } catch {
    // A locked output file is not worth failing the guard over.
  }
}

try {
  process.exitCode = main();
} finally {
  cleanup();
}
