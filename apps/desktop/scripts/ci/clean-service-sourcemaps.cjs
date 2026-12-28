#!/usr/bin/env node
// One-shot cleanup: strip `*.d.ts.map` and `*.js.map` from
// `resources/embedded/<svc>/deps/node_modules/` so the Tauri
// NSIS bundle doesn't abort on missing sourcemaps (manifested
// when `bun install --production` skipped them).
//
// `bun install --production` is non-deterministic about which
// sourcemap files it pulls — most main entries have maps, but
// ~3K subpath entries (mostly @aws-sdk, @smithy, @opentelemetry,
// hono, zod, ...) don't. The NSIS `File` command emits one
// `File "/oname=..."` per resource, and the very first missing
// one aborts the whole installer with `os error 2`.
//
// We strip both `*.d.ts.map` (TypeScript declaration sourcemaps,
// never loaded at runtime) and `*.js.map` (JS sourcemaps, useful
// for stack-trace debugging but not in production builds). The
// cost: ~50MB shaved off the installer; a one-time price we
// pay per `tauri build`.
//
// Usage:
//   node scripts/ci/clean-service-sourcemaps.cjs           # all services
//   node scripts/ci/clean-service-sourcemaps.cjs <svc>     # one service
//   node scripts/ci/clean-service-sourcemaps.cjs --dry-run # count, don't delete
//
// Idempotent — running twice is a no-op.

'use strict';

const fs = require('fs');
const path = require('path');

const EMBEDDED_ROOT = path.join(
  __dirname, '..', '..', 'src-tauri', 'resources', 'embedded'
);

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targetIdx = args.findIndex((a) => !a.startsWith('--'));
const targetName = targetIdx >= 0 ? args[targetIdx] : null;

const targets = fs.existsSync(EMBEDDED_ROOT)
  ? fs.readdirSync(EMBEDDED_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (!targetName || d.name === targetName))
  : [];

if (targetName && targets.length === 0) {
  console.error(`[clean-service-sourcemaps] no service named "${targetName}" under ${EMBEDDED_ROOT}`);
  process.exit(1);
}

let totalRemoved = 0;
let totalBytes = 0;
const t0 = Date.now();

for (const svc of targets) {
  const nm = path.join(EMBEDDED_ROOT, svc.name, 'deps', 'node_modules');
  if (!fs.existsSync(nm)) {
    console.log(`[${svc.name}] no deps/node_modules, skipping`);
    continue;
  }
  let removed = 0;
  let bytes = 0;
  const stack = [nm];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      // EACCES on a stray file (observed on Windows when a junction
      // races with our walk) — log + skip, don't abort the whole
      // build for one unreadable leaf.
      console.warn(`[${svc.name}] WARN: cannot read ${dir}: ${e.message}`);
      continue;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(p);
      } else if (e.isFile() && (e.name.endsWith('.d.ts.map') || e.name.endsWith('.js.map'))) {
        let sz = 0;
        try { sz = fs.statSync(p).size; } catch (_) { /* raced; ignore */ }
        if (!dryRun) {
          try { fs.rmSync(p, { force: true }); } catch (_) { /* raced; ignore */ }
        }
        removed += 1;
        bytes += sz;
      }
    }
  }
  totalRemoved += removed;
  totalBytes += bytes;
  const verb = dryRun ? 'would remove' : 'removed';
  console.log(`[${svc.name}] ${verb} ${removed} sourcemap files (${(bytes / 1).toFixed(0)} bytes)`);
}

const dt = ((Date.now() - t0) / 1000).toFixed(1);
const verb = dryRun ? 'would remove' : 'removed';
console.log(`[clean-service-sourcemaps] ${verb} ${totalRemoved} files, ${(totalBytes / (1024 * 1024)).toFixed(1)} MiB total, in ${dt}s (${dryRun ? 'DRY RUN' : 'live'})`);
