#!/usr/bin/env node
/**
 * Cross-platform dev server launcher for Tauri BeforeDevCommand.
 *
 * Steps (in order):
 * 1. Injects {{CLAWDAO_UPDATE_*}} placeholders from env into
 *    tauri.conf.json (same as beforeBuildCommand does), so the
 *    tauri-plugin-updater initializer does NOT panic on dev startup.
 * 2. Kills any stale process on the Vite dev port.
 * 3. Waits for the OS to fully release the port (Windows needs extra time).
 * 4. Spawns Vite as a normal child of this process.
 * 5. Pipes Vite output to the parent stdout/stderr.
 * 6. Uses a keep-alive timer to guarantee the parent Node process stays
 *    alive as long as Vite is running (prevents Windows event-loop exit).
 *
 * Note on Tauri CLI's dev-server wait
 * -----------------------------------
 * `tauri dev` blocks on `build.devUrl` (http://127.0.0.1:6001) before it
 * starts `cargo run`. Everything above — the update-endpoint injection, the
 * netstat/taskkill sweep, the port-release poll, Vite's own cold start — all
 * happen BEFORE that URL answers, so on a cold Windows box the wait can
 * exceed the CLI's built-in window and `tauri dev` bails out with
 * "error Command failed with exit code 1" even though Vite came up fine a
 * moment later (the "ready in Nms" line then shows up *after* the error,
 * which is the tell-tale signature of this race).
 *
 * Two mitigations live in this file / the project env:
 *   - The port-release wait is a bounded poll rather than a fixed sleep, so
 *     a lingering TIME_WAIT does not add dead time on the happy path.
 *   - TAURI_CLI_NO_DEV_SERVER_WAIT=true (see .env / package.json) tells the
 *     CLI to not block on devUrl at all; the Rust side does not need the
 *     frontend to be serving to compile, and the window reloads once Vite is
 *     up.
 *
 * Works on macOS, Linux, and Windows.
 */
import { execSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { platform } from 'node:os';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import * as net from 'node:net';
import { fileURLToPath } from 'node:url';
import { cleanEmbeddedStaging } from './lib/clean-embedded-staging.mjs';
import { findStaleEmbeddedServices } from './lib/embedded-bundle-stale.mjs';
// ⚠ 跨包的相对导入：这个模块是 dev 端口清场逻辑的**唯一实现**
//   （packages/web 拥有 vite dev 端口，桌面端 dev 也用它）⇒ 两边必须同一份，
//   否则就会重演「POSIX 分支有归属判断、Windows 分支无条件杀」的分叉。
import { killPortIfOwned } from '../../../packages/web/scripts/lib/port-occupant.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = 6001;

// ── 0. Inject update endpoint placeholders (sync) ──────────────────
// Must run BEFORE Tauri plugin initializer reads tauri.conf.json,
// otherwise tauri-plugin-updater panics on {{CLAWDAO_UPDATE_*}}
// because those are not valid URLs.
try {
  const injectScript = resolve(__dirname, 'lib', 'inject-update-endpoint.mjs');
  if (existsSync(injectScript)) {
    execSync(`${process.execPath} ${injectScript} --force`, {
      stdio: 'inherit',
      windowsHide: true,
      shell: platform() === 'win32',
    });
  }
} catch (injectErr) {
  // Non-fatal: dev may still work if updater lazy-initializes, but the
  // starter will emit this warning so the dev knows why.
  console.warn(
    '[dev-server] Warning: could not inject update endpoint.',
    injectErr.message,
  );
}

// ── 0.5. Clear Windows-only bun.exe staging (no-op on macOS/Linux) ──
// build.rs re-stages `<repo>/target/<profile>/embedded/agent-server/bin/bun.exe`
// on every cargo build, so this is hygiene-only. Cleaning before dev
// guarantees the next build is a fresh re-stage rather than potentially
// reusing a copy from a previous branch or an interrupted build.
try {
  await cleanEmbeddedStaging();
} catch (stagingErr) {
  console.warn(
    '[dev-server] Warning: clean-embedded-staging failed:',
    stagingErr.message
  );
}

// ── 0.6. Rebuild stale embedded sidecar bundles (dev loop guard) ──
// The Rust side spawns the compiled artifact (`bin/launcher.js`) produced by
// `setup-embedded-services.cjs` — never the TypeScript sources under
// `src/`. `tauri dev` runs this file as `beforeDevCommand` but does
// NOT run the setup script, so edits to e.g. `agent-server/src/` used
// to silently never reach the running sidecar (2026-09-05: CEO had no
// `update_plan` because plan 044 W1 only touched `src/` while the
// sidecar kept running the Aug-28 bundle). Guard the dev loop:
// whenever a source tree is newer than its compiled entry (or the
// dev-only node bundle is missing), auto-rebuild before Vite starts.
try {
  const staleServices = findStaleEmbeddedServices();
  if (staleServices.length > 0) {
    console.log(
      '[dev-server] stale embedded bundle(s): ' +
        staleServices.map((s) => `${s.name} (${s.reason})`).join(', ') +
        ' — rebuilding via setup-embedded-services.cjs',
    );
    const setupScript = resolve(__dirname, 'ci', 'setup-embedded-services.cjs');
    const setupResult = spawnSync(process.execPath, [setupScript], {
      stdio: 'inherit',
      windowsHide: true,
    });
    if (setupResult.status !== 0) {
      console.error(
        '[dev-server] embedded bundle rebuild FAILED — refusing to start ' +
          'Vite with a stale sidecar bundle. Fix the setup error above and retry.',
      );
      process.exit(setupResult.status ?? 1);
    }
    const stillStale = findStaleEmbeddedServices();
    if (stillStale.length > 0) {
      console.error(
        '[dev-server] embedded bundle still stale after rebuild: ' +
          stillStale.map((s) => `${s.name} (${s.reason})`).join(', '),
      );
      process.exit(1);
    }
  } else {
    console.log('[dev-server] embedded sidecar bundles up to date');
  }
} catch (staleErr) {
  console.error(
    '[dev-server] embedded bundle staleness check FAILED — refusing to ' +
      'start Vite against a bundle whose freshness is unknown:',
    staleErr.message,
  );
  process.exit(1);
}

// ── 0.7. Mirror im-gateway-generic sidecar into resource tree ──────
// `tauri-build` validates `bundle.resources` source paths at compile
// time and errors with "ResourcePathNotFound" if the directory is
// missing or empty. `tauri build`'s `beforeBuildCommand` already
// mirrors `packages/im-gateway-generic/dist/` → `resources/sidecars/
// im-gateway-generic/dist/`, but `tauri dev` runs the same build.rs
// and DOES NOT run `beforeBuildCommand` — so we mirror here too.
// Idempotent and ~50 KB so we always re-copy (no mtime check); a dev
// restart is rare enough that the cost is invisible, and unconditional
// keeps the logic simple + correct.
try {
  const repoRoot = resolve(__dirname, '..', '..', '..');
  const srcDist = join(repoRoot, 'packages', 'im-gateway-generic', 'dist');
  const dstDist = join(
    repoRoot,
    'apps',
    'desktop',
    'src-tauri',
    'resources',
    'sidecars',
    'im-gateway-generic',
    'dist',
  );
  if (existsSync(srcDist)) {
    mkdirSync(dstDist, { recursive: true });
    cpSync(srcDist, dstDist, { recursive: true });
    console.log('[dev-server] mirrored im-gateway-generic sidecar →', dstDist);
  } else {
    console.warn(
      '[dev-server] Skipping sidecar mirror: source dist missing at',
      srcDist,
      '(run `yarn workspace @clawdao/im-gateway-generic build` to produce it).',
    );
  }
} catch (sidecarErr) {
  console.warn(
    '[dev-server] Warning: failed to mirror im-gateway-generic sidecar:',
    sidecarErr.message,
  );
}

// ── 1. Kill stale process on the port ───────────────────────────────
// `expectedCmdSubstring`: when set, only kill the port-holder if its
// process command line contains this string (e.g. `@proj-airi/server-runtime`).
//
// ⭐⭐ **2026-10-23：改成「只杀自家 vite」**（原来传 null = 杀任何占用者）；
//    **2026-10-24：补齐 Windows 分支**。
//
//   那个「用户没有别的理由绑这个端口」的前提**在 6001 上不成立** ——
//   X11 的 display 号占 `6000+n`（XQuartz 的 display :1 = 6001）⇒
//   「杀任何占用者」会把**用户的 X11 服务杀掉** ⇒
//   **这正是本轮要根治的「dev 杀别人」换个形态冒出来**。
//
//   ⇒ 现在：占用者**不是 vite** ⇒ 放过它 ⇒ Vite 随后因 `strictPort: true`
//     **明确报错**（"Port 6001 is already in use"）⇒ 症状是「起不来」而不是
//     「杀了别人的服务」⇒ 失败模式安全得多。
//
//   ⇒ 归属判定的实现**只有一份**：`packages/web/scripts/lib/port-occupant.mjs`
//     （Windows 与 POSIX 走同一套逻辑 —— 旧实现的 Windows 分支是**无条件杀**）。
//
//     ⚠⚠ 2026-10-24 之前的 Windows 分支是**坏的**：它用 `tasklist` 查进程，
//     而 `tasklist` 只给**映像名**（`node.exe`），**拿不到命令行** ⇒
//     拿 `'vite'` 去比 `node.exe` 永远不匹配 ⇒ **自己的旧 dev 会话也清不掉**
//     ⇒ Windows 上 `yarn dev:desktop` 反复报 "Port 6001 is already in use"。
//     ⇒ 现在 Windows 走 `Get-CimInstance Win32_Process` 拿**完整命令行**。
function killPort(port, expectedCmdSubstring) {
  killPortIfOwned({
    port,
    marker: expectedCmdSubstring,
    log: (msg) => process.stdout.write(`${msg}\n`),
  });
}

// ⭐ 只杀**自家 vite**（见上面的理由）⇒ 别人的进程（X11 display 等）一律放过。
killPort(PORT, 'vite');

/**
 * 「这个端口有人 LISTEN 吗」—— 非 Windows 平台的判据。
 *
 * 刻意**不用** netstat：macOS 自带的 netstat 没有 `-a` / `-o`，
 * `netstat -ano` 在 macOS 上必然报 `illegal option`。
 * 这里让内核直接回答（`net.createServer().listen()` 的 EADDRINUSE），
 * 与「能不能 bind」用的是同一个真相，零解析、零子进程。
 */
function isPortListening(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => resolve(err.code === 'EADDRINUSE'));
    srv.once('listening', () => srv.close(() => resolve(false)));
    try {
      srv.listen(port);
    } catch {
      resolve(false);
    }
  });
}

// ── 2. Wait for the OS to fully release the port ───────────────────
// 3s is not always enough on Windows: a just-killed listener can linger
// in TIME_WAIT / FIN_WAIT while its socket teardown completes, and Vite
// then fails to bind with EADDRINUSE. Poll until :PORT is actually free
// (or give up after 15s) instead of sleeping a fixed amount.
await (async () => {
  const deadline = Date.now() + 15_000;
  const portFree = async () => {
    // ⚠️⚠️ 2026-10-11：这里原来**只有 Windows 版**，而且**没有平台守卫**
    //   （同文件 185 行的 killPort 有 `platform() === 'win32'`）。
    //   ⇒ 在 macOS 上每次 `yarn dev` 都会真的执行 `netstat -ano | findstr`，
    //   打出两行噪声并把 `/bin/sh: findstr: command not found` +
    //   `-ano: illegal option -- o` 糊在启动日志里。
    //   而 macOS 自带的 netstat 根本没有 `-a`/`-o`，且**永远不返回 LISTENING**
    //   —— 即使去掉 findstr 噪声，这个轮询也判定不了任何东西。
    //   ⇒ 判据必须按平台分：Windows 用 netstat；其余平台交给内核。
    if (platform() !== 'win32') {
      return !(await isPortListening(PORT));
    }
    try {
      const out = execSync(`netstat -ano | findstr :${PORT}`, {
        encoding: 'utf8',
        shell: true,
        windowsHide: true,
      });
      // A TIME_WAIT / non-LISTENING remnant cannot block a fresh bind on
      // Windows (SO_REUSEADDR), so only a LISTENING row matters here.
      return !out.split(/\r?\n/).some((l) => l.includes('LISTENING'));
    } catch {
      return true; // findstr found nothing → port is free
    }
  };
  while (Date.now() < deadline && !(await portFree())) {
    await new Promise((r) => setTimeout(r, 500));
  }
})();

// ── 3. Resolve Vite CLI entry via Node module resolution ───────────
//
// `require.resolve('<pkg>/package.json')` is the obvious way to find
// the package root, but it breaks for any package whose `exports`
// field does NOT list `./package.json` as a public subpath
// (Node throws `ERR_PACKAGE_PATH_NOT_EXPORTED`). @proj-airi/server-
// runtime 0.9.0 is exactly such a package — its `exports` only
// declares `.` and `./server`, so the previous v1.0.31 spawn helper
// silently caught the error and never started the bus on :18790, which
// in turn made every IM sidecar's `output:gen-ai:chat:message`
// subscribe fail with `ECONNREFUSED` and pinned the user's IM
// messages in "发送中" forever (the LLM had the answer, the sidecar
// just never saw it).
//
// Resolve via the package's main entry instead, then walk up the
// directory tree until we find the enclosing `package.json`. That
// works regardless of `exports` policy. Same helper used for both
// Vite and the bus so a future exports-tightening on either side is
// harmless.
function resolvePackageDir(pkgName) {
  // Prefer the cheap path: many packages still allow it.
  try {
    const pkgJsonPath = require.resolve(`${pkgName}/package.json`);
    return dirname(pkgJsonPath);
  } catch {
    // Fall back to resolving the main entry and walking up.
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

let viteBin;
try {
  const vitePkgDir = resolvePackageDir('vite');
  viteBin = join(vitePkgDir, 'bin', 'vite.js');
  if (!existsSync(viteBin)) {
    console.error(`[dev-server] Vite binary not found at ${viteBin}`);
    process.exit(1);
  }
} catch (err) {
  console.error('[dev-server] Cannot resolve vite package:', err.message);
  process.exit(1);
}

// ── 4. Spawn Vite as a normal (non-detached) child ────────────────
//
// `detached: true` on Windows puts Vite in its own process group, which
// breaks the SIGTERM/SIGINT teardown path below: `child.kill()` on a
// detached Windows child issues a taskkill that does NOT include /T, so it
// cannot reach Vite's real worker process. Vite then survives the
// beforeDevCommand teardown, keeps holding :6001, and only dies later
// from an unrelated cause — at which point `child.on('exit')` fires with a
// non-zero code and the keep-alive timer exits this process with 1.
// Net effect: `tauri dev` reports "error Command failed with exit code 1"
// even though Vite started fine, and every retry has to `kill-port` the
// orphan left behind.
//
// Tauri owns the beforeDevCommand lifecycle, so detach buys us nothing
// here. Spawning a normal child makes `child.kill()` reach Vite, lets the
// signal-forwarding handler report a graceful exit 0, and stops leaking
// orphaned listeners on :6001.
const isWin = platform() === 'win32';
// ⭐ plan 076 S1.3：前端源码搬到 `packages/web/`（Vite 的 root / config / index.html
//   都在那儿），而本脚本由 Tauri 以 **cwd = apps/desktop** 启动
//   ⇒ 必须显式把 Vite 的 cwd 指到 packages/web，否则 Vite 会找不到
//   `vite.config.ts` / `index.html`。
const WEB_ROOT = resolve(__dirname, '..', '..', '..', 'packages', 'web');

const child = spawn(process.execPath, [viteBin], {
  cwd: WEB_ROOT,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: isWin,
});

if (!child.stdout || !child.stderr) {
  console.error('[dev-server] Failed to spawn Vite');
  process.exit(1);
}

child.stdout.on('data', (chunk) => process.stdout.write(chunk));
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

let viteExited = false;
// Set once WE initiate shutdown (Ctrl+C / SIGTERM): children get the
// signal forwarded and the exit is reported as graceful (code 0).
let interruptedByUs = false;

child.on('exit', (code, signal) => {
  viteExited = true;
  process.exitCode = interruptedByUs ? 0 : code ?? (signal ? 1 : 0);
});

child.on('error', (err) => {
  console.error('[dev-server] Vite process error:', err);
  viteExited = true;
  process.exitCode = 1;
});

// ── 4.5 (Plan 062 W1.1 A2) — 18790 module-bus 子进程 owner 已转给 Tauri
// `lib.rs::try_start_server_runtime` + `ProcessRegistry::kill_all` on window
// close。dev-server.mjs 现在只管 Vite 启停 + signal forwarding；bus 健康
// / kill / zombie 排查完全归 Tauri 侧。

// ── 5. Keep-alive timer ────────────────────────────────────────────
// On Windows a detached child with piped stdio may not keep the parent
// event loop alive. A recurring timer guarantees this process stays up
// as the BeforeDevCommand that Tauri monitors.
const keepAlive = setInterval(() => {
  if (viteExited) {
    clearInterval(keepAlive);
    process.exit(interruptedByUs ? 0 : process.exitCode ?? 0);
  }
}, 500);

// ── 6. Signal handling ─────────────────────────────────────────────
// A dev session ends with Ctrl+C (SIGINT) or Tauri tearing the
// beforeDevCommand down (SIGTERM). Forward the signal to Vite and exit 0
// so an interrupt is graceful. The 18790 module bus is owned by Tauri
// (lib.rs::try_start_server_runtime); ProcessRegistry.kill_all on window
// close takes it down with the rest of the runtime. On Windows
// SIGBREAK is the console-group signal taskkill sends; treat it the
// same way.
function forwardSignal(sig) {
  interruptedByUs = true;
  try {
    child.kill(sig); // vite exit → keep-alive above → exit(0)
  } catch {
    /* already gone */
  }
  // Safety net: if a child ignores the signal, force it out so the
  // launcher can never hang the beforeDevCommand teardown.
  setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }, 3000);
}
process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));
process.on('SIGBREAK', () => forwardSignal('SIGTERM'));
