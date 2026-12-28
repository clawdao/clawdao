#!/usr/bin/env node
/**
 * Encode the Tauri updater private key to a single-line base64 string
 * suitable for pasting into GitLab CI/CD Variables.
 *
 * Reads apps/desktop/src-tauri/updater_key and emits:
 *   - base64 with NO line wrapping (required for GitLab Variable type)
 *   - with NO trailing newline (preserved if present, but stripped on read)
 *
 * Cross-platform: uses Node's built-in Buffer, no external dependencies.
 *
 * Usage:
 *   node apps/desktop/scripts/ci/encode-updater-key.mjs
 *   node apps/desktop/scripts/ci/encode-updater-key.mjs --key-path /path/to/key
 *   node apps/desktop/scripts/ci/encode-updater-key.mjs --out /tmp/key.b64
 *
 * Exit codes:
 *   0 — success
 *   1 — key file not found
 *   2 — file does not look like a minisign secret key
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultKeyPath = path.resolve(
  __dirname,
  "../../src-tauri/updater_key"
);

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { keyPath: defaultKeyPath, outPath: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--key-path" && args[i + 1]) out.keyPath = args[++i];
    else if (args[i] === "--out" && args[i + 1]) out.outPath = args[++i];
  }
  return out;
}

function looksLikeMinisignSecretKey(content) {
  // Unencrypted: line 1 = "untrusted comment: ...", line 2 = "RW...".
  // Encrypted:   line 1 = "untrusted comment: ...", line 2 = "RWRS...",
  //              line 3 = "untrusted comment: ...", line 4 = "RWR...".
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return false;
  if (!lines[0].toLowerCase().includes("untrusted comment")) return false;
  return /^RW(RS|RQ)?/.test(lines[1]);
}

function main() {
  const args = parseArgs();
  const keyPath = path.resolve(args.keyPath);

  if (!existsSync(keyPath)) {
    console.error(`[encode-updater-key] Key file not found: ${keyPath}`);
    console.error(
      "  Generate one first: node apps/desktop/scripts/ci/generate-updater-key.mjs"
    );
    process.exit(1);
  }

  const raw = readFileSync(keyPath, "utf8");
  if (!looksLikeMinisignSecretKey(raw)) {
    console.error(
      `[encode-updater-key] ${keyPath} does not look like a minisign secret key.`
    );
    console.error(
      "  Expected first non-empty line to contain 'untrusted comment' and second to start with 'RW'."
    );
    process.exit(2);
  }

  // Single-line base64, no wrapping. Buffer.toString('base64') adds
  // \n every 76 chars by default in some environments; we use a manual
  // encoder to guarantee no wrapping.
  const b64 = raw
    .toString("utf8")
    .split("")
    .map((c) => c.charCodeAt(0))
    .reduce(
      (acc, code) => {
        acc.buf = (acc.buf << 8) | code;
        acc.bits += 8;
        while (acc.bits >= 6) {
          acc.bits -= 6;
          acc.out +=
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
              [(acc.buf >> acc.bits) & 0x3f];
        }
        return acc;
      },
      { buf: 0, bits: 0, out: "" }
    );

  let final = b64.out;
  if (b64.bits > 0) {
    final +=
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        [(b64.buf << (6 - b64.bits)) & 0x3f];
  }
  while (final.length % 4 !== 0) final += "=";

  if (args.outPath) {
    const outAbs = path.resolve(args.outPath);
    writeFileSync(outAbs, final + "\n", "utf8");
    console.log(
      `[encode-updater-key] Wrote ${final.length} chars (single line) to ${outAbs}`
    );
  } else {
    // Print to stdout. The CI runner's log capture will record this; do not
    // pipe this into another command on a shared system unless you trust
    // the log destination.
    process.stdout.write(final + "\n");
  }

  console.error(
    "[encode-updater-key] Stats: " +
      `raw=${raw.length}B, base64=${final.length} chars, single-line=${!final.includes("\n")}`
  );

  console.error("\n[encode-updater-key] Next step:");
  console.error(
    "  Paste the value above into GitLab CI/CD Variables as UPDATER_KEY_B64"
  );
  console.error(
    "  (Type: Variable, Protect: ✓, Mask: ✓, Expand: ✗)."
  );
}

main();
