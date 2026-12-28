#!/usr/bin/env node
/**
 * Extract the minisign public key from a private key file (base64 of the
 * minisign secret key text, as `UPDATER_KEY_B64`).
 *
 * ## Implementation
 *
 * Uses `minisign -R` to recreate the public key file from the secret key.
 * This is the canonical way to extract the pub file — `minisign` handles
 * every KDF choice (unencrypted, scrypt, Argon2id, the 0.11+ `0x53`
 * "S" mnemonic) and every minisign 0.x version correctly, and the
 * resulting pub file's "untrusted comment" header is what every other
 * minisign tool will report as the key id (so it is THE source of truth).
 *
 * ## Why we no longer parse the secret key body
 *
 * A previous revision of this script (introduced 2026-08-16) tried to
 * read the keynum from bytes 5..12 and the public key from the last 32
 * bytes of the secret key body. That was wrong for any minisign 0.11+
 * **encrypted** key (kdf byte != 0):
 *
 *   - bytes 5..12 of the encrypted body are encrypted keynum bytes, NOT
 *     the cleartext keynum. They do not match the canonical keyid that
 *     minisign prints in the pub file's "untrusted comment" header.
 *   - the last 32 bytes of the encrypted body are kdf parameters
 *     (salt + opslimit + memlimit), NOT the public key.
 *
 * The script-roundtripped against itself, so the bug was invisible
 * until the resulting pub was compared against the canonical pub that
 * `minisign -R` produces. They disagreed, and a release that used the
 * buggy script (commit `fefb73b4`, 2026-08-16) baked a fabricated
 * pubkey into every binary built afterwards. S3 manifests kept being
 * signed with the real CI key from `UPDATER_KEY_B64`, so the binary
 * (key B) and the manifest (key A) were out of sync. Result: every
 * auto-update for 1.0.27 binaries failed at runtime with
 *
 *     The signature was created with a different key than the one provided
 *
 * The fix is to delegate to `minisign -R` and trust its output. We do
 * not need to reimplement minisign's KDF/decrypt logic in Node.
 *
 * ## Locating the binary
 *
 * We do NOT spawn the bare name `minisign`. The path comes from
 * `./lib/minisign-resolver.mjs` ($MINISIGN_BIN → PATH → known install
 * locations), the same single mechanism every other minisign call site
 * uses. A bare `spawn("minisign", …)` is what made this script fail with
 * `ENOENT` on machines where minisign is installed but not on PATH —
 * see `docs/guides/dev-environment-prerequisites.md`.
 *
 * ## Usage
 *
 *   # from any directory, with the env var(s) set:
 *   UPDATER_KEY_B64=<base64> \
 *     [UPDATER_KEY_PASSWORD=<password>] \
 *     node extract-pubkey-from-privkey.mjs
 *
 * Outputs two things to stdout:
 *   1. The 4-line `updater_key.pub` file content (paste verbatim into
 *      `apps/desktop/src-tauri/updater_key.pub`).
 *   2. The base64-of-base64 form for `tauri.conf.json`'s
 *      `plugins.updater.pubkey` field.
 *
 * Both come from the canonical `minisign -R` output, so they are
 * guaranteed to match each other AND to be the same keypair the
 * `UPDATER_KEY_B64` env var actually signs with.
 *
 * ## When the env var holds an encrypted key
 *
 * `UPDATER_KEY_PASSWORD` must be set. `minisign -R` decrypts the
 * secret key to recompute the public key, so the password is required
 * even though we only need the public half of the keypair.
 *
 * Exit codes:
 *   0 — success
 *   1 — invalid args / UPDATER_KEY_B64 missing
 *   2 — minisign not on PATH or returned non-zero
 *   3 — minisign output is not a valid minisign public key file
 */

import process from "node:process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveMinisignPath } from "./minisign-resolver.mjs";

function decodeB64MaybeBom(b64) {
  let s = b64;
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return Buffer.from(s, "base64");
}

/**
 * Detect whether the secret key body is encrypted (kdf byte != 0).
 * Used to decide whether minisign -R needs a password.
 */
function isEncryptedSecretKey(secretKeyText) {
  const lines = secretKeyText
    .split("\n")
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.length > 0);
  if (lines.length < 2) return false;
  try {
    const body = Buffer.from(lines[1], "base64");
    return body.length >= 3 && body[2] !== 0;
  } catch {
    return false;
  }
}

/**
 * Recreate the public key file from UPDATER_KEY_B64 by invoking
 * `minisign -R -s <sk> -p <pub>` in a temp dir. For encrypted keys
 * (kdf != 0), `password` is fed to stdin so minisign can decrypt the
 * sk to recompute the pub.
 *
 * @param {string} b64Priv  the value of UPDATER_KEY_B64
 * @param {string} password passphrase for encrypted keys (empty for unencrypted)
 * @returns {string}        the 4-line minisign public key file content
 */
export function recreatePubFileFromPriv(b64Priv, password) {
  // Resolve BEFORE creating the temp dir / inside the try: the resolver's
  // "not found" error carries the install hint, and letting it fall into
  // the generic `minisign -R failed: …` catch would hide that.
  const bin = resolveMinisignPath();
  const tmpDir = mkdtempSync(join(tmpdir(), "clawdao-extract-pub-"));
  try {
    const skPath = join(tmpDir, "secret.key");
    const pubPath = join(tmpDir, "secret.pub");
    writeFileSync(skPath, decodeB64MaybeBom(b64Priv).toString("utf-8"));
    const args = ["-R", "-s", skPath, "-p", pubPath];
    const input = password ? password + "\n" : "";
    try {
      // No `shell: true` — the path is absolute now, so there's no PATH
      // lookup left to justify it, and cmd.exe would mangle temp paths
      // containing spaces (e.g. "C:\Users\John Doe\AppData\Local\Temp").
      execFileSync(bin, args, {
        input,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      const stderr = e.stderr ? e.stderr.toString().trim() : "";
      const hint = stderr.includes("Wrong password")
        ? " (UPDATER_KEY_PASSWORD may be wrong)"
        : "";
      throw new Error(`minisign -R failed${hint}: ${stderr || e.message}`);
    }
    return readFileSync(pubPath, "utf-8");
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/**
 * Read the 16-char uppercase hex key id from a minisign public key
 * file's "untrusted comment" header line.
 *
 * @param {string} pubText  full 4-line minisign public key file content
 * @returns {string}        16-char uppercase hex key id
 */
function readKeyIdFromPubHeader(pubText) {
  const m = pubText
    .split("\n")[0]
    .match(/[0-9A-F]{16}/);
  if (!m) {
    throw new Error(
      "minisign -R output is not a valid minisign public key file " +
        "(missing 16-hex-char key id in the 'untrusted comment' header)"
    );
  }
  return m[0];
}

function main() {
  const b64 = process.env.UPDATER_KEY_B64;
  if (!b64 || !b64.trim()) {
    console.error(
      "UPDATER_KEY_B64 is not set. Run with:\n" +
        "  UPDATER_KEY_B64=<base64> node extract-pubkey-from-privkey.mjs"
    );
    process.exit(1);
  }

  const password = process.env.UPDATER_KEY_PASSWORD || "";

  const privText = decodeB64MaybeBom(b64.trim()).toString("utf-8");
  const cleanPrivText =
    privText.charCodeAt(0) === 0xfeff ? privText.slice(1) : privText;

  if (isEncryptedSecretKey(cleanPrivText) && !password) {
    console.error(
      "UPDATER_KEY_B64 holds an encrypted minisign secret key but " +
        "UPDATER_KEY_PASSWORD is not set."
    );
    console.error(
      "  minisign -R needs the password to recompute the public key."
    );
    console.error(
      "  Re-run with UPDATER_KEY_PASSWORD=<password> in the environment."
    );
    process.exit(1);
  }

  let pubText;
  try {
    pubText = recreatePubFileFromPriv(b64.trim(), password);
  } catch (e) {
    console.error(`extract-pubkey-from-privkey: ${e.message}`);
    process.exit(2);
  }

  let keyId;
  try {
    keyId = readKeyIdFromPubHeader(pubText);
  } catch (e) {
    console.error(`extract-pubkey-from-privkey: ${e.message}`);
    console.error("minisign -R output was:");
    console.error(pubText);
    process.exit(3);
  }

  // Tauri's updater code base64-decodes `plugins.updater.pubkey` once,
  // then parses the resulting text as a minisign public key file. The
  // encoded text here must be the exact 4-line format `minisign -R`
  // produces — including the trailing newline that minisign writes.
  const pubTextB64ofB64 = Buffer.from(pubText, "utf-8").toString("base64");

  console.log(
    "=== new apps/desktop/src-tauri/updater_key.pub (paste verbatim) ==="
  );
  process.stdout.write(pubText);
  console.log(
    "=== new tauri.conf.json plugins.updater.pubkey (base64-of-base64) ==="
  );
  console.log(pubTextB64ofB64);
  console.log(`=== key id: ${keyId} ===`);
  console.log(
    "Sanity check: the key id above must match the output of " +
      "`minisign -Vm <bundle> -p updater_key.pub` on any S3 release bundle."
  );
}

try {
  main();
} catch (error) {
  console.error(`extract-pubkey-from-privkey: ${error.message}`);
  process.exit(1);
}
