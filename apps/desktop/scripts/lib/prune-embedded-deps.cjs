'use strict';

/**
 * Removes npm development cruft from a bundled `node_modules` tree.
 *
 * WHY THIS EXISTS — the AV false positive
 * ---------------------------------------
 * Tauri's Windows bundle ships `resources/embedded/agent-server` verbatim,
 * including the full `deps/node_modules` that `bun install --production`
 * produced. `bun install --production` skips *dependencies of dependencies*
 * but still installs every file each package publishes — and npm packages
 * publish their test suites, benchmarks, docs and binary fixtures. So the
 * installer was unpacking, among other things:
 *
 *   embedded\agent-server\deps\node_modules\thread-stream\
 *       test\ts-commonjs-default-export.zip
 *
 * which is exactly the path 火绒 named when it blocked the 1.0.32 updater
 * with 「这是敲诈病毒，会勒索您的钱财」. The heuristic behind that verdict
 * is not silly: a large **unsigned** installer that unpacks a compressed
 * archive which itself contains more compressed archives, and then drops
 * executables into a user-writable directory, is textually the same shape
 * as a dropper. Shipping the npm test fixtures gives that heuristic exactly
 * the evidence it wants, for no runtime benefit whatsoever.
 *
 * So this is a mitigation, not a cure: signing the installer is the real fix
 * (see scripts/sign-windows-artifacts.cjs). Pruning helps by removing the
 * archives-within-archives, cutting the installer by tens of MB, and
 * shortening the unpack window the AV watches.
 *
 * WHAT IS REMOVED
 *   Directories: test / tests / __tests__ / benchmark(s) / example(s) /
 *                doc / docs / .github / coverage / .vscode / .idea
 *   Files:       *.zip, *.tgz, *.map
 *
 * WHAT IS NEVER TOUCHED
 *   - symlinks / junctions. `fs.rmSync(recursive)` on a junction removes
 *     the *link* on some platforms and the *target tree* on others; the
 *     pruner skips them entirely so a bun-hoisted package can never be
 *     followed out of the bundle or deleted by proxy.
 *   - anything outside the `node_modules` root it is handed.
 *   - `node_modules/.bin` (the shims the launcher resolves through).
 *   - runtime files: .js/.mjs/.cjs/.json/.d.ts and native binaries all
 *     survive, so the embedded agent-server runs exactly as before.
 *
 * Usage:  require('./prune-embedded-deps.cjs').pruneNodeModulesForBundle(dir)
 */

const fs = require('fs');
const path = require('path');

/** Directory basenames that never carry runtime code. */
const PRUNED_DIRS = new Set([
  'test',
  'tests',
  '__tests__',
  'benchmark',
  'benchmarks',
  'example',
  'examples',
  'doc',
  'docs',
  'coverage',
  '.github',
  '.vscode',
  '.idea',
]);

/** File extensions that only exist for developers. */
const PRUNED_EXTENSIONS = new Set(['.zip', '.tgz', '.map']);

/** Never prune these, whatever they are called. */
const KEEP_DIRS = new Set(['.bin']);

/**
 * @param {string} nodeModulesDir absolute path to a node_modules tree
 * @returns {{ removedEntries: number, bytesSaved: number, skippedSymlinks: number }}
 */
function pruneNodeModulesForBundle(nodeModulesDir) {
  const stats = { removedEntries: 0, bytesSaved: 0, skippedSymlinks: 0 };
  if (!nodeModulesDir || !fs.existsSync(nodeModulesDir)) return stats;

  const stack = [nodeModulesDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      // EACCES on an individual leaf is not worth failing a build over;
      // shipping it untouched is strictly better than shipping nothing.
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);

      // `withFileTypes` reports a junction as a symlink on Windows, and a
      // symlinked package must be neither traversed nor deleted.
      if (entry.isSymbolicLink()) {
        stats.skippedSymlinks += 1;
        continue;
      }

      if (entry.isDirectory()) {
        if (current === nodeModulesDir && KEEP_DIRS.has(entry.name)) {
          stack.push(full);
          continue;
        }
        if (PRUNED_DIRS.has(entry.name)) {
          const removed = removeTree(full);
          if (removed.removed) {
            stats.removedEntries += 1;
            stats.bytesSaved += removed.bytes;
          }
          continue;
        }
        stack.push(full);
        continue;
      }

      if (entry.isFile() && PRUNED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        try {
          stats.bytesSaved += fs.statSync(full).size;
          fs.rmSync(full, { force: true });
          stats.removedEntries += 1;
        } catch {
          // Locked / permission-denied leaves stay in the bundle. That is a
          // missed size saving, not a broken install.
        }
      }
    }
  }

  return stats;
}

/**
 * Depth-first delete that accumulates the byte total, so the caller can
 * report how much the installer actually shrinks.
 * @returns {{ removed: boolean, bytes: number }}
 */
function removeTree(dir) {
  let bytes = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          bytes += fs.statSync(full).size;
        } catch {
          // Size is cosmetic; ignore.
        }
      }
    }
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return { removed: true, bytes };
  } catch {
    return { removed: false, bytes: 0 };
  }
}

/**
 * ─────────────────────────────────────────────────────────────────────────
 * PRODUCTION MODE — drop the dependency tree from the shipped payload
 * ─────────────────────────────────────────────────────────────────────────
 *
 * WHY THIS EXISTS — `deps/node_modules` is dead weight in a release
 * -------------------------------------------------------------------
 * `bin/launcher.js` is produced by `bun build src/launcher.ts --outfile
 * bin/launcher.js --target bun`, which **inlines the entire module graph**
 * (verified: 3,049 modules). `setup-embedded-services.cjs` says so itself:
 *
 *     "Production is unaffected: `bin/launcher.js` is Bun-built with
 *      everything inlined."
 *
 * Verified on 2026-10-14 by running the production-shaped command
 * (`bun run bin/launcher.js`) in a directory containing ONLY `manifest.json`
 * and `bin/launcher.js` — no `deps/`, no `node_modules/`. `/api/health`,
 * `/api/runtimes` and `/api/scripts/run` all answered normally.
 *
 * So the ~11,600 files `bun install` produced are shipped but never read at
 * runtime. They are still needed on the *build* machine — `bun build
 * --target bun` needs the full dependency tree to inline the whole graph
 * into `bin/launcher.js` — which is why this is opt-in per build rather
 * than unconditional.
 *
 * WHY THE FILE COUNT MATTERS (not just the size)
 * ----------------------------------------------
 * WiX 3.x ships a 32-bit `light.exe`. At ~10k files it OOMs outright
 * (main.wixobj balloons to ~45 MB) and Tauri reports the misleading
 * "failed to run light.exe" — this is why MSI was disabled for ClawDao in
 * v1.0.28 (see docs/guides/windows-installer-strategy.md). Dropping this
 * tree takes the payload from ~10,200 files to ~140, which is what makes a
 * future MSI target viable again. NSIS does not care, but a 10k-file
 * installer is also what makes AV heuristic engines reach for "dropper".
 *
 * OPT-IN, NOT DEFAULT — `CLAWDAO_BUNDLE_PRUNE_DEPS=1`
 * ---------------------------------------------------
 * `tauri dev` runs `beforeBuildCommand` → `setup-embedded-services.cjs`
 * too, and the dev bundle (`bin/launcher.js`) is produced by
 * `bun build --target bun`, which needs `deps/node_modules` present to
 * inline `hono`, `croner`, `pino`, ... into the bundle. Deleting the tree
 * before the build would break the dev loop (and `prebuild-clean.mjs`
 * forces a rebuild every release). The release build scripts
 * (`build-win.mjs` / `build-desktop.mjs` / `build-mac.mjs` /
 * `build-linux.mjs`) set the flag; `yarn dev:desktop` does not go through
 * them at all (it shells straight to `tauri dev`).
 *
 * `deps/` itself keeps `package.json`, `bun.lock` and `.gitkeep`, so the
 * next `bun install` still has a manifest to work from.
 */
const PRUNE_DEPS_ENV = 'CLAWDAO_BUNDLE_PRUNE_DEPS';

/** @param {NodeJS.ProcessEnv} env */
function isProductionPruneEnabled(env = process.env) {
  return String(env[PRUNE_DEPS_ENV] ?? '').trim() === '1';
}

/**
 * Delete `deps/node_modules` (and the `<service>/node_modules` junction that
 * points at it) from a service directory.
 *
 * Junction handling is deliberate: `fs.rmSync(junction, { recursive: true })`
 * has platform-dependent behaviour for links, and this function's whole job
 * is to remove 11k files. A link is `unlink`ed, never recursively removed —
 * the same rule `pruneNodeModulesForBundle` already follows.
 *
 * @param {string} serviceDir absolute path to `<service>/`
 * @param {{ env?: NodeJS.ProcessEnv, force?: boolean }} [opts]
 * @returns {{ enabled: boolean, removedEntries: number, bytesSaved: number,
 *             skippedSymlinks: number, dropped: boolean }}
 */
function dropDepsForProductionBundle(serviceDir, opts = {}) {
  const env = opts.env ?? process.env;
  const stats = {
    enabled: isProductionPruneEnabled(env),
    removedEntries: 0,
    bytesSaved: 0,
    skippedSymlinks: 0,
    dropped: false,
  };
  if (!stats.enabled) return stats;
  if (!serviceDir || !fs.existsSync(serviceDir)) return stats;

  // 1. `<service>/node_modules` is a JUNCTION created by installServiceDeps.
  //    Unlink the link itself; never recurse through it.
  const link = path.join(serviceDir, 'node_modules');
  try {
    if (fs.existsSync(link) || isLink(link)) {
      const st = fs.lstatSync(link);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(link);
        stats.skippedSymlinks += 1;
      }
    }
  } catch {
    // A junction we cannot unlink is not fatal: the recursive pass below
    // still gets the real tree, and shipping one extra link is harmless.
  }

  // 2. The real tree.
  const nodeModulesDir = path.join(serviceDir, 'deps', 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) return stats;

  const counted = countTree(nodeModulesDir);
  const removed = removeTree(nodeModulesDir);
  stats.removedEntries += counted.files;
  stats.bytesSaved += counted.bytes;
  stats.dropped = removed.removed;
  return stats;
}

/** Count files/bytes without deleting (so a failed delete still reports). */
function countTree(dir) {
  let files = 0;
  let bytes = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        files += 1;
        try {
          bytes += fs.statSync(full).size;
        } catch {
          /* size is cosmetic */
        }
      }
    }
  }
  return { files, bytes };
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

module.exports = {
  pruneNodeModulesForBundle,
  dropDepsForProductionBundle,
  isProductionPruneEnabled,
  PRUNE_DEPS_ENV,
  PRUNED_DIRS,
  PRUNED_EXTENSIONS,
};
