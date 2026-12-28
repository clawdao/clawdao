#!/usr/bin/env node
/**
 * Build environment preflight check.
 *
 * Cross-platform, but only **enforces** anything on Windows. On macOS and
 * Linux it exits 0 immediately because those platforms do not have the
 * "projected filesystem + no reparse points" problem that breaks yarn
 * workspace symlinks.
 *
 * Windows check sequence:
 *   1. Resolve the canonical (reparse-point-followed) path of the project
 *      root via fs.realpath. Detect if it traverses any projected /
 *      virtual filesystem namespace (psf, OneDrive on-demand, generic
 *      UNC mount, etc.).
 *   2. Try to create a junction **in a tempdir inside the project root**
 *      (NOT in %TEMP%, which is always on real NTFS — would give a
 *      false negative). Junction failure means the FS at the project
 *      location does not support reparse points → yarn workspace
 *      symlinks will fail with EISDIR.
 *   3. Try to create a symlink (requires Developer Mode or admin) at
 *      the same location. If this fails but the junction succeeded,
 *      print a warning that yarn 1.x workspace symlinks may not work
 *      and recommend enabling Developer Mode (or running in a real
 *      Windows VM with admin).
 *
 * Why we use `fs.symlinkSync` and NOT `cmd /c mklink`:
 *   - `fs.symlinkSync(target, path, 'junction'|'file')` calls
 *     `CreateSymbolicLinkW` directly via a single Win32 syscall; it does
 *     NOT need `cmd.exe` to be resolvable. This matters on user sessions
 *     whose PATH was captured before nvm-windows / Parallels shared
 *     profile remount / other PATH-mutating installs, where `cmd` is
 *     sometimes not on PATH even though every other Win32 tool works.
 *   - The previous `cmd /c mklink /J ...` shell-out returned ENOENT in
 *     those sessions, and the script (which only inspects `linkR.status`)
 *     surfaced that as a *false* "junction unsupported" error. Switching
 *     to `fs.symlinkSync` removes the false negative entirely.
 *
 * Exit codes:
 *   0 — environment is OK
 *   1 — environment is incompatible (only possible on Windows)
 *
 * Usage:
 *   node scripts/check-build-env.mjs                  # checks cwd
 *   node scripts/check-build-env.mjs --path <dir>     # checks <dir>
 *
 * See docs/guides/multi-platform-vm-dev.md for the full rationale and
 * docs/adr/021-multi-platform-vm-dev.md for the decision record.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep, resolve, basename } from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
let targetPath = process.cwd();
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--path" && args[i + 1]) {
    targetPath = resolve(args[++i]);
  } else if (args[i] === "--help" || args[i] === "-h") {
    printHelp();
    process.exit(0);
  }
}

if (process.platform !== "win32") {
  console.log(
    `[check-build-env] platform=${process.platform} → 跳过（仅 Windows 需要 reparse-point 检查）`,
  );
  process.exit(0);
}

console.log(`[check-build-env] platform=win32`);
console.log(`[check-build-env] 项目路径: ${normalize(targetPath)}`);

// 1. Realpath check: fs.realpath follows reparse points; if the result
//    traverses a projected namespace, fail.
let realPath = targetPath;
try {
  realPath = realpathSync(targetPath);
} catch (e) {
  console.warn(`[check-build-env] ⚠ realpath 失败 (${e.message})，继续`);
}
console.log(`[check-build-env] 真实路径: ${normalize(realPath)}`);

const badMarkers = [
  { pattern: /\\\\\?\\UNC\\psf\\/i, name: "Projected File System (psf 命名空间，\\?\\UNC\\psf\\ 形式)" },
  { pattern: /\\\\psf\\/i, name: "Projected File System (psf 命名空间，\\psf\\ 形式)" },
  { pattern: /\\\\\?\\UNC\\/i, name: "UNC / 网络挂载 (\\?\\UNC\\ 形式)" },
  { pattern: /^\\\\[^\\]/, name: "UNC 路径" },
  { pattern: /OneDrive/i, name: "OneDrive 按需同步" },
  { pattern: /Google Drive/i, name: "Google Drive" },
  { pattern: /Dropbox/i, name: "Dropbox" },
];

const matched = badMarkers.find((m) => m.pattern.test(realPath));
if (matched) {
  fail(`路径穿越了「${matched.name}」投影/虚拟文件系统`, realPath);
}

// 2. Junction probe on a tempdir INSIDE the project root. %TEMP% is on
//    real NTFS and would give a false negative — we must test on the
//    same FS the project lives on.
const probeParent = join(realPath, "node_modules", ".check-build-env");
try {
  mkdirSync(probeParent, { recursive: true });
} catch (e) {
  fail(
    `无法在项目内创建临时目录（${e.code || e.message}）`,
    realPath,
    `尝试创建: ${normalize(probeParent)}`,
  );
}

let junctionOk = false;
try {
  const tmpRoot = mkdtempSync(join(probeParent, "probe-"));
  const jctProbe = join(tmpRoot, "jct");
  const srcProbe = join(tmpRoot, "src");
  mkdirSync(srcProbe, { recursive: true });
  // Use fs.symlinkSync('junction') instead of `cmd /c mklink /J` so the
  // check does not depend on cmd.exe being resolvable on PATH (which
  // breaks in user sessions whose PATH was captured before nvm-windows /
  // Parallels profile mount / etc., surfacing as a false "junction
  // unsupported" error).
  try {
    symlinkSync(srcProbe, jctProbe, "junction");
    junctionOk = true;
  } catch (e) {
    fail(
      `当前 FS 不支持 junction（reparse point 不可用）`,
      realPath,
      `fs.symlinkSync(type='junction') 错误: ${e.code || e.message}`,
    );
  }
  console.log(`[check-build-env] ✓ junction 测试通过`);

  // 3. Symlink probe (same location). Requires Developer Mode or admin.
  const fileProbe = join(tmpRoot, "file.txt");
  const symProbe = join(tmpRoot, "sym");
  writeFileSync(fileProbe, "x");
  try {
    symlinkSync(fileProbe, symProbe, "file");
    console.log(`[check-build-env] ✓ symlink 测试通过`);
  } catch (e) {
    console.warn(`[check-build-env] ⚠ symlink 不可用（需要 Developer Mode 或管理员）`);
    console.warn(`  错误: ${e.code || e.message}`);
    console.warn(`  对 yarn 1.x workspace symlink 会有影响。`);
    console.warn(`  建议: 设置 → 隐私和安全 → 开发者选项 → 开发人员模式`);
    console.warn(`  或在 Windows VM 内用管理员运行。`);
  }
  rmSync(tmpRoot, { recursive: true, force: true });
} catch (e) {
  fail(
    `检测过程中发生异常（${e.code || e.message}）`,
    realPath,
  );
} finally {
  try { rmSync(probeParent, { recursive: true, force: true }); } catch {}
}

console.log(`[check-build-env] ✓ 环境校验通过`);
process.exit(0);

// ── helpers ────────────────────────────────────────────────────────

function fail(reason, path, extra) {
  console.error(``);
  console.error(`[check-build-env] ✗ 环境不支持构建`);
  console.error(``);
  console.error(`  路径:   ${normalize(path)}`);
  console.error(`  原因:   ${reason}`);
  if (extra) console.error(`  细节:   ${extra}`);
  console.error(``);
  console.error(`  推荐方案（任选其一）:`);
  console.error(``);
  console.error(`    [A] 在 Windows VM 内 clone 项目（推荐）:`);
  console.error(`        # 在 VM PowerShell 里执行`);
  console.error(`        git clone <repo> C:\\dev\\clawdao`);
  console.error(`        cd C:\\dev\\clawdao`);
  console.error(`        yarn install`);
  console.error(``);
  console.error(`    [B] 主机上把项目迁到真 NTFS 路径:`);
  console.error(`        robocopy "${normalize(path)}" "C:\\Users\\<你>\\Projects\\clawdao" /E`);
  console.error(`        # 然后 git remote set-url origin ... 或者重 clone`);
  console.error(``);
  console.error(`    [C] 在 WSL2 内开发（Linux FS 走原生）:`);
  console.error(`        wsl --install`);
  console.error(`        wsl   # 然后在 WSL 内 clone + dev`);
  console.error(``);
  console.error(`  详细: docs/guides/multi-platform-vm-dev.md`);
  console.error(``);
  process.exit(1);
}

function normalize(p) {
  if (!p) return p;
  return p.split("/").join(sep);
}

function printHelp() {
  console.log(`Usage: node scripts/check-build-env.mjs [--path <dir>]`);
  console.log(``);
  console.log(`构建环境预检。`);
  console.log(`非 Windows 平台直接 exit 0。`);
  console.log(`Windows: realpath 跟随 reparse point；探测项目路径所在 FS 是否支持 reparse point。`);
}
