#!/usr/bin/env node
/**
 * Embedded sidecar bundle staleness check (plan 044 follow-up,
 * 2026-09-05). Shared by `scripts/dev-server.mjs` so `tauri dev`
 * rebuilds a compiled sidecar bundle before Vite comes up whenever
 * its TypeScript sources under `src/` are newer than the artifact.
 *
 * Why this exists. The Rust side spawns the compiled artifact
 * (`bin/launcher.js`, both dev and release) that
 * `setup-embedded-services.cjs` produces from `src/server/launcher.ts` —
 * never the TypeScript sources directly. Both artifacts are
 * `.gitignore`d local build products, and `tauri dev`'s
 * `beforeDevCommand` used to launch Vite without touching them. A
 * source edit therefore silently never reached the running sidecar:
 * 2026-09-05 the CEO session had no `update_plan` tool because plan
 * 044 W1 only edited `src/`, and the sidecar kept running the
 * Aug-28 bundle. This module gives the dev loop the same
 * "src newer than entry ⇒ rebuild" semantics that
 * `setup-embedded-services.cjs::setupServiceSource` already applies
 * when it runs (see the 2026-07-31 bug note there about whole-`src/`
 * mtime comparison).
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Absolute path of the embedded service dir —
 * `packages/clawdao`（= npm 包 `@clawdao/clawdao`，源码即发布物）。
 *
 * ⭐ plan 076 S1.1：核心服务从 `apps/desktop/src-tauri/resources/embedded/agent-server/`
 *    迁到了 `packages/clawdao/`。现在**服务目录本身就是包根**，
 *    `manifest.json` 在包根，`src/`（server + cli）在包内。
 */
export function embeddedServicesRoot() {
  // scripts/lib → scripts → apps/desktop → apps → repo root
  return resolve(__dirname, '..', '..', '..', '..', 'packages', 'clawdao');
}

/**
 * Newest mtime (ms since epoch) across a directory tree, or 0 when the
 * directory is missing/empty/unreadable. Mirrors the whole-`src/`
 * comparison `setup-embedded-services.cjs` uses: edits to ANY module
 * the launcher imports (pi-runtime.ts, cwd.ts, ...) must count, not
 * just the entry file.
 */
export function newestMtimeMs(dir) {
  let newest = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, newestMtimeMs(abs));
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      newest = Math.max(newest, statSync(abs).mtimeMs);
    } catch {
      /* unreadable file — ignore */
    }
  }
  return newest;
}

/**
 * List embedded services that ship a `manifest.json`, returning
 * `{ name, dir, entry }` for each.
 *
 * ⭐ plan 076 S1.1：服务目录**就是包根**（`packages/clawdao`），
 *    不再是「某个根目录下的子目录」⇒ 这里不再扫子目录，直接读包根的 manifest。
 */
export function listEmbeddedServices(serviceDir = embeddedServicesRoot()) {
  const manifestPath = join(serviceDir, 'manifest.json');
  if (!existsSync(manifestPath)) return [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return []; // unreadable manifest — skip, don't break dev launch
  }
  if (typeof manifest?.entry !== 'string') return [];
  return [
    {
      name: typeof manifest.name === 'string' ? manifest.name : 'agent-server',
      dir: serviceDir,
      entry: manifest.entry,
    },
  ];
}

/**
 * Determine whether a single service's compiled artifact is stale
 * relative to its `src/` tree. Reasons:
 *   - 'entry-missing'        — compiled entry does not exist
 *   - 'src-newer-than-entry' — some file under src/ is newer
 * Returns null when the service is up to date.
 *
 * ⭐ plan 076：这里**不再**检查 node bundle（`bin/<base>.node.js`）。
 *   dev 与 release 已统一为 bun + 同一个 `bin/launcher.js`，
 *   node bundle 已从构建链里删除 ⇒ 再要求它存在就是假故障。
 *   （旧判据名 `node-bundle-missing` / `src-newer-than-node-bundle`
 *   在 2026-10-23 随 node 运行时一起退役。）
 */
export function serviceStaleReason(service) {
  const { dir, entry } = service;
  const srcDir = join(dir, 'src');
  const entryAbs = join(dir, entry);
  const srcNewest = newestMtimeMs(srcDir);
  if (!existsSync(entryAbs)) {
    return srcNewest > 0 ? 'entry-missing' : null;
  }
  let entryMtime = 0;
  try {
    entryMtime = statSync(entryAbs).mtimeMs;
  } catch {
    return 'entry-missing';
  }
  if (srcNewest > 0 && srcNewest > entryMtime) {
    return 'src-newer-than-entry';
  }
  return null;
}

/**
 * Return the list of embedded services whose compiled bundles need a
 * `setup-embedded-services.cjs` rebuild, each annotated with `reason`.
 */
export function findStaleEmbeddedServices(serviceDir = embeddedServicesRoot()) {
  const stale = [];
  for (const service of listEmbeddedServices(serviceDir)) {
    const reason = serviceStaleReason(service);
    if (reason) stale.push({ ...service, reason });
  }
  return stale;
}
