#!/usr/bin/env node
/**
 * **Windows 产物断言**（plan 076 A14「.msi 仍可出包」的可判定口径）。
 *
 * ⭐⭐ 为什么要有这个脚本：
 *   A14 原文是「`.msi` 仍可出包」—— 但**「能不能出包」一直是个说法**，
 *   没有一个能在 CI 里跑的判据 ⇒ 每次都靠人肉看 release 目录。
 *   ⇒ 本脚本把「出包了没有」变成**一条会红的断言**：
 *   产物目录里**必须**同时有 NSIS 的 `.exe` 与 WiX 的 `.msi`（`targets: "all"` ⇒ 两个都出）。
 *
 * ⭐⭐ **平台无关**（只读目录 + 断言文件名）⇒
 *   ⇒ **本地就能单测**（喂一个假目录）⇒ 断言逻辑本身有守卫；
 *   ⇒ 而**真正的构建**必须在 Windows 上跑（CI 的 `windows-latest`）。
 *
 * ⭐ 命名容忍两种写法（与 `release-artifacts.mjs` 的 `winPackageFiles` 同源）：
 *   NSIS：`ClawDao_{v}_x64-setup.exe` / `ClawDao_{v}_x86_64-setup.exe`（arch 段两种都出现过）
 *   WiX ：`ClawDao_{v}_x64_zh-CN.msi` / `ClawDao_{v}_x64.msi`（语言段来自 `wix.language`）
 *
 * 用法：
 *   node scripts/ci/verify-win-artifacts.mjs --version 1.0.33 --arch x64 --dir release/1.0.33
 *   node scripts/ci/verify-win-artifacts.mjs --version 1.0.33 --arch all  --dir release/1.0.33
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

/** 三个 arch 的候选文件名（NSIS exe + WiX msi）。 */
const WIN_ARTIFACT_CANDIDATES = {
  x64: {
    exe: ["ClawDao_{v}_x64-setup.exe", "ClawDao_{v}_x86_64-setup.exe"],
    msi: ["ClawDao_{v}_x64_zh-CN.msi", "ClawDao_{v}_x64.msi"],
  },
  arm64: {
    exe: ["ClawDao_{v}_arm64-setup.exe", "ClawDao_{v}_aarch64-setup.exe"],
    msi: ["ClawDao_{v}_arm64_zh-CN.msi", "ClawDao_{v}_arm64.msi"],
  },
  universal: {
    exe: ["ClawDao_{v}_universal-setup.exe"],
    msi: ["ClawDao_{v}_universal_zh-CN.msi", "ClawDao_{v}_universal.msi"],
  },
};

const ALL_ARCHES = ["x64", "arm64", "universal"];

/**
 * 断言某个 arch 的产物齐不齐。
 *
 * @param {string} dir     产物目录
 * @param {string} version 版本号
 * @param {string} arch    x64 | arm64 | universal
 * @returns {{ok: boolean, found: string[], missing: string[]}}
 */
export function checkWinArtifacts(dir, version, arch) {
  const spec = WIN_ARTIFACT_CANDIDATES[arch];
  if (!spec) {
    return { ok: false, found: [], missing: [`未知 arch: ${arch}`] };
  }
  const found = [];
  const missing = [];
  let present = [];
  try {
    present = fs.readdirSync(dir);
  } catch {
    return { ok: false, found: [], missing: [`产物目录不存在: ${dir}`] };
  }
  for (const kind of ["exe", "msi"]) {
    const candidates = spec[kind].map((f) => f.replace("{v}", version));
    const hit = candidates.find((c) => present.includes(c));
    if (hit) found.push(hit);
    else missing.push(`${kind}: 期望其一 → ${candidates.join(" 或 ")}`);
  }
  return { ok: missing.length === 0, found, missing };
}

function parseArgs(argv) {
  const out = { version: "", arch: "all", dir: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version") out.version = argv[++i] ?? "";
    else if (a === "--arch") out.arch = argv[++i] ?? "all";
    else if (a === "--dir") out.dir = argv[++i] ?? "";
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.version || !args.dir) {
    console.error("用法：node scripts/ci/verify-win-artifacts.mjs --version <v> --arch <x64|arm64|universal|all> --dir <产物目录>");
    return 64;
  }
  const arches = args.arch === "all" ? ALL_ARCHES : [args.arch];
  let failed = 0;
  console.log(`🔍 Windows 产物断言：${args.dir}（version=${args.version}）`);
  for (const arch of arches) {
    const r = checkWinArtifacts(args.dir, args.version, arch);
    if (r.ok) {
      console.log(`   ✅ ${arch}：${r.found.join(" + ")}`);
    } else {
      failed++;
      console.log(`   ❌ ${arch}：缺 → ${r.missing.join("；")}`);
    }
  }
  if (failed) {
    console.error(`\n❌ Windows 产物不完整（${failed}/${arches.length} 个 arch 缺件）`);
    return 1;
  }
  console.log(`\n✅ Windows 产物齐全（${arches.length} 个 arch，NSIS .exe + WiX .msi）`);
  return 0;
}

// 直接运行时当脚本跑；被 import 时只导出函数。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exit(main());
}
