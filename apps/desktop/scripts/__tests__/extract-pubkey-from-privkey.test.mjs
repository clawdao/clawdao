#!/usr/bin/env node
/**
 * Tests for `scripts/lib/extract-pubkey-from-privkey.mjs` — the helper
 * that rebuilds `updater_key.pub` (and the tauri.conf.json pubkey
 * field) from a minisign secret key in `UPDATER_KEY_B64`.
 *
 * ## Why this exists
 *
 * This test is the regression guard for two distinct 2026-08-16
 * incidents:
 *
 *   1. The helper wrote a public-key body tagged "RW" instead of "Ed",
 *      which silently produced a pubkey whose extracted key id
 *      differed from the private key's id. Every Windows auto-update
 *      since failed at runtime with "signature was created with a
 *      different key than the one provided", and the bug was
 *      **silent at build time** — neither the helper nor
 *      `verify-updater-key.mjs` noticed because both checked
 *      `/^RW/` (which accidentally works since base64("Ed") = "RW").
 *
 *   2. The helper tried to parse the secret key body bytes 5..12 to
 *      get the keynum, and the last 32 bytes to get the public key.
 *      For minisign 0.11+ ENCRYPTED keys (kdf != 0), those bytes are
 *      NOT the canonical keynum/pk — they are encrypted keynum bytes
 *      and kdf parameters respectively. The bug produced a fabricated
 *      pubkey (Key B in the 1.0.27 incident) that did not match the
 *      actual CI signing key (Key A in `.env UPDATER_KEY_B64`).
 *
 * These tests pin three things so the same drift can't recur:
 *
 *   1. The helper's output, when run with a real `minisign -G`
 *      keypair, recovers the SAME key id as the original pub file.
 *   2. The helper's output agrees with the extractors in
 *      `verify-updater-key.mjs` — so any future layout change in
 *      one file is caught by the other.
 *   3. The body prefix is "Ed" (0x45 0x64), NOT "RW" — a direct
 *      regression pin for bug #1.
 *
 * The current implementation uses `minisign -R` to recreate the pub
 * file from the secret key (this is the ONLY correct way for
 * encrypted minisign 0.11+ keys), so all of these tests need a real
 * `minisign` binary on PATH. Tests skip when minisign is not
 * installed; CI installs minisign, so the test runs there.
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/extract-pubkey-from-privkey.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve, join as pathJoin } from "node:path";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  extractPubkeyId,
  extractEmbeddedPubkeyId,
  extractEnvPrivkeyId,
} from "../lib/verify-updater-key.mjs";
import {
  resolveMinisignPath,
  tryResolveMinisignPath,
} from "../lib/minisign-resolver.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const HELPER_PATH = pathResolve(__dirname, "..", "lib", "extract-pubkey-from-privkey.mjs");

/**
 * Skip the tests that need minisign when it isn't available.
 *
 * We ask the shared resolver rather than probing the bare name on PATH:
 * a PATH probe is the wrong question. minisign is often installed
 * outside PATH (C:\Tools\minisign\… , /opt/homebrew/bin on a machine
 * with a stale shell PATH), and there the probe reported "unavailable"
 * and skipped every round-trip test — losing exactly the coverage that
 * pins the 2026-08-16 fefb73b4 key-id bug.
 */
function minisignAvailable() {
  return tryResolveMinisignPath() !== null;
}

/**
 * Generate a fresh keypair with `minisign -G` and return the
 * {privText, pubText, keyId, password} of the key.
 *
 *   encrypted=false → no passphrase (kdf=0)
 *   encrypted=true  → with passphrase (kdf != 0, scrypt)
 */
function generateMinisignKeypair(encrypted = false) {
  const tmpDir = mkdtempSync(pathJoin(tmpdir(), "clawdao-extract-test-"));
  const skPath = pathJoin(tmpDir, "k.key");
  const pubPath = pathJoin(tmpDir, "k.pub");
  const password = encrypted ? "test-pw-" + Date.now() : "";
  try {
    const args = encrypted
      ? ["-G", "-s", skPath, "-p", pubPath, "-W"]
      : ["-G", "-f", "-s", skPath, "-p", pubPath, "-W"];
    // -W means "don't encrypt" for unencrypted; for encrypted it
    // means "prompt on stdin for the new passphrase". For
    // unencrypted (-G -f -W), minisign still prompts once asking
    // for the new passphrase (twice to confirm) — we feed two
    // empty newlines.
    const input = encrypted ? password + "\n" + password + "\n" : "\n\n";
    execFileSync(resolveMinisignPath(), args, {
      input,
      stdio: ["pipe", "inherit", "inherit"],
    });
    const privText = readFileSync(skPath, "utf-8");
    const pubText = readFileSync(pubPath, "utf-8");
    const m = pubText.split("\n")[0].match(/[0-9A-F]{16}/);
    if (!m) throw new Error("minisign -G produced no key id in the pub header");
    return { privText, pubText, keyId: m[0], password };
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Run the helper as a child process with the given UPDATER_KEY_B64
 * (and optional UPDATER_KEY_PASSWORD) and return its parsed stdout.
 */
function runHelper(b64, password = "") {
  const env = { ...process.env, UPDATER_KEY_B64: b64 };
  if (password) env.UPDATER_KEY_PASSWORD = password;
  const res = spawnSync(process.execPath, [HELPER_PATH], {
    env,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `helper exited ${res.status}: ${res.stderr}\n--- stdout ---\n${res.stdout}`,
    );
  }
  const stdout = res.stdout;
  // Extract the two fenced blocks the helper prints.
  const pubMatch = stdout.match(
    /=== new apps\/desktop\/src-tauri\/updater_key\.pub[^\n]*\n([\s\S]*?)\n=== new tauri/,
  );
  const confMatch = stdout.match(
    /=== new tauri\.conf\.json plugins\.updater\.pubkey[^\n]*\n([^\n]+)\n/,
  );
  const idMatch = stdout.match(/=== key id: ([0-9A-F]{16}) ===/);
  if (!pubMatch || !confMatch || !idMatch) {
    throw new Error(
      `helper stdout did not match expected format:\n${stdout}`,
    );
  }
  return {
    pubText: pubMatch[1] + "\n", // re-append the trailing newline
    confB64ofB64: confMatch[1].trim(),
    keyId: idMatch[1],
  };
}

describe("extract-pubkey-from-privkey.mjs — round-trip with real minisign keypairs", () => {
  // Node's test runner uses truthy semantics for `skip` — `null` and
  // `""` are both treated as "skip". Use `false` to mean "do not skip".
  const skipReason = minisignAvailable() ? false : "minisign not on PATH";

  it("unencrypted key: output pubkey matches the minisign -R-recovered pub", { skip: skipReason }, () => {
    const kp = generateMinisignKeypair(false);
    const b64 = Buffer.from(kp.privText, "utf-8").toString("base64");
    const out = runHelper(b64);
    assert.strictEqual(out.keyId, kp.keyId);
    // The helper's pub text should be the same as what minisign -R
    // would produce (same key id, same "Ed"-tagged body).
    assert.strictEqual(extractPubkeyId(out.pubText), kp.keyId);
  });

  it("encrypted (scrypt) key: pubkey recovered via minisign -R matches", { skip: skipReason }, () => {
    // The critical case: encrypted minisign 0.11+ key. The previous
    // implementation parsed secret body bytes 5..12 for the keynum
    // and last 32 bytes for the pk. Both of those are encrypted
    // for kdf != 0, so the resulting pubkey did not match the
    // canonical pubkey that minisign -R recovers. The new
    // implementation uses minisign -R + the password, and the
    // resulting keyid must equal what minisign -G originally
    // produced.
    const kp = generateMinisignKeypair(true);
    const b64 = Buffer.from(kp.privText, "utf-8").toString("base64");
    const out = runHelper(b64, kp.password);
    assert.strictEqual(out.keyId, kp.keyId);
    assert.strictEqual(extractPubkeyId(out.pubText), kp.keyId);
  });

  it("regression pin: the pubText body starts with the 'Ed' algorithm tag, NOT 'RW'", { skip: skipReason }, () => {
    // Direct test of the 2026-08-16 bug. The helper used to emit
    // "RW" + keynum + pk; verify-updater-key.mjs (the old version)
    // happened to accept it because base64("Ed") = "RW". A real
    // minisign client (and the new explicit check) would reject a
    // "RW"-tagged body.
    const kp = generateMinisignKeypair(false);
    const b64 = Buffer.from(kp.privText, "utf-8").toString("base64");
    const out = runHelper(b64);

    const lines = out.pubText.split("\n").filter((l) => l.length > 0);
    assert.strictEqual(lines.length >= 2, true, "expected ≥2 lines");
    const body = Buffer.from(lines[1], "base64");
    assert.strictEqual(
      body[0],
      0x45,
      `body byte 0 should be 'E' (0x45), got 0x${body[0].toString(16)}`,
    );
    assert.strictEqual(
      body[1],
      0x64,
      `body byte 1 should be 'd' (0x64), got 0x${body[1].toString(16)}`,
    );
  });

  it("regression pin: tauri.conf.json pubkey field round-trips through the verify extractor", { skip: skipReason }, () => {
    // The base64-of-base64 form the helper prints for tauri.conf.json
    // must decode back to a pubkey with the same id.
    const kp = generateMinisignKeypair(false);
    const b64 = Buffer.from(kp.privText, "utf-8").toString("base64");
    const out = runHelper(b64);
    const decoded = extractEmbeddedPubkeyId(out.confB64ofB64);
    assert.strictEqual(decoded.id, kp.keyId);
  });

  it("helper's keyid matches the verify-updater-key extractEnvPrivkeyId for the same UPDATER_KEY_B64", { skip: skipReason }, () => {
    // The two scripts must agree on what keyid UPDATER_KEY_B64
    // represents. If they ever drift, the build will pass one
    // value and the runtime will use another — pin them together.
    const kp = generateMinisignKeypair(true); // encrypted → exercises the minisign -R path on both sides
    const b64 = Buffer.from(kp.privText, "utf-8").toString("base64");
    const out = runHelper(b64, kp.password);
    assert.strictEqual(extractEnvPrivkeyId(b64, kp.password), out.keyId);
    assert.strictEqual(extractEnvPrivkeyId(b64, kp.password), kp.keyId);
  });
});

describe("extract-pubkey-from-privkey.mjs — input validation (no minisign needed)", () => {
  it("errors when UPDATER_KEY_B64 is empty", () => {
    const res = spawnSync(process.execPath, [HELPER_PATH], {
      env: { ...process.env, UPDATER_KEY_B64: "" },
      encoding: "utf8",
    });
    assert.notStrictEqual(res.status, 0);
    assert.match(res.stderr, /UPDATER_KEY_B64 is not set/);
  });

  it("errors when the input body doesn't start with 'Ed'", () => {
    // Forge a base64 of "XX" + 14 bytes so the length check passes
    // but the Ed-tag check fails. This runs `minisign -R` against
    // a bogus file, which fails with a minisign-specific error;
    // we accept either "Ed" or minisign's parse error.
    const body = Buffer.concat([
      Buffer.from("XX", "ascii"),
      Buffer.alloc(14, 0),
    ]);
    const fakeText =
      "untrusted comment: minisign secret key\n" + body.toString("base64") + "\n";
    const b64 = Buffer.from(fakeText, "utf8").toString("base64");
    const res = spawnSync(process.execPath, [HELPER_PATH], {
      env: { ...process.env, UPDATER_KEY_B64: b64 },
      encoding: "utf8",
    });
    assert.notStrictEqual(res.status, 0);
    // Either our own pre-check, minisign's parse error, or — on a
    // machine with no minisign at all — the resolver's "not found"
    // message is fine. All three mean "did not silently succeed".
    const combined = (res.stderr || "") + (res.stdout || "");
    assert.match(
      combined,
      /does not start with "Ed"|minisign -R failed|minisign binary not found|MINISIGN_BIN|base64|invalid/i,
    );
  });
});
