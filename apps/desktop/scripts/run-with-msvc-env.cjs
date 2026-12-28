#!/usr/bin/env node
/**
 * Run a command with MSVC environment variables sourced from vcvars64.bat.
 *
 * Why this exists:
 *   On Windows Git Bash, `cargo build` for the `x86_64-pc-windows-msvc` target
 *   shells out to `link.exe`. Git Bash ships its own `link` (a hardlink CLI
 *   at `/usr/bin/link`) which is found FIRST on PATH and used instead of
 *   Visual Studio's MSVC linker, producing errors like:
 *       `/usr/bin/link: missing operand after '\xff\xfe'`
 *
 *   We work around this by exporting the MSVC env (PATH, INCLUDE, LIB,
 *   LIBPATH) into the child process before invoking the user's command.
 *
 * Usage:
 *   node scripts/run-with-msvc-env.cjs <command> [args...]
 *   node scripts/run-with-msvc-env.cjs cargo build
 *
 * Implementation: we invoke `cmd.exe /c "vcvars64.bat && <command> <args>"`.
 * Output streams through directly. Exit code matches the command.
 */

const { spawn } = require('node:child_process');
const { existsSync, writeFileSync, unlinkSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Common install locations for vcvars64.bat — newest first per location.
const VCVARS_CANDIDATES = [
  process.env.VCVARS64_PATH,
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
  'D:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
  'D:\\programs\\Microsoft\\VisualStudio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
  'F:\\programs\\Microsoft\\VisualStudio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
].filter(Boolean);

function findVcvars() {
  for (const p of VCVARS_CANDIDATES) {
    if (existsSync(p)) return p;
  }
  return null;
}

const vcvars = findVcvars();
if (!vcvars) {
  console.error('[run-with-msvc-env] Cannot find vcvars64.bat. Tried:');
  for (const p of VCVARS_CANDIDATES) console.error('  ' + p);
  console.error('Set VCVARS64_PATH env var to override.');
  process.exit(2);
}

const [, , cmd, ...args] = process.argv;
if (!cmd) {
  console.error('Usage: node run-with-msvc-env.cjs <command> [args...]');
  process.exit(1);
}

// Write a temp .bat file instead of building a single `cmd /c` string.
// `cmd.exe /c` with paths containing spaces (e.g. `F:\programs\Microsoft
// Visual Studio\...`) and quotes embedded in JS template strings is a
// known quoting hell — see dev-with-msvc.cjs for the same rationale.
const batPath = path.join(os.tmpdir(), `run-with-msvc-env-${process.pid}.bat`);
const batBody = [
  '@echo off',
  `call "${vcvars}" >NUL`,
  'set VSCMD_DEBUG=',
  `${cmd} ${args.join(' ')}`,
  'exit /b %ERRORLEVEL%',
].join('\r\n');
writeFileSync(batPath, batBody, 'utf8');

console.log('[run-with-msvc-env] Sourcing', vcvars);
console.log('[run-with-msvc-env] Running:', `${cmd} ${args.join(' ')}`.trim());

const child = spawn('cmd.exe', ['/d', '/c', batPath], {
  stdio: 'inherit',
  windowsHide: false,
});

child.on('exit', (code, signal) => {
  try { unlinkSync(batPath); } catch { /* ignore */ }
  process.exit(code ?? (signal ? 1 : 0));
});
child.on('error', (err) => {
  console.error('[run-with-msvc-env] Failed to spawn:', err.message);
  try { unlinkSync(batPath); } catch { /* ignore */ }
  process.exit(1);
});