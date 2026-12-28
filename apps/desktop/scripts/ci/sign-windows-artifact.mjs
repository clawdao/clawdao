#!/usr/bin/env node
'use strict';

/**
 * Windows Authenticode signing hook for `bundle.windows.signCommand`.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * A user upgrading to 1.0.32 had the installer blocked by 火绒 with
 * 「这是敲诈病毒，会勒索您的钱财」, naming a file inside the payload:
 *
 *   %LOCALAPPDATA%\ClawDao\embedded\agent-server\deps\node_modules\
 *       thread-stream\test\ts-commonjs-default-export.zip
 *
 * Pruning those npm test fixtures (scripts/lib/prune-embedded-deps.cjs)
 * removes the specific evidence the scanner pointed at, and makes the
 * installer smaller. It does not change the thing that actually drives the
 * verdict: **the installer is unsigned**, it is large, it unpacks a
 * compressed archive into a user-writable directory, and it then writes
 * executables there. That is the dropper signature. An Authenticode
 * signature is the single highest-leverage fix.
 *
 * ── The constraint that decides everything: you will not get a .pfx ──────
 *
 * Since June 2023 the CA/Browser Forum requires the private key of a newly
 * issued OV code-signing certificate to live in an HSM or a hardware token
 * — exporting it to a PKCS#12 file is no longer compliant. In practice a
 * modern certificate arrives in one of two shapes:
 *
 *   • a USB token (SafeNet eToken / YubiKey / …) that must be plugged into
 *     the machine doing the build, or
 *   • a cloud HSM (SSL.com eSigner, Certum SimplySign, DigiCert
 *     KeyLocker, …) whose client installs the certificate into the Windows
 *     certificate store and signs on request.
 *
 * Both end up in the *Windows certificate store*, not in a file. So this
 * script supports three modes and picks the first one configured; the
 * .pfx mode is kept because it is the only one that works on a throwaway
 * build agent with no token and no cloud client, and because older /
 * individual (IV) certificates from some CAs still ship that way.
 *
 * ── Modes (set the env vars, then run a Windows build) ───────────────────
 *
 *   1. PFX file (legacy / IV / throwaway agents)
 *        TAURI_WINDOWS_CERT_PFX=C:\certs\clawdao.pfx
 *        TAURI_WINDOWS_CERT_PASSWORD=…
 *
 *   2. Certificate already in the Windows store — USB token, or a cloud
 *      signing client that loaded it. THIS IS THE NORMAL CASE IN 2026.
 *        TAURI_WINDOWS_CERT_SHA1=<thumbprint, colons optional>
 *      Optional, only for tokens whose CSP needs to be named explicitly:
 *        TAURI_WINDOWS_CERT_CSP=<CSP/KSP name>
 *        TAURI_WINDOWS_CERT_KEY_CONTAINER=<container name>
 *
 *      Find the thumbprint with:  certmgr.msc → 个人 → 个人签名 → 详细信息
 *      (on an English build: certmgr.msc → Personal → My → double-click the
 *      cert → Details → Thumbprint)
 *
 *   3. Shared options
 *        TAURI_WINDOWS_CERT_PASSWORD=…   token PIN, when the provider needs
 *                                        it passed on the command line
 *        TAURI_WINDOWS_TIMESTAMP_URL=…   RFC-3161 service (default below)
 *
 * ── Why it is opt-in and silent by default ───────────────────────────────
 *
 * Signing needs a real certificate, which this repo does not have. With
 * nothing configured this script prints a one-line reminder and exits 0, so
 * a plain `yarn build:win:x64` keeps producing an (unsigned) installer
 * exactly as it does today.
 *
 * ── Timestamping is not optional ─────────────────────────────────────────
 *
 * Without a timestamp the signature stops validating the moment the
 * certificate expires, and every already-installed copy starts warning
 * users. So the default timestamp URL is always applied.
 *
 * ── Algorithm note (Microsoft KB 5125813, 2026-08) ───────────────────────
 *
 * Windows is rotating its production PCA (the 2011 root expires 2026-10-19)
 * and moves to RSA-3072 / SHA-384 later in 2026, then PQC in 2027. SHA-256
 * remains accepted throughout, so we sign with `/fd SHA256` + `/td SHA256`
 * and deliberately do NOT pin anything else — a hardcoded algorithm pair is
 * exactly what that KB warns against.
 *
 * ── Toolchain ────────────────────────────────────────────────────────────
 *
 * Windows: signtool.exe from the Windows SDK (found via PATH or the usual
 *   Program Files (x86)\Windows Kits\10\bin\<ver>\<arch>).
 * Everything else: osslsigncode, for the macOS ARM64 → Windows ARM64
 *   cross-build path in docs/guides/multi-platform-vm-dev.md.
 *
 * Usage: node scripts/ci/sign-windows-artifact.mjs <path-to-binary>
 *
 * Full onboarding guide: docs/guides/windows-code-signing.md
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_TIMESTAMP_URL = 'http://timestamp.digicert.com';

/** Windows SDK bin dirs, newest version first. */
function windowsSdkBinDirs() {
  const roots = [
    process.env['ProgramFiles(x86)'],
    process.env.ProgramFiles,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
  ].filter(Boolean);

  const dirs = [];
  for (const root of roots) {
    const kitBin = path.join(root, 'Windows Kits', '10', 'bin');
    if (!fs.existsSync(kitBin)) continue;
    // Versions look like 10.0.22621.0 — descending so the newest SDK wins.
    for (const version of fs.readdirSync(kitBin).sort().reverse()) {
      for (const arch of [process.env.PROCESSOR_ARCHITEW6432 || process.arch, 'x64']) {
        const candidate = path.join(kitBin, version, arch);
        if (fs.existsSync(candidate)) dirs.push(candidate);
      }
    }
  }
  return dirs;
}

function findSigner() {
  if (process.platform === 'win32') {
    for (const dir of windowsSdkBinDirs()) {
      const exe = path.join(dir, 'signtool.exe');
      if (fs.existsSync(exe)) return { kind: 'signtool', bin: exe };
    }
    // Last resort: let the OS resolve it from PATH.
    return { kind: 'signtool', bin: 'signtool.exe' };
  }
  return { kind: 'osslsigncode', bin: process.env.OSSLSIGNCODE || 'osslsigncode' };
}

/** Windows certutil prints SHA1 as 40 hex chars in 10 groups; signtool wants that form. */
function normalizeThumbprint(raw) {
  const hex = String(raw).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length !== 40) {
    throw new Error(
      `TAURI_WINDOWS_CERT_SHA1 must be a 40-hex-digit SHA-1 fingerprint, got ${hex.length} digits`,
    );
  }
  return hex.match(/.{1,2}/g).join(':');
}

function buildArgs(signer, { target, pfx, password, thumbprint, csp, keyContainer, timestampUrl }) {
  if (signer.kind === 'signtool') {
    const args = ['sign', '/fd', 'SHA256'];
    if (pfx) {
      args.push('/f', pfx);
    } else {
      // No .pfx ⇒ the certificate lives in the Windows store (USB token or
      // cloud client). signtool needs a selector, not a key file.
      args.push('/sha1', thumbprint);
      if (csp) args.push('/csp', csp);
      if (keyContainer) args.push('/kc', keyContainer);
    }
    if (password) args.push('/p', password);
    if (timestampUrl) args.push('/tr', timestampUrl, '/td', 'SHA256');
    args.push(target);
    return args;
  }

  const args = ['sign', '-in', target];
  if (pfx) {
    args.push('-pkcs12', pfx);
  } else {
    // osslsigncode has no "use whatever the store has" mode; a cloud HSM
    // needs its own CLI on non-Windows, so say so instead of failing with a
    // confusing "no key" error.
    throw new Error(
      'OSSLSIGNCODE_ONLY: signing without a .pfx requires signtool on Windows. ' +
        'Cross-building from macOS/Linux needs either an exportable .pfx or a ' +
        'cloud-signing CLI (see docs/guides/windows-code-signing.md).',
    );
  }
  if (password) args.push('-pass', password);
  if (timestampUrl) args.push('-ts', timestampUrl);
  return args;
}

function reminder() {
  console.log(
    '[sign-windows-artifact] no code-signing certificate configured — building UNSIGNED.\n' +
      '                     Unsigned installers are what antivirus heuristic engines flag as\n' +
      '                     droppers. See docs/guides/windows-code-signing.md for how to obtain\n' +
      '                     one and which env vars to set.',
  );
}

function main() {
  const target = process.argv[2];

  // 诊断：Tauri 只在命令**成功**时才把子进程 stdout 打出来
  // （"Output of signing command: ..."），失败时只剩一句
  // "failed to run node" —— 因为 tauri-bundler 的 `output_ok()` 对非零退出
  // 只返回 `failed to run <program>`，spawn 失败反而会给出真正的 io 错误。
  // 所以本脚本的 stdout 在失败时是不可见的，只能靠 stderr 或这里自己记账。
  //
  // 2026-10-14 排查 `tauri build --bundles msi` 卡在签名这一步时，靠这三行
  // + `tauri build -v` 定位到真因：Tauri 在打包阶段会把 cwd 切到 **tauri
  // 项目目录 src-tauri**，而不是构建脚本给的 workspaceRoot。于是
  // tauri.conf.json 里写成 `scripts/ci/...` 的相对路径
  // → `path.exists()` 为 false → Tauri 不转绝对路径（原样透传）
  // → node 从 src-tauri 解析 → `Cannot find module` → exit 1
  // → 报成 `failed to run node`。路径必须相对 **src-tauri** 写。
  console.log(`[sign-windows-artifact] cwd   = ${process.cwd()}`);
  console.log(`[sign-windows-artifact] script = ${process.argv[1]}`);
  console.log(`[sign-windows-artifact] target = ${target ?? "(none)"}`);

  if (!target) {
    console.error('[sign-windows-artifact] no target path given (expected %1 from Tauri)');
    return 2;
  }

  const pfx = process.env.TAURI_WINDOWS_CERT_PFX || '';
  const rawThumbprint = process.env.TAURI_WINDOWS_CERT_SHA1 || '';
  const password = process.env.TAURI_WINDOWS_CERT_PASSWORD || '';
  const csp = process.env.TAURI_WINDOWS_CERT_CSP || '';
  const keyContainer = process.env.TAURI_WINDOWS_CERT_KEY_CONTAINER || '';
  const timestampUrl = process.env.TAURI_WINDOWS_TIMESTAMP_URL || DEFAULT_TIMESTAMP_URL;

  if (!pfx && !rawThumbprint) {
    // Once per build, not once per binary: Tauri invokes this hook for the
    // main executable, the installer and the uninstaller.
    if (!process.env.TAURI_WINDOWS_SIGNING_REMINDER_SHOWN) {
      process.env.TAURI_WINDOWS_SIGNING_REMINDER_SHOWN = '1';
      reminder();
    }
    return 0;
  }

  let thumbprint = null;
  if (!pfx) {
    try {
      thumbprint = normalizeThumbprint(rawThumbprint);
    } catch (e) {
      console.error(`[sign-windows-artifact] ${e.message}`);
      return 1;
    }
  } else if (!fs.existsSync(pfx)) {
    console.error(`[sign-windows-artifact] TAURI_WINDOWS_CERT_PFX points at a missing file: ${pfx}`);
    return 1;
  }

  const signer = findSigner();
  let args;
  try {
    args = buildArgs(signer, { target, pfx, password, thumbprint, csp, keyContainer, timestampUrl });
  } catch (e) {
    console.error(`[sign-windows-artifact] ${e.message}`);
    return 1;
  }

  const result = spawnSync(signer.bin, args, { stdio: 'inherit', shell: false });
  if (result.error) {
    console.error(`[sign-windows-artifact] failed to launch ${signer.bin}: ${result.error.message}`);
    return 1;
  }
  if (result.status !== 0) {
    // A signing failure must fail the build. Shipping an artifact we *meant*
    // to sign but could not is exactly how unsigned installers escape to
    // users in the first place.
    console.error(`[sign-windows-artifact] ${signer.bin} exited ${result.status} for ${target}`);
    return result.status ?? 1;
  }

  // Self-check. A signature that "succeeded" but doesn't chain to a trusted
  // root is worse than none: it teaches users to click through the warning.
  if (signer.kind === 'signtool') {
    const verify = spawnSync(signer.bin, ['verify', '/pa', target], {
      stdio: 'inherit',
      shell: false,
    });
    if (verify.status !== 0) {
      console.error(`[sign-windows-artifact] signature does not verify against a trusted root: ${target}`);
      return verify.status ?? 1;
    }
  }

  const how = pfx ? 'pfx' : csp ? `csp=${csp}` : 'cert store';
  console.log(`[sign-windows-artifact] signed ${path.basename(target)} (${signer.kind}, ${how})`);
  return 0;
}

process.exitCode = main();
