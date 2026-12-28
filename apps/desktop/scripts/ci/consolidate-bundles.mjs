#!/usr/bin/env node
/**
 * Consolidate per-arch Tauri bundle output into a single `release/<version>/`
 * directory, mirroring the AIScreen electron-builder layout:
 *
 *   release/<version>/
 *   ├── ClawDao_1.2.4_aarch64.dmg           # flat installers (dmg / msi / nsis / deb / rpm / appimage)
 *   ├── ClawDao_1.2.4_x64.dmg
 *   ├── ClawDao_1.2.4_universal.dmg
 *   ├── latest-darwin-aarch64.json          # Tauri updater manifests (if generated)
 *   ├── latest-darwin-x86_64.json
 *   ├── latest-darwin-universal.json
 *   ├── mac-aarch64/                        # per-arch unpacked app / binary subdir
 *   │   └── ClawDao.app/
 *   ├── mac-x64/
 *   │   └── ClawDao.app/
 *   └── mac-universal/
 *       └── ClawDao.app/
 *
 * Cross-platform equivalent layout for win/linux (single-arch builds):
 *   release/<version>/
 *   ├── ClawDao_1.2.4_x64-setup.exe          # NSIS installer
 *   ├── ClawDao_1.2.4_x64_en-US.msi          # MSI installer
 *   ├── latest-windows-x86_64.json
 *   ├── win-x64/                             # (placeholder — win doesn't unpack)
 *   ├── ClawDao_1.2.4_amd64.AppImage         # Linux AppImage
 *   ├── ClawDao_1.2.4_amd64.deb              # Debian package
 *   ├── latest-linux-x86_64.json
 *   └── linux-x64/
 *
 * The motivation: Tauri 2 leaves bundles scattered under
 * `target/<triple>/release/bundle/{dmg,macos,msi,nsis,deb,rpm,appimage}/...`
 * which makes `upload-release.mjs` and CI artifact collection painful. This
 * step runs at the end of `yarn build` to gather everything in one place.
 *
 * Usage:
 *   node scripts/ci/consolidate-bundles.mjs                       # auto-detect version, full cleanup
 *   node scripts/ci/consolidate-bundles.mjs --version 1.2.4
 *   node scripts/ci/consolidate-bundles.mjs --keep-build          # keep target/<triple>/release/bundle/ after copy
 *   node scripts/ci/consolidate-bundles.mjs --keep-target         # keep target/<triple>/release/{deps,build,...}
 *   node scripts/ci/consolidate-bundles.mjs --keep-build --keep-target   # debug mode
 *   node scripts/ci/consolidate-bundles.mjs --triples aarch64-apple-darwin,universal-apple-darwin
 *
 * Exit codes:
 *   0 — success (including no-op when no bundles found)
 *   1 — version resolution failed
 *   2 — copy failed
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, cpSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_ROOT, TAURI_TARGET_DIR, TAURI_BUNDLE_DIR, TAURI_BUNDLE_DIR_TRIPLE } from "../lib/tauri-paths.mjs";
import { rmRfSync } from "../lib/rm-rf.mjs";
import { detectHostArch, hostTripleForArch } from "../lib/host-arch.mjs";
import { resolveWindowsTargetPlan } from "../lib/win-target.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "..", "..");

/**
 * Map a Tauri target triple → installer / unpacked subdirs under
 * `<triple>/release/bundle/`.
 *
 * - installerSubdirs: contains the actual installers (.dmg, .msi, .deb, etc.)
 * - installerExts: per-subdir whitelist of file extensions to copy
 *   (Tauri's dmg/ dir also drops bundle_dmg.sh and icon.icns that we
 *   don't want to upload)
 * - unpackedSubdir: contains the unpacked app / binary (e.g. macos/ClawDao.app/)
 *   null means the platform doesn't unpack to a separate subdir
 */
const PLATFORM_LAYOUT = {
  "apple-darwin": {
    platform: "mac",
    installerSubdirs: ["dmg"],
    installerExts: { dmg: [".dmg"] },
    unpackedSubdir: "macos",
    archLabels: { aarch64: "aarch64", x86_64: "x64", universal: "universal" },
    perArchSubdir: (arch) => `mac-${arch}`,
  },
  "windows-msvc": {
    platform: "win",
    installerSubdirs: ["msi", "nsis"],
    installerExts: { msi: [".msi"], nsis: [".exe"] },
    unpackedSubdir: null,
    archLabels: { x86_64: "x64", aarch64: "aarch64" },
    perArchSubdir: (arch) => `win-${arch}`,
  },
  "unknown-linux-gnu": {
    platform: "linux",
    installerSubdirs: ["deb", "rpm", "appimage"],
    installerExts: { deb: [".deb"], rpm: [".rpm"], appimage: [".AppImage", ".appimage"] },
    unpackedSubdir: null,
    archLabels: { x86_64: "amd64", aarch64: "arm64" },
    perArchSubdir: (arch) => `linux-${arch === "amd64" ? "x64" : "aarch64"}`,
  },
};

function tripleToLayout(triple) {
  for (const [suffix, layout] of Object.entries(PLATFORM_LAYOUT)) {
    if (triple.endsWith(suffix)) return layout;
  }
  return null;
}

function tripleToArch(triple) {
  if (triple.startsWith("aarch64-")) return "aarch64";
  if (triple.startsWith("x86_64-")) return "x86_64";
  if (triple.startsWith("universal-")) return "universal";
  return triple;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    version: null,
    keepBuild: false,
    keepTarget: false,
    triples: null, // null = auto-detect from target/
    dryRun: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--version" && args[i + 1]) {
      result.version = args[++i];
    } else if (a === "--keep-build") {
      result.keepBuild = true;
    } else if (a === "--keep-target") {
      result.keepTarget = true;
    } else if (a === "--triples" && args[i + 1]) {
      result.triples = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
      i++;
    } else if (a === "--dry-run") {
      result.dryRun = true;
    } else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: node scripts/ci/consolidate-bundles.mjs [--version <x.y.z>] [--keep-build] [--keep-target] [--triples <triple1,triple2>] [--dry-run]"
      );
      process.exit(0);
    }
  }
  return result;
}

function readVersionFromTauriConfig() {
  const confPath = path.join(workspaceRoot, "src-tauri", "tauri.conf.json");
  if (!existsSync(confPath)) return null;
  try {
    const json = JSON.parse(readFileSync(confPath, "utf8"));
    return json.version || null;
  } catch {
    return null;
  }
}

function readVersionFromPackageJson() {
  const pkgPath = path.join(workspaceRoot, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const json = JSON.parse(readFileSync(pkgPath, "utf8"));
    return json.version || null;
  } catch {
    return null;
  }
}

function resolveVersion(argVersion) {
  if (argVersion) return argVersion;
  return readVersionFromTauriConfig() || readVersionFromPackageJson();
}

/**
 * Map host platform × arch → the default Tauri target triple used when
 * `tauri build` is invoked **without** an explicit `--target` flag.
 *
 * Linux `yarn build` (build-desktop.mjs) calls `tauri build` with no
 * `--target`, so Cargo puts the bundle at `<repo>/target/release/bundle/`
 * (no triple segment). Mac `yarn build` always routes through build-mac.mjs
 * which passes `--target <triple>` per arch, and Windows has passed an
 * explicit `--target` since v1.0.32. This helper exists to fall back to the
 * default-arch layout when no per-arch `target/<triple>/release/bundle/`
 * dirs exist.
 *
 * Windows note: since build-desktop.mjs now always passes `--target`, this
 * function should only be reached for a leftover pre-v1.0.32 layout. When it
 * is, resolve the triple through the **same** plan the build used
 * (lib/win-target.mjs) instead of re-deriving it from the host — otherwise
 * this can look for `x86_64-pc-windows-msvc` bundles on a machine that just
 * built `aarch64-pc-windows-msvc` ones, and find nothing.
 *
 * The arch comes from rustc's host triple (lib/host-arch.mjs), never from
 * `process.arch`: on this project's actual build hosts (ARM64 Windows + x64
 * Node, Apple Silicon + x64 Node) `process.arch` reports x64 while the
 * machine is ARM64.
 */
function defaultArchTriple() {
  const host = detectHostArch();
  if (process.platform === "win32") {
    return resolveWindowsTargetPlan({ host, env: process.env }).triple;
  }
  return hostTripleForArch(process.platform, host.arch);
}

function autoDetectTriples() {
  if (!existsSync(TAURI_TARGET_DIR)) return [];
  const found = readdirSync(TAURI_TARGET_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => {
      // Tauri target triple dirs end in -apple-darwin / -pc-windows-msvc / -unknown-linux-gnu
      // and contain a `release/bundle/` subdir.
      const layout = tripleToLayout(name);
      if (!layout) return false;
      return existsSync(TAURI_BUNDLE_DIR_TRIPLE(name));
    });
  if (found.length > 0) return found;
  // Default-arch fallback: `yarn build` on Windows / Linux calls
  // `tauri build` without --target, so the bundle lands at
  // <repo>/target/release/bundle/ (no triple segment). Without this
  // branch, those hosts hit the "No built triples found" warning and
  // release/<version>/ stays empty — which then forces
  // upload-release.mjs to fall back to scanning target/release/bundle/
  // directly, with no version validation, and stale build artifacts
  // (e.g. a leftover 1.0.27 MSI sitting next to the 1.0.26 build) get
  // uploaded under the wrong version prefix on S3. See the
  // 1.0.26 → 1.0.27 cross-contamination incident.
  const defaultTriple = defaultArchTriple();
  if (defaultTriple && existsSync(TAURI_BUNDLE_DIR)) {
    return [defaultTriple];
  }
  return [];
}

/**
 * Copy a file or directory tree. Falls back to readdirSync+copyFileSync when
 * fs.cpSync is unavailable (Node 16.7+ has cpSync; we still defensively
 * avoid relying on it).
 *
 * Handles the type-mismatch case where `dest` already exists as a different
 * type than `src` (e.g. a stale empty file at `release/.../ClawDao.app`
 * left over from a previous test build — cpSync would fail with
 * "Cannot overwrite non-directory ... with directory ...").
 */
function copyRecursive(src, dest) {
  if (existsSync(src)) {
    if (existsSync(dest)) {
      const srcIsDir = statSync(src).isDirectory();
      const destIsDir = statSync(dest).isDirectory();
      if (srcIsDir !== destIsDir) {
        rmSync(dest, { recursive: true, force: true });
      }
    }
    // Ensure dest's parent exists; mkdirSync({ recursive: true }) is a no-op
    // when it already exists.
    mkdirSync(path.dirname(dest), { recursive: true });
  }
  cpSync(src, dest, { recursive: true, dereference: false, errorOnExist: false });
}

/**
 * Extract the version embedded in a Tauri installer filename.
 *
 * Tauri's `bundle.fileName` template (default `"{productName}_{version}_{arch}")
 * produces names like:
 *   - `ClawDao_1.0.26_x64_en-US.msi`   (Windows MSI)
 *   - `ClawDao_1.0.26_x64-setup.exe`   (Windows NSIS)
 *   - `clawdao_1.0.26_x64.dmg`         (macOS)
 *   - `clawdao_1.0.26_amd64.deb`       (Linux)
 *   - `clawdao_1.0.26_amd64.AppImage`  (Linux)
 * The version segment is the 2nd underscore-delimited field. We
 * only match strict semver (no pre-release) to keep this a precise
 * filter — files that don't match the pattern are accepted as-is
 * (e.g. SHA256SUMS, manual renamed files, app.tar.gz which has no
 * version in the name; that one is handled separately).
 *
 * Returns the version string (e.g. "1.0.26") or `null` if no version
 * segment is found.
 */
function parseInstallerVersion(filename) {
  const m = filename.match(/^[^_]+_(\d+\.\d+\.\d+(?:-[\w.]+)?)_/);
  return m ? m[1] : null;
}

function copyInstallers(bundleDir, layout, releaseDir, version, dryRun) {
  const copied = [];
  const skipped = [];
  for (const subdir of layout.installerSubdirs) {
    const srcDir = path.join(bundleDir, subdir);
    if (!existsSync(srcDir)) continue;
    const exts = layout.installerExts[subdir] || null;
    for (const entry of readdirSync(srcDir)) {
      const srcPath = path.join(srcDir, entry);
      // Only files; skip bundle_dmg.sh, icon.icns, etc.
      if (!statSync(srcPath).isFile()) continue;
      // Per-subdir extension whitelist (when defined) keeps only the
      // actual installers.
      if (exts && !exts.some((ext) => entry.endsWith(ext))) continue;
      // Version guard: refuse to copy installers whose embedded
      // version doesn't match the current build's version. Without
      // this, stale artifacts left in target/release/bundle/ from a
      // previous build (e.g. a leftover 1.0.27 MSI sitting next to
      // a 1.0.26 build) get carried into release/<version>/ and
      // uploaded under the wrong version prefix on S3. See the
      // 1.0.26 → 1.0.27 cross-contamination incident.
      const fileVersion = parseInstallerVersion(entry);
      if (fileVersion && fileVersion !== version) {
        skipped.push(`${entry} (version mismatch: file=${fileVersion}, build=${version})`);
        continue;
      }
      const destPath = path.join(releaseDir, entry);
      if (dryRun) {
        copied.push(`${entry} (dry-run)`);
        continue;
      }
      try {
        copyRecursive(srcPath, destPath);
        copied.push(entry);
      } catch (err) {
        console.error(`[consolidate] Failed to copy ${srcPath} → ${destPath}: ${err.message}`);
        throw err;
      }
    }
  }
  if (skipped.length) {
    console.warn(
      `[consolidate] Skipped ${skipped.length} installer(s) with mismatched version in ${bundleDir}:`
    );
    for (const s of skipped) console.warn(`  - ${s}`);
    console.warn(
      `[consolidate] These are stale artifacts from a previous build. Clean with:`
    );
    console.warn(`  rm -rf ${bundleDir}`);
  }
  return copied;
}

function copyUpdaterManifests(bundleDir, releaseDir, dryRun) {
  const copied = [];
  for (const entry of readdirSync(bundleDir)) {
    if (!entry.startsWith("latest-") || !entry.endsWith(".json")) continue;
    const src = path.join(bundleDir, entry);
    const dest = path.join(releaseDir, entry);
    if (dryRun) {
      copied.push(`${entry} (dry-run)`);
      continue;
    }
    copyRecursive(src, dest);
    copied.push(entry);
  }
  return copied;
}

function copyUnpackedApp(bundleDir, layout, releaseDir, arch, dryRun) {
  if (!layout.unpackedSubdir) return null;
  const srcDir = path.join(bundleDir, layout.unpackedSubdir);
  if (!existsSync(srcDir)) return null;
  const archSubdirName = layout.perArchSubdir(layout.archLabels[arch] || arch);
  const archDest = path.join(releaseDir, archSubdirName);
  if (dryRun) return `${archSubdirName}/ (dry-run)`;
  // Wipe before copy: copyRecursive merges (`cpSync` with
  // errorOnExist:false), so a file this build no longer emits survives from
  // the previous one and ends up inside an otherwise-fresh .app — the same
  // failure family as `release/<version>/` (see clean-and-rebuild.mjs
  // step 4). It also leaves the dir mtime honest, which is the only
  // freshness signal a human can see in Finder.
  // rmRfSync：Finder 开着这个目录时会 ENOTEMPTY（见 lib/rm-rf.mjs）。
  rmRfSync(archDest);
  mkdirSync(archDest, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const src = path.join(srcDir, entry);
    // Updater tarball + signature (when `bundle.createUpdaterArtifacts: true`
    // is set in tauri.conf.json): Tauri's CLI emits `<ProductName>.app.tar.gz`
    // + `.app.tar.gz.sig` alongside the `.app` bundle in `bundle/macos/`.
    // Those are NOT for human installation — the in-app updater fetches
    // them by URL. We FLATTEN them to `release/<version>/` (not into
    // the per-arch `mac-aarch64/` subdir) so that:
    //   1. The manifest's `<base>/1.2.4/ClawDao_<arch>.app.tar.gz` URL resolves.
    //   2. `upload-release` scans flat and picks them up.
    //   3. `generate-manifest --sign` finds them at depth 0–1.
    //
    // ponytail: the arch suffix is REQUIRED — without it the per-arch builds
    // all flatten to the same `ClawDao.app.tar.gz` and cpSync overwrites
    // earlier triples' files silently. Reproduces as "x86_64 + aarch64 in-app
    // update fails after multi-arch build; only universal survives". The
    // matching suffix for `.dmg` is `ClawDao_1.0.23_<arch>.dmg` (Tauri emits
    // these with arch in the name); tar.gz has no version/arch in Tauri's
    // emit name so we add the arch suffix here to keep naming parallel.
    // The `.app/` directory itself still goes into the per-arch subdir
    // (used only for local debugging; the updater doesn't need it).
    if (entry.endsWith(".app.tar.gz") || entry.endsWith(".app.tar.gz.sig")) {
      const isSig = entry.endsWith(".sig");
      // Strip the trailing `.app.tar.gz[.sig]` to get just the product
      // name, then re-assemble with the arch between them:
      // `ClawDao_<arch>.app.tar.gz[.sig]`. Mirrors the .dmg / .msi /
      // .nsis naming (`ClawDao_<ver>_<arch>.dmg`) so reader scripts can
      // use plain `endsWith(".app.tar.gz")` without an arch-suffix
      // fallback. ponytail: clean names clean up readers — keep here.
      const baseName = entry.replace(/\.app\.tar\.gz(?:\.sig)?$/, "");
      const archSuffix = `_${layout.archLabels[arch] || arch}`;
      const renamed = isSig
        ? `${baseName}${archSuffix}.app.tar.gz.sig`
        : `${baseName}${archSuffix}.app.tar.gz`;
      const flatDest = path.join(releaseDir, renamed);
      copyRecursive(src, flatDest);
      continue;
    }
    const dest = path.join(archDest, entry);
    copyRecursive(src, dest);
  }
  return `${archSubdirName}/`;
}

/**
 * Clean build intermediates under target/<triple>/release/, keeping the
 * final binary + bundle output. Saves disk space after consolidation.
 *
 * Removed dirs (regenerated on next build, large on first build):
 *   deps/         — .rlib files for every dep
 *   build/        — build-script outputs
 *   .fingerprint/ — incremental compile cache
 *   incremental/  — incremental compile cache (some toolchains)
 *   examples/     — example binaries (unused)
 *   native-tls-vendored/, openssl-src/, … — vendored C source builds
 *
 * Kept:
 *   bundle/  — unless --keep-build is also requested for re-uploads
 *   <binary> — final compiled binary
 *   *.dylib  — runtime dylibs (macOS universal also keeps lipo inputs)
 */
function cleanTargetIntermediates(triple, opts) {
  const releaseRoot = path.join(TAURI_TARGET_DIR, triple, "release");
  if (!existsSync(releaseRoot)) return;
  const toRemove = ["deps", "build", ".fingerprint", "incremental", "examples"];
  for (const sub of toRemove) {
    const p = path.join(releaseRoot, sub);
    if (existsSync(p)) {
      try {
        rmSync(p, { recursive: true, force: true });
        if (opts.verbose) console.log(`[consolidate]   rm ${p}`);
      } catch (err) {
        console.warn(`[consolidate]   failed to rm ${p}: ${err.message}`);
      }
    }
  }
  // Vendored source build dirs (openssl-src, native-tls-vendored, …) live
  // next to release/, not inside it. Walk one level up.
  const targetTripleRoot = path.join(TAURI_TARGET_DIR, triple);
  if (existsSync(targetTripleRoot)) {
    for (const entry of readdirSync(targetTripleRoot)) {
      if (
        entry === "release" ||
        entry === "debug" ||
        entry === ".fingerprint" ||
        entry === "CACHEDIR.TAG"
      ) {
        continue;
      }
      const p = path.join(targetTripleRoot, entry);
      try {
        rmSync(p, { recursive: true, force: true });
        if (opts.verbose) console.log(`[consolidate]   rm ${p}`);
      } catch (err) {
        // best-effort
      }
    }
  }
}

function cleanBundleDir(bundleDir, label) {
  if (!existsSync(bundleDir)) return;
  rmRfSync(bundleDir);
  return label;
}

async function main() {
  const args = parseArgs();
  const version = resolveVersion(args.version);
  if (!version) {
    console.error(
      "[consolidate] Could not resolve version. Pass --version <x.y.z> or set tauri.conf.json version."
    );
    process.exit(1);
  }

  const releaseDir = path.join(REPO_ROOT, "release", version);
  const triples = args.triples || autoDetectTriples();

  console.log(`[consolidate] Version: ${version}`);
  console.log(`[consolidate] Target:  ${releaseDir}`);
  console.log(`[consolidate] Triples: ${triples.length === 0 ? "(none found)" : triples.join(", ")}`);
  console.log(
    `[consolidate] Flags:   ${args.keepBuild ? "--keep-build " : ""}${args.keepTarget ? "--keep-target " : ""}${args.dryRun ? "--dry-run" : ""}`.trim()
  );

  if (triples.length === 0) {
    console.warn(
      "[consolidate] No built triples found under target/. Nothing to consolidate."
    );
    console.warn(
      "[consolidate] Hint: run `yarn build` first, or pass --triples <triple1,triple2,...>."
    );
    process.exit(0);
  }

  if (!args.dryRun) {
    mkdirSync(releaseDir, { recursive: true });
  }

  const summary = { installers: [], manifests: [], unpacked: [], cleaned: [] };

  const defaultTriple = defaultArchTriple();
  for (const triple of triples) {
    const layout = tripleToLayout(triple);
    if (!layout) {
      console.warn(`[consolidate] Skipping unknown triple: ${triple}`);
      continue;
    }
    // Prefer the per-arch `target/<triple>/release/bundle/` dir — every
    // explicit `--target <triple>` build (all Mac archs via build-mac.mjs,
    // per-arch builds via build-win.mjs) lands there. Fall back to the
    // default-arch `target/release/bundle/` (no triple segment) only when
    // the per-arch dir is absent — that's the layout plain `tauri build`
    // without --target produces (Windows / Linux `yarn build`).
    //
    // Equality with `defaultArchTriple()` alone is NOT sufficient: on an
    // arm64 Mac the default triple IS aarch64-apple-darwin, but
    // build-mac.mjs still builds with `--target`, so the bundle lives
    // under the triple dir. The old equality check misrouted to the
    // nonexistent default-arch dir and silently dropped the arm64 dmg /
    // updater tarball from release/<version>/ (x64 + universal survived
    // because they never equal the default triple on an arm64 host).
    let bundleDir = TAURI_BUNDLE_DIR_TRIPLE(triple);
    if (
      triple === defaultTriple &&
      !existsSync(bundleDir) &&
      existsSync(TAURI_BUNDLE_DIR)
    ) {
      bundleDir = TAURI_BUNDLE_DIR;
    }
    if (!existsSync(bundleDir)) {
      console.warn(`[consolidate] Skipping ${triple}: bundle dir missing (${bundleDir})`);
      continue;
    }
    const arch = tripleToArch(triple);

    console.log(`\n[consolidate] ── ${triple} (${layout.platform}-${arch}) ──`);
    const installers = copyInstallers(bundleDir, layout, releaseDir, version, args.dryRun);
    const manifests = copyUpdaterManifests(bundleDir, releaseDir, args.dryRun);
    const unpacked = copyUnpackedApp(bundleDir, layout, releaseDir, arch, args.dryRun);

    if (installers.length) {
      console.log(`[consolidate]   installers: ${installers.join(", ")}`);
      summary.installers.push(...installers.map((n) => `${triple}/${n}`));
    }
    if (manifests.length) {
      console.log(`[consolidate]   manifests:  ${manifests.join(", ")}`);
      summary.manifests.push(...manifests.map((n) => `${triple}/${n}`));
    }
    if (unpacked) {
      console.log(`[consolidate]   unpacked:   ${unpacked}`);
      summary.unpacked.push(`${triple} → ${unpacked}`);
    }

    if (args.dryRun) continue;

    if (!args.keepTarget) {
      cleanTargetIntermediates(triple, { verbose: false });
      summary.cleaned.push(`${triple}/release/{deps,build,.fingerprint,incremental}`);
    }
    if (!args.keepBuild) {
      // Clean the actual source bundle dir. For per-arch triples this
      // is `target/<triple>/release/bundle/`; for the default-arch
      // fallback (no triple segment) it's `target/release/bundle/`.
      // Either way, cleaning the dir we just copied from prevents
      // stale installers from leaking into the next build.
      const label = path.relative(REPO_ROOT, bundleDir) || bundleDir;
      const cleaned = cleanBundleDir(bundleDir, label);
      if (cleaned) summary.cleaned.push(cleaned);
    }
  }

  console.log(`\n[consolidate] ── Summary ──`);
  console.log(`[consolidate] Release dir: ${releaseDir}`);
  if (summary.installers.length)
    console.log(`[consolidate]   ${summary.installers.length} installer(s) copied`);
  if (summary.manifests.length)
    console.log(`[consolidate]   ${summary.manifests.length} updater manifest(s) copied`);
  if (summary.unpacked.length)
    console.log(`[consolidate]   ${summary.unpacked.length} unpacked app/binary subdir(s) copied`);
  if (summary.cleaned.length)
    console.log(`[consolidate]   cleaned: ${summary.cleaned.join("; ")}`);
  if (!args.keepBuild && !args.keepTarget) {
    console.log(
      `[consolidate] Pass --keep-build and/or --keep-target to retain the per-arch bundle dirs for re-upload / debugging.`
    );
  }
}

main().catch((err) => {
  console.error(`[consolidate] Error: ${err.message}`);
  if (err.stack) console.error(err.stack);
  process.exit(2);
});