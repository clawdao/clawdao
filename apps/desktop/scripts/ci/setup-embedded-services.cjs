#!/usr/bin/env node
'use strict';

/**
 * Setup embedded Bun services for ClawDao (plan 006).
 *
 * Generalized from the predecessor script that lived in
 * `apps/desktop/scripts/setup-pi-gateway-runtime.cjs` (removed in
 * v1.1 of the entity-naming dictionary; the path lives on in git
 * history for traceability). For every subdirectory of
 * `apps/desktop/src-tauri/resources/embedded/<name>/` that ships a
 * `manifest.json`, this script:
 *
 *   1. Downloads the runtime binary (Bun, today) matching
 *      `manifest.platforms` for the current host, with **TIMEOUT +
 *      RETRY + npmmirror fallback** (the original script's known bug
 *      was an unbounded `https.get` that hung forever on slow GitHub
 *      responses — repro'd in this session, see commit message of
 *      38f4c14).
 *
 *   2. Copies the entry source from the **bundled** `src/` (already
 *      committed in git under `resources/embedded/<name>/src/`). The
 *      layout is "vendors-stay-in-repo" — no separate `scripts/` tree
 *      needs to be mirrored at build time. (The old design mirrored
 *      `scripts/pi-gateway/src/` → `resources/pi-gateway/src/` every
 *      build, which made the "where does my source live" question
 *      impossible to answer from a casual `ls`.)
 *
 *   3. Writes a production `package.json` (no devDependencies), stages
 *      the committed `bun.lock` into `deps/`, and runs
 *      `bun install --production --frozen-lockfile` to populate `deps/`.
 *
 *   4. For each entry in `manifest.vendors[]`, copies the matching
 *      directory under `vendors/<name>/` from the build-time cache
 *      (`~/.cache/clawdao/vendors/<name>/`) if present, otherwise
 *      just ensures the directory exists.
 *
 * Adding a new service is now: drop a manifest + a src/ directory
 * under `resources/embedded/<name>/` and commit. This script picks
 * it up on the next build.
 *
 * Build-time usage:
 *   node apps/desktop/scripts/ci/setup-embedded-services.cjs
 *   node apps/desktop/scripts/ci/setup-embedded-services.cjs --deps-only
 *   node apps/desktop/scripts/ci/setup-embedded-services.cjs --deps-only --host-bun
 *
 * ⭐ plan 191：`--deps-only` 只做到「`deps/package.json` + `bun.lock` + `deps/node_modules`
 * + `<service>/node_modules` 符号链接」，不编 launcher、不拷运行时资源 —— 给 CI / 只想跑
 * `bun test` 的人用（根 `yarn setup:sidecar`）。`--host-bun` 额外要求改用 PATH 上的 bun
 * （必须是清单钉住的那个版本），省掉一次 ~50MB 下载；它**只能**与 `--deps-only` 同用，
 * 因为整条 setup 的 bundle 必须用自己下载的 bun（自包含不变量）。
 *
 * Environment variables:
 *   BUN_VERSION    – Bun version to download (default: from manifest)
 *   FORCE_SETUP    – Set to "1" to force re-download / re-install
 *   BUN_MIRROR_URL – Override the Bun download base URL
 *                     (default: https://github.com/oven-sh/bun/releases/download)
 *   CLAWDAO_BUN_CACHE_DIR – Persistent build-time Bun cache directory
 *                     (default: ~/.cache/clawdao/bun; "off" disables).
 *                     Holds one validated binary per (version, platform, arch)
 *                     so switching build arches no longer re-downloads Bun.
 */

const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const { dropDepsForProductionBundle } = require('../lib/prune-embedded-deps.cjs');
const { stageBundledRuntimeAssets } = require('../lib/embedded-runtime-assets.cjs');
// ⭐ workspaces 展开的唯一实现（根 scripts/lib/）。2026-12-13 起 preflight /
// clean-workspaces / 本文件共用一份 —— 「显式条目忘了补 package.json」那类事故
// 起因就是三份实现各自漂移（见该文件头部说明）。
const { expandWorkspaceDirs } = require('../../../../scripts/lib/workspace-globs.cjs');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const BUN_VERSION_DEFAULT = '1.4.2';
const FORCE_SETUP = process.env.FORCE_SETUP === '1';

// ⭐ plan 076 S1.4：只在 npm 渠道有意义的依赖（详见 writeProductionPackageJson 的
// 说明）。Tauri 线自带 bun 二进制，不需要 npm 版 `bun`；把它留在暂存生产清单里
// 会让 `bun install --frozen-lockfile` 报 `lockfile had changes, but lockfile is frozen`。
// ⭐ 2026-12-18：导出供 `workspace-membership.test.mjs` 的 bun.lock 守卫复用
// （同一条规则的唯一真值 —— 判据里不许再抄一份）。
const NPM_CHANNEL_ONLY_DEPS = ['bun'];

// ⭐ plan 191：CLI 开关（见文件头的 Build-time usage）。
//   --deps-only : 只装依赖 + 建符号链接，不编 launcher / 不拷运行时资源。
//   --host-bun  : 用 PATH 上的 bun（版本必须等于清单钉的版本）；只能配 --deps-only。
const KNOWN_CLI_FLAGS = ['--deps-only', '--host-bun'];
const CLI_FLAGS = process.argv.slice(2);
const UNKNOWN_CLI_FLAGS = CLI_FLAGS.filter((a) => !KNOWN_CLI_FLAGS.includes(a));
const DEPS_ONLY = CLI_FLAGS.includes('--deps-only');
const HOST_BUN = CLI_FLAGS.includes('--host-bun');

// Default to the gh-proxy GitHub accelerator, which serves the official
// GitHub release artifacts through a CDN that is reachable from
// mainland China. The URL shape stays identical to the upstream
// GitHub URL, so any `${BUN_MIRROR_URL}/bun-v${ver}/bun-...zip`
// constructed from it works on either host. To force the original
// GitHub host, set `BUN_MIRROR_URL=https://github.com/oven-sh/bun/releases/download`.
const BUN_MIRROR_URL =
  process.env.BUN_MIRROR_URL ||
  'https://gh-proxy.com/https://github.com/oven-sh/bun/releases/download';

// Mirror endpoints to try, in order, when the primary mirror fails or
// stalls. The URL template must end such that replacing
// `BUN_MIRROR_URL` with this base in a primary URL like
// `https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-darwin-aarch64.zip`
// produces the equivalent path on the fallback host.
//
// Default: npmmirror's `/-/binary/bun/` path. As of 2026-06 it 302-redirects
// to cdn.npmmirror.com which serves the actual file. (Earlier revisions
// used the unstable `npmmirror.com/mirrors/bun/` path and were removed in
// 91543fa — see that commit message for the path history.)
//
// Override / append with `BUN_MIRROR_FALLBACK_URL=https://your-mirror/path/`
// in the environment.
const BUN_MIRROR_FALLBACKS = process.env.BUN_MIRROR_FALLBACK_URL
  ? [process.env.BUN_MIRROR_FALLBACK_URL]
  : ['https://registry.npmmirror.com/-/binary/bun'];

// HTTP request timeout. The original Bun-download script (the
// predecessor of this one — removed in v1.1 of the entity-naming
// dictionary) had no timeout on `https.get`, which caused it to hang
// on slow / intermittent GitHub responses — see the repro in this
// session's history (commit message of 38f4c14 references this bug).
const HTTP_REQUEST_TIMEOUT_MS = 60_000;
const HTTP_DOWNLOAD_TIMEOUT_MS = 300_000; // 5 min ceiling per attempt
const HTTP_RETRY_BACKOFF_MS = 2_000;

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const SCRIPT_DIR = path.resolve(__dirname);
// __dirname = apps/desktop/scripts/ci  →  4 levels up = repo root
// (NB: the predecessor script lived at apps/desktop/scripts/ and only
//  needed 3 levels. Adding ci/ in between requires 4.)
const PROJECT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..', '..');
// ⭐ plan 076 S1.1：内嵌服务的**发现方式**变了。
//
//   原来：扫 `resources/embedded/`，每个含 `manifest.json` 的子目录 = 一个服务。
//   现在：核心服务就是 workspace 里的 `packages/clawdao/`
//         （= npm 包 `@clawdao/clawdao`，源码即发布物），
//         它的 `manifest.json` 在**包根**（npm 的 `files` 白名单按包根写）。
//   ⇒ 「扫目录找子目录」再也找不到它 —— 只能显式列出。
//
//   注意 Tauri 打包后的落点**没变**：`tauri.conf.json` 的
//   `bundle.resources` 把 `../../packages/clawdao` 映射到 `embedded/agent-server`，
//   所以运行时仍然是 `<resource_dir>/embedded/agent-server/manifest.json`。
const EMBEDDED_SERVICE_DIRS = [
  {
    name: 'agent-server',
    dir: path.join(PROJECT_ROOT, 'packages', 'clawdao'),
  },
];

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

/**
 * Newest mtime (ms) across every file under `rootPath`, recursively.
 * Used to detect dev edits to ANY TypeScript source that haven't been
 * re-bundled into the entry artifact yet — comparing only the entry
 * `.ts` misses edits to sibling modules it imports. Returns 0 when the
 * tree is missing/unreadable (caller treats that as "not newer").
 */
function newestMtimeMs(rootPath) {
  let newest = 0;
  const stack = [rootPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const p = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(p);
        continue;
      }
      try {
        const m = fs.statSync(p).mtimeMs;
        if (m > newest) newest = m;
      } catch {
        // unreadable file — skip
      }
    }
  }
  return newest;
}

function log(scope, msg) {
  console.log(`[setup-embedded-services:${scope}] ${msg}`);
}

/**
 * Human-readable outcome of a spawnSync.
 *
 * `status` is null in TWO very different cases, and printing only `status`
 * makes them indistinguishable:
 *   - `error` set   → the process never started (ENOENT: bad path /
 *                    extensionless binary; EINVAL: a `.cmd` spawned
 *                    without `shell` on Node >= 20.12)
 *   - `signal` set  → the process started and was killed
 * That ambiguity is what turned two separate Windows spawn bugs into an
 * unreadable "Bun build failed (exit null)" in the build log. Always name
 * the real cause.
 */
function describeSpawnResult(result) {
  if (result.error) {
    return `spawn failed (${result.error.code || result.error.name}: ${result.error.message})`;
  }
  if (result.signal) {
    return `killed by signal ${result.signal}`;
  }
  if (result.status === null) {
    // Nothing to report. Say so, rather than rendering the literal
    // "exit null" that made the two real bugs indistinguishable.
    return 'terminated abnormally (no exit code, no signal, no spawn error)';
  }
  return `exit ${result.status}`;
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function readManifest(serviceDir) {
  const manifestPath = path.join(serviceDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found at ${manifestPath}`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    throw new Error(`manifest.json at ${manifestPath} is invalid JSON: ${e.message}`);
  }
  // Minimal schema validation.
  for (const k of ['name', 'version', 'runtime', 'entry', 'platforms']) {
    if (!(k in raw)) {
      throw new Error(`manifest.json at ${manifestPath} missing required key "${k}"`);
    }
  }
  if (raw.runtime !== 'bun') {
    throw new Error(
      `manifest.json at ${manifestPath} declares runtime="${raw.runtime}", ` +
        'only "bun" is supported in this revision. Add the runtime in setup-embedded-services.cjs.',
    );
  }
  return raw;
}

/**
 * 枚举 `resources/embedded/` 下的内嵌服务。
 *
 * ── 「没有 manifest.json 的目录」不是服务，跳过而不是硬失败 ────────────────
 *
 * `resources/embedded/` 历史上只放服务，所以"目录 = 服务"一直成立。但 2026-10-15
 * 前后有两件事打破了这个隐含前提：
 *   - `build-win-universal.mjs` 的 Phase 2 曾把 ARM64 双胞胎暂存在
 *     `resources/embedded/arch/`（现已迁走，见下）
 *   - 旧版构建遗留下来的目录不会自己消失
 *
 * 于是一次 universal 构建之后，**这个脚本自己就跑不动了**：
 *
 *   [setup-embedded-services] FAILED: manifest.json not found at
 *     ...\resources\embedded\arch\manifest.json
 *
 * 而且它坏的位置极差：`discoverServices()` 在 `main()` 的**最开头**，
 * 所以任何一次构建（包括只想打个 x64 包）都会在这里死掉。
 *
 * 判定规则刻意区分两种情况：
 *   - **没有** manifest.json  → 这压根不是服务目录 → 跳过 + 打警告
 *   - **有** manifest.json 但内容非法 / 缺必填键 → 这是真服务的坏清单 →
 *     仍然硬失败（那种错误绝不能被"跳过"掩盖）
 *
 * 「跳过 + 警告」而不是「静默跳过」：残留目录意味着某个构建步骤没跑完，
 * 值得让用户知道。
 */
function discoverServices() {
  const services = [];
  for (const { name, dir } of EMBEDDED_SERVICE_DIRS) {
    if (!fs.existsSync(dir)) {
      console.warn(
        `[setup-embedded-services] service dir missing: ` +
          `${path.relative(process.cwd(), dir)} — skipping.`,
      );
      continue;
    }
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
      // 有目录但没有 manifest.json ⇒ 这压根不是服务目录 ⇒ 跳过 + 打警告。
      console.warn(
        `[setup-embedded-services] skipping non-service directory: ` +
          `${path.relative(process.cwd(), dir)} (no manifest.json).`,
      );
      continue;
    }
    services.push({ name, dir, manifest: readManifest(dir) });
  }
  return services;
}

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Mach-O / ELF / PE binary arch fingerprint
// ---------------------------------------------------------------------------
//
// Used by setupBun() to detect a wrong-arch cached binary BEFORE we try to
// exec it. Without this, on Apple Silicon the cached arm64 bun survives a
// `yarn build:mac:x64 --allow-cross-arch` and ends up bundled into the x86_64
// .app; users on real Intel Macs then hit `Bad CPU type in executable` at
// launch because the runtime can't exec the arm64 binary on x86_64.
//
// Mach-O = the case that bites on Intel + Apple Silicon dual-arch Macs.
// ELF    = defense-in-depth; same risk on ARM64 Linux dev hosts, just rarer.
//
// ── PE was added on 2026-10-15, and it was NOT optional ────────────────────
//
// 这个文件原来有一句注释：「Windows PE detection is omitted: bun is rare on
// Windows-on-ARM and the existing `spawnSync --version` exit-code check
// already fails there.」
//
// **那个前提是错的，而且正好在本项目的构建机上应验。** Windows-on-ARM 能通过
// 系统自带的 x64 模拟层**正常执行 x64 的 bun** —— 所以 `--version` 退出码是 0、
// 版本号也对，version 检查判定"缓存命中"直接跳过重下载。而 `readBinaryArch`
// 在 Windows 上因为没有 PE 分支而恒返回 `'unknown'`，外层那道守卫
//
//   if (cachedArch !== 'unknown' && cachedArch !== targetArch) → 重下载
//
// 又被 `unknown` 短路掉了。两道本该拦住它的检查**同时失效**，x64 的 bun 就
// 原样留在 resources/ 里，被原样拷进 ARM64 构建产物。
//
// 2026-10-15 的真实症状：ARM64 阶段编出的 clawdao.exe 确实是 ARM64
// （PE machine = 0xAA64），但 `embedded/agent-server/bin/bun.exe` 是 x64。
// 好在 `build-win-universal.mjs` 的 `assertPeArch` 拦住了它 ——
// 于是得到的是一次响亮的构建失败，而不是一个「装得上、启动才炸」的包。
//
// 触发条件是 `yarn build` 默认打三个包：同一台机器上一次构建留下的 bun
// 必然是**上一个架构**的，在单包时代那不构成问题（反正是对的架构）。
//
// ponytail: read 4 fields, return a 3-letter string, skip everything else.
// Full Mach-O header parsing is a separate concern; the cputype is unique
// per arch and sits 4 bytes in. If someone adds a third arch, extend the
// switch — no need to walk load commands.

const MACHO_MAGIC_LE = 0xfeedfacf;
const MACHO_MAGIC_BE = 0xcffaedfe;
const ELF_MAGIC = 0x7f454c46; // "\x7fELF"
const MACHO_CPU_X86_64 = 0x01000007;
const MACHO_CPU_ARM64 = 0x0100000c;
const ELF_MACHINE_X86_64 = 0x003e;
const ELF_MACHINE_AARCH64 = 0x00b7;
// PE / COFF —— IMAGE_FILE_MACHINE_*（详见 apps/desktop/scripts/lib/pe-arch.mjs）
const PE_DOS_MAGIC = 0x5a4d; // "MZ"
const PE_SIGNATURE = 0x00004550; // "PE\0\0"
const PE_MACHINE_AMD64 = 0x8664;
const PE_MACHINE_ARM64 = 0xaa64;
// IMAGE_FILE_MACHINE_ARM64EC（0xA641）是"能调 ARM64 也能被 x64 调"的混合产物。
// 它**不算**纯 ARM64 —— 对 bun 我们只信纯架构，判成 unknown 会触发重下载，
// 那比放进一个架构不明的二进制安全。
const PE_MACHINE_ARM64EC = 0xa641;

/** Read the binary at `p` and return one of 'arm64' | 'x86_64' | 'unknown'. */
function readBinaryArch(p) {
  let fd;
  try {
    fd = fs.openSync(p, 'r');
  } catch {
    return 'unknown';
  }
  try {
    // 64 bytes：Mach-O 只需要前 16 字节、ELF64 需要前 20 字节，而 PE 的
    // `e_lfanew` 在 0x3C..0x40 —— **读不满 64 字节就没法看 PE**。
    // （早先这里是 24 字节，加 PE 分支时忘了加大：readUInt32LE(0x3c) 会
    //   RangeError → 被下面的 catch 吞掉 → Windows 上恒返回 'unknown'，
    //   也就是把这次要修的 bug 原样保留下来。）
    const buf = Buffer.alloc(64);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (n < 4) return 'unknown';

    // Mach-O: 64-bit magic = 0xFEEDFACF. The on-disk byte order of the
    // magic tells us the file's endianness:
    //   bytes [cf, fa, ed, fe] → readUInt32BE = 0xcffaedfe → LE file
    //   bytes [fe, ed, fa, cf] → readUInt32LE = 0xfeedfacf → BE file
    // cputype follows the SAME endianness as the magic at offset 4.
    const magicBE = buf.readUInt32BE(0);
    const isMachOLE = magicBE === MACHO_MAGIC_BE;
    const isMachOBE = magicBE === MACHO_MAGIC_LE;
    if (isMachOLE) {
      const cpu = buf.readUInt32LE(4);
      if (cpu === MACHO_CPU_ARM64) return 'arm64';
      if (cpu === MACHO_CPU_X86_64) return 'x86_64';
      return 'unknown';
    }
    if (isMachOBE) {
      const cpu = buf.readUInt32BE(4);
      if (cpu === MACHO_CPU_ARM64) return 'arm64';
      if (cpu === MACHO_CPU_X86_64) return 'x86_64';
      return 'unknown';
    }

    // ELF: magic "\x7fELF" at offset 0. e_machine is a 16-bit value at
    // offset 18 (after 16-byte e_ident + 2 bytes of padding/e_type).
    if (magicBE === ELF_MAGIC && n >= 20) {
      const machine = buf.readUInt16LE(18);
      if (machine === ELF_MACHINE_AARCH64) return 'arm64';
      if (machine === ELF_MACHINE_X86_64) return 'x86_64';
      return 'unknown';
    }

    // PE (Windows): 前 24 字节是 DOS 头，真正要读的 Machine 字段在
    // e_lfanew 指向的 PE header 里，所以这里需要**第二次读**。
    // 与 pe-arch.mjs 的 readPeArch 同构（那边是 ESM，本文件是 CJS，
    // 不能直接 require，所以这里保留一份最小实现 —— 读的字段完全一致：
    // 0x00 "MZ" / 0x3C e_lfanew / e_lfanew "PE\0\0" / e_lfanew+4 Machine）。
    if (n >= 2 && buf.readUInt16LE(0) === PE_DOS_MAGIC) {
      if (n < 0x40) return 'unknown'; // 读不到 e_lfanew
      const peOffset = buf.readUInt32LE(0x3c);
      // e_lfanew 规范上可以到 4GB-1；夹一个上界，避免拿垃圾偏移去读。
      if (!Number.isSafeInteger(peOffset) || peOffset < 0 || peOffset > 0x100000) {
        return 'unknown';
      }
      const pe = Buffer.alloc(6);
      const peRead = fs.readSync(fd, pe, 0, 6, peOffset);
      if (peRead < 6) return 'unknown';
      if (pe.readUInt32LE(0) !== PE_SIGNATURE) return 'unknown';
      const machine = pe.readUInt16LE(4);
      if (machine === PE_MACHINE_ARM64) return 'arm64';
      if (machine === PE_MACHINE_AMD64) return 'x86_64';
      if (machine === PE_MACHINE_ARM64EC) return 'unknown';
      return 'unknown';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

// Every OS spelling we can be handed — a Rust triple segment
// (`windows-msvc`, `apple-darwin`), Node's `os.platform()` (`win32`), or
// Bun's release name (`windows`) — normalized to the ONE id Node uses.
//
// This matters because `getPlatform().platform` is simultaneously:
//   - the key into `manifest.platforms.*` / `manifest.runtimes[].bin.*`
//     (written with Node ids, e.g. "win32" -> "bin/bun.exe"), and
//   - the label we print and store in temp filenames.
//
// The mapping back to Bun's own spelling happens once, in `bunPlatformMap`
// below. Getting this wrong is silent and fatal: `manifest.platforms[?]`
// misses, the `|| 'bin/bun'` default in setupBun() wins, and on Windows the
// runtime lands at `bin/bun` with no `.exe` — a file the OS will not spawn
// (see https://github.com/oven-sh/bun/issues/... / CreateProcess). The
// downstream symptom is `bun build` returning `status: null` and a
// confusing "Bun build failed (exit null)".
const NODE_PLATFORM_IDS = {
  win32: 'win32',
  windows: 'win32',
  darwin: 'darwin',
  macos: 'darwin',
  linux: 'linux',
};

function toNodePlatformId(raw) {
  return NODE_PLATFORM_IDS[String(raw).toLowerCase()];
}

function getPlatform() {
  // Cross-arch build override. Tauri's beforeBuildCommand spawns us in a
  // child process; if the parent (e.g. scripts/ci/build-mac.mjs) set
  // CLAWDAO_BUN_TARGET_TRIPLE, honor it so we download the bun matching
  // the BUILD target, not the host's CPU. Without this, `yarn build:mac:x64
  // --allow-cross-arch` on Apple Silicon leaves an arm64 bun in the x86_64
  // .app and Intel users see `Bad CPU type in executable` at launch.
  const tripleOverride = process.env.CLAWDAO_BUN_TARGET_TRIPLE;

  let platform, archRaw;
  if (tripleOverride) {
    // Universal macOS is a fat-binary triple (`universal-apple-darwin`)
    // produced by cargo-zigbuild. We don't have a universal bun release
    // and don't yet lipo two single-arch buns into one, so pick a
    // concrete arch to download. Choose x86_64 because:
    //   - Intel Macs cannot run arm64 binaries at all (the bug being
    //     fixed in this PR).
    //   - Apple Silicon Macs can run x86_64 binaries via Rosetta 2 with
    //     a small perf hit, but they CAN run them — better to ship
    //     something usable to everyone than arm64-only.
    if (tripleOverride === 'universal-apple-darwin') {
      archRaw = 'x64';
      platform = 'darwin';
      console.log('[setup-embedded-services] universal triple: using x86_64 bun (Rosetta-runnable on Apple Silicon; native on Intel)');
    } else {
      // Parse `aarch64-apple-darwin` / `x86_64-unknown-linux-gnu` / etc.
      const m = /^(aarch64|x86_64|arm64|arm)-([^-]+)-(.+)$/.exec(tripleOverride);
      if (!m) {
        throw new Error(
          `CLAWDAO_BUN_TARGET_TRIPLE="${tripleOverride}" is not a valid target triple`,
        );
      }
      // m[3] is the OS segment — it carries vendor suffixes
      // (`linux-gnu`, `windows-msvc`, `apple-darwin`). Strip them to get the
      // bare OS name, then normalize to the Node id. Do NOT assign the
      // raw/stripped segment to `platform`: "windows" is Bun's release
      // spelling, not the manifest key, and it silently broke every
      // `manifest.platforms[platform]` lookup on Windows (see
      // toNodePlatformId above).
      const osSeg = m[3].replace(/-(gnu|musl|msvc|apple)$/i, '');
      // Triple arch → script arch. Rust says `x86_64`; Node says `x64`;
      // bun's release says `x64`. So map `x86_64` → `x64`.
      const archMap = { aarch64: 'aarch64', x86_64: 'x64', arm64: 'aarch64', arm: 'aarch64' };
      archRaw = archMap[m[1]];
      platform = toNodePlatformId(osSeg);
    }
  } else {
    platform = toNodePlatformId(os.platform());
    archRaw = os.arch();
    // Node's native arch spelling → the canonical 'aarch64' / 'x64'.
    const archMapNode = { arm64: 'aarch64', x64: 'x64' };
    archRaw = archMapNode[archRaw];
  }

  if (!platform || !archRaw) {
    throw new Error(
      `Unsupported platform/arch: ${platform}/${archRaw}` +
        (tripleOverride ? ` (from CLAWDAO_BUN_TARGET_TRIPLE="${tripleOverride}")` : ''),
    );
  }

  // Bun's release archive naming uses `windows` (not `win32` like Node).
  // The zip is named e.g. `bun-windows-x64.zip` — using `win32-x64` would
  // 404 against every mirror. The `bunPlatform` field is the value that
  // belongs in the Bun release-zip filename.
  const bunPlatformMap = { win32: 'windows', darwin: 'darwin', linux: 'linux' };
  const bunPlatform = bunPlatformMap[platform] || platform;

  // Final canonical arch: 'aarch64' (Rust + bun) or 'x64' (Rust + bun).
  const archNorm = archRaw === 'x64' ? 'x64' : 'aarch64';

  return {
    platform,
    arch: archNorm,
    platformId: `${platform}-${archNorm}`,
    bunPlatformId: `${bunPlatform}-${archNorm}`,
  };
}

// ---------------------------------------------------------------------------
// HTTP download with TIMEOUT + RETRY + MIRROR FALLBACK
// ---------------------------------------------------------------------------

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Download a file with:
 *   - HTTP_REQUEST_TIMEOUT_MS connection timeout
 *   - HTTP_DOWNLOAD_TIMEOUT_MS overall download ceiling
 *   - HTTP_RETRY_ATTEMPTS retries with HTTP_RETRY_BACKOFF_MS backoff
 *   - Fallback mirrors tried in order if primary URL fails
 *
 * Resolves to the local file path on success. Throws after exhausting
 * all attempts and mirrors.
 */
function downloadWithRetries(urls, dest, label) {
  return downloadWithRetriesImpl(urls.slice(), 0, dest, label);
}

function downloadWithRetriesImpl(urls, mirrorIdx, dest, label) {
  if (urls.length === 0) {
    return Promise.reject(new Error(`All ${mirrorIdx} mirror(s) failed for ${label}`));
  }
  const url = urls[0];
  return downloadOnce(url, dest, label).catch(async (err) => {
    console.error(
      `  [download] ${url} failed: ${err.message} (${urls.length - 1} mirrors remaining)`,
    );
    sleep(HTTP_RETRY_BACKOFF_MS);
    return downloadWithRetriesImpl(urls.slice(1), mirrorIdx + 1, dest, label);
  });
}

function downloadOnce(url, dest, label) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { file.close(); } catch (_) {}
      // Note: deliberately do NOT unlink `dest` on failure. The retry
      // path passes the same `dest` to downloadOnce again, which uses
      // fs.createWriteStream to overwrite. If we unlink here and the
      // retry's stream never flushes (e.g. timeout, connection reset),
      // we end up with a missing file even though the previous attempt
      // might have downloaded 98% of it. Leaving a partial file is
      // always strictly better than no file at all — the next unzip
      // will simply fail with "not a zip" rather than "no such file",
      // which is easier to diagnose.
      reject(err);
    };

    let request;
    try {
      request = https.get(url, { timeout: HTTP_REQUEST_TIMEOUT_MS }, (response) => {
        if (
          (response.statusCode === 302 || response.statusCode === 301) &&
          response.headers.location
        ) {
          // Follow one redirect manually so the timeout + retry logic
          // applies to the final URL.
          file.close();
          fs.unlinkSync(dest);
          downloadOnce(response.headers.location, dest, label).then(resolve, fail);
          return;
        }
        if (response.statusCode !== 200) {
          fail(new Error(`HTTP ${response.statusCode}`));
          return;
        }
        const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
        let downloaded = 0;
        let lastLogged = 0;
        response.on('data', (chunk) => {
          downloaded += chunk.length;
          if (totalBytes > 0 && downloaded - lastLogged > 5 * 1024 * 1024) {
            const percent = Math.round((downloaded / totalBytes) * 100);
            log('download', `  ${label}: ${percent}% (${(downloaded / 1024 / 1024).toFixed(1)}MB)`);
            lastLogged = downloaded;
          }
        });
        response.pipe(file);
        file.on('finish', () => {
          if (settled) return;
          settled = true;
          file.close();
          resolve();
        });
      });
    } catch (e) {
      fail(e);
      return;
    }

    request.on('timeout', () => {
      try { request.destroy(); } catch (_) {}
      fail(new Error(`connect timed out after ${HTTP_REQUEST_TIMEOUT_MS}ms`));
    });
    request.on('error', fail);

    // Overall download ceiling — independent of the per-chunk idle timer.
    setTimeout(() => {
      try { request.destroy(); } catch (_) {}
      fail(new Error(`download exceeded ${HTTP_DOWNLOAD_TIMEOUT_MS}ms ceiling`));
    }, HTTP_DOWNLOAD_TIMEOUT_MS).unref();
  });
}

async function downloadWithRetry(url, dest, label) {
  // Mirror fallbacks: only build a fallback URL when one is actually
  // configured. (Earlier versions unconditionally called
  // `url.replace(BUN_MIRROR_URL, BUN_MIRROR_FALLBACKS[0])`, which —
  // when BUN_MIRROR_FALLBACK_URL was unset — produced a literal
  // "undefined/<rest-of-path>" URL that always failed with "Invalid
  // URL" on the first real network blip.)
  const fallbackUrls = BUN_MIRROR_FALLBACKS[0]
    ? [url.replace(BUN_MIRROR_URL, BUN_MIRROR_FALLBACKS[0])].filter((u) => u !== url)
    : [];
  return downloadWithRetries([url, ...fallbackUrls], dest, label);
}

// ---------------------------------------------------------------------------
// Bun install
// ---------------------------------------------------------------------------

function resolveBunVersion() {
  // Manifest doesn't carry Bun version (yet — could add later). Fall
  // back to env, then to a hard-coded default. Per-service version
  // overrides can be added by extending the manifest schema.
  return process.env.BUN_VERSION || BUN_VERSION_DEFAULT;
}

// ---------------------------------------------------------------------------
// Persistent Bun cache (added 2026-12-13)
// ---------------------------------------------------------------------------
//
// **问题**：`packages/clawdao/bin/bun` 是仓库里**只有一个格子**的运行时落点
// （按当前目标平台决定文件名 `bun` / `bun.exe`）。可是 `yarn release` 在
// macOS 上会 arm64 → x64 → universal **连打三个架构**，每换一次架构就要覆盖
// 那个格子 ⇒ 下一次构建的"版本对得上就跳过"必然不成立 ⇒ 每次构建都重新下载
// 50~100MB 的 Bun。下载完的 zip 又立刻被删掉（见 setupBun 的 finally），
// 什么也没留下可以复用。
//
// **解法**：在仓库**之外**按 `(bun 版本, bun 平台 id)` 留一份**校验通过**的
// 二进制。命中 ⇒ 直接拷贝（几十毫秒），不碰网络；未命中 ⇒ 走原来的下载 +
// 解压 + 校验，成功后再回填缓存。
//
// 缓存目录默认 `~/.cache/clawdao/bun`（与文档里的
// `~/.cache/clawdao/vendors/<name>/` 同一家族），可用
// `CLAWDAO_BUN_CACHE_DIR` 覆盖；设成 `off` 可关闭（测试 / 只读 HOME 场景）。
// 缓存可以随时整个删掉 —— 删掉只会退化成"下次重新下载"。
//
// 注意：缓存里存的是**已经过架构校验 + `--version` 校验**的二进制，且在
// macOS 上是在 ad-hoc 签名**之后**回填的，所以命中时拷出来的就是可直接
// 启动的产物。二进制用「先写临时文件再 rename」落盘，避免并发构建读到半份
// 文件。
//
// CI 侧：把这个目录挂进 job cache 即可让冷 checkout 也命中
// （例：GitHub Actions `actions/cache` 的 path，或 GitLab `cache: paths`）。

const BUN_CACHE_DIR_ENV = 'CLAWDAO_BUN_CACHE_DIR';

// Cache entries smaller than this are treated as truncated downloads. Real
// Bun builds are ~50–120 MB; the floor is deliberately far below that so it
// never rejects a legitimate (future, slimmer) build, but still catches an
// obviously half-written file.
const MIN_CACHED_BUN_BYTES = 10 * 1024 * 1024;

/**
 * Where the persistent Bun cache lives.
 *
 * Pure helper (env + home dir injectable) so tests don't depend on the real
 * `$HOME`. Returns `null` when the cache is explicitly disabled.
 */
function resolveBunCacheDir(env = process.env, home = os.homedir()) {
  const raw = env[BUN_CACHE_DIR_ENV];
  if (raw !== undefined && String(raw).trim() !== '') {
    const value = String(raw).trim();
    if (value === 'off' || value === '0' || value.toLowerCase() === 'false') {
      return null;
    }
    return path.resolve(value);
  }
  if (!home) return null;
  return path.join(home, '.cache', 'clawdao', 'bun');
}

/** Runtime filename inside the cache entry (manifest uses the same split). */
function bunCacheBinaryName(platform) {
  return platform === 'win32' ? 'bun.exe' : 'bun';
}

/**
 * `<cacheDir>/bun-v<ver>/<bunPlatformId>/bun[.exe]`
 *
 * `bunPlatformId` (e.g. `darwin-aarch64`) already encodes OS + arch, so one
 * cache entry serves every target triple that maps to the same artifact.
 */
function bunCacheBinaryPath(cacheDir, bunVer, hostPlatform) {
  return path.join(
    cacheDir,
    `bun-v${bunVer}`,
    hostPlatform.bunPlatformId,
    bunCacheBinaryName(hostPlatform.platform),
  );
}

/** Run `<bun> --version`; returns the trimmed version or null. */
function readBunVersion(p) {
  const out = spawnSync(p, ['--version'], { encoding: 'utf8' });
  if (out.status !== 0) return null;
  const version = (out.stdout || '').trim();
  return version || null;
}

/**
 * Is the file at `candidate` a usable Bun for the CURRENT build?
 *
 * `readArch` / `readVersion` are injectable so the unit tests can exercise
 * every rejection branch without a real Bun binary.
 */
function inspectCachedBun(candidate, opts) {
  const {
    wantedVersion,
    targetArch,
    readArch = readBinaryArch,
    readVersion = readBunVersion,
  } = opts;

  if (!candidate || !fs.existsSync(candidate)) {
    return { ok: false, reason: 'not present' };
  }
  let stat;
  try {
    stat = fs.statSync(candidate);
  } catch (e) {
    return { ok: false, reason: `stat failed (${e.code || e.message})` };
  }
  if (!stat.isFile()) return { ok: false, reason: 'not a regular file' };
  if (stat.size < MIN_CACHED_BUN_BYTES) {
    return { ok: false, reason: `suspiciously small (${stat.size} bytes)` };
  }
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
  } catch {
    return { ok: false, reason: 'not executable' };
  }

  const arch = readArch(candidate);
  // Strict here (unlike the repo-slot guard, which tolerates 'unknown' for
  // backwards compatibility): a cache entry with an unreadable header is
  // either truncated or not a Bun build, and re-downloading is cheap.
  if (arch === 'unknown') return { ok: false, reason: 'unrecognized binary format' };
  if (arch !== targetArch) {
    return { ok: false, reason: `arch ${arch} != target ${targetArch}` };
  }

  const version = readVersion(candidate);
  if (!version) return { ok: false, reason: '`--version` failed' };
  if (version !== wantedVersion) {
    return { ok: false, reason: `version ${version} != ${wantedVersion}` };
  }
  return { ok: true, version, arch };
}

/**
 * Atomically place `srcPath` at `destPath` (copy with mode 0755, then rename).
 *
 * rename() instead of copyFileSync-in-place matters on two axes:
 *   - a running Bun (dev sidecar) holds `destPath`; overwriting it in place
 *     fails with ETXTBSY on Linux, while rename swaps the directory entry;
 *   - a concurrent build either sees the old file or the new one, never a
 *     half-written binary.
 */
function copyBunIntoPlace(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmp = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.copyFileSync(srcPath, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, destPath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* rename succeeded or cleanup failed */ }
  }
}

/**
 * Best-effort write of a validated binary into the persistent cache.
 * Never throws: a cache write failure (read-only HOME, full disk) must not
 * break a build that already has a working Bun.
 */
function storeBunInCache(cacheDir, bunVer, hostPlatform, srcPath, scope = 'bun-cache') {
  if (!cacheDir) return null;
  const dest = bunCacheBinaryPath(cacheDir, bunVer, hostPlatform);
  try {
    copyBunIntoPlace(srcPath, dest);
    log(
      scope,
      `cached Bun v${bunVer} (${hostPlatform.bunPlatformId}) at ${dest} — ` +
        `next build reuses it; delete that file to force a fresh download.`,
    );
    return dest;
  } catch (e) {
    log(scope, `WARN: could not write Bun cache at ${dest}: ${e.message}`);
    return null;
  }
}

// The runtime binary's path for the resolved platform, read from the
// service manifest.
//
// Deliberately THROWS on a miss instead of falling back to a literal
// default. The `|| 'bin/bun'` this replaces is what made the
// win32-vs-windows key drift invisible: the lookup missed, the default
// won, and Windows got a PE file at `bin/bun` with no `.exe` — which the
// OS refuses to spawn, surfacing ~40 lines later as an unreadable
// "Bun build failed (exit null)". A missing key is a manifest bug and
// belongs at this line.
function resolveRuntimeBinRel(manifest, hostPlatform) {
  const rel = manifest.platforms?.[hostPlatform.platform]?.bin;
  if (!rel) {
    const available = Object.keys(manifest.platforms || {}).join(', ') || '(none)';
    throw new Error(
      `manifest.json for "${manifest.name}" has no platforms["${hostPlatform.platform}"].bin. ` +
        `Manifest keys must use Node's platform id (win32 / darwin / linux) — not Bun's ` +
        `release spelling ("windows") and not a raw Rust triple segment ("windows-msvc"). ` +
        `Resolved platform was "${hostPlatform.platformId}"; manifest declares: ${available}.`,
    );
  }
  return rel;
}

// Cross-platform cleanup: the manifest names the runtime binary
// differently per OS (e.g. darwin/linux use \`bin/bun\`, win32 uses
// \`bin/bun.exe\`). When a developer commits a \`bin/bun\` from macOS
// and the next build is on Windows, the script writes a fresh
// \`bin/bun.exe\` — but the stale macOS \`bin/bun\` lingers in the
// resource directory and Tauri happily bundles it into the .app,
// producing a Windows installer that ships a Mach-O binary. So we
// prune every other-platform binary from the bin/ directory before
// downloading the target one.
function pruneOtherPlatformBins(serviceDir, manifest, keepRel) {
  const binDir = path.join(serviceDir, 'bin');
  if (!fs.existsSync(binDir)) return;
  const keepAbs = path.normalize(path.join(serviceDir, keepRel));
  for (const entry of fs.readdirSync(binDir)) {
    if (entry === '.gitkeep') continue;
    if (entry !== 'bun' && entry !== 'bun.exe') continue;
    const full = path.join(binDir, entry);
    if (path.normalize(full) === keepAbs) continue;
    try {
      const stat = fs.lstatSync(full);
      fs.rmSync(full, { recursive: stat.isDirectory(), force: true });
      console.log(`[setup-embedded-services:${manifest.name}] pruned other-platform binary ${path.relative(serviceDir, full)}`);
    } catch (e) {
      // best-effort; not fatal
    }
  }
}

// ---------------------------------------------------------------------------
// macOS: ad-hoc re-sign so launchd doesn't block on attestation
// ---------------------------------------------------------------------------
//
// The official Bun release is signed with Bun's Developer ID
// (`Developer ID Application: Jarred Sumner`) but is NOT notarized.
// macOS 15+ stamps every such binary with `com.apple.provenance` and
// runs an online attestation when a parent process fork+execs it. When
// the parent is a GUI app (Tauri, launched by double-click or via
// `tauri dev`), the attestation has no UI context to surface its
// prompt and the child blocks in `posix_spawn` forever — leaving the
// parent stuck in the spawn path with a ~28 KB RSS zombie and no
// healthcheck progress. The visible symptom is "ClawDao hangs at
// startup, dock shows an 'exec' placeholder window, no main window".
//
// Re-signing the binary with an ad-hoc signature (`-s -`) tells macOS
// "this is a user-trusted local build, skip attestation". The ad-hoc
// signature has no Team Identifier; `spctl` still rejects the file
// under `gatekeeper-assess`, but launchd skips the `provenance`
// online check and the child runs immediately. This is the same
// posture Electron's `gatekeeper-assess: false` flag opts into.
//
// On non-macOS this is a no-op. Failure is a soft warning, not a
// setup failure — without it the user just hits the hang on first
// dev:desktop launch and re-runs this script manually (or the next
// `cargo clean` + setup cycle picks it up).
function adhocSignBunIfMac(name, bunPath) {
  if (process.platform !== 'darwin') return;

  const sign = spawnSync(
    'codesign',
    ['-s', '-', '--force', '--deep', bunPath],
    { encoding: 'utf8' },
  );
  if (sign.status === 0) {
    const verify = spawnSync(
      'codesign',
      ['-dvvv', bunPath],
      { encoding: 'utf8' },
    );
    const teamLine = (verify.stdout || '')
      .split('\n')
      .find((l) => l.startsWith('TeamIdentifier='));
    log(name, `ad-hoc signed ${bunPath} (${teamLine?.trim() || 'team=ad-hoc'})`);
  } else {
    log(
      name,
      `WARN: codesign --force --deep ${bunPath} failed (status=${sign.status}); ` +
        'macOS may hang when Tauri spawns this bun. ' +
        `stderr: ${(sign.stderr || '').trim().slice(0, 200)}`,
    );
  }
}

/**
 * ⭐ plan 191：`--deps-only --host-bun` 用 PATH 上的 bun（CI 用
 * `oven-sh/setup-bun` 装上来的那个），省掉一次 ~50MB 下载。
 *
 * 版本必须**等于清单钉住的那个**：`deps/node_modules` 是随包发布的生产树，
 * 版本不同会改变 `bun.lock` 的安装/解析行为（本仓已有 `node:sqlite` 与
 * Bun 版本的兼容性教训）⇒ 不一致就直接失败，而不是"装上了就算"。
 */
function resolveHostBun() {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates = (process.env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.join(dir, exe));
  const found = candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(
      '--host-bun 要求 bun 在 PATH 上（CI 用 oven-sh/setup-bun 安装，本地装 bun 即可）；' +
        '省略 --host-bun 会让本脚本下载清单钉住的版本。',
    );
  }
  const out = spawnSync(found, ['--version'], { encoding: 'utf8' });
  const actual = (out.stdout || '').trim();
  const expected = resolveBunVersion();
  if (out.status !== 0 || actual !== expected) {
    throw new Error(
      `--host-bun 找到的 bun 是 ${actual || 'unknown'}（${found}），但清单钉的是 ${expected}。` +
        '版本不一致会改变 bun.lock 的安装行为（deps/ 是随包发布的生产树）；' +
        '省略 --host-bun 会自动下载钉住的版本。',
    );
  }
  return found;
}

async function setupBun(serviceDir, manifest, hostPlatform) {
  const name = manifest.name;
  const bunVer = resolveBunVersion();
  const binRel = resolveRuntimeBinRel(manifest, hostPlatform);
  const bunPath = path.join(serviceDir, binRel);

  // hostPlatform.arch is 'aarch64' or 'x64'; readBinaryArch() speaks
  // 'arm64' / 'x86_64'. Normalize once and reuse for both the repo-slot
  // guard and the persistent-cache check.
  const targetArch = hostPlatform.arch === 'aarch64' ? 'arm64' : 'x86_64';
  const bunCacheDir = resolveBunCacheDir();
  const cachedBunPath = bunCacheDir
    ? bunCacheBinaryPath(bunCacheDir, bunVer, hostPlatform)
    : null;

  // Always prune other-platform binaries first — the cached-target
  // check below only protects against downloading a duplicate copy,
  // not against the wrong-OS binary being bundled.
  pruneOtherPlatformBins(serviceDir, manifest, binRel);

  // Defense in depth: even on a native-arch host, a stale wrong-arch bun
  // can sit in resources/ from a previous cross-arch build. spawnSync
  // `--version` would catch it on cross-arch hosts (exit 86), but on
  // same-arch hosts the binary executes fine AND reports the right
  // version, so the version check below would skip re-download — leaving
  // the wrong-arch binary to be bundled into the .app. Fingerprint-check
  // first so we always rebuild when arch != target.
  if (!FORCE_SETUP && fs.existsSync(bunPath)) {
    const cachedArch = readBinaryArch(bunPath);
    if (cachedArch !== 'unknown' && cachedArch !== targetArch) {
      log(
        name,
        `Cached ${binRel} is ${cachedArch}, target is ${targetArch}; ` +
          'wrong-arch (re-run after a cross-arch build on the host). Re-downloading.',
      );
      try { fs.rmSync(bunPath, { force: true }); } catch { /* best effort */ }
    }
  }

  if (!FORCE_SETUP && fs.existsSync(bunPath)) {
    const out = spawnSync(bunPath, ['--version'], { encoding: 'utf8' });
    const version = (out.stdout || '').trim();
    if (out.status === 0 && version === bunVer) {
      log(name, `Bun ${version} already cached for ${hostPlatform.platformId}, skipping download.`);
      // Self-heal the persistent cache: if the repo slot is good but the
      // cache entry is missing (first build after this feature landed, or
      // the cache was deleted), seed it so the next arch flip can reuse it.
      if (cachedBunPath && !fs.existsSync(cachedBunPath)) {
        storeBunInCache(bunCacheDir, bunVer, hostPlatform, bunPath, name);
      }
      // macOS: re-apply ad-hoc signature on the cached binary too. Setup
      // can hit this path on a re-run after the user pulled a fresh
      // repo, and the cached bun was originally downloaded (and signed)
      // by a prior setup — but the signature can be invalidated by
      // `xattr -d`, `xcode-select --install` reinstalls, or manual
      // `cp` over the file. Cheap to verify and re-sign; see the
      // macOS block further down for the full rationale.
      adhocSignBunIfMac(name, bunPath);
      return bunPath;
    }
    if (out.status !== 0) {
      log(
        name,
        `Cached ${binRel} is not a working Bun binary (${describeSpawnResult(out)}); re-downloading.`,
      );
    } else {
      log(name, `Bun version mismatch (cached=${version}, wanted=${bunVer}), re-downloading.`);
    }
  }

  // ── Persistent cache hit: copy instead of downloading ────────────────
  //
  // This is the whole point of the cache: an arm64 → x64 → universal
  // release build flips the repo slot three times, and before this the
  // second and third flips each re-downloaded Bun (~50–100 MB).
  if (!FORCE_SETUP && cachedBunPath) {
    const hit = inspectCachedBun(cachedBunPath, {
      wantedVersion: bunVer,
      targetArch,
    });
    if (hit.ok) {
      copyBunIntoPlace(cachedBunPath, bunPath);
      log(
        name,
        `reusing cached Bun v${hit.version} (${hostPlatform.bunPlatformId}) from ` +
          `${cachedBunPath} — no download.`,
      );
      // The cached copy was signed before it was stored, but re-signing is
      // cheap and covers a signature invalidated since then (see above).
      adhocSignBunIfMac(name, bunPath);
      return bunPath;
    }
    if (hit.reason !== 'not present') {
      log(name, `ignoring Bun cache at ${cachedBunPath} (${hit.reason}); downloading.`);
    }
  }

  // Bun ships zips named e.g. bun-darwin-aarch64.zip (no double .zip).
  // Note: `bunPlatformId` (windows/darwin/linux + x64/aarch64), not
  // `platformId` (win32/darwin/linux + ...), because Bun's release
  // archive uses `windows` while Node uses `win32`. See getPlatform().
  const primaryZipUrl = `${BUN_MIRROR_URL}/bun-v${bunVer}/bun-${hostPlatform.bunPlatformId}.zip`;
  const zipPath = path.join(os.tmpdir(), `bun-v${bunVer}-${hostPlatform.platformId}.zip`);

  await downloadWithRetry(primaryZipUrl, zipPath, `Bun v${bunVer}`);

  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bun-extract-'));
  try {
    // Cross-platform zip extraction. Originally used `unzip` which is
    // not available on Windows out of the box. `tar -xf <zip>` works on:
    //   - macOS (BSD tar, default) — supports zip, on PATH
    //   - Windows 10 1803+ (`C:\Windows\System32\tar.exe`) — bsdtar, supports
    //     zip, BUT NOT on PATH by default. We resolve the full path via
    //     `%SystemRoot%\System32\tar.exe` so the lookup works regardless of
    //     the calling shell's PATH state.
    //   - Linux: GNU tar usually handles zip via libarchive, but on
    //     GNU tar 1.35 (Ubuntu 24.04 noble default) the zip reader was
    //     dropped — `tar -xf <zip>` fails with "This does not look like a
    //     tar archive". We detect that fallback case by checking for
    //     `unzip` on PATH; if present, we use it. If `unzip` is also
    //     missing, we rethrow with an actionable message.
    //
    // `-C` is portable. We drop `-q` because Windows tar prints to stderr
    // for some flags; stdio:'inherit' is fine here since the output is
    // informational only.
    function extractZip(zipPath, destDir) {
      let usedUnzip = false;
      try {
        // On Windows, resolve bsdtar at its well-known absolute path so we
        // don't depend on the calling shell having C:\Windows\System32 on
        // PATH (which is not the default). On other platforms, plain `tar`
        // is on PATH.
        const tarExe = process.platform === 'win32'
          ? `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\tar.exe`
          : 'tar';
        execSync(`"${tarExe}" -xf "${zipPath}" -C "${destDir}"`, { stdio: 'inherit' });
      } catch (tarErr) {
        // Check whether unzip is on PATH before falling back
        let hasUnzip = false;
        try {
          execSync(`command -v unzip`, { stdio: 'ignore' });
          hasUnzip = true;
        } catch {
          hasUnzip = false;
        }
        if (!hasUnzip) {
          throw new Error(
            `tar -xf failed and unzip is not on PATH (likely WSL2 with GNU tar 1.35, ` +
              `which doesn't support zip). Install unzip:\n` +
              `    Linux:  sudo apt install -y unzip\n` +
              `    macOS:  brew install unzip\n` +
              `    Win:    bundled (no install needed)\n` +
              `Original error: ${tarErr.message}`,
          );
        }
        console.log(`[setup-embedded-services:${name}] tar -xf failed; falling back to unzip`);
        execSync(`unzip -q -o "${zipPath}" -d "${destDir}"`, { stdio: 'inherit' });
        usedUnzip = true;
      }
      return usedUnzip;
    }
    extractZip(zipPath, extractDir);

    // Bun release zips are usually flat (just `bun` at root), but some
    // older releases wrap the binary in a `bun-<platform>-<arch>/`
    // subdirectory. Search recursively so we don't break on either
    // layout.
    function findBunBinary(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && (entry.name === 'bun' || entry.name === 'bun.exe')) {
          return full;
        }
        if (entry.isDirectory()) {
          const found = findBunBinary(full);
          if (found) return found;
        }
      }
      return null;
    }
    const extracted = findBunBinary(extractDir);
    if (!extracted) {
      throw new Error(
        `bun binary not found inside ${zipPath} (searched ${extractDir} recursively; ` +
          `top-level entries: ${fs.readdirSync(extractDir).join(', ')})`,
      );
    }
    copyBunIntoPlace(extracted, bunPath);

    // ── 落地即校验架构（2026-10-15 加）────────────────────────────────
    //
    // 下面的 `--version` 检查**抓不到错架构**：Windows-on-ARM 能通过系统自带的
    // x64 模拟层正常执行 x64 的 bun，退出码 0、版本号也对。所以一份架构不对的
    // bun（镜像串了 artifact、或上游改了命名）会一路"验证通过"进到安装包里，
    // 直到用户第一次跑 agent 任务才以 ERROR_BAD_EXE_FORMAT 崩。
    //
    // 在这里失败的好处：报错发生在下载后的第 1 秒，而不是十分钟后的打包末尾；
    // 而且错误信息能直接指出「拿到了 aarch64 的包，里面却是 x86_64 的 bun」。
    {
      const gotArch = readBinaryArch(bunPath);
      if (gotArch !== 'unknown' && gotArch !== targetArch) {
        fs.rmSync(bunPath, { force: true }); // 别把错的留下冒充"已缓存"
        throw new Error(
          `Downloaded Bun for ${hostPlatform.bunPlatformId} is actually ${gotArch} ` +
            `(expected ${targetArch}): ${zipPath}\n` +
            `  The mirror served a mismatched artifact, or upstream renamed the ` +
            `release file. Refusing to cache a wrong-arch binary — it would ship ` +
            `inside the installer and break every agent task with ERROR_BAD_EXE_FORMAT.`,
        );
      }
    }

    const out = spawnSync(bunPath, ['--version'], { encoding: 'utf8' });
    const version = (out.stdout || '').trim();
    // Verify the copy actually RUNS before declaring success. An empty
    // version here means the file landed somewhere the OS won't execute
    // (e.g. `bin/bun` with no `.exe` on Windows) — the build would carry
    // on and fail much later with an opaque spawn error instead.
    if (out.status !== 0 || !version) {
      throw new Error(
        `Bun was extracted to ${bunPath} but does not execute: ` +
          `${describeSpawnResult(out)}${version ? '' : ' (no --version output)'}. ` +
          `Expected a runnable binary at the manifest's ` +
          `platforms["${hostPlatform.platform}"].bin ("${binRel}").`,
      );
    }
    log(name, `Bun ${version} installed at ${bunPath}`);

    // macOS: ad-hoc re-sign so launchd doesn't block on attestation. See
    // `adhocSignBunIfMac` for the full rationale.
    adhocSignBunIfMac(name, bunPath);

    // Store AFTER signing so a cache hit yields a launch-ready binary.
    storeBunInCache(bunCacheDir, bunVer, hostPlatform, bunPath, name);
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
    if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  }
  return bunPath;
}

// ---------------------------------------------------------------------------
// Per-service source + deps setup
// ---------------------------------------------------------------------------

function setupServiceSource(service) {
  const { name, dir, manifest } = service;
  const entryAbs = path.join(dir, manifest.entry);

  // The manifest's `entry` (e.g. "bin/launcher.js") is a compiled artifact
  // produced from `src/launcher.ts`. Rebuild it when:
  //   1. The artifact is missing (cold start / wiped)
  //   2. ANY file under `src/` is newer than the artifact (dev edit)
  //   3. `FORCE_REBUILD=1` is set (CI / after dep upgrades)
  //
  // 2026-07-24 — bug 005/006 follow-up. Without the mtime check, dev
  // edits to `src/launcher.ts` silently fail to take effect because
  // Tauri reads the existing `bin/launcher.js` from `target/debug/
  // embedded/agent-server/`. The previous "skip if exists" behavior
  // forced every dev iteration through a manual `rm bin/launcher.js`
  // + restart. Now the dev loop is "edit .ts → trigger rebuild → done".
  //
  // 2026-07-31 — the check used to compare ONLY `src/launcher.ts`
  // against the artifact. Edits to any other module the launcher
  // imports (pi-runtime.ts, cwd.ts, pi-chat.ts, ...) did NOT trigger a
  // rebuild, so source fixes silently never reached the running
  // sidecar (this is exactly how the Windows "cwd must be absolute"
  // fix stayed unshipped). We now take the newest mtime across the
  // whole `src/` tree.
  // ⭐ plan 076 S1.1：TS 入口由 manifest 声明（`tsEntry`），fallback 才是旧的反推。
  const tsSrc = path.join(
    dir,
    manifest.tsEntry || path.join('src', path.basename(manifest.entry, '.js') + '.ts'),
  );
  const srcNewest = fs.existsSync(tsSrc) ? newestMtimeMs(path.join(dir, 'src')) : 0;
  const entryMtime = fs.existsSync(entryAbs) ? fs.statSync(entryAbs).mtimeMs : 0;
  const entryStale =
    !fs.existsSync(entryAbs) ||
    process.env.FORCE_REBUILD === '1' ||
    (srcNewest > 0 && srcNewest > entryMtime);
  if (entryStale) {
    if (!fs.existsSync(tsSrc)) {
      throw new Error(
        `Manifest entry "${manifest.entry}" not found at ${entryAbs}, ` +
        `and TypeScript source ${tsSrc} does not exist either. ` +
        `Cannot build service "${name}".`,
      );
    }
    const bunPath = findBunBinaryForDir(dir);
    if (!bunPath) {
      throw new Error(
        `Manifest entry "${manifest.entry}" missing and Bun is not available ` +
        `in ${dir}/bin/ to regenerate it. Re-run after the Bun install step.`,
      );
    }
    const reason = !fs.existsSync(entryAbs)
      ? 'entry missing'
      : process.env.FORCE_REBUILD === '1'
        ? 'FORCE_REBUILD=1'
        : 'src newer than entry';
    log(name, `compiling ${path.relative(dir, tsSrc)} → ${path.relative(dir, entryAbs)} via Bun (${reason})`);
    fs.mkdirSync(path.dirname(entryAbs), { recursive: true });
    const buildResult = spawnSync(bunPath, [
      'build', tsSrc,
      '--outfile', entryAbs,
      '--target', 'bun',
      '--format', 'esm',
    ], { stdio: 'inherit' });
    if (buildResult.status !== 0) {
      // Bun can fail on Windows-on-ARM64 (x64 Bun under emulation crashes
      // with STATUS_ILLEGAL_INSTRUCTION), or on hosts without the AVX2
      // / etc. instruction set Bun expects. Fall back to TypeScript's
      // own tsc (already a devDependency in the workspace) so a build
      // can still complete. The emitted .js may have slightly different
      // runtime semantics than Bun's bundle, but the launcher source
      // is small and only uses standard TS features.
      log(name, `Bun build failed (${describeSpawnResult(buildResult)}); falling back to tsc`);

      // Run tsc through `process.execPath` against the real JS entry,
      // NOT the `node_modules/.bin/tsc[.cmd]` shim. Two independent
      // Windows traps, both of which surface as `status: null`:
      //   1. Node >= 20.12 / 22 / 24 refuses to spawn a `.cmd` without
      //      `shell: true` (the CVE-2024-27980 mitigation) — spawnSync
      //      returns `error: EINVAL` and the process NEVER starts.
      //   2. `.bin\tsc.cmd` is a shim that invokes bare `node` resolved
      //      from PATH. Packaging and CI shells frequently have no `node`
      //      on PATH (this repo is driven through an absolute node.exe),
      //      and the shim then exits 1 with "'node' is not recognized".
      const tscJs = path.join(
        findWorkspaceRoot(dir), 'node_modules', 'typescript', 'bin', 'tsc',
      );
      if (!fs.existsSync(tscJs)) {
        throw new Error(
          `Failed to compile ${tsSrc} via Bun (${describeSpawnResult(buildResult)}) and tsc ` +
          `fallback not found at ${tscJs}. On Windows-on-ARM64, either pre-build ` +
          `bin/launcher.js on a Mac with \`bun build src/launcher.ts --outfile bin/launcher.js --target bun\` ` +
          `and commit the result, or install typescript in the workspace.`,
        );
      }
      const tscResult = spawnSync(process.execPath, [
        tscJs,
        tsSrc,
        '--rootDir', path.join(dir, 'src'),
        '--outDir', path.dirname(entryAbs),
        '--target', 'ES2022',
        '--module', 'ESNext',
        '--moduleResolution', 'Bundler',
        '--skipLibCheck',
        '--noEmit', 'false',
        '--noEmitOnError', 'false',
        '--esModuleInterop',
        '--resolveJsonModule',
      ], { stdio: 'inherit', cwd: dir });
      if (tscResult.status !== 0) {
        throw new Error(
          `Failed to compile ${tsSrc} via tsc fallback: ${describeSpawnResult(tscResult)}.`,
        );
      }
      // tsc with --outFile for a single .ts file emits a .js next to the
      // source. The .js will be at <dir>/src/launcher.js; move it to
      // <dir>/bin/launcher.js.
      const emittedFromSrc = path.join(dir, 'src', path.basename(manifest.entry, '.js') + '.js');
      if (emittedFromSrc !== entryAbs && fs.existsSync(emittedFromSrc)) {
        fs.copyFileSync(emittedFromSrc, entryAbs);
        fs.unlinkSync(emittedFromSrc);
      }
    }
  }
  log(name, `entry ok: ${entryAbs}`);
}

// Find the workspace root by walking up from `start` looking for a
// package.json that has a `workspaces` field (yarn workspaces) or a
// `pnpm-workspace.yaml` (pnpm). Used as the base for resolving tsc
// and other dev-time binaries.
function findWorkspaceRoot(start) {
  let cur = start;
  for (let i = 0; i < 8 && cur !== path.dirname(cur); i++) {
    const pkg = path.join(cur, 'package.json');
    if (fs.existsSync(pkg)) {
      try {
        const data = JSON.parse(fs.readFileSync(pkg, 'utf8'));
        if (data.workspaces || data.pnpm) return cur;
      } catch {}
    }
    cur = path.dirname(cur);
  }
  return start;
}

// ---------------------------------------------------------------------------
// ⭐ plan 191：内嵌服务目录**不许**同时是 yarn workspace 成员
// ---------------------------------------------------------------------------
//
// 为什么（2026-12-13 真机事故，plan 189 §5 取证）：
// `<service>/node_modules` 是指向 `deps/node_modules` 的符号链接，而
// `deps/node_modules` 是 bun 按 `bun.lock` 装出来的**生产树**。yarn v1 会把
// 每个 workspace 的 `node_modules/` 当成自己管的目录，按根 store 的 hoist
// 结果做「精确清单 + 删多余」——它顺着符号链接写进去，于是每次
// `yarn install` 都把生产树裁成残树（实测 8 个声明依赖只剩 `pino` 与它的
// 两个传递依赖），紧随其后的构建就死在 `stageBundledRuntimeAssets()`
// （`photon_rs_bg.wasm` 随被删的包一起消失）。
//
// 结构上的修法：让 yarn **完全不认领**这个路径（把该目录从根
// `package.json` 的 workspaces 里摘出去），见根 `workspaces` 的显式列表。
// 本断言是第二道门：谁把 `packages/*` 通配加回来，构建当场失败，而不是
// 让 `isDepsPopulated()` 的自愈把问题盖过去。
function listYarnWorkspaceDirs(rootDir = PROJECT_ROOT) {
  // ⭐ 展开逻辑只留一份：根 `scripts/lib/workspace-globs.cjs`（preflight /
  //   clean-workspaces / 本文件共用）。这里的判据只需要「目录」形态。
  return expandWorkspaceDirs(rootDir);
}

function normalizePathForCompare(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

/** 该服务目录是否被根 `workspaces` 命中（命中 = yarn 会管它的 `node_modules/`）。 */
function isServiceYarnWorkspaceMember(serviceDir, rootDir = PROJECT_ROOT) {
  const target = normalizePathForCompare(serviceDir);
  return listYarnWorkspaceDirs(rootDir).some(
    (dir) => normalizePathForCompare(dir) === target,
  );
}

/** 命中即抛错（fail-fast）：见上面的事故说明。 */
function assertServiceNotYarnWorkspace(serviceDir, rootDir = PROJECT_ROOT) {
  if (!isServiceYarnWorkspaceMember(serviceDir, rootDir)) return;
  throw new Error(
    `内嵌服务目录同时是 yarn workspace 成员：${path.relative(rootDir, serviceDir)}。\n` +
      `yarn v1 会把 workspace 的 node_modules/ 当成自己管的目录并按根 store 的 hoist ` +
      `结果裁剪；而该路径是指向 deps/node_modules/（bun 按 bun.lock 装的生产树）的符号链接 ` +
      `⇒ 每次 yarn install 都会把生产树删成残树（2026-12-13 事故；见 ` +
      `docs/plans/v1/v1.0.39/189-image-engine-keep-awake-dispatch-budget.md §5 与 plan 191）。\n` +
      `修法：把它从根 package.json 的 workspaces 里摘出去（用显式列表，别用 packages/* 通配）。`,
  );
}

// Find the bun binary that the setup just installed under <dir>/bin/.
// Returns absolute path or null. We use this rather than the host's
// global `bun` because the service is supposed to be self-contained —
// the Bun it bundles with itself should be the one that builds its own
// launcher.
function findBunBinaryForDir(dir) {
  // On Windows ONLY `bin/bun.exe` is a candidate. Accepting an
  // extensionless `bin/bun` here re-opens the trap that
  // resolveRuntimeBinRel() exists to close: an extensionless PE is a
  // perfectly valid file that the OS will not execute, so picking it
  // turns a clear "bun is missing" into a silent spawn failure.
  const candidates = process.platform === 'win32'
    ? ['bin/bun.exe']
    : ['bin/bun'];
  for (const rel of candidates) {
    const p = path.join(dir, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function writeProductionPackageJson(service) {
  const { name, dir, manifest } = service;
  const srcPkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(srcPkgPath)) {
    throw new Error(`package.json missing at ${srcPkgPath}`);
  }
  const srcPkg = JSON.parse(fs.readFileSync(srcPkgPath, 'utf8'));

  // Strip devDependencies + scripts + engines. Keep only what Bun needs
  // to resolve and run the entry point at runtime.
  //
  // ⭐ plan 076 S1.4：还要剥掉**只在 npm 渠道有意义**的依赖。
  //
  //   `bun` 这个 npm 包是给**消费者**准备的 —— `npm i -g @clawdao/clawdao`
  //   之后机器上就有 bun 二进制，CLI shim（bin/clawdao.mjs）不必要求用户
  //   自己装 Bun（plan 076 B1-a）。
  //
  //   但 **Tauri 这条线自带真正的 bun 二进制**（`bin/bun`，由本脚本
  //   `setupBun` 下载），根本不需要 npm 版 bun；而把它塞进暂存依赖树会
  //   让 Tauri 产物**平白多 70 MB**，还会让 `bun install --frozen-lockfile`
  //   因为「清单比 lockfile 多一个依赖」而失败（实测：extra dep ⇒
  //   `lockfile had changes, but lockfile is frozen`，optionalDependencies
  //   同病）。
  //
  //   ⇒ 这条线上「运行时依赖集」与「发布依赖集」**故意不同**，此处是那个
  //     差集的唯一落点。
  const runtimeDeps = { ...(srcPkg.dependencies || {}) };
  const stripped = [];
  for (const dep of NPM_CHANNEL_ONLY_DEPS) {
    if (dep in runtimeDeps) {
      stripped.push(dep);
      delete runtimeDeps[dep];
    }
  }

  const prodPkg = {
    name: srcPkg.name || `@clawdao/${manifest.name}`,
    version: srcPkg.version || manifest.version,
    type: srcPkg.type || 'module',
    description: srcPkg.description,
    private: true,
    dependencies: runtimeDeps,
  };

  // Write the production manifest into deps/ — NOT back over the
  // source `dir/package.json`. The source file is the full development
  // manifest (with `scripts`, `devDependencies`, `engines`) and
  // overwriting it would silently destroy those fields on every build,
  // which is exactly what happened in the failed run that motivated
  // this fix (the tracked `agent-server/package.json` lost its
  // `scripts`/`devDependencies`/`engines` blocks).
  const depsDir = path.join(dir, 'deps');
  fs.mkdirSync(depsDir, { recursive: true });
  const dstPkgPath = path.join(depsDir, 'package.json');
  fs.writeFileSync(dstPkgPath, JSON.stringify(prodPkg, null, 2) + '\n', 'utf8');
  log(
    name,
    `wrote production package.json (${Object.keys(prodPkg.dependencies).length} deps` +
      (stripped.length ? `, stripped npm-channel-only: ${stripped.join(', ')}` : '') +
      `) → ${dstPkgPath}`,
  );
}

// 返回声明过、但在 `deps/node_modules/` 顶层找不到的依赖（空数组 = 树是完整的）。
//
// ⚠ 判据必须是**全部**声明依赖都在，不能像 2026-07-25 那版只 spot-check 一个。
//
// 2026-12-13 真机事故（v1.0.39 发版构建）：`yarn build` → build-desktop.mjs
// Step 1 跑 `yarn install`（**在** Step 3 的 setup-embedded-services 之前），
// 而 yarn v1 工作区会把 `packages/clawdao` 当成 workspace 管理它的
// `node_modules/`；那个路径恰好是指向 `deps/node_modules/` 的**符号链接**
// ⇒ yarn 顺着链接写进去，按自己的 hoist 结果裁剪整棵树：根 `node_modules`
// 里已有的同版本包全部删掉，只留下与根版本冲突的少数包
// （实测 8 个直接依赖只剩 `pino@9.14.0` 及其两个传递依赖；`.bin` 全指向
// `../../../../../node_modules/...`，即 yarn 的 hoist 布局）。
//
// 旧判据「只要有一个声明依赖存在就算装好」看到 `pino` 就跳过 `bun install`
// ⇒ `bun build` 用残留树、plan 189 的 wasm 资源找不到 ⇒ 构建在
// `stageBundledRuntimeAssets()` 失败，报错却指向"请重新安装依赖"，
// 而重装恰好会被下一次 `yarn install` 再抹掉。
//
// 现在改判据：**每一个**声明的直接依赖都必须在顶层存在，否则整树视为不可信、
// 重装。根依赖在 bun 的 hoisted linker 下必然落顶层（版本冲突只会让*传递*
// 依赖嵌套），所以这条不会有误报；万一误报，代价只是一次重装（慢），
// 而漏报的代价是坏产物（plan 189 的图片全部被丢弃）。
//
// ⭐ plan 191：结构上已经让 yarn 不再认领这个路径（`packages/clawdao` 退出
// workspaces，见 assertServiceNotYarnWorkspace）。本判据保留为**第二道防线**：
// 它挡的是别的写穿路径（`npm install`、手工 `rm`、并行会话等），以及
// 将来有人误改依赖归属却只跑了一次构建的情况。
function findMissingDeclaredDeps(nmPath, deps) {
  const declared = Object.keys(deps || {});
  if (declared.length === 0) return [];
  if (!fs.existsSync(nmPath)) return declared;
  try {
    if (!fs.statSync(nmPath).isDirectory()) return declared;
  } catch {
    return declared;
  }
  // 裸名（`hono`）与作用域名（`@earendil-works/pi-coding-agent`）都按
  // `node_modules/<name>` 判断：作用域包在磁盘上是
  // `node_modules/@scope/name/`，path.join 会正确拼出两段。
  return declared.filter((dep) => !fs.existsSync(path.join(nmPath, dep)));
}

function isDepsPopulated(nmPath, deps) {
  return findMissingDeclaredDeps(nmPath, deps).length === 0;
}

/**
 * ⭐ plan 076 S1.1：把 `deps/` 里的**构建期垃圾**清掉。
 *
 * 背景（实测）：`deps/.bun-tmp/` 是 bun 安装依赖时留下的临时 npm 缓存，
 * 里面全是**断链**（176 个 `@@@1` 符号链接指向已删除的缓存条目）。
 * Tauri 的资源打包器会**递归遍历**被映射的目录，遇到断链就直接
 * `resource path ... doesn't exist` 硬失败 —— 而且失败信息指向一个
 * 与打包毫无关系的路径（`deps/.bun-tmp/install/cache/jws/4.0.1@@@1`），
 * 排查方向会被带偏。
 *
 * 这个目录**本来就绝不该进包**（它是 bun 的临时缓存），所以在这里直接清掉，
 * 顺带保证「本地跑过 setup」的机器也能出包。
 */
function pruneDepsJunk(service) {
  const { name, dir } = service;
  const junk = path.join(dir, 'deps', '.bun-tmp');
  if (!fs.existsSync(junk)) return;
  try {
    fs.rmSync(junk, { recursive: true, force: true });
    log(name, 'pruned deps/.bun-tmp (bun 的临时 npm 缓存，含断链，绝不能进包)');
  } catch (err) {
    console.warn(`[setup-embedded-services] ${name} WARN: 无法清理 ${junk}: ${err.message}`);
  }
}

function stageServiceLockfile(service) {
  const { name, dir } = service;
  const depsDir = path.join(dir, 'deps');
  const srcLock = path.join(dir, 'bun.lock');
  const dstLock = path.join(depsDir, 'bun.lock');

  // Keep one committed, cross-platform lockfile as the source of truth.
  // `deps/` is generated/ignored, so Bun must be pointed at the
  // canonical `bun.lock` explicitly; otherwise a fresh install resolves
  // the `^` ranges from package.json again and can drift by host.
  if (!fs.existsSync(srcLock)) {
    if (fs.existsSync(dstLock)) fs.rmSync(dstLock, { force: true });
    log(name, `WARN: no bun.lock at ${srcLock}; dependency install will resolve fresh.`);
    return false;
  }

  fs.copyFileSync(srcLock, dstLock);
  log(name, `staged canonical bun.lock → ${dstLock}`);
  return true;
}

async function installServiceDeps(service, bunPath) {
  const { name, dir } = service;
  const depsDir = path.join(dir, 'deps');
  const nmPath = path.join(depsDir, 'node_modules');
  // ⭐ 先清 bun 的临时缓存（见 pruneDepsJunk 的说明）：它含断链，
  //   而 Tauri 的资源打包器遇到断链会硬失败。
  pruneDepsJunk(service);
  const hasCanonicalLockfile = stageServiceLockfile(service);

  // Read the just-written production manifest so we can validate the
  // cached install against the *declared* deps, not just the existence
  // of `deps/node_modules/`.  Two stale-state cases must be caught
  // here (see findMissingDeclaredDeps):
  //   - an empty dir left by an aborted run;
  //   - a tree that was re-shaped by another package manager (yarn v1
  //     writes through the `<service>/node_modules` → `deps/node_modules`
  //     symlink and prunes everything the root store already satisfies).
  const prodPkg = JSON.parse(fs.readFileSync(path.join(depsDir, 'package.json'), 'utf8'));
  const declaredDeps = prodPkg.dependencies || {};
  const declaredCount = Object.keys(declaredDeps).length;

  if (!FORCE_SETUP && isDepsPopulated(nmPath, declaredDeps)) {
    log(name, `deps/node_modules already populated, skipping bun install.`);
  } else {
    const installArgs = hasCanonicalLockfile
      ? 'install --production --frozen-lockfile'
      : 'install --production';
    // 说清楚**为什么**要重装：上一次的树被别的包管理器改写过是真实故障，
    // 只写 "missing or empty" 会让下一次排查以为是空目录。
    const missingDeps = FORCE_SETUP ? [] : findMissingDeclaredDeps(nmPath, declaredDeps);
    const reason = FORCE_SETUP
      ? 'FORCE_SETUP=1'
      : missingDeps.length === declaredCount
        ? 'missing or empty'
        : `incomplete — missing ${missingDeps.length}/${declaredCount} declared deps: ${missingDeps.join(', ')}`;
    log(name, `deps/node_modules ${reason}; running bun ${installArgs} in ${depsDir}...`);
    try {
      execSync(`"${bunPath}" ${installArgs}`, {
        cwd: depsDir,
        stdio: 'inherit',
        timeout: 600_000,
        // BUN_INSTALL points at Bun's global cache (downloads, hoist
        // bookkeeping, etc.). We deliberately route it OUT of the
        // `agent-server/` resource tree: the Tauri bundler recursively
        // walks every byte under `resources/embedded/<name>/` and
        // would otherwise pack the entire 100+ MB `.bun-tmp` (and every
        // stale path inside it) into the NSIS installer. Routing to
        // `os.tmpdir()` keeps the bundle small AND avoids "os error 2"
        // mid-bundle when a .bun-tmp entry is removed between the
        // resource-list snapshot and makensis's read pass.
        env: { ...process.env, BUN_INSTALL: path.join(os.tmpdir(), 'clawdao-bun-install') },
      });
    } catch (bunErr) {
      // Bun can fail on Windows-on-ARM64 (x64 Bun under emulation crashes
      // with STATUS_ILLEGAL_INSTRUCTION) or on hosts missing CPU features
      // Bun expects. The runtime needs Bun, but the deps install itself
      // only needs *any* package manager that can read package.json.
      // Fall back to `npm install --production` so the bundle step can
      // complete. Keep npm from writing a second lockfile: Bun's
      // canonical bun.lock remains the only committed lock source.
      log(name, `bun install failed (${bunErr.message.split('\n')[0]}); falling back to npm install --production`);
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      execSync(`${npmCmd} install --production --no-package-lock --no-audit --no-fund --loglevel=error`, {
        cwd: depsDir,
        stdio: 'inherit',
        timeout: 600_000,
      });
    }
    log(name, `deps installed.`);
  }

  // Bun resolves `import 'hono'` from the source file's directory by
  // walking up until it finds node_modules/. Our entry is at
  // `<service>/src/launcher.ts` but the install root is `<service>/deps/`.
  // Symlink `<service>/node_modules` → `<service>/deps/node_modules` so
  // bun finds the deps from the source's perspective.
  //
  // On Windows, `fs.symlinkSync(..., 'dir')` requires either Developer
  // Mode or an elevated process — without either, the call *silently
  // succeeds in writing a stub file containing the target path* (an
  // observed behavior on WoA without Developer Mode), which then
  // breaks cargo's resource walk during the next `tauri build` with
  // "拒绝访问。 (os error 5)". Switching to `'junction'` (a directory
  // reparse point) works on every Windows install without privileges,
  // and Bun + cargo treat a junction the same as a directory.
  const linkPath = path.join(service.dir, 'node_modules');
  const linkTarget = path.join('deps', 'node_modules');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(linkPath);
    } else if (stat.isDirectory()) {
      // Real directory — replace with link. (Shouldn't happen in
      // practice because deps/node_modules is the only place we
      // install, but be defensive.)
      fs.rmSync(linkPath, { recursive: true, force: true });
    } else {
      // Stub file from a previous failed symlink attempt on Windows
      // (e.g. a 17-byte file containing "deps/node_modules" that
      // setup-embedded left behind when symlinkSync silently failed).
      // The .unlinkSync above only catches true symlinks; a plain
      // file is neither a symlink nor a directory, so fall through
      // here. Delete it so the symlink/junction call below can take
      // its place.
      fs.unlinkSync(linkPath);
    }
  } catch (_) {
    // doesn't exist yet — fine
  }
  try {
    fs.symlinkSync(linkTarget, linkPath, linkType);
    log(name, `linked ${linkPath} -> ${linkTarget} (type=${linkType})`);
  } catch (e) {
    if (e.code !== 'EEXIST') {
      log(name, `WARN: could not create node_modules link: ${e.message}`);
    }
  }

  // Strip build-only artifacts so the Tauri NSIS bundle doesn't abort with
  // `os error 2` on the first unreachable resource.
  //
  // Two separate failure modes land here, and they need different fixes:
  //
  // (1) **Missing file.** `bun install --production` is non-deterministic
  //     about which sourcemaps it pulls — most main entries have maps, but
  //     ~3K subpath entries (mostly @aws-sdk / @smithy / @opentelemetry /
  //     hono / zod) don't. The NSIS `File` command emits one line per
  //     resource and the very first unreachable one aborts the whole
  //     installer. We run this every build (not just after a fresh
  //     install) so a stale `node_modules/` from a previous run also
  //     gets cleaned.
  //
  // (2) **MAX_PATH.** NSIS's `File` command goes through the Win32 ANSI
  //     API *without* the `\\?\` prefix, so it cannot open a path of
  //     260+ characters (MAX_PATH is 260 including the NUL, so the real
  //     ceiling is 259). `@mistralai/mistralai` ships auto-generated
  //     OpenAPI modules with ~100-char basenames; nested under
  //     `pi-coding-agent/node_modules/@mistralai/mistralai/esm/models/
  //     operations/`, the TypeScript declarations pushed the full path
  //     to exactly 260 — right on the cliff edge. This is what the
  //     2026-10-03 `yarn build:win:x64` run died on:
  //       failed opening file "...executepost.d.ts"
  //       Error in script "installer.nsi" on line 34523 -- aborting
  //     Deleting `.d.ts` (and the maps) removes 16,052 files and takes the
  //     count of over-limit paths from 38 down to 8. It does NOT reach
  //     zero — the four remaining offenders are runtime `.js` and cannot
  //     be deleted without breaking the Mistral provider. `check-
  //     toolchain.mjs` reports those so you shorten the build path
  //     (e.g. `subst X: C:\dev\clawdao`) instead of losing a compile.
  //
  // Cost: ~16k files / tens of MiB removed per service. The JS runtime
  // never reads type declarations or sourcemaps; the loss is dev-time
  // stack-trace fidelity and `go-to-definition` inside the bundle only.
  // Idempotent — running twice removes nothing.
  // ⭐ plan 191：`--deps-only` **不裁** —— 这一层裁剪是**打包**问题（NSIS 的
  //   `File` 命令遇到缺失的 sourcemap 会整包 abort；`.d.ts` 会撞 MAX_PATH）。
  //   dev / CI 的树不打包，却要用类型：裁掉 `.d.ts` 之后 `tsc` 会对每个
  //   `import ... from 'hono'` 报 TS7016（实测 51 条），编辑器也失去跳转。
  //   整包裁剪仍然发生在完整 setup / 发布构建里（那也是 deps 真正会被装进
  //   安装包的时候）。
  if (DEPS_ONLY) {
    log(name, 'deps-only: 保留 .d.ts / *.map（裁剪只服务于打包，见 plan 191）');
    return;
  }
  const pruned = cleanServiceDeps(service);
  log(
    name,
    `pruned ${pruned} build-only files (.d.ts / *.map) from deps/node_modules`,
  );
}

// Recursively walk `<service>/deps/node_modules/` and remove every
// `*.d.ts`, `*.d.ts.map` and `*.js.map`. Returns the number of files removed.
// Tolerates EACCES on individual leaves (junctions racing the walk
// surface this on Windows) — logs and continues rather than aborting
// the whole build.
function cleanServiceDeps(service) {
  const nm = path.join(service.dir, 'deps', 'node_modules');
  if (!fs.existsSync(nm)) return 0;
  let removed = 0;
  const stack = [nm];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      log(service.name, `WARN: cleanServiceDeps cannot read ${dir}: ${e.message}`);
      continue;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(p);
      } else if (
        e.isFile() &&
        (e.name.endsWith('.d.ts') ||
          e.name.endsWith('.d.ts.map') ||
          e.name.endsWith('.js.map'))
      ) {
        try {
          fs.rmSync(p, { force: true });
          removed += 1;
        } catch (_) {
          // raced; ignore
        }
      }
    }
  }
  return removed;
}

// Strip the npm development cruft that `cleanServiceDeps` above does not
// cover: whole `test/` / `__tests__/` / `benchmark/` / `docs/` trees and
// the binary fixtures they carry (.zip / .tgz).
//
// This is an antivirus-mitigation step, not a size optimization. The 1.0.32
// Windows updater was blocked mid-install by 火绒 with
// 「这是敲诈病毒，会勒索您的钱财」 naming
//   embedded\agent-server\deps\node_modules\thread-stream\
//     test\ts-commonjs-default-export.zip
// — a test fixture that should never have been in an installer. The AV's
// heuristic is understandable: a large UNSIGNED installer that unpacks an
// LZMA cab containing .zip archives, then writes executables into a
// user-writable directory, is the shape of a dropper. Removing the
// archives-within-archives takes away the evidence; it does not replace
// signing the installer (scripts/sign-windows-artifacts.cjs), which is
// the actual fix for AV reputation.
//
// Runs after every build step so nothing that needs those files at build
// time can observe them missing, and is idempotent.

/**
 * Release builds only: drop `deps/node_modules` from the shipped payload
 * entirely, because `bin/launcher.js` already inlines the whole graph.
 *
 * Gated on `CLAWDAO_BUNDLE_PRUNE_DEPS=1`, which the release build scripts set
 * and `yarn dev:desktop` does not — **dev 也要留着 deps/node_modules**：
 * `bin/launcher.js` 是 `bun build --target bun` 的产物，而 bun build 需要
 * 完整的依赖树才能把整张图 inline 进去（删了就得重装，且 prebuild-clean
 * 每次发版都会强制重建 bundle）。See prune-embedded-deps.cjs for the
 * full rationale and the 2026-10-14 isolated-directory verification.
 *
 * This runs after `pruneDepsForBundle`, so the finer-grained npm-cruft pass
 * stays useful on its own (and on dev builds, where the opt-in is off).
 */
function dropDepsForProductionBundleStep(service) {
  const stats = dropDepsForProductionBundle(service.dir);
  if (!stats.enabled) return;
  if (!stats.dropped) {
    if (fs.existsSync(path.join(service.dir, 'deps', 'node_modules'))) {
      log(
        service.name,
        `WARNING: could not delete deps/node_modules — it will ship as-is. ` +
          `A locked file or a permission problem in the build tree is the usual cause.`,
      );
    }
    return;
  }
  const mb = (stats.bytesSaved / (1024 * 1024)).toFixed(1);
  log(
    service.name,
    `dropped deps/node_modules from the bundle: ${stats.removedEntries} files, ~${mb} MiB. ` +
      `bin/launcher.js already inlines the graph (CLAWDAO_BUNDLE_PRUNE_DEPS=1).`,
  );
}

// ---------------------------------------------------------------------------
// Vendors — removed in v1.0.26 (openclaw vendor dropped; future vendors go
// through their own package.json + a dedicated setup script).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function setupService(service, hostPlatform) {
  const { name } = service;
  log(name, `=== ${name} (${service.manifest.version}) ===`);

  // ⭐ plan 191：先确认这个目录不归 yarn 管，再做任何安装/编译。
  //   命中 ⇒ 构建当场失败（否则 yarn install 会把 deps 树剪成残树）。
  assertServiceNotYarnWorkspace(service.dir);

  // Bun install is shared across services; download once and reuse.
  // (We re-use the same path for all services to avoid duplicating
  // ~50MB of binary across N bundled services.)
  // ⭐ `--deps-only --host-bun` 跳过下载，直接用 PATH 上同版本的 bun。
  const bunPath =
    DEPS_ONLY && HOST_BUN
      ? resolveHostBun()
      : await setupBun(service.dir, service.manifest, hostPlatform);

  // Order matters here:
  //   1. writeProductionPackageJson → emits deps/package.json
  //   2. installServiceDeps        → stages canonical bun.lock into deps/,
  //                                   runs bun/npm install, then symlinks
  //                                   <dir>/node_modules →
  //                                   <dir>/deps/node_modules so source
  //                                   files in <dir>/src/ can resolve
  //                                   their bare imports (e.g. 'hono').
  //   3. setupServiceSource        → compiles the launcher via Bun or
  //                                   tsc — both need the deps installed
  //                                   before they can resolve imports.
  //   The previous order had setupServiceSource BEFORE installServiceDeps,
  //   which made both Bun build and the tsc fallback fail with
  //   "Could not resolve: hono" / "Cannot find module 'hono'" on a
  //   fresh checkout. The re-launcher depends on those modules at
  //   compile time (for type / import declarations), not just at
  //   runtime.
  writeProductionPackageJson(service);
  await installServiceDeps(service, bunPath);

  // ⭐ plan 191：`--deps-only` 在依赖（+ 符号链接）就绪后停下。
  //   给 CI / 只想跑 `bun test` 的人用（根 `yarn setup:sidecar`）：
  //   不编 launcher、不拷运行时资源，也就不需要 bin/bun 与资源清单。
  if (DEPS_ONLY) {
    log(
      name,
      'deps-only: 依赖与 node_modules 链接已就绪（不编 launcher / 不拷运行时资源）。',
    );
    return;
  }

  setupServiceSource(service);
  // ⭐ v1.0.39 / plan 189 —— 编译产物运行时要从磁盘读的资源（如图片处理引擎的
  //   wasm）必须在 `deps/node_modules` 被(可选的)生产裁剪删掉**之前**放到产物旁边。
  //   bun build 会把这些依赖的 `__dirname` 烘成构建机路径，用户机器上读不到
  //   ⇒ 安装包里所有图片被丢弃。缺资源 = 产物必坏 ⇒ 这里直接让构建失败。
  const assets = stageBundledRuntimeAssets(service.dir);
  if (assets.staged.length > 0) {
    log(service.name, `staged runtime assets next to launcher: ${assets.staged.join(', ')}`);
  }

  // LAST, because everything above may still need those files at build
  // time: strip the npm development cruft that `bun install --production`
  // faithfully ships (test suites, benchmarks, docs, and their .zip /
  // .map payloads) now that no build step needs it. See
  // scripts/lib/prune-embedded-deps.cjs for why this matters — a large
  // unsigned installer unpacking archive-inside-archive .zip fixtures into
  // a user-writable directory is the exact shape 火绒 flags as a dropper,
  // and it cost a real user the 1.0.32 upgrade.
  // ⚠ 这里**曾经**还调 `pruneDepsForBundle(service)`（就地删 test/docs/benchmark/
// .zip/.map）。2026-10-14 移除了它，原因是它会**破坏下一次构建**：
//
//   prebuild-clean.mjs 每次发版都会删掉 bin/launcher.js，强制重新
//   `bun build`；而 bun build 需要**完整**的 deps/node_modules。细粒度裁剪
//   把 doc/ 等目录删掉之后，`deps/node_modules` 仍然"存在"，于是下一次
//   `bun install` 认为已就绪而跳过（"already populated, skipping"），
//   紧接着的 bun build 就炸：
//
//       compiling src\launcher.ts → bin\launcher.js via Bun (entry missing)
//       4 | var Document = require('./doc/Document.js');
//       error: Could not resolve: "./doc/Document.js"
//
//   在生产模式下这层裁剪更是纯浪费：紧接着的 dropDepsForProductionBundleStep
//   会把整棵树删掉，先剪一遍只是白花时间。
//
// 保留 `pruneNodeModulesForBundle` 作为经过测试的工具函数（它的测试同时记录了
// 这个坑），但流水线不再调用它。唯一进流水线的是整树删除 —— 它把
// deps/node_modules 整个删掉，下次 `bun install` 因为目录不存在而重装，
// 树重新变成完整的，bun build 自然能跑。

dropDepsForProductionBundleStep(service);
}

async function main() {
  // ⭐ plan 191：CLI 开关只认白名单。拼错一个字母就静默跑整条 setup
  //   （或更糟：静默跑成"只装依赖"）会把问题藏到很久以后，所以这里直接失败。
  if (UNKNOWN_CLI_FLAGS.length > 0) {
    throw new Error(
      `未知参数：${UNKNOWN_CLI_FLAGS.join(' ')}。支持：${KNOWN_CLI_FLAGS.join(' / ')}。`,
    );
  }
  if (HOST_BUN && !DEPS_ONLY) {
    throw new Error(
      '--host-bun 只能和 --deps-only 一起用：整条 setup 必须用它自己安装的 bun 去 bundle ' +
        '（自包含不变量 —— 见 findBunBinaryForDir 的说明），PATH 上的 bun 不保证同版本/同平台。',
    );
  }

  console.log(
    `[setup-embedded-services] Target: ` +
      EMBEDDED_SERVICE_DIRS.map((s) => path.relative(PROJECT_ROOT, s.dir)).join(', '),
  );
  if (DEPS_ONLY) {
    console.log(
      `[setup-embedded-services] Mode: deps-only` +
        (HOST_BUN ? ' (host bun from PATH)' : ''),
    );
  }
  const hostPlatform = getPlatform();
  console.log(`[setup-embedded-services] Host: ${hostPlatform.platformId}`);

  const services = discoverServices();
  if (services.length === 0) {
    console.warn(
      `[setup-embedded-services] No services found. Nothing to do.`,
    );
    return;
  }

  for (const service of services) {
    await setupService(service, hostPlatform);
  }

  console.log(
    `[setup-embedded-services] Done. ${services.length} service(s) ready.`,
  );
}

// Only run the pipeline when executed directly. Exported so the pure
// helpers (getPlatform / resolveRuntimeBinRel / describeSpawnResult) can
// be unit-tested — this file previously had zero test coverage, which is
// how the win32-vs-windows key drift below survived.
if (require.main === module) {
  main().catch((err) => {
    console.error('[setup-embedded-services] FAILED:', err.message);
    console.error(err.stack);
    process.exit(1);
  });
}

module.exports = {
  getPlatform,
  toNodePlatformId,
  resolveRuntimeBinRel,
  describeSpawnResult,
  // Persistent Bun cache — exported for unit tests (the download/copy path
  // itself is exercised by a real build; these are the pure decision points).
  resolveBunCacheDir,
  bunCacheBinaryName,
  bunCacheBinaryPath,
  inspectCachedBun,
  storeBunInCache,
  copyBunIntoPlace,
  readBunVersion,
  MIN_CACHED_BUN_BYTES,
  // deps-install freshness check — exported so the "is this tree really
  // ours, or did another package manager rewrite it?" decision is testable
  // without running a real `bun install` (2026-12-13: yarn v1 pruned the
  // tree through the node_modules symlink and the old one-dep check missed it).
  isDepsPopulated,
  findMissingDeclaredDeps,
  // ⭐ plan 191：结构上让 yarn 不认领内嵌服务的 node_modules（见
  // assertServiceNotYarnWorkspace 的事故说明）。导出供守卫测试复用同一份
  // glob 展开逻辑 —— 判据不许在测试里再写一份。
  listYarnWorkspaceDirs,
  isServiceYarnWorkspaceMember,
  assertServiceNotYarnWorkspace,
  // ⭐ 2026-12-18：bun.lock 守卫要拿到的「生产清单差集」真值（别再抄一份 'bun'）。
  NPM_CHANNEL_ONLY_DEPS,
};
