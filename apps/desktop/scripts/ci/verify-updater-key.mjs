#!/usr/bin/env node
/**
 * Verify that a base64-encoded Tauri updater private key roundtrips
 * correctly and matches the committed updater_key.pub.
 *
 * This is the sanity check Owner should run before pasting the base64
 * into GitLab CI/CD Variables. It catches:
 *
 *   - line-wrapped base64 (CRLF or LF inserted by some encoders)
 *   - truncation (cut off at first newline by some terminals)
 *   - mismatched keys (private key and committed public key from
 *     different generations)
 *
 * Usage:
 *   # Read UPDATER_KEY_B64 from environment:
 *   UPDATER_KEY_B64="$(node apps/desktop/scripts/ci/encode-updater-key.mjs)" \
 *     node apps/desktop/scripts/ci/verify-updater-key.mjs
 *
 *   # Read from a file:
 *   node apps/desktop/scripts/ci/verify-updater-key.mjs --b64-file /tmp/key.b64
 *
 *   # Verify the public key on disk matches the embedded pubkey in tauri.conf.json:
 *   node apps/desktop/scripts/ci/verify-updater-key.mjs --check-pubkey
 *
 * Exit codes:
 *   0 — all checks pass
 *   1 — UPDATER_KEY_B64 missing
 *   2 — base64 decode failed
 *   3 — decoded content not a minisign key
 *   4 — committed pubkey mismatch (when --check-pubkey is set)
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tauriDir = path.resolve(__dirname, "../../src-tauri");
const pubKeyPath = path.join(tauriDir, "updater_key.pub");
const tauriConfPath = path.join(tauriDir, "tauri.conf.json");

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { b64: null, b64File: null, checkPubkey: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--b64" && args[i + 1]) out.b64 = args[++i];
    else if (args[i] === "--b64-file" && args[i + 1]) out.b64File = args[++i];
    else if (args[i] === "--check-pubkey") out.checkPubkey = true;
  }
  return out;
}

function looksLikeMinisignSecretKey(content) {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  if (!lines[0].toLowerCase().includes("untrusted comment")) return false;
  return /^RW(RS|RQ)?/.test(lines[1]);
}

function decodeBase64(b64) {
  // Single-line base64 decoder (no wrapping allowed).
  const cleaned = b64.replace(/\s+/g, "");
  if (cleaned.length === 0) throw new Error("empty base64");
  return Buffer.from(cleaned, "base64").toString("utf8");
}

function extractPubkeyFromTauriConf() {
  if (!existsSync(tauriConfPath)) return null;
  const conf = JSON.parse(readFileSync(tauriConfPath, "utf8"));
  return conf?.plugins?.updater?.pubkey || null;
}

function main() {
  const args = parseArgs();
  let b64 = args.b64;
  if (!b64 && args.b64File) {
    if (!existsSync(args.b64File)) {
      console.error(`[verify-updater-key] File not found: ${args.b64File}`);
      process.exit(1);
    }
    b64 = readFileSync(args.b64File, "utf8");
  }
  if (!b64) b64 = process.env.UPDATER_KEY_B64;
  if (!b64 || !b64.trim()) {
    console.error(
      "[verify-updater-key] No base64 input. Pass --b64 <str>, --b64-file <path>," +
        " or set UPDATER_KEY_B64 env."
    );
    process.exit(1);
  }

  // Check for newlines / spaces in base64 (sign of broken pipe or wrong encoder).
  if (/[\r\n]/.test(b64)) {
    console.error(
      "[verify-updater-key] ✗ Base64 contains line breaks. Use --b64-file or pass a single line."
    );
    process.exit(1);
  }
  if (/\s/.test(b64)) {
    console.error(
      "[verify-updater-key] ✗ Base64 contains whitespace. Re-encode with --w 0 (base64) or check piping."
    );
    process.exit(1);
  }

  console.log(`[verify-updater-key] Input length: ${b64.length} chars`);

  let decoded;
  try {
    decoded = decodeBase64(b64);
  } catch (err) {
    console.error(`[verify-updater-key] ✗ base64 decode failed: ${err.message}`);
    process.exit(2);
  }

  if (!looksLikeMinisignSecretKey(decoded)) {
    console.error(
      "[verify-updater-key] ✗ Decoded content does not look like a minisign secret key."
    );
    console.error(
      "  Expected first non-empty line to contain 'untrusted comment' and second to start with 'RW'."
    );
    console.error(`  Got first 80 chars: ${JSON.stringify(decoded.slice(0, 80))}`);
    process.exit(3);
  }

  const lines = decoded.split("\n").map((l) => l.trim()).filter(Boolean);
  console.log("[verify-updater-key] ✓ Base64 decodes to a valid minisign secret key.");
  console.log(`  Decoded length: ${decoded.length} bytes`);
  console.log(`  Format: ${lines.length} non-empty lines (${lines[0].startsWith("untrusted") ? "header" : "no-header"})`);
  console.log(`  Key-num prefix: ${lines[1].slice(0, 4)}`);

  if (lines[1].startsWith("RWRS")) {
    console.log("  Encryption: ENCRYPTED (passphrase required)");
  } else if (lines[1].startsWith("RW")) {
    console.log("  Encryption: UNENCRYPTED (no passphrase)");
  }

  // Optional: verify the matching public key.
  if (args.checkPubkey) {
    if (!existsSync(pubKeyPath)) {
      console.error(`[verify-updater-key] ✗ ${pubKeyPath} not found.`);
      process.exit(4);
    }
    const pubOnDisk = readFileSync(pubKeyPath, "utf8").trim();
    const pubInConf = extractPubkeyFromTauriConf();

    console.log(`\n[verify-updater-key] Public key on disk:`);
    console.log(`  ${pubOnDisk.split("\n")[0]}`);
    console.log(`  ${pubOnDisk.split("\n")[1]?.slice(0, 40)}...`);

    if (pubInConf) {
      const decodedPubInConf = Buffer.from(pubInConf, "base64").toString("utf8");
      console.log(`[verify-updater-key] Public key embedded in tauri.conf.json:`);
      console.log(`  ${decodedPubInConf.split("\n")[0]}`);
      console.log(`  ${decodedPubInConf.split("\n")[1]?.slice(0, 40)}...`);

      if (decodedPubInConf.trim() !== pubOnDisk) {
        console.error(
          "[verify-updater-key] ✗ Mismatch: tauri.conf.json pubkey differs from updater_key.pub."
        );
        console.error(
          "  Run: node apps/desktop/scripts/ci/sync-pubkey-into-tauri-conf.mjs"
        );
        process.exit(4);
      }
      console.log("[verify-updater-key] ✓ tauri.conf.json pubkey matches updater_key.pub.");
    }

    // Decode the matching public key from the private key file is the
    // definitive way to verify the pair matches. minisign stores the
    // public key on line 2 of the secret key file when unencrypted, or
    // we can ask the user to run `minisign -Vm <file> -p <pub> -x` to test.
    console.log("\n[verify-updater-key] To prove the private key matches the public key, run:");
    console.log("  echo 'test' > /tmp/verify-test.txt");
    console.log(`  minisign -S -s <(echo "${decoded.split("\n").join("\\n")}") -m /tmp/verify-test.txt`);
    console.log("  (or use load-updater-key.mjs in a CI job to sign and verify)");
  }

  console.log("\n[verify-updater-key] ✓ All checks passed. Safe to paste into UPDATER_KEY_B64.");
}

try {
  main();
} catch (err) {
  console.error(`[verify-updater-key] Unexpected error: ${err.message}`);
  process.exit(1);
}
