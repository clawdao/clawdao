#!/usr/bin/env node
/**
 * Load minisign updater private key into process.env for Tauri 2 signing.
 *
 * Reads `UPDATER_KEY_B64` (base64-encoded minisign secret key) and
 * `UPDATER_KEY_PASSWORD` (the key passphrase) from the environment and
 * exports:
 *   TAURI_SIGNING_PRIVATE_KEY          (full minisign key file contents)
 *   TAURI_SIGNING_PRIVATE_KEY_PASSWORD (passphrase, if any)
 *
 * Tauri 2 reads these env vars at build time and signs the generated
 * `latest-*.json` automatically. See:
 *   https://tauri.app/v1/guides/distribution/updater
 *
 * Usage in GitLab CI:
 *   before_script:
 *     - node apps/desktop/scripts/ci/load-updater-key.mjs
 *     - yarn tauri build
 *
 * Required GitLab CI/CD Variables (Protected + Masked):
 *   UPDATER_KEY_B64       — base64 of `minisign -G -p pub.key -s secret.key`
 *   UPDATER_KEY_PASSWORD  — passphrase used during key generation (optional
 *                           but recommended)
 *
 * Exit codes:
 *   0 — env vars exported (or already present)
 *   1 — UPDATER_KEY_B64 missing or invalid
 *   2 — decoded key does not look like a minisign secret key
 */

import process from "node:process";

const KEY_ENV = "TAURI_SIGNING_PRIVATE_KEY";
const PASSWORD_ENV = "TAURI_SIGNING_PRIVATE_KEY_PASSWORD";
const SOURCE_B64 = "UPDATER_KEY_B64";
const SOURCE_PASSWORD = "UPDATER_KEY_PASSWORD";

function isMinisignSecretKey(content) {
  if (typeof content !== "string" || content.length < 4) return false;
  // Unencrypted: line 1 = "untrusted comment: ...", line 2 starts with
  // base64 (RW...) and is followed by another RW... line.
  // Encrypted:   line 1 = "untrusted comment: ...", line 2 starts with
  // "RWRS" prefix, line 3 = "untrusted comment: ...", line 4 starts with
  // "RWR" prefix.
  const lines = content.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (!lines[0].toLowerCase().includes("untrusted comment")) return false;
  // Look for RW-prefixed base64 on line 2 (and 4 for encrypted).
  return /^RW(RS|RQ)?/.test(lines[1]);
}

// Inspect byte 2 of the decoded secret key body to detect whether the
// minisign key is encrypted (kdf != 0). Tauri 2 / minisign-verify treats
// any non-zero kdf byte as "this key needs a password to decrypt", and
// the password env var, when present, gets fed into the decryptor. For
// an unencrypted key, passing `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""`
// actually makes the wrong code path fire and yields:
//   "incorrect updater private key password: Wrong password for that key"
// even though `minisign -S` works fine without a password on the same
// key. So we ONLY set TAURI_SIGNING_PRIVATE_KEY_PASSWORD when the kdf
// byte is non-zero; otherwise we leave it unset so Tauri takes its
// default "no password, try unencrypted" branch.
function isMinisignSecretKeyEncrypted(content) {
  const lines = content.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  try {
    const decoded = Buffer.from(lines[1], "base64");
    // Header layout (minisign): [algorithm="Ed" (2 bytes)][kdf (1 byte)]...
    // kdf == 0 → unencrypted legacy; kdf != 0 → encrypted (KDF-derived).
    return decoded.length >= 3 && decoded[2] !== 0;
  } catch {
    return false;
  }
}

function exportAndEcho(name, value) {
  // GitLab CI masks values printed to stdout at runtime; do not print
  // the key itself. Only print the variable name to confirm wiring.
  process.env[name] = value;
  console.log(`[load-updater-key] ${name} exported (length=${value.length})`);
}

function main() {
  // If Tauri env vars are already set (e.g., by an earlier step), trust them.
  if (process.env[KEY_ENV]) {
    console.log(
      `[load-updater-key] ${KEY_ENV} already set; skipping decode (length=${process.env[KEY_ENV].length})`
    );
    return;
  }

  const b64 = process.env[SOURCE_B64];
  if (!b64 || !b64.trim()) {
    // UPDATER_KEY_B64 is not strictly required for a `tauri build` to
    // succeed — Tauri just skips manifest signing and the bundle ships
    // without a .sig file. A `yarn generate-manifest --sign` run that
    // wants to embed a real signature will fail later with a clearer
    // message ("TAURI_SIGNING_PRIVATE_KEY env not set"). This used to
    // hard-exit(1) here, which broke any local `yarn build:mac:*` run
    // on a machine that hadn't yet populated the env. WARN instead.
    console.warn(
      `[load-updater-key] ${SOURCE_B64} is not set — Tauri will build without signing.`
    );
    console.warn(
      "  Set UPDATER_KEY_B64 in .env.production.local (or as a CI/CD Variable) to enable updater signing."
    );
    console.warn(
      "  See apps/desktop/scripts/ci/generate-updater-key.mjs for the key-rotation SOP."
    );
    return;
  }

  let decoded;
  try {
    decoded = Buffer.from(b64, "base64").toString("utf8");
  } catch (error) {
    console.error(
      `[load-updater-key] Failed to base64-decode ${SOURCE_B64}: ${error.message}`
    );
    process.exit(1);
  }

  if (!isMinisignSecretKey(decoded)) {
    console.error(
      `[load-updater-key] Decoded content does not look like a minisign secret key.`
    );
    console.error(
      "  Expected first non-empty line to contain 'untrusted comment' and second to start with 'RW'."
    );
    process.exit(2);
  }

  // Detect encryption status (kdf byte of the decoded minisign key body).
  // Only export TAURI_SIGNING_PRIVATE_KEY_PASSWORD when the key is actually
  // encrypted — setting it to "" for an unencrypted key makes Tauri 2's
  // minisign-verify enter the "decrypt with password" code path and fail
  // with "Wrong password for that key" even though `minisign -S` works.
  const keyEncrypted = isMinisignSecretKeyEncrypted(decoded);

  // Tauri 2 reads `TAURI_SIGNING_PRIVATE_KEY` and base64-decodes it once
  // internally before parsing the result as a minisign secret key. So
  // the env var MUST be the base64 form, NOT the decoded text — if we
  // pass the decoded text Tauri tries to base64-decode `untrusted ...`
  // and explodes on the first space at offset 9 with
  // `failed to decode base64 secret key: Invalid symbol 32, offset 9`.
  //
  // Since `UPDATER_KEY_B64` already IS the base64 of the minisign secret
  // key file, just forward it as-is. (We still `decode` it above for
  // validation via `isMinisignSecretKey` so a corrupt value fails fast
  // here with a clear message instead of mid-build.)
  exportAndEcho(KEY_ENV, b64);

  if (process.env[SOURCE_PASSWORD]) {
    process.env[PASSWORD_ENV] = process.env[SOURCE_PASSWORD];
    console.log(
      `[load-updater-key] ${PASSWORD_ENV} exported (length=${process.env[PASSWORD_ENV].length})`
    );
  } else if (keyEncrypted) {
    // Key is encrypted but no password supplied — let Tauri prompt on
    // stdin (or fail later with a clear "password required" message).
    console.warn(
      `[load-updater-key] ${SOURCE_PASSWORD} is not set — but the minisign key appears to be encrypted (kdf != 0). Tauri will prompt for a password interactively, or fail if stdin is not a TTY.`
    );
    console.warn(
      `  Set UPDATER_KEY_PASSWORD in .env.production.local to enable non-interactive builds.`
    );
    // Don't set PASSWORD_ENV — Tauri will fall back to interactive prompt.
  } else {
    // Unencrypted key + no password → leave PASSWORD_ENV unset so Tauri
    // takes its default "no password, try unencrypted decode" branch.
    // Setting it to "" forces the "decrypt" branch and yields:
    //   "incorrect updater private key password: Wrong password for that key"
    console.log(
      `[load-updater-key] ${PASSWORD_ENV} not set (unencrypted key, kdf=0)`
    );
  }

  console.log(
    "[load-updater-key] Tauri will sign generated latest-*.json with this key."
  );
}

try {
  main();
} catch (error) {
  console.error(`[load-updater-key] Unexpected error: ${error.message}`);
  process.exit(2);
}
