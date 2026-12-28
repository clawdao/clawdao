#!/usr/bin/env node
/**
 * Build-time sanity check: the FOUR sources of minisign key material —
 * (1) the `pubkey` field embedded in tauri.conf.json, (2) the canonical
 * `updater_key.pub` file committed to the repo, (3) the
 * `UPDATER_KEY_B64` env var that signs manifests at build time, and
 * (4) the local `apps/desktop/src-tauri/updater_key` private key file
 * (gitignored; exists only on dev machines, NOT in CI) — must all
 * agree. Any pair out of sync will produce a binary that silently
 * fails auto-update at runtime.
 *
 * ## Why this exists
 *
 * Tauri 2's `tauri-plugin-updater` does **not** auto-derive the
 * `plugins.updater.pubkey` field from `TAURI_SIGNING_PRIVATE_KEY` /
 * `UPDATER_KEY_B64`. The values are independent:
 *
 *   - The private key is a build-time env var; Tauri uses it to sign
 *     `latest-*.json` manifests. Its source of truth is the dev / CI
 *     machine (or `load-updater-key.mjs` → `UPDATER_KEY_B64`).
 *   - The `pubkey` field in tauri.conf.json is a hand-written base64
 *     string; Tauri embeds it into the binary's read-only data
 *     section at compile time. It's the value Tauri uses to **verify**
 *     the .sig files in S3 manifests.
 *   - The committed `updater_key.pub` file is the canonical public key
 *     on disk; it should be the source of truth that the embedded
 *     `pubkey` field is regenerated from, and a keypair rotation
 *     should update all three of (file, embedded pubkey, UPDATER_KEY_B64)
 *     together.
 *
 * If any pair is out of sync (e.g. someone rotated the minisign
 * keypair, updated `UPDATER_KEY_B64` + `updater_key.pub`, but forgot
 * to refresh the `pubkey` field in tauri.conf.json), every Tauri
 * client built from that tauri.conf.json will see:
 *
 *     The signature was created with a different key than the one provided
 *
 * on auto-update. The bug is **silent** at build time (Tauri's build
 * pipeline does not check this), so it only surfaces at runtime when
 * a user actually tries to update.
 *
 * ## Canonicalization via `minisign -S` (sign a test message)
 *
 * The script used to derive the "UPDATER_KEY_B64 key id" by parsing
 * the secret key body directly. That was wrong for any minisign 0.11+
 * **encrypted** key (kdf byte != 0): bytes 5..12 of the encrypted body
 * are encrypted keynum bytes, not the cleartext keynum, so the parsed
 * id did not match the canonical id that `minisign -R` recovers (and
 * that every other minisign tool prints). This is what caused
 * commit `fefb73b4` (2026-08-16) to incorrectly "refresh" the repo
 * pubkey to a fabricated Key B that did not match the actual CI
 * signing key.
 *
 * An earlier revision of this script used `minisign -R` (recreate pub
 * from secret key) to recover the canonical key id. That worked on
 * macOS/Linux, but the **Chocolatey Windows minisign build does not
 * support `-R`** (`unknown option -- R`), so the Windows CI build
 * crashed in `verify-updater-key.mjs` before the actual `tauri build`
 * could start. There is no `.deb`-equivalent universal installer
 * for Windows — Chocolatey is the standard.
 *
 * The fix: we now call `minisign -S` (sign a small test message) with
 * the password from `UPDATER_KEY_PASSWORD` fed to stdin for encrypted
 * keys, then parse the key id from the resulting `.minisig` file's
 * body. The `.minisig` body has the SAME layout as the `.pub` body —
 * `Ed` (2 bytes) + key id (8 bytes little-endian) + payload — so we
 * reuse `extractPubkeyId` to read the key id directly. `minisign -S`
 * has existed since the original 0.5 release and is supported by
 * every minisign build (Chocolatey, Homebrew, apt, the .deb used by
 * the GitHub Actions Linux runner, etc.), so this approach is
 * portable across all three CI platforms.
 *
 * ## What it checks
 *
 * Three-way invariant (any pair disagreeing is a build failure):
 *
 * 1. `apps/desktop/src-tauri/tauri.conf.json` has a non-empty
 *    `plugins.updater.pubkey` field that decodes from base64-of-base64
 *    into a valid 4-line minisign public key file.
 * 2. The committed `apps/desktop/src-tauri/updater_key.pub` exists
 *    and decodes to a valid minisign public key. (Always required —
 *    this is the canonical source of truth on disk.)
 * 3. The pubkey id from (1) equals the pubkey id from (2). This
 *    catches the "embedded pubkey is stale relative to the canonical
 *    file" case. Error message points to a one-liner to refresh
 *    tauri.conf.json from the file.
 * 4. If `UPDATER_KEY_B64` is set in the environment, the pubkey id
 *    from (2) **must** equal the key id in the private key. This
 *    catches the "the env var is for a different keypair than the
 *    canonical repo file" case. Error message points to
 *    `scripts/lib/extract-pubkey-from-privkey.mjs` to regenerate
 *    the repo files from the canonical UPDATER_KEY_B64.
 * 5. If `UPDATER_KEY_B64` is **not** set (dev mode / first-time
 *    build), warn but don't fail: Tauri will simply build without
 *    signing. Override with `CLAWDAO_REQUIRE_UPDATER_KEY=1` to
 *    enforce even in dev.
 *
 * The check is intentionally tolerant of dev builds (no env var
 * means no signing) but strict for release builds (CI always sets
 * `UPDATER_KEY_B64` from a protected variable).
 *
 * ## Usage
 *
 *   # from apps/desktop (cwd expected by beforeBuildCommand):
 *   node scripts/lib/verify-updater-key.mjs
 *
 *   # or, to require the env var even in dev:
 *   CLAWDAO_REQUIRE_UPDATER_KEY=1 node scripts/lib/verify-updater-key.mjs
 *
 * Exit codes:
 *   0 — pubkey (embedded + file + local priv if present) match, and
 *       signing key (if set) matches
 *   1 — any pair of {embedded pubkey, file pubkey, local priv, env
 *       signing key} disagree
 *   2 — tauri.conf.json / updater_key.pub missing or unreadable
 *
 * ## How the canonical key id is derived
 *
 * The key id is the 16-char uppercase hex string that minisign prints
 * in the "untrusted comment: minisign public key ..." header line of
 * the canonical public key file. It is also what `minisign -V` reports
 * in its "Signature key id in <sig> is XXXX" mismatch error, so it is
 * the unambiguous cross-tool identifier.
 *
 * For a public key file (the form committed as `updater_key.pub`),
 * the id is recoverable purely from the on-disk bytes (offset 2..9
 * of the base64-decoded line 2, see `extractPubkeyId`).
 *
 * For a private key (the form passed via `UPDATER_KEY_B64` =
 * base64(secretKeyFileText)), the canonical id is recovered by
 * signing a test message with the secret key and reading the key
 * id from the resulting `.minisig` file — see `extractEnvPrivkeyId`.
 * This works on every minisign build, including the Chocolatey
 * Windows package that doesn't support `minisign -R`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, execFile, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { resolveMinisignPath } from "./minisign-resolver.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "../..");
const tauriConfPath = path.join(workspaceRoot, "src-tauri", "tauri.conf.json");
// Canonical source of truth for the minisign public key on disk. The
// `tauri.conf.json` `plugins.updater.pubkey` field should be a
// base64-of-base64 encoding of THIS file; `UPDATER_KEY_B64` is the
// matching private key used to sign manifests. All three must agree,
// otherwise the resulting binary will refuse to verify S3 manifests
// and silently fail auto-update.
const updaterKeyPubPath = path.join(workspaceRoot, "src-tauri", "updater_key.pub");
// Local on-disk private key (gitignored). Exists only on dev machines —
// CI injects the equivalent bytes via the UPDATER_KEY_B64 env var. The
// 2026-08-23 incident showed that this file can silently drift to a
// different key (Key B → Key C) if someone runs `minisign -G` directly,
// because none of the existing checks compare it against the canonical
// committed file. This script now enforces a four-way invariant.
const localPrivKeyPath = path.join(workspaceRoot, "src-tauri", "updater_key");

/**
 * Extract the 16-char uppercase hex key id from a minisign public key
 * file (the 4-line text that starts with "untrusted comment: minisign
 * public key ...") OR a minisign signature file (the 4-line text that
 * starts with "untrusted comment: signature from minisign secret key").
 *
 * minisign's algorithm tag at bytes 0..1 of the base64-decoded line 2
 * is case-asymmetric across file types:
 *   - .pub file body : `"Ed"` (0x45 0x64)  — defined as `PUBLIC_KEY_ALGORITHM_ED`
 *   - .minisig body  : `"ED"` (0x45 0x44)  — defined as `SIGNATURE_ALGORITHM_ED`
 * Both encode Ed25519. The remaining layout is identical:
 *   bytes 2..9  : 8-byte key id (LE on disk → BE in the header)
 *   bytes 10..  : public key (in .pub) or 2-byte checksum + 64-byte
 *                 signature (in .minisig) — we don't care, we stop
 *                 at offset 10.
 *
 * So the id is just the first 8 bytes after the algorithm tag,
 * hex-encoded uppercase. We accept both `"Ed"` and `"ED"` to keep this
 * one parser usable for both file types.
 *
 * @param {string} text  full multi-line minisign .pub OR .minisig content
 * @returns {string} 16-char uppercase hex key id, e.g. "0F3A91C3D03946E1"
 */
export function extractPubkeyId(text) {
  const lines = text
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error("minisign file is malformed (expected 2+ lines)");
  }
  const body = Buffer.from(lines[1], "base64");
  // Bytes 2..9 inclusive = 8-byte key id (after the 2-byte algorithm tag)
  if (body.length < 10) {
    throw new Error(
      `minisign body too short: ${body.length} bytes (need ≥ 10)`,
    );
  }
  // Sanity: must start with one of the two algorithm tags minisign uses:
  //   "Ed" (0x45 0x64) for .pub files (PUBLIC_KEY_ALGORITHM_ED)
  //   "ED" (0x45 0x44) for .minisig files (SIGNATURE_ALGORITHM_ED)
  // Both encode Ed25519. We accept either.
  const isPub = body[0] === 0x45 && body[1] === 0x64; // "Ed"
  const isSig = body[0] === 0x45 && body[1] === 0x44; // "ED"
  if (!isPub && !isSig) {
    throw new Error(
      `minisign body does not start with "Ed" (pub) or "ED" (sig) algorithm tag ` +
        `(got bytes 0x${body[0].toString(16).padStart(2, "0")}${body[1]
          .toString(16)
          .padStart(2, "0")})`,
    );
  }
  // The 8 key-id bytes are stored in little-endian order on disk; the
  // human-readable "untrusted comment" header prints them as a
  // big-endian 16-hex-char string. Reverse the slice before hex-encoding
  // so our id matches the header text. Verified against the committed
  // `updater_key.pub` file on 2026-08-16.
  const idBytesLE = body.subarray(2, 10);
  const idBytesBE = Buffer.from(idBytesLE).reverse();
  return idBytesBE.toString("hex").toUpperCase();
}

/**
 * Read the canonical 16-char uppercase hex key id from a minisign
 * public key file by parsing its "untrusted comment" header line.
 * This is THE source of truth — every other minisign tool prints
 * the same id for the same keypair.
 *
 * @param {string} pubText  full 4-line minisign public key file content
 * @returns {string} 16-char uppercase hex key id
 */
function readKeyIdFromPubHeader(pubText) {
  const m = pubText.split("\n")[0].match(/[0-9A-F]{16}/);
  if (!m) {
    throw new Error(
      "minisign public key file is missing the 16-hex-char key id in its " +
        "'untrusted comment' header line"
    );
  }
  return m[0];
}

/**
 * Decode the tauri.conf.json pubkey field (base64-of-base64 form) into the
 * underlying minisign public key file text, then extract its key id.
 *
 * @param {string} pubkeyField  raw value of `plugins.updater.pubkey` from tauri.conf.json
 * @returns {{ id: string, pubText: string }}
 */
export function extractEmbeddedPubkeyId(pubkeyField) {
  if (!pubkeyField || typeof pubkeyField !== "string") {
    throw new Error(
      "tauri.conf.json plugins.updater.pubkey is empty or not a string",
    );
  }
  // Strip optional UTF-8 BOM (some encoders leave it on)
  let b64 = pubkeyField;
  if (b64.charCodeAt(0) === 0xfeff) {
    b64 = b64.slice(1);
  }
  const pubText = Buffer.from(b64, "base64").toString("utf8");
  // Strip a BOM that survived the second decode (defensive)
  const cleanPubText = pubText.charCodeAt(0) === 0xfeff ? pubText.slice(1) : pubText;
  const id = extractPubkeyId(cleanPubText);
  return { id, pubText: cleanPubText };
}

/**
 * Recover the canonical key id from a minisign **secret** key in
 * base64 form (i.e. the value of `UPDATER_KEY_B64`).
 *
 * The old implementation parsed the secret key body bytes 5..12 to
 * extract the keynum. That was wrong for any minisign 0.11+ **encrypted**
 * key (kdf byte != 0): those bytes are encrypted keynum bytes, not the
 * cleartext keynum, so the parsed id did not match the canonical id
 * that minisign reports. This caused commit `fefb73b4` (2026-08-16) to
 * "refresh" the repo pubkey to a fabricated Key B.
 *
 * An earlier revision used `minisign -R` (recreate pub from secret
 * key). That worked on macOS/Linux but **Chocolatey's Windows minisign
 * build does not support `-R`**, so the Windows CI build crashed in
 * this script before `tauri build` could start (the 2026-09
 * v1.0.29-rc1 incident).
 *
 * The current fix: sign a small test message with the secret key
 * (using the password from `UPDATER_KEY_PASSWORD` for encrypted keys),
 * then read the key id from the resulting `.minisig` file. The
 * `.minisig` body has the SAME `Ed` (2 bytes) + key id (8 bytes
 * little-endian) layout as the `.pub` body, so we can reuse
 * `extractPubkeyId` to read the key id at offset 2..9 of the
 * base64-decoded line 2. `minisign -S` is supported by every
 * minisign build (Chocolatey, Homebrew, apt, the .deb used by the
 * GitHub Actions Linux runner), so this approach is portable across
 * all three CI platforms.
 *
 * @param {string} updaterKeyB64  value of `UPDATER_KEY_B64`
 * @param {string} [password]     passphrase for encrypted keys
 *                                (defaults to `UPDATER_KEY_PASSWORD` env var)
 * @returns {string} 16-char uppercase hex key id
 */
export function extractEnvPrivkeyId(updaterKeyB64, password = process.env.UPDATER_KEY_PASSWORD || "") {
  if (!updaterKeyB64 || typeof updaterKeyB64 !== "string") {
    throw new Error("UPDATER_KEY_B64 is empty or not a string");
  }
  let b64 = updaterKeyB64;
  if (b64.charCodeAt(0) === 0xfeff) {
    b64 = b64.slice(1);
  }
  const privText = Buffer.from(b64, "base64").toString("utf-8");
  const cleanPrivText =
    privText.charCodeAt(0) === 0xfeff ? privText.slice(1) : privText;

  // Strict format check: a correctly-set UPDATER_KEY_B64 base64-decodes
  // to a minisign secret-key file whose first line is exactly
  // "untrusted comment: minisign ...". If the decoded text doesn't
  // start with that, the env var is almost certainly the RAW 4-line
  // minisign secret key text (the user copied the .key file instead
  // of base64-encoding it). Node's `Buffer.from(s, "base64")` is
  // lenient and silently accepts the raw text — decoding produces
  // garbage that *might* pass our length checks but is structurally
  // wrong. Tauri 2's base64 decoder is strict and rejects it with
  // "failed to decode base64 key: Invalid padding" deep inside the
  // build, which is exactly the failure the 2026-09 v1.0.29-rc1 mac
  // build hit. Catch it here in <1s.
  if (!cleanPrivText.startsWith("untrusted comment:")) {
    const isRawKey =
      b64.includes("\n") ||
      b64.includes("untrusted comment") ||
      b64.includes("minisign");
    const hint = isRawKey
      ? " — UPDATER_KEY_B64 looks like the raw 4-line minisign key text. " +
        "Re-encode it as a single-line base64 with: " +
        "`node apps/desktop/scripts/ci/encode-updater-key.mjs <(cat updater_key)` " +
        "(or `base64 -w 0 < updater_key`), then paste the single-line " +
        "output (no newlines, length must be a multiple of 4 and end " +
        "with = or ==) into the UPDATER_KEY_B64 GH secret."
      : " — UPDATER_KEY_B64 does not base64-decode to a minisign " +
        "secret key file. Re-derive it from the canonical " +
        "updater_key file with: " +
        "`node apps/desktop/scripts/ci/encode-updater-key.mjs <(cat updater_key)`";
    throw new Error(
      "UPDATER_KEY_B64 does not decode to a minisign secret key " +
        "(decoded text does not start with 'untrusted comment:')" +
        hint,
    );
  }

  // Detect encryption: byte 2 of the secret body is the KDF selector
  // (0 = unencrypted, non-zero = encrypted). We need the password
  // before invoking `minisign -S` if the key is encrypted.
  const lines = cleanPrivText
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error(
      "UPDATER_KEY_B64 does not decode to a minisign secret key (expected 2+ lines)"
    );
  }
  let isEncrypted = false;
  try {
    const body = Buffer.from(lines[1], "base64");
    isEncrypted = body.length >= 3 && body[2] !== 0;
  } catch {
    // fall through; minisign will produce a clearer error
  }
  if (isEncrypted && !password) {
    throw new Error(
      "UPDATER_KEY_B64 holds an encrypted minisign secret key but no password was provided. " +
        "Pass UPDATER_KEY_PASSWORD=<password> (or call extractEnvPrivkeyId with the password)."
    );
  }

  // Sign a small test message with the secret key, then read the
  // canonical key id from the resulting .minisig file. The .minisig
  // body layout is identical to the .pub body for the first 10 bytes
  // (2-byte algorithm tag "Ed" + 8-byte key id little-endian), so
  // extractPubkeyId works as-is.
  const tmpDir = mkdtempSync(pathJoin(tmpdir(), "clawdao-verify-updater-key-"));
  const minisignBin = resolveMinisignPath();
  try {
    const skPath = pathJoin(tmpDir, "secret.key");
    const msgPath = pathJoin(tmpDir, "msg.txt");
    const sigPath = pathJoin(tmpDir, "msg.txt.minisig");
    writeFileSync(skPath, cleanPrivText);
    writeFileSync(msgPath, "clawdao verify-updater-key test message\n");
    try {
      execFileSync(
        minisignBin,
        ["-S", "-s", skPath, "-m", msgPath],
        {
          input: password ? password + "\n" : "",
          stdio: ["pipe", "pipe", "pipe"],
        }
      );
    } catch (e) {
      const stderr = e.stderr ? e.stderr.toString().trim() : "";
      // Distinguish "binary not found" (ENOENT, the cmd.exe-style
      // "'minisign' is not recognized" message) from "binary ran but
      // failed" (bad password, malformed key, etc.). The two have
      // very different fix paths — pointing the user at UPDATER_KEY_PASSWORD
      // when the real problem is a missing binary is the worst kind
      // of misleading error. Node's spawnSync sets e.code = 'ENOENT'
      // (and e.errno = -2) on missing-binary.
      if (e.code === "ENOENT" || /not recognized|not found/i.test(stderr + e.message)) {
        const installCmd =
          process.platform === "win32"
            ? "choco install -y minisign"
            : process.platform === "darwin"
              ? "brew install minisign"
              : "sudo apt-get install -y minisign";
        throw new Error(
          `minisign binary not found on PATH. ` +
            `Install it with: \`${installCmd}\` ` +
            `(or the per-OS equivalent). ` +
            `If minisign is already installed at a non-standard path, ` +
            `set the MINISIGN_BIN env var to its absolute path.`
        );
      }
      const hint =
        /wrong password|incorrect passphrase|passphrase required|no passphrase/i.test(stderr)
          ? " (UPDATER_KEY_PASSWORD may be wrong or missing)"
          : "";
      throw new Error(
        `minisign -S failed${hint}: ${stderr || e.message}. ` +
          `Make sure \`minisign\` is on PATH and UPDATER_KEY_PASSWORD is correct.`
      );
    }
    const sigText = readFileSync(sigPath, "utf-8");
    return extractPubkeyId(sigText);
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Recover the canonical key id from the local on-disk minisign secret
 * key file (apps/desktop/src-tauri/updater_key). This is the on-disk
 * analog of `extractEnvPrivkeyId`, but reads directly from the file
 * rather than from a base64-encoded env var.
 *
 * Called only when `localPrivKeyPath` exists (it's gitignored, so CI
 * never has it). The 2026-08-23 incident is the canonical reason this
 * exists: that file had been silently overwritten to Key C
 * (`1E968CF232426353`) while the committed `updater_key.pub` was still
 * Key A (`0F3A91C3D03946E1`), and nothing in the build pipeline caught
 * it. The next local build + S3 upload would have shipped a manifest
 * the embedded Key A binary could not verify.
 *
 * Same approach as `extractEnvPrivkeyId`: sign a test message with
 * the on-disk secret key, then parse the key id from the resulting
 * `.minisig` file. We can't pass the priv file path directly to
 * `minisign -S` because we also need a writable working dir for the
 * `.minisig` output, so we write a small message into a temp dir and
 * use the existing priv file as the signing key (minisign accepts an
 * absolute path with `-s`).
 *
 * @param {string} privKeyPath  absolute path to the local minisign secret key file
 * @param {string} [password]   passphrase for encrypted keys (defaults to
 *                              `UPDATER_KEY_PASSWORD` env var)
 * @returns {string}            16-char uppercase hex key id
 */
function extractLocalPrivkeyId(privKeyPath, password = process.env.UPDATER_KEY_PASSWORD || "") {
  const privText = fs.readFileSync(privKeyPath, "utf-8");

  // Detect encryption: byte 2 of the secret body is the KDF selector
  // (0 = unencrypted, non-zero = encrypted).
  const lines = privText
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    throw new Error(
      "local updater_key does not look like a minisign secret key (expected 2+ lines)",
    );
  }
  let isEncrypted = false;
  try {
    const body = Buffer.from(lines[1], "base64");
    isEncrypted = body.length >= 3 && body[2] !== 0;
  } catch {
    // fall through; minisign will produce a clearer error
  }
  if (isEncrypted && !password) {
    throw new Error(
      "local updater_key is an encrypted minisign secret key but no password was provided. " +
        "Set UPDATER_KEY_PASSWORD in the environment, or delete the local file (build will fall back to UPDATER_KEY_B64 from env).",
    );
  }

  // Sign a small test message in a temp dir; the .minisig file will
  // be written next to the message. Reuse the on-disk privkey file
  // directly via -s <abs path>; only the message + sig live in tmpDir.
  const tmpDir = mkdtempSync(pathJoin(tmpdir(), "clawdao-verify-local-priv-"));
  const minisignBin = resolveMinisignPath();
  try {
    const msgPath = pathJoin(tmpDir, "msg.txt");
    const sigPath = pathJoin(tmpDir, "msg.txt.minisig");
    writeFileSync(msgPath, "clawdao verify-updater-key test message\n");
    try {
      execFileSync(
        minisignBin,
        ["-S", "-s", privKeyPath, "-m", msgPath],
        {
          input: password ? password + "\n" : "",
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch (e) {
      const stderr = e.stderr ? e.stderr.toString().trim() : "";
      // Distinguish "binary not found" (ENOENT, the cmd.exe-style
      // "'minisign' is not recognized" message) from "binary ran but
      // failed" (bad password, malformed key, etc.). This is the
      // local-privkey path; the env-privkey path above has the same
      // check. The second call site here uses the absolute path
      // returned by resolveMinisignPath() so ENOENT should never fire
      // — but the install hint stays in case the resolved path
      // becomes stale (binary uninstalled between resolveMinisignPath
      // and execFileSync, race condition on shared dev boxes).
      if (e.code === "ENOENT" || /not recognized|not found/i.test(stderr + e.message)) {
        const installCmd =
          process.platform === "win32"
            ? "choco install -y minisign"
            : process.platform === "darwin"
              ? "brew install minisign"
              : "sudo apt-get install -y minisign";
        throw new Error(
          `minisign binary disappeared between resolveMinisignPath and execFileSync. ` +
            `Reinstall with: \`${installCmd}\`, or update the path returned by ` +
            `resolveMinisignPath() in verify-updater-key.mjs.`
        );
      }
      const hint =
        /wrong password|incorrect passphrase|passphrase required|no passphrase/i.test(stderr)
          ? " (UPDATER_KEY_PASSWORD may be wrong or missing)"
          : "";
      throw new Error(
        `minisign -S failed${hint}: ${stderr || e.message}. ` +
          `Make sure \`minisign\` is on PATH and UPDATER_KEY_PASSWORD is correct.`,
      );
    }
    const sigText = readFileSync(sigPath, "utf-8");
    return extractPubkeyId(sigText);
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

function main() {
  if (!fs.existsSync(tauriConfPath)) {
    console.error(
      `[verify-updater-key] tauri.conf.json not found at ${tauriConfPath}`,
    );
    process.exit(2);
  }
  if (!fs.existsSync(updaterKeyPubPath)) {
    console.error(
      `[verify-updater-key] FAIL: ${updaterKeyPubPath} is missing.`,
    );
    console.error(
      "  This file is the canonical source of truth for the minisign public key — it must be committed alongside tauri.conf.json.",
    );
    process.exit(2);
  }

  let tauriConf;
  try {
    tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
  } catch (error) {
    console.error(
      `[verify-updater-key] tauri.conf.json is not valid JSON: ${error.message}`,
    );
    process.exit(2);
  }

  const pubkeyField = tauriConf?.plugins?.updater?.pubkey;
  if (!pubkeyField) {
    console.error(
      "[verify-updater-key] FAIL: tauri.conf.json plugins.updater.pubkey is missing or empty.",
    );
    console.error(
      "  Without a pubkey, Tauri cannot verify any S3 manifest signature and the auto-updater will refuse to install any release.",
    );
    process.exit(1);
  }

  let embedded;
  try {
    embedded = extractEmbeddedPubkeyId(pubkeyField);
  } catch (error) {
    console.error(
      `[verify-updater-key] FAIL: tauri.conf.json pubkey does not decode to a valid minisign public key: ${error.message}`,
    );
    process.exit(1);
  }

  let filePubId;
  try {
    filePubId = extractPubkeyId(fs.readFileSync(updaterKeyPubPath, "utf8"));
  } catch (error) {
    console.error(
      `[verify-updater-key] FAIL: ${updaterKeyPubPath} is not a valid minisign public key: ${error.message}`,
    );
    process.exit(1);
  }

  console.log(
    `[verify-updater-key] tauri.conf.json embedded pubkey id: ${embedded.id}`,
  );
  console.log(
    `[verify-updater-key] updater_key.pub key id:           ${filePubId}`,
  );

  // Check 1 (repo-side consistency, no env var needed):
  // tauri.conf.json's `plugins.updater.pubkey` must equal the canonical
  // updater_key.pub file. Both are repo-controlled. If they disagree,
  // tauri.conf.json is stale; refresh from the file:
  //
  //   node -e 'console.log(Buffer.from(require("fs").readFileSync("src-tauri/updater_key.pub","utf8"),"utf8").toString("base64"))'
  //
  // and paste the result into plugins.updater.pubkey.
  if (embedded.id !== filePubId) {
    console.error(
      "[verify-updater-key] FAIL: tauri.conf.json pubkey does NOT match updater_key.pub.",
    );
    console.error(
      `  tauri.conf.json pubkey id:  ${embedded.id}`,
    );
    console.error(
      `  updater_key.pub id:         ${filePubId}`,
    );
    console.error(
      "  → The embedded pubkey field in tauri.conf.json is stale relative to the canonical file.",
    );
    console.error(
      "  → Refresh tauri.conf.json from updater_key.pub. From apps/desktop:",
    );
    console.error(
      '      node -e \'console.log(Buffer.from(require("fs").readFileSync("src-tauri/updater_key.pub","utf8"),"utf8").toString("base64"))\'',
    );
    console.error(
      "    then paste the printed base64 string into plugins.updater.pubkey.",
    );
    process.exit(1);
  }

  // Check 4 (local privkey vs canonical file): if the local on-disk
  // `apps/desktop/src-tauri/updater_key` file exists (it's gitignored,
  // so only on dev machines), its key id MUST equal the canonical
  // `updater_key.pub`. Without this check, a developer who runs
  // `minisign -G` directly (bypassing generate-updater-key.mjs's
  // idempotency guards) can silently overwrite their local private key
  // to a new keypair, drifting it out of sync with the committed file
  // — and the resulting local build + .env.production.local update can
  // then leak the wrong key into a release.
  //
  // The 2026-08-23 incident is the canonical example: local
  // `updater_key` was rotated to Key C (`1E968CF232426353`) without
  // updating `updater_key.pub` (still Key A `0F3A91C3D03946E1`). CI's
  // `UPDATER_KEY_B64` stays at Key A so S3 manifests kept working
  // against Key A binaries, but local dev builds + .env.production.local
  // silently drifted and would have shipped a broken release on the
  // next local publish.
  if (fs.existsSync(localPrivKeyPath)) {
    let localPrivId;
    try {
      localPrivId = extractLocalPrivkeyId(localPrivKeyPath);
    } catch (error) {
      console.error(
        `[verify-updater-key] FAIL: cannot derive key id from local ${localPrivKeyPath}: ${error.message}`,
      );
      console.error(
        "  The local private key file is unreadable as a minisign secret key.",
      );
      console.error(
        "  Likely cause: the file was created by `minisign -G` directly",
      );
      console.error(
        "  (bypassing scripts/ci/generate-updater-key.mjs) and is now in",
      );
      console.error(
        "  an unexpected format, OR it's an encrypted key without the matching",
      );
      console.error(
        "  UPDATER_KEY_PASSWORD in the environment.",
      );
      console.error(
        "  → Fix: delete the local file (build will fall back to UPDATER_KEY_B64):",
      );
      console.error(
        `      rm ${localPrivKeyPath}`,
      );
      console.error(
        "  → Or regenerate via the canonical rotation SOP:",
      );
      console.error(
        "      # 1. Update CI UPDATER_KEY_B64 FIRST",
      );
      console.error(
        "      # 2. Then on this dev machine, export UPDATER_KEY_B64 / UPDATER_KEY_PASSWORD",
      );
      console.error(
        "      # 3. Run:",
      );
      console.error(
        "      UPDATER_KEY_B64=\"$UPDATER_KEY_B64\" UPDATER_KEY_PASSWORD=\"$UPDATER_KEY_PASSWORD\" \\",
      );
      console.error(
        "        node scripts/lib/extract-pubkey-from-privkey.mjs",
      );
      console.error(
        "      # 4. Commit BOTH updater_key.pub AND tauri.conf.json pubkey.",
      );
      console.error(
        "      # 5. Re-run this guard.",
      );
      process.exit(1);
    }

    console.log(
      `[verify-updater-key] local updater_key key id:        ${localPrivId}`,
    );

    if (localPrivId !== filePubId) {
      console.error(
        "[verify-updater-key] FAIL: local updater_key does NOT match the committed updater_key.pub.",
      );
      console.error(
        `  updater_key.pub id:         ${filePubId}`,
      );
      console.error(
        `  local updater_key id:       ${localPrivId}`,
      );
      console.error(
        "  → The local private key was rotated (almost certainly by",
      );
      console.error(
        "    `minisign -G` run directly, bypassing generate-updater-key.mjs)",
      );
      console.error(
        "    without updating the committed canonical file. This is the",
      );
      console.error(
        "    2026-08-16 / 2026-08-23 incident pattern: every release built",
      );
      console.error(
        "    with this divergence silently fails auto-update.",
      );
      console.error(
        "  → Fix options (pick one):",
      );
      console.error(
        "    (a) Delete the local file and let the build fall back to UPDATER_KEY_B64:",
      );
      console.error(
        `        rm ${localPrivKeyPath}`,
      );
      console.error(
        "    (b) Restore the original key from your password manager",
      );
      console.error(
        "        (1Password / LastPass / Bitwarden) and re-save as updater_key.",
      );
      console.error(
        "    (c) Intentionally rotate — see the SOP comment above.",
      );
      process.exit(1);
    }
  } else {
    console.log(
      `[verify-updater-key] local updater_key not present (CI / fresh clone) — skipping local-priv check.`,
    );
  }

  // Check 2 (env var handling): if UPDATER_KEY_B64 is not set, the rest
  // of the checks are skipped. We exit 0 (or fail only if
  // CLAWDAO_REQUIRE_UPDATER_KEY=1 was passed to enforce even in dev).
  const b64 = process.env.UPDATER_KEY_B64;
  if (!b64 || !b64.trim()) {
    const requireIt = process.env.CLAWDAO_REQUIRE_UPDATER_KEY === "1";
    if (requireIt) {
      console.error(
        "[verify-updater-key] FAIL: UPDATER_KEY_B64 is not set and CLAWDAO_REQUIRE_UPDATER_KEY=1 was passed.",
      );
      console.error(
        "  Set UPDATER_KEY_B64 in .env.production.local or as a CI/CD variable, or unset CLAWDAO_REQUIRE_UPDATER_KEY for dev builds.",
      );
      process.exit(1);
    }
    console.warn(
      "[verify-updater-key] UPDATER_KEY_B64 is not set — skipping sign-side check. Tauri will build without signing.",
    );
    console.warn(
      "  To enforce the check in dev too, set CLAWDAO_REQUIRE_UPDATER_KEY=1.",
    );
    process.exit(0);
  }

  let envId;
  try {
    // This call invokes `minisign -S` to sign a small test message
    // with the secret key in UPDATER_KEY_B64, then reads the key id
    // from the resulting .minisig file (whose body has the same
    // "Ed" + key-id layout as a .pub file). For encrypted keys,
    // UPDATER_KEY_PASSWORD (or the optional 2nd arg) is required.
    // We use `-S` instead of the older `-R` (recreate pub) so this
    // script works on the Chocolatey Windows minisign build, which
    // does not support `-R`.
    envId = extractEnvPrivkeyId(b64);
  } catch (error) {
    console.error(
      `[verify-updater-key] FAIL: cannot derive key id from UPDATER_KEY_B64: ${error.message}`,
    );
    process.exit(1);
  }

  console.log(
    `[verify-updater-key] UPDATER_KEY_B64 key id:              ${envId}`,
  );

  // Check 3 (env vs repo): UPDATER_KEY_B64 must equal updater_key.pub.
  // This catches the case where the env var is for a different keypair
  // than the canonical repo file (the 2026-08-16 production incident:
  // UPDATER_KEY_B64 was 0F3A91C3D03946E1 but committed updater_key.pub
  // was 65F7981E968CF232). When this fails, the env var is the
  // "actually-used" signing key (S3 manifests are signed with it), so
  // the repo files are the ones that should be refreshed.
  if (filePubId !== envId) {
    console.error(
      "[verify-updater-key] FAIL: UPDATER_KEY_B64 does NOT match the committed updater_key.pub.",
    );
    console.error(
      `  updater_key.pub id:         ${filePubId}`,
    );
    console.error(
      `  UPDATER_KEY_B64 id:         ${envId}`,
    );
    console.error(
      "  → Tauri will refuse to verify any S3 manifest signed by UPDATER_KEY_B64.",
    );
    console.error(
      "  → The committed repo files are stale. Refresh BOTH updater_key.pub and tauri.conf.json from the canonical UPDATER_KEY_B64. From apps/desktop:",
    );
    console.error(
      "      UPDATER_KEY_B64=\"$UPDATER_KEY_B64\" UPDATER_KEY_PASSWORD=\"$UPDATER_KEY_PASSWORD\" node scripts/lib/extract-pubkey-from-privkey.mjs",
    );
    console.error(
      "    then paste the two outputs into updater_key.pub and plugins.updater.pubkey respectively.",
    );
    process.exit(1);
  }

  console.log(
    "[verify-updater-key] ✅ tauri.conf.json pubkey, updater_key.pub, local updater_key, and UPDATER_KEY_B64 all agree",
  );
  process.exit(0);
}

// CLI entry point guard: only run main() when this file is invoked
// directly (`node scripts/lib/verify-updater-key.mjs`), NOT when it is
// imported by another module (e.g. the unit tests in
// scripts/__tests__/). Without this guard, `import
// "../lib/verify-updater-key.mjs"` would run main() as a side effect
// and `process.exit()` before any test could run.
//
// Compare against `process.argv[1]` resolved to an absolute file URL,
// which is the canonical Node.js way to detect "this file is the entry
// point" in ESM. We resolve the script path from import.meta.url (which
// is always a file:// URL) and compare to the same form of argv[1].

// CLI entry point guard: only run main() when this file is invoked
// directly (`node scripts/lib/verify-updater-key.mjs`), NOT when it is
// imported by another module (e.g. the unit tests in
// scripts/__tests__/). Without this guard, `import
// "../lib/verify-updater-key.mjs"` would run main() as a side effect
// and `process.exit()` before any test could run.
//
// We canonicalize BOTH sides via `fs.realpathSync` before comparing.
// macOS temp dirs (e.g. /var/folders/.../T/) are symlinks into
// /private/var/folders/.../T/, so `import.meta.url` and
// `process.argv[1]` may differ by the symlink prefix even when they
// refer to the same file — a naive `pathToFileURL` string compare
// misses that case and the script silently no-ops on macOS test runs.
const _entrySelfPath = fs.realpathSync(fileURLToPath(import.meta.url));
const _entryArgvPath = process.argv[1]
  ? fs.realpathSync(process.argv[1])
  : null;
if (_entryArgvPath && _entrySelfPath === _entryArgvPath) {
  try {
    main();
  } catch (error) {
    console.error(`[verify-updater-key] Unexpected error: ${error.message}`);
    process.exit(2);
  }
}
