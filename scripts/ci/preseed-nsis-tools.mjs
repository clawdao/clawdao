#!/usr/bin/env node
/**
 * 一次性预置脚本：把 Tauri 打包器需要的 NSIS 工具集装进本地缓存。
 *
 * ## 为什么需要它
 *
 * `tauri build --bundles nsis` 在本机没有 NSIS 时，会在打包阶段从 GitHub 下载
 * 两个文件：
 *
 *   1. https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip
 *   2. https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll
 *
 * 网络一抖就是 `failed to bundle project 'Peer disconnected'`，而这发生在
 * Rust 已经编译完之后 —— 白等几十分钟。
 *
 * ## 依据（tauri-bundler 2.10.1 源码）
 *
 * `src/bundle/windows/nsis/mod.rs`:
 *   const NSIS_URL / NSIS_SHA1         = EF7FF767E5CBD9EDD22ADD3A32C9B8F4500BB10D
 *   const NSIS_TAURI_UTILS_SHA1        = 75197FEE3C6A814FE035788D1C34EAD39349B860
 *   bundle_project():
 *     tauri_tools_path = settings.local_tools_directory()/".tauri"
 *                         ?? dirs::cache_dir()/"tauri"        → %LOCALAPPDATA%\tauri
 *     nsis_toolset_path = tauri_tools_path/"NSIS"
 *     if (!nsis_toolset_path.exists())            → 下载
 *     else if (NSIS_REQUIRED_FILES.any(缺失))     → 下载
 *
 * `get_and_extract_nsis()` 的落盘动作：
 *     extract_zip(data, tauri_tools_path)          → 产出 <tools>\nsis-3.11\
 *     fs::rename(<tools>\nsis-3.11, <tools>\NSIS)
 *     fs::write(<tools>\NSIS\Plugins\x86-unicode\additional\nsis_tauri_utils.dll, data)
 *
 * 本脚本逐条复刻，并用源码里同样的 SHA1 校验，任何一步对不上就中止。
 *
 * 幂等：已经装好就只校验、不重下。
 *
 * 用法：node scripts/ci/preseed-nsis-tools.mjs [--force]
 */

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const NSIS_URL =
  "https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip";
const NSIS_SHA1 = "EF7FF767E5CBD9EDD22ADD3A32C9B8F4500BB10D";
const NSIS_DIR_IN_ARCHIVE = "nsis-3.11";

const UTILS_URL =
  "https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll";
const UTILS_SHA1 = "75197FEE3C6A814FE035788D1C34EAD39349B860";

/** tauri-bundler 的 NSIS_REQUIRED_FILES（Windows 分支），逐字照抄。 */
const REQUIRED_FILES = [
  "makensis.exe",
  "Bin/makensis.exe",
  "Stubs/lzma-x86-unicode",
  "Stubs/lzma_solid-x86-unicode",
  "Plugins/x86-unicode/additional/nsis_tauri_utils.dll",
  "Include/MUI2.nsh",
  "Include/FileFunc.nsh",
  "Include/x64.nsh",
  "Include/nsDialogs.nsh",
  "Include/WinMessages.nsh",
  "Include/Win/COM.nsh",
  "Include/Win/Propkey.nsh",
  "Include/Win/RestartManager.nsh",
];

const FORCE = process.argv.includes("--force");

// dirs::cache_dir() 在 Windows 上 = %LOCALAPPDATA%
const toolsRoot = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "tauri")
  : path.join(homedir(), ".cache", "tauri");
const nsisDir = path.join(toolsRoot, "NSIS");
const utilsDll = path.join(nsisDir, "Plugins", "x86-unicode", "additional", "nsis_tauri_utils.dll");

function sha1(buf) {
  return createHash("sha1").update(buf).digest("hex").toUpperCase();
}

/**
 * 下载。
 *
 * 老实说这条网络上大文件会被掐断：2026-10-03 实测 minisign 的 252KB zip 能下完，
 * 而 2.5MB 的 nsis-3.11.zip 会被中间设备断开（curl 报
 * `schannel: server closed abruptly (missing close_notify)`，Tauri 那边表现成
 * `failed to bundle project 'Peer disconnected'`）。而 HTTP Range 请求（分段）
 * 一直是通的 —— 所以这里做两级策略：
 *
 *   1. 先整体下一次（最快，够用时直接成功）
 *   2. 失败则按 CHUNK 分段 Range 取回再拼回去
 *
 * 拼回来的字节流仍会过 SHA1 校验，所以分段本身不会引入"下坏了却看不出来"的风险。
 */
const CHUNK = 512 * 1024;

function curlArgs(url, extra) {
  return [
    "-sSL",
    "--fail",
    "--retry",
    "3",
    "--retry-delay",
    "2",
    "--max-time",
    "180",
    ...extra,
    url,
  ];
}

function curlBin() {
  return process.platform === "win32" ? "curl.exe" : "curl";
}

function runCurl(url, extra, { allowFail = false } = {}) {
  try {
    return execFileSync(curlBin(), curlArgs(url, extra), {
      maxBuffer: 256 * 1024 * 1024,
      encoding: "buffer",
    });
  } catch (e) {
    if (allowFail) return null;
    throw e;
  }
}

function contentLength(url) {
  const out = runCurl(url, ["-I"], { allowFail: true });
  if (!out) return null;
  const m = out.toString("latin1").match(/content-length:\s*(\d+)/i);
  return m ? Number(m[1]) : null;
}

function downloadWhole(url) {
  return runCurl(url, ["-o", "-"]);
}

function downloadChunked(url, total) {
  const parts = [];
  for (let start = 0; start < total; start += CHUNK) {
    const end = Math.min(start + CHUNK, total) - 1;
    const want = end - start + 1;
    process.stdout.write(`  分段 ${start}-${end} (${want} bytes) `);
    let got = null;
    for (let attempt = 1; attempt <= 5 && !got; attempt++) {
      got = runCurl(url, ["-r", `${start}-${end}`, "-o", "-"], { allowFail: true });
      if (!got) process.stdout.write(`[重试 ${attempt}] `);
    }
    if (!got) {
      throw new Error(
        `分段 ${start}-${end} 连续 5 次失败。\n` +
          `  这台机器到 GitHub 的大文件连接不稳定。改用镜像：\n` +
          `    $env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://<你的镜像>"\n` +
          `  或手动下载后重跑本脚本。`,
      );
    }
    if (got.length !== want) {
      throw new Error(`分段 ${start}-${end} 长度不对：收到 ${got.length}，应为 ${want}`);
    }
    parts.push(got);
    process.stdout.write("ok\n");
  }
  return Buffer.concat(parts);
}

function download(url) {
  process.stdout.write(`  下载 ${url}\n`);
  try {
    const whole = downloadWhole(url);
    process.stdout.write(`  整体下载成功（${whole.length} bytes）\n`);
    return whole;
  } catch (e) {
    process.stdout.write(`  整体下载失败（${e.status ?? e.message}），改走分段 Range…\n`);
  }
  const total = contentLength(url);
  if (!total) {
    throw new Error(`拿不到 Content-Length，无法分段下载。`);
  }
  process.stdout.write(`  总大小 ${total} bytes，分 ${Math.ceil(total / CHUNK)} 段\n`);
  return downloadChunked(url, total);
}

function missingRequiredFiles() {
  return REQUIRED_FILES.filter((f) => !existsSync(path.join(nsisDir, ...f.split("/"))));
}

console.log(`[preseed-nsis] tools root : ${toolsRoot}`);
console.log(`[preseed-nsis] NSIS dir   : ${nsisDir}`);

if (!FORCE && missingRequiredFiles().length === 0) {
  console.log("[preseed-nsis] ✓ 已就绪（13 个必需文件齐全），无需下载。");
  console.log(`[preseed-nsis]   makensis : ${path.join(nsisDir, "makensis.exe")}`);
  process.exit(0);
}

if (existsSync(nsisDir)) {
  console.log("[preseed-nsis] 现有 NSIS 目录不完整，重新铺设…");
  rmSync(nsisDir, { recursive: true, force: true });
}

/**
 * 取一个文件，校验 SHA1，并**立刻落盘到本地缓存**。
 *
 * 为什么要缓存：2026-10-03 实测这台机器到 GitHub 的连接是间歇性的 ——
 * 2.5MB 的 nsis zip 下完了、校验过了，紧接着一个 200KB 的 dll 就连不上
 * （curl 28）。早期版本"两个文件都下完才落盘"，于是已校验的 zip 白下了，
 * 重来一遍还要再赌一次运气。现在验一个存一个：重试只补缺的那个。
 *
 * 缓存命中且哈希对得上时完全不联网。
 */
function fetchVerified(url, expectedSha1, cacheName) {
  const cacheDir = path.join(toolsRoot, ".preseed-cache");
  const cachePath = path.join(cacheDir, cacheName);

  if (existsSync(cachePath)) {
    const cached = readFileSync(cachePath);
    if (sha1(cached) === expectedSha1) {
      console.log(`  缓存命中 ${cacheName}（${cached.length} bytes，SHA1 已验）`);
      return cachePath;
    }
    console.log(`  缓存 ${cacheName} 哈希不符，丢弃重下`);
    rmSync(cachePath, { force: true });
  }

  const buf = download(url);
  const got = sha1(buf);
  console.log(`  bytes : ${buf.length}`);
  console.log(`  SHA1  : ${got}`);
  if (got !== expectedSha1) {
    console.error(`  ✗ SHA1 不符！期望 ${expectedSha1}，实得 ${got} —— 中止，不落盘。`);
    process.exit(1);
  }
  console.log("  SHA1 校验通过 ✓");

  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cachePath, buf);
  console.log(`  已缓存 → ${cachePath}`);
  return cachePath;
}

function install() {
  const nsisArchive = fetchVerified(NSIS_URL, NSIS_SHA1, "nsis-3.11.zip");
  const utilsFile = fetchVerified(UTILS_URL, UTILS_SHA1, "nsis_tauri_utils.dll");

  // ── 落盘（复刻 tauri-bundler 的 get_and_extract_nsis）─────────
  mkdirSync(toolsRoot, { recursive: true });
  const stage = path.join(tmpdir(), `nsis-stage-${process.pid}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  // PowerShell Expand-Archive 只认 .zip 后缀
  const archivePath = path.join(stage, "payload.zip");
  copyFileSync(nsisArchive, archivePath);
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${stage}' -Force`],
    { stdio: "inherit" },
  );

  const extracted = path.join(stage, NSIS_DIR_IN_ARCHIVE);
  if (!existsSync(extracted)) {
    console.error(`[preseed-nsis] ✗ 解压后没找到 ${NSIS_DIR_IN_ARCHIVE}，中止。`);
    process.exit(1);
  }
  rmSync(nsisDir, { recursive: true, force: true });
  renameSync(extracted, nsisDir);

  mkdirSync(path.dirname(utilsDll), { recursive: true });
  copyFileSync(utilsFile, utilsDll);
  rmSync(stage, { recursive: true, force: true });

  // ── 自检：12 个必需文件 ───────────────────────────────────────
  const stillMissing = missingRequiredFiles();
  if (stillMissing.length > 0) {
    console.error(`[preseed-nsis] ✗ 仍缺: ${stillMissing.join(", ")}`);
    process.exit(1);
  }
  console.log(`[preseed-nsis] ✓ 13 个必需文件齐全，tauri build 将跳过全部下载。`);
  console.log(`[preseed-nsis]   makensis : ${path.join(nsisDir, "makensis.exe")}`);
}

try {
  install();
} catch (e) {
  console.error(`[preseed-nsis] ✗ ${e.message}`);
  // 只有真的缓存下东西了才提"重跑会续上"，否则是在骗人。
  const cacheDir = path.join(toolsRoot, ".preseed-cache");
  const cached = existsSync(cacheDir)
    ? readdirSync(cacheDir).filter((f) => existsSync(path.join(cacheDir, f)))
    : [];
  if (cached.length > 0) {
    console.error(
      `[preseed-nsis]   已缓存: ${cached.join(", ")} —— 网络恢复后重跑本脚本即可续上，不会重下这些。`,
    );
  } else {
    console.error(`[preseed-nsis]   本次没有成功缓存任何文件，重跑会从头再来。`);
  }
  process.exit(1);
}
