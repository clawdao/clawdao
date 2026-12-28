#!/usr/bin/env node
/**
 * Generate Tauri 2 updater manifest files (`latest-{target}.json`).
 *
 * Tauri 2's `tauri-plugin-updater` auto-generates the manifest during
 * `tauri build` when `TAURI_SIGNING_PRIVATE_KEY` is set. This script
 * is the manual fallback for:
 *
 *   - Re-generating manifests after a release when the local build
 *     directory is gone (use `--from-s3`).
 *   - Cross-platform releases where one job only uploaded bundles
 *     and another job needs to assemble the manifest.
 *   - Re-rolling a manifest to a previous version (use `deprecate-release.mjs`
 *     instead — this script is for forward generation).
 *
 * Output (per target triple):
 *   - `latest-<target>.json`     — manifest JSON consumed by updater
 *   - `latest-<target>.json.sig` — minisign signature (when --sign)
 *
 * Mode 1: local release/ directory
 *   node scripts/generate-manifest.mjs --version 1.2.4
 *   # reads release/1.2.4/*.dmg *.AppImage *.msi etc.
 *
 * Mode 2: Tauri bundle output (default if release-dir absent)
 *   node scripts/generate-manifest.mjs --version 1.2.4
 *   # defaults to <repo>/target/release/bundle (after .cargo/config.toml redirect)
 *
 * Mode 3: S3 scan
 *   node scripts/generate-manifest.mjs --version 1.2.4 --from-s3 --upload
 *   # scans s3://<bucket>/<prefix>/<version>/ and re-hashes
 *
 * Output S3 layout (matches AIScreen — no channel segment):
 *   s3://<bucket>/<prefix>/latest-<target>.json           ← root manifest (per arch)
 *   s3://<bucket>/<prefix>/latest-<os>.json               ← root summary manifest
 *                                                         (one per OS family —
 *                                                          mirrors AIScreen's
 *                                                          `latest-mac.yml` etc.)
 *   s3://<bucket>/<prefix>/<version>/latest-<target>.json ← per-version manifest (for rollback)
 *   s3://<bucket>/<prefix>/<version>/latest-<os>.json     ← per-version summary
 *   # e.g. s3://ddn-hub/clawdao/latest-darwin-aarch64.json
 *   #      s3://ddn-hub/clawdao/latest-darwin.json
 *   #      s3://ddn-hub/clawdao/1.2.4/latest-darwin-aarch64.json
 *   #      s3://ddn-hub/clawdao/1.2.4/latest-darwin.json
 *
 * ⭐⭐ plan 161 §6.1 —— **发布门**（根清单默认**不上传**）：
 *   · **每版本清单**（`<prefix>/<version>/latest-*.json`）—— **永远**上传。
 *     它是回滚的源，也是灰度结束后「提升」的源。
 *   · **根清单**（`<prefix>/latest-*.json`）—— 客户端的**唯一入口**
 *     （Tauri 2 的 `endpoints[]` 指向它）⇒ 一旦更新，**全体用户**立刻收到更新。
 *     ⇒ **默认不上传**；只有显式 `--promote` 才提升。
 *
 *   ⇒ 发版**不再**等于全量：官网没 publish、灰度比例没配 ⇒ 根清单不动
 *     ⇒ 客户端连「有新版」都看不到。
 *   ⇒ 全量放量的那一步：`yarn promote-release --version <x.y.z>`
 *     （复制已签名的每版本清单 → 根清单，**不需要** minisign 私钥）。
 *
 * Tauri-vs-AIScreen differences (intentional):
 *   - No `.blockmap` files. AIScreen uses electron-builder blockmaps for
 *     differential updates; Tauri 2 ships full installers (or `.app.tar.gz`
 *     for macOS in-app updates) without block-level deltas.
 *   - No `builder-debug.yml` / `builder-effective-config.yaml`. Those are
 *     electron-builder internals; Tauri has no equivalent.
 *   - Summary manifest is additional output; the app's runtime updater
 *     still uses per-target manifests via the `{{target}}` URL template
 *     (Tauri 2's runtime does not consume the summary files).
 *     See https://v2.tauri.app/plugin/updater/
 *
 * Signing (optional — Tauri usually does this at build time):
 *   TAURI_SIGNING_PRIVATE_KEY=$(cat updater_key) \
 *     node scripts/generate-manifest.mjs --version 1.2.4 --sign
 *
 * Exit codes:
 *   0 — success
 *   1 — invalid args
 *   2 — no artifacts found
 *   3 — upload failed
 */

import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmpdir as osTmpdir } from "node:os";
import { loadEnvVar } from "./lib/load-env.mjs";
import { resolveMinisignPath } from "./lib/minisign-resolver.mjs";
import { buildKey, buildMirrorPublicUrl, buildPublicUrl, createS3Clients, judgeMirrorUploadOutcome, mirrorNotConfiguredNote, rewriteManifestUrlsToBase } from "./lib/s3-client.mjs";
// ⭐ plan 161 §6.1 —— 「上传哪些清单」的**唯一决策点**（纯函数，可单测）。
//   根清单默认**不上传** ⇒ 官网没发版 / 灰度没配 ⇒ 客户端看不到新版。
import { planManifestUploads } from "./lib/manifest-promotion.mjs";
import { TAURI_BUNDLE_DIR_TRIPLE, REPO_ROOT } from "./lib/tauri-paths.mjs";
// Side-effect imports: load .env.production.local then translate
// UPDATER_KEY_B64 → TAURI_SIGNING_PRIVATE_KEY so `yarn generate-manifest
// --version X --sign` (the README-documented command) can sign without
// the caller having to manually `export TAURI_SIGNING_PRIVATE_KEY=...`.
// Without this, the signing branch below errors out with
// "TAURI_SIGNING_PRIVATE_KEY env not set" because loadEnvVar() only
// reads on-demand keys (CLAWDAO_UPDATE_URL, etc.), not the updater key.
// load-updater-key.mjs is graceful: if UPDATER_KEY_B64 is unset it
// warns and returns instead of exiting, so a keyless manifest run
// (no --sign) still works.
import "./ci/load-build-env.mjs";
import "./ci/load-updater-key.mjs";

/**
 * Per-arch triples used as legacy per-target bundle directory candidates.
 * Match the host-OS-specific triples that `consolidate-bundles.mjs`
 * scans for on macOS, Windows, and Linux. All triples are checked so
 * `generate-manifest` works regardless of which OS the build ran on.
 */
const PER_ARCH_TRIPLES = {
  all: [
    // macOS
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "universal-apple-darwin",
    // Windows
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
    // Linux
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
  ],
};

function parseArgs() {
  const args = process.argv.slice(2);
  const result = {
    version: null,
    channel: "latest",
    fromS3: false,
    upload: false,
    dryRun: false,
    sign: false,
    releaseDir: null,
    tauriBundleDir: null,
    notes: "",
    // ⭐ plan 161 §6.1 —— 「发布门」开关。
    //   默认 false ⇒ **根清单**（`latest-<target>.json`，客户端唯一入口）
    //   **不上传** ⇒ 发版只产出「每版本清单」+ 产物
    //   ⇒ 官网没 publish / 灰度没配 ⇒ 客户端连「有新版」都看不到。
    //   显式 --promote 才提升根清单（= 该版本即刻全量）。
    promote: false,
    // Multi-mirror (v1.0.30+). --mirror picks which flavor of manifest
    // to emit. 's3' (default) keeps the pre-v1.0.30 behavior: URLs in
    // the manifest point at the S3 limschain.com public URL, and --upload
    // pushes to every configured S3 mirror. 'gh-pages' emits a manifest
    // whose URLs point at the GitHub Pages mirror (default base
    // https://clawdao.github.io/clawdao-releases/bundles/<version>/);
    // --upload is rejected in this mode because the GH-Pages mirror is
    // published via scripts/publish-clawdao-releases.mjs (which git
    // pushes the manifest, doesn't S3-upload it).
    mirror: "s3",
    mirrorBaseUrl: null,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--version" && args[i + 1]) {
      result.version = args[++i];
    } else if (a === "--channel" && args[i + 1]) {
      result.channel = args[++i];
    } else if (a === "--from-s3") {
      result.fromS3 = true;
    } else if (a === "--upload") {
      result.upload = true;
    } else if (a === "--dry-run") {
      result.dryRun = true;
    } else if (a === "--sign") {
      result.sign = true;
    } else if (a === "--promote") {
      // ⭐ plan 161 §6.1 —— 显式提升根清单（默认关闭）。
      result.promote = true;
    } else if (a === "--release-dir" && args[i + 1]) {
      result.releaseDir = args[++i];
    } else if (a === "--tauri-bundle-dir" && args[i + 1]) {
      result.tauriBundleDir = args[++i];
    } else if (a === "--notes" && args[i + 1]) {
      result.notes = args[++i];
    } else if (a === "--mirror" && args[i + 1]) {
      const m = args[++i];
      if (m !== "s3" && m !== "gh-pages") {
        console.error(
          `[generate-manifest] --mirror must be 's3' or 'gh-pages', got '${m}'.`
        );
        process.exit(1);
      }
      result.mirror = m;
    } else if (a === "--mirror-base-url" && args[i + 1]) {
      result.mirrorBaseUrl = args[++i];
    }
  }
  return result;
}

// ── File-type detection ────────────────────────────────────────

// Map filename suffix → tauri updater target triple
//
// macOS: primary is `.app.tar.gz`, NOT `.dmg`. Tauri 2's runtime updater
// always gunzips the downloaded file (updater.rs calls `flate2::read::GzDecoder`
// on the response body), so a `.dmg` download fails with "invalid gzip
// header". The `.dmg` is for manual / first-time installs (Finder drag-
// to-Applications); the `.app.tar.gz` is for in-app updates. With Tauri
// 2's `bundle.createUpdaterArtifacts: true`, the bundler produces both
// side by side at `target/<triple>/release/bundle/{macos,dmg}/`.
//
// CRITICAL — `triple` MUST match the endpoint URL template that Tauri 2's
// runtime actually requests. The endpoint template in tauri.conf.json is
// `{{CLAWDAO_UPDATE_BASE_URL}}/latest-{{target}}-{{arch>.json`. Tauri 2
// substitutes `{{target}}` with the OS family name (`darwin` / `linux` /
// `windows`) and `{{arch}}` with `aarch64` / `x86_64`, producing URLs like
// `latest-windows-x86_64.json`. So the manifest filename here MUST be
// `windows-${arch}` (2-segment), NOT the full Rust target triple
// (`x86_64-pc-windows-msvc`). Mismatching produces a manifest the runtime
// updater never queries, and the user sees a silent "no update" dialog.
//
// Discovered 2026-08-16: the macOS arm64/x64 builds had been shipping
// with the correct `darwin-${arch}` triple, but Windows/Linux used the
// Rust target triple, so v1.0.25 Windows users got a 404 from
// `https://s3.limschain.com/clawdao/latest-windows-x86_64.json` even
// though `latest-x86_64-pc-windows-msvc.json` was sitting on S3 with
// the right version. Mac worked by accident; Win/Linux never did.
// （注：该地址是**七牛云绑定域名**形态 —— 桶 `ddn-hub` 绑定在
//   `s3.limschain.com` 上 ⇒ 公共地址里**没有桶名**。）
const PLATFORM_PATTERNS = [
  // macOS
  { ext: ".app.tar.gz", triple: (arch) => `darwin-${arch}`, arch: ["aarch64", "x86_64"], primary: true },
  { ext: ".dmg", triple: (arch) => `darwin-${arch}`, arch: ["aarch64", "x86_64"], primary: false },
  // Linux — Tauri resolves {{target}}="linux", {{arch}}=arch → `linux-<arch>`
  { ext: ".AppImage", triple: (arch) => `linux-${arch}`, arch: ["x86_64"], primary: true },
  { ext: ".appimage", triple: (arch) => `linux-${arch}`, arch: ["x86_64"], primary: false },
  { ext: ".deb", triple: (arch) => `linux-${arch}`, arch: ["x86_64"], primary: false },
  { ext: ".rpm", triple: (arch) => `linux-${arch}`, arch: ["x86_64"], primary: false },
  // Windows — Tauri resolves {{target}}="windows", {{arch}}=arch → `windows-<arch>`
  { ext: ".msi", triple: (arch) => `windows-${arch}`, arch: ["x86_64", "aarch64"], primary: true },
  { ext: ".exe", triple: (arch) => `windows-${arch}`, arch: ["x86_64", "aarch64"], primary: true },
];

function detectArchFromName(name) {
  const lower = name.toLowerCase();
  if (lower.includes("aarch64") || lower.includes("arm64")) return "aarch64";
  if (lower.includes("x86_64") || lower.includes("x64")) return "x86_64";
  if (lower.includes("universal")) return "universal";
  return null;
}

function detectPlatformFromName(name) {
  const lower = name.toLowerCase();
  for (const pat of PLATFORM_PATTERNS) {
    if (lower.endsWith(pat.ext)) {
      let arch = detectArchFromName(name);
      if (!arch) arch = pat.arch[0]; // default to first supported
      return { triple: pat.triple(arch), arch, ext: pat.ext, primary: pat.primary };
    }
  }
  return null;
}

/**
 * Route a universal fat-binary primary updater payload to BOTH arch
 * manifests, so one tarball/AppImage covers both aarch64 + x86_64
 * clients.
 *
 * # Why
 *
 * Tauri 2's runtime `{{target}}/{{arch}}` URL template only resolves
 * to `darwin-aarch64` or `darwin-x86_64` — there is no `darwin-universal`
 * route. So a `latest-darwin-universal.json` manifest is never queried
 * by the running app; it only exists as a leftover/dead manifest.
 *
 * Empirically (2026-08-17), shipping three mac tarballs
 * (aarch64 + x86_64 + universal) caused two independent failures:
 *
 *   1. If the aarch64 build silently fails in CI (the aarch64 triple
 *      can be skipped if a toolchain missing, or notarize-step fails
 *      and `consolidate-bundles.mjs` doesn't error loud), the
 *      `latest-darwin-aarch64.json` is regenerated from stale 1.0.26
 *      artifacts and uploaded untouched. Apple-Silicon users then see
 *      "已是最新版本" forever.
 *   2. x86_64 users who originally installed `ClawDao_1.x.y_universal.dmg`
 *      (because they want the fat binary) get pulled in via
 *      `latest-darwin-x86_64.json`, which pointed at `ClawDao_x64.app.tar.gz`.
 *      Tauri's updater replaces their universal `.app` with the
 *      x86_64-only `.app`; macOS Gatekeeper then refuses to launch the
 *      replaced bundle on restart due to quarantine/staple mismatch,
 *      which surface as "下载完重启又回到下载弹窗".
 *
 * The fix: have both `darwin-aarch64` and `darwin-x86_64` manifests
 * point at the same `ClawDao_universal.app.tar.gz`. Tauri's updater
 * downloads + verifies + replaces; the bundle shape stays identical
 * to what the user already has, so both problems disappear.
 *
 * Only `primary` artifacts (`.app.tar.gz`, `.AppImage`) are expanded.
 * `.dmg` / `.deb` / `.rpm` are first-time installers and never get
 * upgraded over the wire; their per-arch versions are dropped if
 * `arch == 'universal'` to keep the `platforms` map tidy.
 */
function expandUniversalMac(files) {
  const out = [];
  for (const f of files) {
    if (f.arch !== "universal") {
      out.push(f);
      continue;
    }
    if (f.ext === ".app.tar.gz" || f.ext === ".AppImage") {
      out.push({ ...f, arch: "aarch64", triple: "darwin-aarch64" });
      out.push({ ...f, arch: "x86_64", triple: "darwin-x86_64" });
      // ponytail: skip the .AppImage case too — same logic, Linux
      // universal (rare) would route to both linux-aarch64 + linux-x86_64
      // if anyone ships one. Skip for now — there's no current triple
      // mismatch on Linux.
      continue;
    }
    // .dmg / .deb / .rpm: per-arch installer for human download only;
    // not a primary updater payload. Drop universal rows so
    // pickPrimary doesn't get a fake "universal" entry.
  }
  return out;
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
 * The version segment is the 2nd underscore-delimited field. Returns
 * the version string (e.g. "1.0.26") or `null` if no version segment
 * is found (e.g. files uploaded under a different naming convention,
 * or sig files where the stem has the version).
 */
function parseInstallerVersion(filename) {
  // .sig files: strip the .sig suffix, parse the version from the stem.
  const stem = filename.endsWith(".sig") ? filename.slice(0, -".sig".length) : filename;
  const m = stem.match(/^[^_]+_(\d+\.\d+\.\d+(?:-[\w.]+)?)_/);
  return m ? m[1] : null;
}

/**
 * Strict version guard: every installer file MUST have a version
 * segment that exactly matches --version. Same logic as upload-release.mjs
 * — refuse rather than silently include. See the 1.0.26 → 1.0.27
 * cross-contamination incident.
 */
function assertInstallerVersion(filename, expectedVersion) {
  const v = parseInstallerVersion(filename);
  if (v === null) {
    // No version segment — let it through. The .app.tar.gz updater
    // tarball (renamed to `ClawDao_<arch>.app.tar.gz` by
    // consolidate-bundles.mjs) has no version in its name; macOS
    // bundles the tarball under the same `<productName>` for every
    // release, so the absence is normal and not a sign of staleness.
    // Hash + size are still computed; staleness is gated by the
    // updater's own signature + version comparison, not here.
    return;
  }
  if (v !== expectedVersion) {
    throw new Error(
      `Refusing to sign manifest for ${filename}: filename version "${v}" does not match --version ${expectedVersion}. ` +
      `Stale build artifact? Clean with:\n` +
      `    rm -rf target/release/bundle target/<triple>/release/bundle\n` +
      `  then rerun \`yarn build\` to regenerate a clean tree.`
    );
  }
}

// ── Hashing ────────────────────────────────────────────────────

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const sha256 = createHash("sha256");
    const sha512 = createHash("sha512");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      sha256.update(chunk);
      sha512.update(chunk);
    });
    stream.on("end", () => {
      resolve({
        sha256: sha256.digest("hex"),
        sha512: sha512.digest("base64"),
        size: statSync(filePath).size,
      });
    });
    stream.on("error", reject);
  });
}

async function hashBuffer(buffer) {
  return {
    sha256: createHash("sha256").update(buffer).digest("hex"),
    sha512: createHash("sha512").update(buffer).digest("base64"),
    size: buffer.length,
  };
}

// ── Manifest builders ──────────────────────────────────────────

function pickPrimary(artifacts) {
  // Among artifacts for a given platform, prefer ones flagged as primary.
  const primaries = artifacts.filter((a) => a.primary);
  return primaries[0] || artifacts[0];
}

function groupByPrimaryTriple(files) {
  // files: [{ name, path, triple, arch, primary, ... }]
  const groups = new Map();
  for (const f of files) {
    if (!f.triple) continue;
    if (!groups.has(f.triple)) groups.set(f.triple, []);
    groups.get(f.triple).push(f);
  }
  const primaries = new Map();
  for (const [triple, list] of groups) {
    primaries.set(triple, pickPrimary(list));
  }
  return primaries;
}

async function buildManifest(version, primaryFiles) {
  const platforms = {};
  for (const [triple, file] of primaryFiles) {
    platforms[triple] = {
      url: file.url,
      signature: file.signature || "", // populated by --sign
    };
    // Attach sha256/sha512 for human audit (Tauri 2 ignores these but
    // they're useful for offline integrity checks).
    if (file.sha256) platforms[triple].sha256 = file.sha256;
    if (file.sha512) platforms[triple].sha512 = file.sha512;
  }
  return {
    version,
    notes: "", // Filled by caller
    pub_date: new Date().toISOString(),
    platforms,
  };
}

// ── minisign signing ──────────────────────────────────────────
//
// Tauri's updater (tauri-plugin-updater 2.x) verifies the BUNDLE's bytes
// against the manifest's `signature` field (see `verify_signature` in
// `updater.rs`). So the manifest's `signature` must be base64 of a
// minisign signature of the bundle, not of the manifest itself.
//
// Earlier revisions of this script signed the manifest JSON and stored
// base64(line 2 of <manifest>.minisig) — both wrong: the signed content
// was the wrong file, and even with the right file `from_utf8` on the
// 74-byte signature box fails (random Ed25519 bytes are not UTF-8).
//
// The correct flow: `signBundle(<bundlePath>)` produces `<bundlePath>.sig`
// (matching Tauri's own bundler output layout), and `readSignature`
// returns base64 of that file's full content.

async function signBundle(bundlePath) {
  const privateKeyB64 = process.env.TAURI_SIGNING_PRIVATE_KEY;
  if (!privateKeyB64) {
    throw new Error(
      "TAURI_SIGNING_PRIVATE_KEY env not set. Cannot sign bundle."
    );
  }
  // minisign needs a file path for the secret key, in its native TEXT
  // format (`untrusted comment: ...\n<base64 body>`). Tauri's
  // `TAURI_SIGNING_PRIVATE_KEY` env var is the base64 of that text file
  // (Tauri's own signer decodes it once internally before parsing).
  // Here we have to decode it ourselves before handing it to `minisign -s`,
  // otherwise minisign sees a single line of base64 garbage and errors
  // out with "Error while loading the secret key file".
  let privateKeyText;
  try {
    privateKeyText = Buffer.from(privateKeyB64, "base64").toString("utf8");
  } catch (error) {
    throw new Error(
      `TAURI_SIGNING_PRIVATE_KEY is not valid base64: ${error.message}`
    );
  }
  // minisign needs a file path for the secret key. Use `os.tmpdir()`
  // (cross-platform: `%TEMP%` on Windows, `/tmp` on macOS/Linux) —
  // NOT `process.env.TMPDIR || "/tmp"`, which is a Unix-only idiom.
  // The 2026-09 v1.0.29-rc1 Windows job hit ENOENT on `D:\tmp\...`
  // because TMPDIR is unset on Windows and "/tmp" doesn't exist.
  // AGENTS.md §"v1.0.24 WSL2+NTFS gotchas" #7 already calls out the
  // analogous `C:\tmp` trap.
  const tmpKey = path.join(
    osTmpdir(),
    `clawdao-updater-key-${Date.now()}.key`
  );
  writeFileSync(tmpKey, privateKeyText, { mode: 0o600 });
  const password = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || "";

  try {
    await new Promise((resolve, reject) => {
      // -S sign, -s secret key file, -m message/file to sign, -W read
      // passphrase from stdin, -x output signature file path.
      // Without `-x`, minisign writes `<bundle>.minisig` (its own
      // convention); Tauri CLI and our `readSignature()` expect
      // `<bundle>.sig`, so we always pass `-x` explicitly.
      const sigOut = bundlePath + ".sig";
      // Resolve the binary instead of spawning the bare name. A bare
      // `spawn("minisign", …)` only works when minisign happens to be on
      // PATH; on a Windows box installed to `C:\Tools\minisign\…` (or via
      // winget, before the terminal picked up the new PATH entry) it fails
      //   [generate-manifest] Sign failed for windows-x86_64: spawn minisign ENOENT
      // even though `verify-updater-key.mjs` — run minutes earlier in the
      // same build — resolved it fine through its fallback list. Both now
      // share scripts/lib/minisign-resolver.mjs (coding-standards §10).
      const minisignBin = resolveMinisignPath();
      const child = spawn(
        minisignBin,
        ["-S", "-s", tmpKey, "-m", bundlePath, "-W", "-t", `file:${path.basename(bundlePath)}`, "-x", sigOut],
        { stdio: ["pipe", "inherit", "inherit"] }
      );
      // minisign -W reads the passphrase once from stdin. We send it as
      // a single line (newline-terminated). For empty password (""),
      // minisign sees EOF immediately and uses no passphrase.
      if (password) {
        child.stdin.write(password + "\n");
      }
      child.stdin.end();
      child.on("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`minisign exited ${code}`))
      );
      child.on("error", reject);
    });
  } finally {
    try {
      const { unlinkSync } = await import("node:fs");
      unlinkSync(tmpKey);
    } catch {
      // ignore
    }
  }
}

function readSignature(bundlePath) {
  // `<bundlePath>.sig` is the 4-line minisign file Tauri expects:
  //   untrusted comment: signature from minisign secret key
  //   <base64 of 74-byte signature box>
  //   trusted comment: timestamp:...	file:...	[ hashed]
  //   <base64 of 64-byte global signature>
  //
  // Tauri's `Signature::decode` calls `.lines()` (which drops a trailing
  // empty line) and reads 4 lines. So the file must end with a newline
  // AND we must encode the full content. minisign -S writes a trailing
  // newline by default, so reading with `utf8` and base64-encoding the
  // whole string round-trips correctly through Tauri's decoder.
  const sigPath = bundlePath + ".sig";
  if (!existsSync(sigPath)) return null;
  const content = readFileSync(sigPath, "utf8");
  return Buffer.from(content, "utf8").toString("base64");
}

// ── Local file scan ──────────────────────────────────────────

async function collectLocal(releaseDir, expectedVersion) {
  if (!existsSync(releaseDir)) return [];
  const out = [];
  const skipped = [];
  const visit = (dir, depth = 0) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      // Skip the macOS .app bundle — its internal .exe / .dll / .node
      // files (e.g. `node_modules/.../OpenConsole.exe` shipped for
      // Windows-on-ARM node-pty) must not be mistaken for top-level
      // platform installers. Same for `node_modules` and any path
      // nested under it (those are always runtime deps, never release
      // artifacts).
      if (entry === "node_modules" || entry === ".git" || entry.endsWith(".app")) {
        continue;
      }
      if (statSync(full).isDirectory()) {
        visit(full, depth + 1);
        continue;
      }
      // Only consider files at depth 0–1 of the release dir. A nested
      // `mac-aarch64/ClawDao.app/...` is depth 2+ and would have been
      // blocked by the `.app` skip above; this also caps the recursion
      // for safety (e.g. avoid following symlink loops).
      if (depth > 1) continue;
      const platform = detectPlatformFromName(entry);
      if (!platform) continue;
      // Strict version guard: refuse to include installers whose
      // embedded version doesn't match --version. The fallback scan
      // into target/<triple>/release/bundle/ can pick up stale files
      // from a prior build; without this check, a 1.0.27 MSI would
      // be silently signed and uploaded as part of the 1.0.26
      // manifest. See the 1.0.26 → 1.0.27 incident.
      try {
        assertInstallerVersion(entry, expectedVersion);
      } catch (err) {
        skipped.push(entry);
        continue;
      }
      out.push({
        name: entry,
        path: full,
        ...platform,
      });
    }
  };
  visit(releaseDir);
  if (skipped.length) {
    console.warn(
      `[generate-manifest] Skipped ${skipped.length} installer(s) with mismatched version in ${releaseDir}:`
    );
    for (const s of skipped) console.warn(`  - ${s}`);
    console.warn(
      `[generate-manifest] These are stale artifacts from a previous build. Clean with:`
    );
    console.warn(`  rm -rf target/release/bundle target/<triple>/release/bundle`);
  }
  // ponytail: route universal primary payloads (.app.tar.gz) to both
  // darwin arches. See expandUniversalMac() docstring for context.
  return expandUniversalMac(out);
}

// ── S3 scan ──────────────────────────────────────────────────

async function collectFromS3(client, bucket, keyPrefix, expectedVersion) {
  const { ListObjectsV2Command, GetObjectCommand } = await import("@aws-sdk/client-s3");
  const out = [];
  const skipped = [];
  let continuationToken = undefined;
  do {
    const res = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: keyPrefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const obj of res.Contents || []) {
      if (!obj.Key || obj.Key.endsWith("/")) continue;
      const fileName = path.basename(obj.Key);
      const platform = detectPlatformFromName(fileName);
      if (!platform) continue;
      // Same version guard as collectLocal: refuse to include stale
      // installers in a fresh manifest. The S3 case matters when a
      // previous bad upload (e.g. the 1.0.27 MSI under 1.0.26/) is
      // still on the bucket and someone reruns --from-s3 to
      // regenerate. Without this, the new manifest would still point
      // at the stale binary.
      try {
        assertInstallerVersion(fileName, expectedVersion);
      } catch (err) {
        skipped.push(fileName);
        continue;
      }
      // Fetch to compute hashes
      const objRes = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: obj.Key })
      );
      const body = await objRes.Body.transformToByteArray();
      const hashes = await hashBuffer(Buffer.from(body));
      out.push({
        name: fileName,
        s3Key: obj.Key,
        size: obj.Size,
        ...platform,
        ...hashes,
      });
    }
    continuationToken = res.NextContinuationToken;
  } while (continuationToken);
  if (skipped.length) {
    console.warn(
      `[generate-manifest] --from-s3: skipped ${skipped.length} installer(s) with mismatched version:`
    );
    for (const s of skipped) console.warn(`  - ${s}`);
    console.warn(
      `[generate-manifest] These are stale artifacts on S3. Delete with:`
    );
    console.warn(`  aws s3 rm s3://${bucket}/<key-prefix>/<filename>`);
  }
  // ponytail: same universal→aarch64+x86_64 expansion on the S3 scan path.
  return expandUniversalMac(out);
}

// ── Upload ──────────────────────────────────────────────────

/**
 * Multi-mirror JSON uploader (v1.0.30+). Pushes one manifest body to
 * every configured S3 mirror via Promise.allSettled. Failure policy
 * matches upload-release.mjs: primary (index 0) failure aborts the
 * process; fallback (index ≥ 1) failure warns and continues. All
 * mirrors in dry-run → no-op.
 *
 * ⭐ 2026-11-13 —— `bodyForMirror`：**每个镜像拿到自己的清单正文**。
 *   原因：Tauri 2 **不会**根据「清单是从哪个镜像取到的」去改写产物下载 URL
 *   ⇒ 镜像 A 的清单里必须写 A 的产物地址，否则从 A 掉到 B 的客户端
 *   会拿着 A 的地址去 B 下载 ⇒ 404。
 *   ⇒ `bodyForMirror(cfg, json)` 返回该镜像专属的正文（见 `mirrorManifestBody`）。
 *
 * ⚠️ 这是**唯一**的清单上传出口 —— 别在旁边加单镜像的 `PutObjectCommand`
 *   旁路（那会绕过「每个镜像拿自己的正文」+ 多镜像失败策略）。
 *   守卫：`__tests__/generate-manifest.mirror.test.mjs`。
 */
async function uploadJsonToMirrors(mirrors, keyBuilder, json, bodyForMirror, dryRun = false) {
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  const results = await Promise.allSettled(
    mirrors.map(async (m) => {
      const label = m.config.label || m.config.bucket;
      const key = keyBuilder(m.config);
      const body = bodyForMirror ? bodyForMirror(m.config, json) : json;
      // ⭐ 2026-11-13 —— 「这个镜像没配凭据」与「全局 --dry-run」是两件事
      //   （详见 upload-release.mjs 的同名分支注释）：
      //   `m.dryRun` 在 `createS3Clients()` 里**只**表示「该镜像没解析到凭据」
      //   ⇒ 未配置的镜像一律**明确跳过 + 不算成功**，
      //   否则「主力失败 + 备份没配密钥」会被判成「有一个成功了」。
      if (m.dryRun) {
        const note = `该镜像未配置凭据（${mirrorNotConfiguredNote(m.config)}）`;
        if (dryRun) {
          console.log(
            `  [dry-run:${label}] s3://${m.config.bucket}/${key} —— ${note}（真实发布会跳过它）`
          );
        } else {
          console.warn(
            `  [skip:not-configured:${label}] s3://${m.config.bucket}/${key} —— ${note}，本次不发布到它。`
          );
        }
        return {
          label,
          ok: false,
          notConfigured: true,
          reason: m.config.reason || "未配置凭据",
        };
      }
      await m.client.send(
        new PutObjectCommand({
          Bucket: m.config.bucket,
          Key: key,
          Body: JSON.stringify(body, null, 2),
          ContentType: "application/json",
        })
      );
      console.log(`  [upload:${label}] s3://${m.config.bucket}/${key}`);
      return { label, ok: true };
    })
  );
  // 失败策略（2026-11-13 改，判定逻辑抽到 lib/s3-client.mjs 的
  // judgeMirrorUploadOutcome 纯函数，与 upload-release.mjs 共用一份）：
  //   旧策略 =「主镜像失败 ⇒ 直接中止」⇒ 在**备份语义**下是错的
  //     （日常主力每月有 1~2 天挂 ⇒ 偏偏那几天发版就整体中止，
  //      备份镜像根本没机会顶上 ⇒ 备份白设）。
  //   新策略 =「所有镜像都没成功才中止」；主力失败但备份成功 ⇒ 告警并继续。
  const verdict = judgeMirrorUploadOutcome(results, mirrors);
  if (verdict.notConfigured.length > 0 && !dryRun) {
    console.warn(
      `  [warn] ${verdict.notConfigured.length} 个镜像**未配置凭据** ⇒ 本次没有发布到它们：` +
        verdict.notConfigured.map((n) => n.label).join(", ")
    );
  }
  if (verdict.failures.length > 0) {
    for (const f of verdict.failures) {
      console.error(
        `[generate-manifest] mirror (${f.label}) upload failed: ${f.message}`
      );
    }
    if (!verdict.shouldAbort) {
      console.warn(
        `  [warn] ${verdict.succeeded} mirror(s) 仍可用 ⇒ 继续发布。` +
        ` 但注意：${verdict.missing.join(", ")} 上**没有**本次清单，` +
        `客户端会落到还有清单的镜像。`
      );
    } else {
      console.error(
        "  Aborting — no mirror received the manifest; it cannot be published."
      );
      process.exit(2);
    }
  } else if (verdict.shouldAbort && !dryRun) {
    // 没有任何失败，但也没有任何成功（典型：所有镜像都没配凭据，
    // 而发布者忘了加 --dry-run）⇒ 「什么都没发布」绝不能报告成成功。
    console.error(
      "  Aborting — no mirror is configured with credentials;" +
        " nothing was uploaded. Use --dry-run to rehearse."
    );
    process.exit(2);
  }
}

/**
 * 把清单里 `platforms.<triple>.url` 的**公共读基址**整体换掉。
 *
 * ⭐ 实现放在 `lib/s3-client.mjs`（`rewriteManifestUrlsToBase`）——
 *   本文件**导入即执行 `main()`**（没有 `import.meta.main` 守卫）
 *   ⇒ 单测**不能** import 本模块拿纯函数 ⇒ 纯函数必须住在 lib 里。
 */


// ── Main ──────────────────────────────────────────────────

async function main() {
  const args = parseArgs();
  if (!args.version) {
    console.error(
      "Usage: node scripts/generate-manifest.mjs --version <x.y.z> [--channel latest] [--from-s3] [--upload] [--promote] [--sign] [--dry-run] [--release-dir <path>] [--tauri-bundle-dir <path>] [--notes <text>]"
    );
    process.exit(1);
  }

  const updateUrl = loadEnvVar("CLAWDAO_UPDATE_URL") || "";
  const s3Clients = await createS3Clients();
  const primaryMirror = s3Clients[0];
  // Back-compat aliases: the rest of main() references `client` /
  // `config` in single-mirror style. The aliases below point
  // at the PRIMARY mirror (index 0) so existing logic keeps working
  // without a sweeping rename. Multi-mirror logic that needs to push to
  // every mirror uses `s3Clients` directly.
  //
  // ⚠️ 这里**刻意没有** `dryRun` 别名：它的原值是
  //   `primaryMirror?.dryRun`（=「主力镜像没配凭据」），与「全局 --dry-run」
  //   是两件事 ⇒ 极易误用。2026-11-13 已移除（全局开关一律用 `args.dryRun`）。
  const client = primaryMirror?.client || null;
  const config = primaryMirror?.config || { bucket: "dry-run", prefix: "clawdao" };
  if (args.dryRun) {
    console.log("[generate-manifest] Dry-run mode — no uploads will occur.");
  }

  // Validate mirror + upload combination. gh-pages is local-write only
  // (publish-clawdao-releases.mjs handles the git push); --upload with
  // --mirror gh-pages is a misconfiguration we want to catch loudly
  // rather than silently no-op.
  if (args.mirror === "gh-pages" && args.upload) {
    console.error(
      "[generate-manifest] --mirror gh-pages with --upload is not supported."
    );
    console.error(
      "  GH-Pages mirror is published via scripts/publish-clawdao-releases.mjs (git push),"
    );
    console.error(
      "  not via S3. Run --mirror gh-pages WITHOUT --upload, then run publish-clawdao-releases."
    );
    process.exit(1);
  }

  // Resolve the per-mirror base URL embedded in `platforms.<triple>.url`.
  // 's3' → 用**主镜像的 publicBaseUrl**（七牛云绑定域名 / path-style
  //        形态不同 ⇒ 不能用一个硬编码常量）；'gh-pages' → derive the canonical
  //        https://clawdao.github.io/clawdao-releases/bundles/<version>/ base
  //        unless --mirror-base-url explicitly overrides it (for testing
  //        against a fork or staging repo).
  let mirrorBaseUrl = args.mirrorBaseUrl;
  if (args.mirror === "gh-pages" && !mirrorBaseUrl) {
    mirrorBaseUrl = `https://clawdao.github.io/clawdao-releases/bundles/${args.version}`;
  }

  // ⭐ 2026-11-13 —— 主镜像的**公共读基址**（不是 S3 API endpoint）。
  //   七牛云：https://s3.limschain.com        （桶名不在路径里）
  //   path-style（如本地 MinIO）：http://127.0.0.1:9100/ddn-hub（桶名在路径里）
  //   它同时是「生成主镜像清单」与「改写出其它镜像清单」的基准。
  const primaryPublicBaseUrl =
    args.mirror === "gh-pages"
      ? mirrorBaseUrl
      : config.publicBaseUrl || updateUrl || null;
  if (!primaryPublicBaseUrl && args.mirror !== "gh-pages") {
    console.warn(
      "[generate-manifest] 主镜像没有 publicBaseUrl ⇒ 产物 URL 将退回硬编码默认形态。" +
        "（给 CLAWDAO_S3_MIRRORS_JSON 的镜像加 publicBaseUrl，或设 CLAWDAO_UPDATE_URL）"
    );
  }

  let files = [];
  if (args.fromS3) {
    if (!client) {
      console.error(
        "[generate-manifest] --from-s3 requires AWS credentials."
      );
      process.exit(1);
    }
    const keyPrefix = buildKey(config.prefix, args.version, "");
    console.log(
      `[generate-manifest] Scanning S3: s3://${config.bucket}/${keyPrefix.replace(/\/$/, "")}/`
    );
    files = await collectFromS3(client, config.bucket, keyPrefix, args.version);
  } else {
    // Source-dir resolution priority (matches upload-release.mjs):
    //   1. --release-dir     (explicit; absolute or repo-relative)
    //   2. --tauri-bundle-dir (legacy CLI flag for per-arch bundle dirs)
    //   3. <repo>/release/<version>/  — consolidated output of
    //      scripts/ci/consolidate-bundles.mjs (preferred, flat installers)
    //   4. <repo>/target/<triple>/release/bundle/ — per-arch fallback
    //      (e.g. caller skipped consolidate after a single-arch build)
    //
    // The default-arch path `<repo>/target/release/bundle/` is intentionally
    // NOT here. It used to be a fallback (v1.0.26 and earlier) but was
    // removed because the only time that path has contents on a clean
    // checkout is when consolidate-bundles.mjs failed (Windows / Linux
    // `yarn build` before the default-arch detection fix) or when stale
    // installers from a prior build were never cleaned. Falling back to
    // it silently produced the 1.0.26 → 1.0.27 cross-contamination
    // incident: a leftover 1.0.27 MSI was included in the 1.0.26
    // manifest and signed + uploaded, pointing all 1.0.26 clients at
    // 1.0.27's binary. The new behavior is: if release/<version>/ is
    // empty after build, that's a build error — fail loud, don't sweep
    // up stale files from the wrong version.
    const candidateDirs = [];
    if (args.releaseDir) {
      candidateDirs.push(
        path.isAbsolute(args.releaseDir)
          ? args.releaseDir
          : path.join(REPO_ROOT, args.releaseDir),
      );
    }
    if (args.tauriBundleDir) {
      candidateDirs.push(
        path.isAbsolute(args.tauriBundleDir)
          ? args.tauriBundleDir
          : path.join(REPO_ROOT, args.tauriBundleDir),
      );
    }
    candidateDirs.push(path.join(REPO_ROOT, "release", args.version));
    for (const triple of PER_ARCH_TRIPLES.all || []) {
      candidateDirs.push(TAURI_BUNDLE_DIR_TRIPLE(triple));
    }

    let sourceDir = null;
    const scannedDirs = [];
    for (const dir of candidateDirs) {
      if (!existsSync(dir)) continue;
      const found = await collectLocal(dir, args.version);
      scannedDirs.push({ dir, count: found.length });
      if (found.length > 0 && !sourceDir) {
        sourceDir = dir;
        files = found;
      }
    }
    if (!sourceDir) {
      console.error(
        "[generate-manifest] No platform artifacts found. Scanned:"
      );
      for (const { dir, count } of scannedDirs) {
        console.error(`  - ${dir} (${count} artifact(s))`);
      }
      console.error(
        "  Hint: run `yarn build` first (consolidates into release/<version>/),"
      );
      console.error(
        "        or pass --release-dir <path> / --tauri-bundle-dir <path>."
      );
      process.exit(2);
    }
    console.log(`[generate-manifest] Local scan: ${sourceDir}`);
    if (scannedDirs.length > 1) {
      console.log(
        `[generate-manifest]   (scanned ${scannedDirs.length} candidate dirs; first match above)`
      );
    }
  }

  if (files.length === 0) {
    console.error("[generate-manifest] No platform artifacts found.");
    process.exit(2);
  }

  // Compute hashes for local files (S3 scan already has them)
  for (const f of files) {
    if (f.path && !f.sha256) {
      const hashes = await hashFile(f.path);
      Object.assign(f, hashes);
    }
  }

  // Build public URL for each file. For the s3 mirror (default) the
  // URL is built from the **primary mirror's publicBaseUrl** (七牛云绑定
  // 域名形态与 path-style 形态不同 ⇒ 不能硬编码；当前生产主力是
  // 七牛云 `https://s3.limschain.com`); for the gh-pages
  // mirror the URL points at the GitHub Pages release asset under
  // `bundles/<version>/<file>`. The latter is what Tauri's runtime
  // downloads from when clients have failed over to the GH-Pages
  // mirror.
  for (const f of files) {
    const fileName = f.name;
    if (args.mirror === "gh-pages") {
      // gh-pages key is repo-relative: `bundles/<version>/<file>`. We
      // build it directly here instead of via buildKey() (which adds
      // the S3 prefix) because the GH repo's directory layout is
      // different from the S3 prefix layout.
      const ghKey = `bundles/${args.version}/${fileName}`;
      f.url = buildPublicUrl(ghKey, null, mirrorBaseUrl);
    } else {
      const key = f.s3Key || buildKey(config.prefix, args.version, fileName);
      // ⭐ 用主镜像的公共读基址（key 已含 prefix `clawdao/`）
      f.url = buildMirrorPublicUrl(
        { publicBaseUrl: primaryPublicBaseUrl },
        key
      );
    }
  }

  const primaries = groupByPrimaryTriple(files);
  console.log(
    `[generate-manifest] Version ${args.version} → ${primaries.size} platform(s):`
  );
  for (const [triple, file] of primaries) {
    console.log(`  ${triple} ← ${file.name} (${file.size || "?"} bytes)`);
  }

  const manifest = await buildManifest(args.version, primaries);
  if (args.notes) manifest.notes = args.notes;

  // Group platforms by Tauri updater "target" key — for multi-arch
  // support, we publish one manifest per (channel, target-triple).
  // Tauri picks the matching triple at runtime via the {{target}} URL
  // template. We therefore generate one manifest JSON file per unique
  // triple.
  const platforms = manifest.platforms;
  const triples = Object.keys(platforms);

  // Output each manifest to a local file (named by triple) so a caller
  // can inspect, then optionally sign + upload.
  //
  // Layout matches AIScreen (and the S3 path we'll upload to):
  //   - Root manifest:     <repo>/release/latest-<target>.json
  //   - Per-version copy:  <repo>/release/<version>/latest-<target>.json
  // This mirrors the S3 layout 1:1, so a `tree release/` mirrors
  // `s3://ddn-hub/clawdao/` — no extra `release-manifests/` dir.
  // Output each manifest to a local file (named by triple) so a caller
  // can inspect, then optionally sign + upload.
  //
  // Layout matches AIScreen (and the S3 path we'll upload to):
  //   - Root manifest:     <repo>/release/latest-<target>.json
  //   - Per-version copy:  <repo>/release/<version>/latest-<target>.json
  // This mirrors the S3 layout 1:1, so a `tree release/` mirrors
  // `s3://ddn-hub/clawdao/` — no extra `release-manifests/` dir.
  //
  // For the gh-pages mirror (v1.0.30+), manifests land in
  // `<repo>/release/gh-pages/latest-<target>.json` and
  // `<repo>/release/<version>/gh-pages/latest-<target>.json` so the
  // publish-clawdao-releases.mjs script can find them without
  // colliding with the s3-mirror output.
  const releaseRoot =
    args.mirror === "gh-pages"
      ? path.join(REPO_ROOT, "release", "gh-pages")
      : path.join(REPO_ROOT, "release");
  const releaseVersion =
    args.mirror === "gh-pages"
      ? path.join(REPO_ROOT, "release", args.version, "gh-pages")
      : path.join(REPO_ROOT, "release", args.version);
  if (!existsSync(releaseRoot)) mkdirSync(releaseRoot, { recursive: true });
  if (!existsSync(releaseVersion)) mkdirSync(releaseVersion, { recursive: true });

  let uploaded = 0;
  for (const triple of triples) {
    const singlePlatformManifest = {
      version: manifest.version,
      notes: manifest.notes,
      pub_date: manifest.pub_date,
      platforms: { [triple]: platforms[triple] },
    };

    const outFileName = `latest-${triple}.json`;
    const rootOutPath = path.join(releaseRoot, outFileName);
    const versionOutPath = path.join(releaseVersion, outFileName);
    writeFileSync(rootOutPath, JSON.stringify(singlePlatformManifest, null, 2) + "\n");
    writeFileSync(versionOutPath, JSON.stringify(singlePlatformManifest, null, 2) + "\n");
    console.log(`[generate-manifest] Wrote ${rootOutPath}`);
    console.log(`[generate-manifest] Wrote ${versionOutPath}`);

    if (args.sign) {
      try {
        // Tauri's updater verifies the BUNDLE's bytes against the
        // manifest's `signature` field, so we sign the bundle (which
        // produces <bundle>.sig) and embed the base64 of that file
        // into the manifest. `--from-s3` mode has no local bundle to
        // sign; in that case, sign separately with a workflow that
        // downloads each artifact to a temp dir first.
        const bundle = primaries.get(triple);
        if (!bundle?.path) {
          throw new Error(
            `no local bundle path for ${triple} (run without --from-s3 to sign)`
          );
        }
        await signBundle(bundle.path);
        const sig = readSignature(bundle.path);
        if (!sig) {
          throw new Error(`minisign produced no .sig for ${bundle.path}`);
        }
        singlePlatformManifest.platforms[triple].signature = sig;
        // Re-write both copies with the real signature.
        writeFileSync(rootOutPath, JSON.stringify(singlePlatformManifest, null, 2) + "\n");
        writeFileSync(versionOutPath, JSON.stringify(singlePlatformManifest, null, 2) + "\n");
        console.log(
          `[generate-manifest] Signed ${bundle.path} → ${bundle.path}.sig; embedded in ${outFileName}`
        );
      } catch (error) {
        console.error(`[generate-manifest] Sign failed for ${triple}: ${error.message}`);
        process.exit(2);
      }
    }

    if (args.upload) {
      // ⭐ plan 161 §6.1 —— 上传哪些清单，由 `planManifestUploads`（纯函数）
      //   **唯一**决定，别在这里另写一份判断：
      //   · 每版本清单 `<prefix>/<version>/latest-<target>.json` —— **永远**上传
      //     （回滚的源、灰度提升的源）
      //   · 根清单 `<prefix>/latest-<target>.json` —— **只有 `--promote`** 才上传
      //     （客户端的**唯一入口**）
      //   ⇒ 默认发版**不动**根清单 ⇒ 官网没发版 / 灰度没配 ⇒ 客户端不弹更新。
      //
      // 每个镜像上传的是**自己的**清单正文（产物 URL 指向自己）——
      //   Tauri 2 不会因为「清单来自哪个镜像」而改写产物地址。
      const bodyForMirror = (cfg) =>
        rewriteManifestUrlsToBase(
          singlePlatformManifest,
          primaryPublicBaseUrl,
          cfg.publicBaseUrl
        );
      const uploadPlan = planManifestUploads({
        fileNames: [outFileName],
        version: args.version,
        promote: args.promote,
      });
      for (const entry of uploadPlan) {
        await uploadJsonToMirrors(
          s3Clients,
          (cfg) => entry.keyFor(cfg.prefix),
          singlePlatformManifest,
          bodyForMirror,
          args.dryRun
        );
        uploaded++;
      }
    }
  }

  // ── Summary manifests (mirror AIScreen's `latest-mac.yml`) ──
  // Group all triples by their Tauri platform family (`darwin`, `linux`,
  // `windows`) and write one aggregated manifest per family. This matches
  // the AIScreen convention where `latest-mac.yml` lists every Mac target
  // and `latest.yml` lists every Windows target — useful for tools that
  // inspect the full release lineup, and for parity with AIScreen's S3
  // layout.
  //
  // Note: Tauri's runtime updater still uses per-target manifests
  // (`latest-darwin-aarch64.json`, etc.) — these summary files are not
  // queried by the app itself.
  const byFamily = new Map();
  for (const [triple, platform] of Object.entries(platforms)) {
    // Tauri's `{{target}}` substitution produces simplified 2-segment
    // triples like `darwin-aarch64`, `linux-x86_64`, `windows-x86_64`
    // (family = parts[0]). Real Rust triples like
    // `aarch64-apple-darwin`, `x86_64-unknown-linux-gnu`,
    // `x86_64-pc-windows-msvc` have the OS family at parts[2]. Handle
    // both conventions.
    const parts = triple.split("-");
    const family = parts.length === 2 ? parts[0] : parts[2];
    if (!byFamily.has(family)) byFamily.set(family, {});
    byFamily.get(family)[triple] = platform;
  }

  for (const [family, familyPlatforms] of byFamily) {
    const summary = {
      version: manifest.version,
      notes: manifest.notes,
      pub_date: manifest.pub_date,
      platforms: familyPlatforms,
    };
    const summaryFileName = `latest-${family}.json`;
    const summaryRoot = path.join(releaseRoot, summaryFileName);
    const summaryVersion = path.join(releaseVersion, summaryFileName);
    writeFileSync(summaryRoot, JSON.stringify(summary, null, 2) + "\n");
    writeFileSync(summaryVersion, JSON.stringify(summary, null, 2) + "\n");
    console.log(`[generate-manifest] Wrote ${summaryRoot}`);
    console.log(`[generate-manifest] Wrote ${summaryVersion}`);

    if (args.upload) {
      // 同上：汇总清单也走 `planManifestUploads` ⇒ 根清单同样只在 --promote 时上传。
      const summaryBodyForMirror = (cfg) =>
        rewriteManifestUrlsToBase(summary, primaryPublicBaseUrl, cfg.publicBaseUrl);
      const uploadPlan = planManifestUploads({
        fileNames: [summaryFileName],
        version: args.version,
        promote: args.promote,
      });
      for (const entry of uploadPlan) {
        await uploadJsonToMirrors(
          s3Clients,
          (cfg) => entry.keyFor(cfg.prefix),
          summary,
          summaryBodyForMirror,
          args.dryRun
        );
        uploaded++;
      }
    }
  }

  if (args.upload) {
    const configuredMirrors = s3Clients.filter((m) => !m.dryRun).length;
    const unconfiguredMirrors = s3Clients.filter((m) => m.dryRun).length;
    console.log(
      `[generate-manifest] Uploaded ${uploaded} manifest(s) across ${configuredMirrors} configured mirror(s)` +
        `${args.dryRun ? " (dry-run)" : ""}.` +
        (unconfiguredMirrors > 0 && !args.dryRun
          ? ` ⚠️ ${unconfiguredMirrors} 个镜像未配置凭据 ⇒ **没有发布到它们**：` +
            s3Clients
              .filter((m) => m.dryRun)
              .map((m) => m.config.label || m.config.bucket)
              .join(", ")
          : "")
    );
    if (args.promote) {
      console.log(
        "[generate-manifest] ⭐ --promote：根清单已提升 ⇒ 该版本即刻对**全体**客户端生效。"
      );
    } else {
      console.log(
        "[generate-manifest] 🔒 未加 --promote ⇒ **根清单未上传**（客户端看不到该版本）。" +
          " 全量放量的那一步请跑 `yarn promote-release --version " +
          args.version +
          "`。"
      );
    }
  } else {
    console.log(
      `[generate-manifest] Wrote ${triples.length} manifest(s) to ${releaseRoot}/ (root) + ${releaseVersion}/ (per-version) for --mirror ${args.mirror}. Pass --upload to push to S3.`
    );
  }
}

main().catch((error) => {
  console.error("[generate-manifest] Error:", error.message);
  if (error.stack) console.error(error.stack);
  process.exit(2);
});
