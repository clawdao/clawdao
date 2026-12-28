#!/usr/bin/env node
/**
 * verify-apple-signing.mjs — Pre-flight check for Apple signing credentials
 *
 * Validates that all required env vars are present and well-formed BEFORE
 * a 5-15 minute Tauri build kicks off. Fails fast with a clear message
 * if anything is missing, so CI doesn't burn cycles on a build that's
 * guaranteed to fail later in `notarize-macos.sh`.
 *
 * Required env vars (from .env.production.local or CI Variables):
 *   APPLE_ID                     — Apple Developer account email
 *   APPLE_APP_SPECIFIC_PASSWORD  — app-specific password
 *   APPLE_TEAM_ID                — 10-character Apple Team ID
 *   MACOS_CERT_P12               — base64 of Developer ID Application .p12
 *   MACOS_CERT_PASSWORD          — .p12 passphrase
 *   KEYCHAIN_PASSWORD            — passphrase for the temp keychain
 *   UPDATER_KEY_B64              — base64 of minisign secret key
 *   UPDATER_KEY_PASSWORD         — minisign key passphrase (if encrypted)
 *
 * Exit codes:
 *   0 — all credentials present and well-formed
 *   1 — one or more required env vars missing or invalid
 *
 * Usage:
 *   node scripts/ci/verify-apple-signing.mjs
 */
import "./load-build-env.mjs";

const required = {
  APPLE_ID: {
    validator: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
    reason: "must be a valid email",
  },
  APPLE_APP_SPECIFIC_PASSWORD: {
    validator: (v) => v.length >= 8,
    reason: "must be at least 8 characters (app-specific password format)",
  },
  APPLE_TEAM_ID: {
    validator: (v) => /^[A-Z0-9]{10}$/.test(v),
    reason: "must be exactly 10 uppercase alphanumeric characters",
  },
  MACOS_CERT_P12: {
    validator: (v) => {
      try {
        const buf = Buffer.from(v, "base64");
        // PKCS#12 files start with ASN.1 SEQUENCE tag 0x30.
        return buf.length > 100 && buf[0] === 0x30;
      } catch {
        return false;
      }
    },
    reason: "must be base64 of a valid PKCS#12 (.p12) file",
  },
  MACOS_CERT_PASSWORD: {
    validator: (v) => v.length >= 1,
    reason: "must not be empty",
  },
  KEYCHAIN_PASSWORD: {
    validator: (v) => v.length >= 8,
    reason: "must be at least 8 characters",
  },
  UPDATER_KEY_B64: {
    validator: (v) => {
      try {
        const buf = Buffer.from(v, "base64");
        const text = buf.toString("utf8");
        const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
        return (
          lines.length >= 2 &&
          lines[0].toLowerCase().includes("untrusted comment") &&
          /^RW(RS|RQ)?/.test(lines[1])
        );
      } catch {
        return false;
      }
    },
    reason: "must be base64 of a valid minisign secret key file",
  },
  UPDATER_KEY_PASSWORD: {
    validator: (v) => v === undefined || v.length >= 1,
    reason: "optional; if set, must not be empty",
    required: false,
  },
};

const errors = [];
const ok = [];

for (const [name, { validator, reason, required: isRequired = true }] of Object.entries(required)) {
  const value = process.env[name];
  if (!value) {
    if (isRequired) {
      errors.push(`✗ ${name} is missing (${reason})`);
    } else {
      ok.push(`○ ${name} not set (optional)`);
    }
    continue;
  }
  if (validator(value)) {
    ok.push(`✓ ${name} valid`);
  } else {
    errors.push(`✗ ${name} is invalid (${reason})`);
  }
}

console.log("\n[verify-apple-signing] Apple signing credential check:\n");
for (const line of ok) console.log(`  ${line}`);
if (errors.length) {
  console.log("");
  for (const line of errors) console.log(`  ${line}`);
  console.log(
    "\n[verify-apple-signing] FAILED — fix the above env vars in .env.production.local or CI Variables.\n"
  );
  process.exit(1);
}

console.log(
  "\n[verify-apple-signing] PASSED — all Apple signing credentials are present and well-formed.\n"
);
