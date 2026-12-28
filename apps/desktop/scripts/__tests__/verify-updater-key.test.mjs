#!/usr/bin/env node
/**
 * Tests for `scripts/lib/verify-updater-key.mjs` — the build-time sanity
 * check that the `tauri.conf.json` embedded minisign pubkey matches the
 * private key used to sign updater manifests.
 *
 * ## Why this exists
 *
 * Tauri 2's `tauri-plugin-updater` does **not** auto-derive the
 * `plugins.updater.pubkey` field from `UPDATER_KEY_B64`. The two values
 * are independent: a keypair rotation that updates `UPDATER_KEY_B64`
 * (and the matching `updater_key.pub` file) but forgets to refresh
 * the `pubkey` field in `tauri.conf.json` produces a binary that
 * embeds the **old** pubkey and refuses every manifest signed by the
 * new private key. Tauri surfaces this at runtime as:
 *
 *     The signature was created with a different key than the one provided
 *
 * and the failure is **silent at build time** — Tauri does not check.
 * The 2026-08-16 v1.0.25 → v1.0.26 incident is the canonical example.
 *
 * This test pins the invariant: the functions exported by
 * `verify-updater-key.mjs` correctly recover the same 16-char key id
 * from the embedded pubkey, the env-side private key, and the
 * committed `updater_key.pub` file (the canonical reference). If any
 * of these drifts, this test will fail.
 *
 * ## Running
 *
 *   node --test apps/desktop/scripts/__tests__/verify-updater-key.test.mjs
 *   yarn --cwd apps/desktop test:scripts
 *
 * (Vitest in `yarn test` only covers `src/**`; these script tests
 * use Node's built-in `node:test` runner so the script-under-test
 * can stay a zero-dependency `mjs` file.)
 *
 * ## What it checks
 *
 * 1. `extractPubkeyId` recovers the canonical id from a known
 *    minisign public key file.
 * 2. `extractEmbeddedPubkeyId` decodes the base64-of-base64 form
 *    that lives in `tauri.conf.json` and yields the same id.
 * 3. `extractEnvPrivkeyId` decodes `UPDATER_KEY_B64` (which is the
 *    secret key file, base64-encoded once) and yields the same id
 *    that the matching pub file's "untrusted comment" header
 *    reports. This exercises the `minisign -R` path that is the
 *    ONLY correct way to recover the id from a minisign 0.11+
 *    encrypted key. (The previous "parse bytes 5..12 of the
 *    secret body" approach was broken for encrypted keys and
 *    caused the 2026-08-16 fefb73b4 incident.)
 * 4. The committed `apps/desktop/src-tauri/updater_key.pub` decodes
 *    to the same id as the embedded pubkey in
 *    `apps/desktop/src-tauri/tauri.conf.json` (regression pin: if
 *    someone edits one but not the other, this fails).
 * 5. Mismatched inputs produce an error rather than silently
 *    returning a wrong id.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, realpathSync as fsRealpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve as pathResolve, join as pathJoin } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";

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

// Copy the script under test — plus any sibling module it imports — into a
// temp fixture. verify-updater-key.mjs imports ./minisign-resolver.mjs
// (shared minisign path resolution); copying only the entry file made every
// subprocess fixture die with ERR_MODULE_NOT_FOUND.
function copyScriptFixture(scriptsDir) {
  for (const name of ["verify-updater-key.mjs", "minisign-resolver.mjs"]) {
    writeFileSync(
      pathJoin(scriptsDir, name),
      readFileSync(pathJoin(pathResolve(__dirname, "..", "lib"), name), "utf8"),
    );
  }
}

const repoRoot = pathResolve(__dirname, "../..");

// Canonical reference: the committed public key file. Every other
// extraction below must agree with this id, or the test fails.
const PUBKEY_PATH = pathResolve(repoRoot, "src-tauri", "updater_key.pub");
const TAURI_CONF_PATH = pathResolve(repoRoot, "src-tauri", "tauri.conf.json");

/**
 * Build a synthetic minisign public key file text with a known
 * key id, for the cases where we want to test extraction without
 * depending on a real key file.
 *
 * Layout of the base64-decoded line 2 (unencrypted pubkey):
 *   bytes 0..1  : "Ed"
 *   bytes 2..9  : 8-byte key id (matches minisign CLI's display)
 *   bytes 10..  : any 32 bytes of "public key" (we just zero-pad)
 *
 * @param {string} idHexUpper  16-char uppercase hex key id
 */
function syntheticPubkeyFile(idHexUpper) {
  if (!/^[0-9A-F]{16}$/.test(idHexUpper)) {
    throw new Error(`id must be 16 uppercase hex chars; got "${idHexUpper}"`);
  }
  // minisign stores the 8 key-id bytes in little-endian on disk; the
  // human-readable header prints them big-endian. Reverse the hex
  // before packing to match the on-disk layout.
  const idBytesBE = Buffer.from(idHexUpper, "hex");
  const idBytesLE = Buffer.from(idBytesBE).reverse();
  const body = Buffer.concat([
    Buffer.from("Ed", "ascii"),
    idBytesLE,
    Buffer.alloc(32, 0xaa), // 32 bytes of placeholder "public key"
  ]);
  return (
    `untrusted comment: minisign public key ${idHexUpper}\n` +
    body.toString("base64") +
    "\n"
  );
}

describe("verify-updater-key.mjs — synthetic pubkey id extraction", () => {
  it("extractPubkeyId recovers a known id from a synthetic pubkey file", () => {
    const id = "0123456789ABCDEF";
    const text = syntheticPubkeyFile(id);
    assert.strictEqual(extractPubkeyId(text), id);
  });

  it("extractPubkeyId rejects malformed input (no Ed/ED tag in body)", () => {
    // Build a 16-byte body that doesn't start with "Ed" (0x45 0x64) or
    // "ED" (0x45 0x44). The line-2 text below base64-decodes to "XX"
    // + 14 zero bytes — long enough to pass the length check but
    // missing the algorithm tag.
    const bogusBody = Buffer.concat([
      Buffer.from("XX", "ascii"),
      Buffer.alloc(14, 0),
    ]);
    const text =
      "untrusted comment: minisign public key 0123456789ABCDEF\n" +
      bogusBody.toString("base64") +
      "\n";
    assert.throws(
      () => extractPubkeyId(text),
      /does not start with "Ed" \(pub\) or "ED" \(sig\)|malformed/,
    );
  });

  it("extractPubkeyId accepts the 'ED' algorithm tag used in .minisig files", () => {
    // minisign writes the algorithm tag as "Ed" (0x45 0x64) in .pub
    // files but "ED" (0x45 0x44) in .minisig files. The two bytes
    // differ only in case of the 'd'. extractPubkeyId must accept
    // both — it's now reused to parse .minisig bodies when recovering
    // the key id from a private key via `minisign -S` (the 2026-09
    // v1.0.29-rc1 fix).
    const id = "0123456789ABCDEF";
    const idBytesBE = Buffer.from(id, "hex");
    const idBytesLE = Buffer.from(idBytesBE).reverse();
    const sigBody = Buffer.concat([
      Buffer.from("ED", "ascii"),
      idBytesLE,
      Buffer.alloc(64 + 2, 0xbb), // 2-byte checksum + 64-byte sig placeholder
    ]);
    const sigText =
      "untrusted comment: signature from minisign secret key\n" +
      sigBody.toString("base64") +
      "\n";
    assert.strictEqual(extractPubkeyId(sigText), id);
  });

  it("extractPubkeyId rejects body that's too short", () => {
    const text =
      "untrusted comment: minisign public key 0123456789ABCDEF\n" +
      Buffer.from("Ed").toString("base64") +
      "\n";
    assert.throws(
      () => extractPubkeyId(text),
      /too short|malformed/,
    );
  });
});

describe("verify-updater-key.mjs — base64-of-base64 decoders", () => {
  it("extractEmbeddedPubkeyId decodes the form tauri.conf.json stores", () => {
    const id = "0F3A91C3D03946E1";
    const pubText = syntheticPubkeyFile(id);
    // tauri.conf.json stores the public key file as
    // base64(UTF8(pubkeyFileText))
    const b64ofb64 = Buffer.from(pubText, "utf8").toString("base64");
    const out = extractEmbeddedPubkeyId(b64ofb64);
    assert.strictEqual(out.id, id);
    assert.ok(out.pubText.startsWith("untrusted comment:"));
  });

  it("extractEmbeddedPubkeyId strips a leading UTF-8 BOM if present", () => {
    const id = "0F3A91C3D03946E1";
    const pubText = syntheticPubkeyFile(id);
    const withBom = "\uFEFF" + pubText;
    const b64ofb64 = Buffer.from(withBom, "utf8").toString("base64");
    assert.strictEqual(extractEmbeddedPubkeyId(b64ofb64).id, id);
  });

  it("extractEmbeddedPubkeyId rejects empty input", () => {
    assert.throws(() => extractEmbeddedPubkeyId(""), /empty/);
  });
});

/**
 * Check whether `minisign` is available *and invokable*. Tests that need
 * to round-trip a real key (encrypted or not) skip when this is
 * false. The verify-updater-key.mjs script itself uses minisign at
 * build time, so the requirement is the same in production.
 *
 * This deliberately does NOT probe the bare name `minisign` on PATH:
 * a PATH probe answers the wrong question. minisign is routinely
 * installed outside PATH (C:\Tools\minisign\…, and macOS
 * /opt/homebrew/bin on machines with a stale shell PATH), and on those
 * machines the probe said "not available" and skipped 8 real tests —
 * silently losing exactly the coverage that guards the 2026-08-16
 * fefb73b4 key-id incident. Asking the same resolver production uses
 * keeps the skip honest.
 */
function minisignAvailable() {
  return tryResolveMinisignPath() !== null;
}

/**
 * Generate a fresh keypair with `minisign -G` and return the
 * {privText, pubText, keyId, password} of the key.
 *
 *   encrypted=false → unencrypted key (kdf=0, no passphrase)
 *   encrypted=true  → scrypt-encrypted key (kdf=0x53, with passphrase)
 *
 * IMPORTANT: `-W` means "do NOT encrypt the secret key with a
 * password" (it disables encryption). For an unencrypted key we
 * pass `-W`; for an encrypted key we OMIT `-W` so minisign prompts
 * for a passphrase (which we feed twice via stdin, as the program
 * asks for the new passphrase twice to confirm).
 */
function generateMinisignKeypair(encrypted = false) {
  const tmpDir = mkdtempSync(pathJoin(tmpdir(), "clawdao-verify-test-"));
  const skPath = pathJoin(tmpDir, "k.key");
  const pubPath = pathJoin(tmpDir, "k.pub");
  const password = encrypted ? "test-pw-" + Date.now() : "";
  try {
    let args, input;
    if (encrypted) {
      // No -W: minisign will prompt for the passphrase twice.
      args = ["-G", "-f", "-s", skPath, "-p", pubPath];
      input = password + "\n" + password + "\n";
    } else {
      // -W: unencrypted, no prompts at all.
      args = ["-G", "-f", "-W", "-s", skPath, "-p", pubPath];
      input = "";
    }
    const bin = resolveMinisignPath();
    execFileSync(bin, args, {
      input,
      stdio: ["pipe", "inherit", "inherit"],
    });
    const privText = readFileSync(skPath, "utf-8");
    const pubText = readFileSync(pubPath, "utf-8");
    // Sanity: the kdf byte should match what we asked for. minisign
    // 0.11+ writes 0 for unencrypted and 0x53 ('S' mnemonic) for
    // scrypt-encrypted.
    const lines = privText.split("\n").filter((l) => l.length > 0);
    const body = Buffer.from(lines[1], "base64");
    const kdfByte = body.length >= 3 ? body[2] : -1;
    if (encrypted && kdfByte === 0) {
      throw new Error(
        `minisign -G produced an UNENCRYPTED key but encrypted=true was requested. ` +
          `kdf byte = 0x${kdfByte.toString(16)} (expected non-zero). ` +
          `minisign may have changed its CLI for non-encrypted key generation; ` +
          `see https://github.com/jedisct1/minisign/blob/master/src/minisign.c`
      );
    }
    if (!encrypted && kdfByte !== 0) {
      throw new Error(
        `minisign -G -W produced an ENCRYPTED key but encrypted=false was requested. ` +
          `kdf byte = 0x${kdfByte.toString(16)} (expected 0x00). ` +
          `The -W flag should disable encryption; something is off.`
      );
    }
    const m = pubText.split("\n")[0].match(/[0-9A-F]{16}/);
    if (!m) throw new Error("minisign -G produced no key id in the pub header");
    return { privText, pubText, keyId: m[0], password };
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

describe("verify-updater-key.mjs — extractEnvPrivkeyId (minisign -R path)", () => {
  // All tests in this block require an actual minisign binary on
  // PATH. The script-under-test invokes `minisign -R` to recover
  // the canonical pub from a secret key (the only correct way for
  // minisign 0.11+ encrypted keys). CI installs minisign; local
  // dev machines may not, in which case these tests skip.
  //
  // Node's test runner uses TRUTHY semantics for `skip` — both
  // `null` and `""` are treated as "skip" (yes, even `null`).
  // We must use `false` (or omit the option) to mean "do not skip".
  const skipReason = minisignAvailable() ? false : "minisign not on PATH";

  it(
    "extracts the canonical id from an UNENCRYPTED minisign key (no password)",
    { skip: skipReason },
    () => {
      const { privText, keyId } = generateMinisignKeypair(false);
      const b64 = Buffer.from(privText, "utf-8").toString("base64");
      assert.strictEqual(extractEnvPrivkeyId(b64, ""), keyId);
    },
  );

  it(
    "extracts the canonical id from an ENCRYPTED minisign key (with password)",
    { skip: skipReason },
    () => {
      // This is the critical case: encrypted (scrypt) minisign 0.11+
      // keys store the keynum ENCRYPTED in the body. The only correct
      // way to recover the canonical id is to call `minisign -R` and
      // read the resulting pub file's header. The previous "parse
      // bytes 5..12 of the secret body" implementation always
      // returned the encrypted keynum bytes, which never matched
      // the canonical id — that is exactly the bug that caused the
      // 2026-08-16 fefb73b4 incident.
      const { privText, keyId, password } = generateMinisignKeypair(true);
      const b64 = Buffer.from(privText, "utf-8").toString("base64");
      assert.strictEqual(extractEnvPrivkeyId(b64, password), keyId);
    },
  );

  it(
    "errors clearly when an encrypted key is given without a password",
    { skip: skipReason },
    () => {
      const { privText } = generateMinisignKeypair(true);
      const b64 = Buffer.from(privText, "utf-8").toString("base64");
      assert.throws(
        () => extractEnvPrivkeyId(b64, ""),
        /encrypted.*password|UPDATER_KEY_PASSWORD/i,
      );
    },
  );

  it("errors clearly on empty UPDATER_KEY_B64", () => {
    assert.throws(
      () => extractEnvPrivkeyId(""),
      /UPDATER_KEY_B64 is empty/,
    );
  });

  it("errors clearly when UPDATER_KEY_B64 is the RAW 4-line minisign key text (not base64-encoded)", () => {
    // The 2026-09 v1.0.29-rc1 mac build failure: user pasted the raw
    // 4-line `minisign -G` output into the UPDATER_KEY_B64 GH secret
    // instead of `base64 -w 0 < updater_key`. Node's
    // `Buffer.from(s, "base64")` is lenient (silently strips newlines
    // and decodes partial base64 sequences), so the script's old
    // `lines.length < 2` check happened to pass for some inputs and
    // tauri build's strict base64 decoder then failed deep inside
    // the signing step with "Invalid padding" — wasting 30+ min of
    // mac build time. The 2026-09 fix: explicit format check that
    // the decoded text starts with "untrusted comment:".
    const rawKeyText =
      "untrusted comment: minisign encrypted secret key blahblah\n" +
      "RWxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n" +
      "untrusted comment: minisign encrypted secret key chk\n" +
      "RWyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy\n";
    assert.throws(
      () => extractEnvPrivkeyId(rawKeyText, ""),
      /does not decode to a minisign secret key.*raw 4-line|encode-updater-key\.mjs/,
    );
  });

  it("errors clearly when UPDATER_KEY_B64 is the raw key text with newlines stripped (still wrong format)", () => {
    // Variant: user stripped newlines from the raw key text thinking
    // that would make it "single-line base64". Node's lenient decoder
    // still produces garbage (the spaces and lowercase letters at the
    // start aren't base64), but our explicit "untrusted comment:"
    // check catches it before any minisign invocation.
    const rawKeyTextJoined =
      "untrusted comment: minisign encrypted secret key blahblah" +
      "RWxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" +
      "untrusted comment: minisign encrypted secret key chk" +
      "RWyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy";
    assert.throws(
      () => extractEnvPrivkeyId(rawKeyTextJoined, ""),
      /does not decode to a minisign secret key/,
    );
  });
});

describe("verify-updater-key.mjs — repo source-of-truth parity", () => {
  // Skip the repo-parity check if the canonical files aren't present
  // (e.g. running this test from a partial checkout). The synthetic
  // tests above still cover the actual logic.
  const repoPubExists = existsSync(PUBKEY_PATH);
  const tauriConfExists = existsSync(TAURI_CONF_PATH);

  it("updater_key.pub file is present in the repo", { skip: !repoPubExists }, () => {
    const text = readFileSync(PUBKEY_PATH, "utf8");
    const id = extractPubkeyId(text);
    assert.ok(
      /^[0-9A-F]{16}$/.test(id),
      `updater_key.pub key id should be 16 uppercase hex; got "${id}"`,
    );
  });

  it(
    "tauri.conf.json embedded pubkey == updater_key.pub (regression pin)",
    { skip: !repoPubExists || !tauriConfExists },
    () => {
      // Regression pin: the bug we're guarding against is exactly
      // "embedded pubkey != updater_key.pub" — assert they agree.
      const repoPub = readFileSync(PUBKEY_PATH, "utf8");
      const repoPubId = extractPubkeyId(repoPub);

      const conf = JSON.parse(readFileSync(TAURI_CONF_PATH, "utf8"));
      const embedded = extractEmbeddedPubkeyId(conf.plugins.updater.pubkey);

      assert.strictEqual(
        embedded.id,
        repoPubId,
        `tauri.conf.json plugins.updater.pubkey (${embedded.id}) does not match apps/desktop/src-tauri/updater_key.pub (${repoPubId}). ` +
          `Refresh the field with:\n` +
          `  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes((Get-Content apps/desktop/src-tauri/updater_key.pub -Raw)))\n` +
          `and paste the result into plugins.updater.pubkey.`,
      );
    },
  );
});

/**
 * End-to-end test of the script's main() flow, using child_process to
 * spawn the actual script against a synthetic fixture directory.
 *
 * This catches the 2026-08-16 production bug class: a stale
 * `updater_key.pub` in the repo whose key id does not match the
 * `UPDATER_KEY_B64` env var. The unit tests above only cover the
 * extractor helpers; this block exercises the three-way check and
 * verifies the error messages are specific enough to point the user
 * at the right fix path.
 */
describe("verify-updater-key.mjs — main() three-way check (subprocess)", () => {
  // Node's test runner uses truthy semantics for `skip` — `null` and
  // `""` are both treated as "skip". Use `false` to mean "do not skip".
  const skipReason = minisignAvailable() ? false : "minisign not on PATH";
  const SCRIPT_PATH = pathJoin(
    repoRoot,
    "scripts",
    "lib",
    "verify-updater-key.mjs",
  );

  /**
   * Write a tauri.conf.json + updater_key.pub + UPDATER_KEY_B64 fixture
   * and run the script. If `keypair` is provided, UPDATER_KEY_B64 is
   * set to the real minisign-generated secret key matching that
   * keypair; otherwise `envId` is a synthetic unencrypted key (used
   * for the cases that don't actually need the env-side check to
   * pass — the script's three-way check fails fast on the repo-side
   * mismatch first).
   */
  function runScript({
    embeddedId,
    fileId,
    envId = null,
    realKeypair = null,
    requireEnv = false,
    localKeypair = null,
    localKeypairEncrypted = null,
  }) {
    // Build a temp fixture dir that mimics the apps/desktop layout the
    // script expects: workspaceRoot/src-tauri/{tauri.conf.json, updater_key.pub}.
    const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-updater-key-"));
    const tauriDir = pathJoin(fixtureRoot, "src-tauri");
    // scripts/lib lives at fixtureRoot/scripts/lib/verify-updater-key.mjs.
    const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
    mkdirSync(tauriDir, { recursive: true });
    mkdirSync(scriptsDir, { recursive: true });
    copyScriptFixture(scriptsDir);

    if (fileId) {
      writeFileSync(pathJoin(tauriDir, "updater_key.pub"),
        syntheticPubkeyFile(fileId));
    }

    // Optional local updater_key (Check 4). The local file is what gets
    // checked against the committed file when present (e.g., on a dev
    // machine). CI does not have this file, so most tests omit it.
    // localKeypair          → unencrypted real keypair (matches the
    //                         env-side / file-side key).
    // localKeypairEncrypted → encrypted real keypair (used to exercise
    //                         the "no password" failure path).
    if (localKeypair) {
      writeFileSync(pathJoin(tauriDir, "updater_key"), localKeypair.privText);
    } else if (localKeypairEncrypted) {
      writeFileSync(pathJoin(tauriDir, "updater_key"), localKeypairEncrypted.privText);
    }
    if (embeddedId) {
      const pubText = syntheticPubkeyFile(embeddedId);
      const b64ofb64 = Buffer.from(pubText, "utf8").toString("base64");
      const conf = { plugins: { updater: { pubkey: b64ofb64 } } };
      writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
        JSON.stringify(conf, null, 2));
    } else {
      // Missing pubkey field — represents a tauri.conf.json that lacks
      // the embedded pubkey entirely.
      const conf = { plugins: { updater: { pubkey: "" } } };
      writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
        JSON.stringify(conf, null, 2));
    }

    const env = { ...process.env };
    if (realKeypair) {
      env.UPDATER_KEY_B64 = Buffer.from(realKeypair.privText, "utf-8").toString("base64");
      if (realKeypair.password) env.UPDATER_KEY_PASSWORD = realKeypair.password;
    } else if (envId) {
      // Build a synthetic unencrypted privkey file with the requested
      // id at offset 5..12 (legacy layout). This is fine for the
      // env-side check as long as the key is unencrypted (kdf=0),
      // because `minisign -R` can recover a pub from any
      // unencrypted secret key without a password. NOTE: this
      // synthetic key has fake sk/pk bytes, so the pub recovered
      // by minisign will NOT have keyId == envId. Tests that
      // exercise the env-side check use realKeypair instead.
      const idBytesBE = Buffer.from(envId, "hex");
      const idBytesLE = Buffer.from(idBytesBE).reverse();
      const body = Buffer.concat([
        Buffer.from("Ed", "ascii"),
        Buffer.from([0x00]), // kdf = 0 → unencrypted
        Buffer.from([0x00, 0x00]), // chk
        idBytesLE,
        Buffer.alloc(64, 0xbb), // placeholder secret key body
      ]);
      const privText =
        "untrusted comment: minisign secret key\n" +
        body.toString("base64") +
        "\n";
      env.UPDATER_KEY_B64 = Buffer.from(privText, "utf-8").toString("base64");
    } else {
      delete env.UPDATER_KEY_B64;
    }
    if (requireEnv) env.CLAWDAO_REQUIRE_UPDATER_KEY = "1";
    // For the encrypted-local-key test, the script needs the matching
    // password to derive the key id via minisign -R.
    if (localKeypairEncrypted && localKeypairEncrypted.password) {
      env.UPDATER_KEY_PASSWORD = localKeypairEncrypted.password;
    } else if (localKeypair && localKeypair.password) {
      env.UPDATER_KEY_PASSWORD = localKeypair.password;
    }

    const result = spawnSync(
      process.execPath, // node
      [pathJoin(scriptsDir, "verify-updater-key.mjs")],
      { cwd: fixtureRoot, env, encoding: "utf8" },
    );

    // Always clean up the fixture dir.
    try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}

    return {
      exitCode: result.status,
      stdout: result.stdout || "",
      stderr: result.stderr || "",
    };
  }

  it("✅ all three ids agree (real minisign keypair) → exit 0, success message", { skip: skipReason }, () => {
    // Build a real minisign keypair, then write the matching pub into
    // both the fixture's `updater_key.pub` AND the embedded pubkey
    // field. The env var also points to that key's priv. All three
    // sources must agree for the script to pass.
    const keypair = generateMinisignKeypair(false);
    const pubText = keypair.pubText;
    const pubId = keypair.keyId;
    const b64ofb64 = Buffer.from(pubText, "utf-8").toString("base64");

    const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-updater-key-"));
    try {
      const tauriDir = pathJoin(fixtureRoot, "src-tauri");
      const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
      mkdirSync(tauriDir, { recursive: true });
      mkdirSync(scriptsDir, { recursive: true });
      copyScriptFixture(scriptsDir);
      writeFileSync(pathJoin(tauriDir, "updater_key.pub"), pubText);
      writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
        JSON.stringify({ plugins: { updater: { pubkey: b64ofb64 } } }, null, 2));
      const env = {
        ...process.env,
        UPDATER_KEY_B64: Buffer.from(keypair.privText, "utf-8").toString("base64"),
      };
      const r = spawnSync(process.execPath,
        [pathJoin(scriptsDir, "verify-updater-key.mjs")],
        { cwd: fixtureRoot, env, encoding: "utf8" });
      assert.strictEqual(r.status, 0, `stderr: ${r.stderr}\nstdout: ${r.stdout}`);
      assert.match(r.stdout, /all agree/);
      assert.match(r.stdout, new RegExp(pubId));
    } finally {
      try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
    }
  });

  it("✅ UPDATER_KEY_B64 unset, ids agree → exit 0 (dev build, no signing)", () => {
    const id = "0F3A91C3D03946E1";
    const r = runScript({ embeddedId: id, fileId: id, envId: null });
    assert.strictEqual(r.exitCode, 0, `stderr: ${r.stderr}\nstdout: ${r.stdout}`);
    // console.warn writes to stderr, not stdout; check both.
    const combined = r.stdout + r.stderr;
    assert.match(combined, /UPDATER_KEY_B64 is not set/);
    assert.match(combined, /embedded pubkey id: 0F3A91C3D03946E1/);
  });

  it("❌ embedded pubkey stale (≠ updater_key.pub) → exit 1, error names the right file", () => {
    const r = runScript({
      embeddedId: "0F3A91C3D03946E1",
      fileId:     "65F7981E968CF232",
      envId:      null, // skip env-side check; the repo-side mismatch should fail first
    });
    assert.strictEqual(r.exitCode, 1);
    assert.match(r.stderr, /tauri\.conf\.json pubkey does NOT match updater_key\.pub/);
    assert.match(r.stderr, /updater_key\.pub/);
    assert.match(r.stderr, /Refresh tauri\.conf\.json from updater_key\.pub/);
    // The error message should NOT include the misleading PowerShell snippet
    // that pointed at "refresh tauri.conf.json" without telling the user
    // where the canonical file is.
    assert.doesNotMatch(r.stderr, /Get-Content/);
  });

  it(
    "❌ updater_key.pub stale (≠ real UPDATER_KEY_B64) → exit 1, points to extract-pubkey-from-privkey.mjs",
    { skip: skipReason },
    () => {
      // The 2026-08-16 production case: committed updater_key.pub has
      // fingerprint 0F3A91C3D03946E1 but the actual Mac UPDATER_KEY_B64
      // signs with 65F7981E968CF232. We simulate this with two
      // distinct real minisign keypairs: one for the env var, one
      // for the repo pub file.
      const repoKeypair = generateMinisignKeypair(false);
      const envKeypair = generateMinisignKeypair(false);
      assert.notStrictEqual(
        repoKeypair.keyId, envKeypair.keyId,
        "two random keypairs should have distinct ids"
      );

      const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-updater-key-"));
      try {
        const tauriDir = pathJoin(fixtureRoot, "src-tauri");
        const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
        mkdirSync(tauriDir, { recursive: true });
        mkdirSync(scriptsDir, { recursive: true });
        copyScriptFixture(scriptsDir);
        writeFileSync(pathJoin(tauriDir, "updater_key.pub"), repoKeypair.pubText);
        const repoPubB64ofB64 = Buffer.from(repoKeypair.pubText, "utf-8").toString("base64");
        writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
          JSON.stringify({ plugins: { updater: { pubkey: repoPubB64ofB64 } } }, null, 2));
        const env = {
          ...process.env,
          UPDATER_KEY_B64: Buffer.from(envKeypair.privText, "utf-8").toString("base64"),
        };
        const r = spawnSync(process.execPath,
          [pathJoin(scriptsDir, "verify-updater-key.mjs")],
          { cwd: fixtureRoot, env, encoding: "utf8" });
        assert.strictEqual(r.status, 1);
        assert.match(r.stderr, /UPDATER_KEY_B64 does NOT match the committed updater_key\.pub/);
        assert.match(r.stderr, /extract-pubkey-from-privkey\.mjs/);
        assert.match(r.stderr, /Refresh BOTH updater_key\.pub and tauri\.conf\.json/);
        // The error must name the real (different) key ids, not the
        // bogus "encrypted keynum bytes" the previous implementation
        // would have shown.
        assert.match(r.stderr, new RegExp(repoKeypair.keyId));
        assert.match(r.stderr, new RegExp(envKeypair.keyId));
      } finally {
        try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
      }
    },
  );

  it("❌ both stale (tauri.conf.json ≠ file ≠ env) → exit 1, the first check (conf vs file) fires first", () => {
    // The "first check wins" behavior: if embedded and file disagree,
    // we report that as the most actionable error (and the env mismatch
    // is implicit — the user must fix the repo first to even know what
    // to compare env against).
    const r = runScript({
      embeddedId: "1111111111111111",
      fileId:     "2222222222222222",
      envId:      "3333333333333333",
    });
    assert.strictEqual(r.exitCode, 1);
    // Embedded vs file error message should fire first.
    assert.match(r.stderr, /tauri\.conf\.json pubkey does NOT match updater_key\.pub/);
  });

  it("❌ UPDATER_KEY_B64 unset + CLAWDAO_REQUIRE_UPDATER_KEY=1 → exit 1", () => {
    const id = "0F3A91C3D03946E1";
    const r = runScript({ embeddedId: id, fileId: id, envId: null, requireEnv: true });
    assert.strictEqual(r.exitCode, 1);
    assert.match(r.stderr, /CLAWDAO_REQUIRE_UPDATER_KEY=1/);
  });

  it("❌ tauri.conf.json plugins.updater.pubkey empty → exit 1, distinct error", () => {
    // fileId matches envId; the embedded pubkey is the only stale one
    // (and it's missing entirely).
    const r = runScript({
      embeddedId: null, // writes an empty pubkey field
      fileId:     "0F3A91C3D03946E1",
      envId:      "0F3A91C3D03946E1",
    });
    assert.strictEqual(r.exitCode, 1);
    assert.match(r.stderr, /pubkey is missing or empty/);
  });

  // ── Check 4: local updater_key (gitignored) must match updater_key.pub ──
  //
  // The 2026-08-23 incident root cause: a developer's local
  // apps/desktop/src-tauri/updater_key file was silently overwritten to
  // Key C (`1E968CF232426353`) by `minisign -G` run directly, while the
  // committed updater_key.pub was still Key A (`0F3A91C3D03946E1`). The
  // old three-way check never compared the local file, so the build
  // went through. Check 4 closes that gap.
  //
  // These tests use REAL minisign-generated keypairs (skip when minisign
  // isn't on PATH) so that minisign -R can recover the canonical key id
  // from the local priv file and compare it to the committed pub.

  it(
    "❌ Check 4: local updater_key drifted (≠ updater_key.pub) → exit 1, names `minisign -G` as cause",
    { skip: skipReason },
    () => {
      // Two distinct real keypairs: one for the committed file, one
      // for the local privkey. The committed file is Key A; the local
      // privkey is whatever the developer's `minisign -G` produced.
      const repoKeypair = generateMinisignKeypair(false);
      const localKeypair = generateMinisignKeypair(false);
      assert.notStrictEqual(
        repoKeypair.keyId, localKeypair.keyId,
        "two random keypairs should have distinct ids",
      );

      const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-check4-"));
      try {
        const tauriDir = pathJoin(fixtureRoot, "src-tauri");
        const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
        mkdirSync(tauriDir, { recursive: true });
        mkdirSync(scriptsDir, { recursive: true });
        copyScriptFixture(scriptsDir);
        writeFileSync(pathJoin(tauriDir, "updater_key.pub"), repoKeypair.pubText);
        writeFileSync(pathJoin(tauriDir, "updater_key"), localKeypair.privText);
        const repoPubB64ofB64 = Buffer.from(repoKeypair.pubText, "utf-8").toString("base64");
        writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
          JSON.stringify({ plugins: { updater: { pubkey: repoPubB64ofB64 } } }, null, 2));

        const env = { ...process.env };
        // No UPDATER_KEY_B64 — dev mode, no signing. Check 4 must
        // still fire even without the env var.
        delete env.UPDATER_KEY_B64;
        const r = spawnSync(process.execPath,
          [pathJoin(scriptsDir, "verify-updater-key.mjs")],
          { cwd: fixtureRoot, env, encoding: "utf8" });
        assert.strictEqual(r.status, 1,
          `expected exit 1 but got ${r.status}; stderr: ${r.stderr}; stdout: ${r.stdout}`);
        assert.match(r.stderr, /local updater_key does NOT match the committed updater_key\.pub/);
        assert.match(r.stderr, /minisign -G/);
        assert.match(r.stderr, /generate-updater-key\.mjs/);
        assert.match(r.stderr, new RegExp(repoKeypair.keyId));
        assert.match(r.stderr, new RegExp(localKeypair.keyId));
        // Recovery option (a) — delete the local file — should be in
        // the error message.
        assert.match(r.stderr, /rm .*updater_key/);
      } finally {
        try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
      }
    },
  );

  it(
    "✅ Check 4: local updater_key matches updater_key.pub → exit 0 (four-way agree)",
    { skip: skipReason },
    () => {
      const keypair = generateMinisignKeypair(false);
      // The runScript helper writes the pub text when fileId is provided,
      // but we need the raw pub text. Use a custom fixture for a true
      // four-way check.
      const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-check4-ok-"));
      try {
        const tauriDir = pathJoin(fixtureRoot, "src-tauri");
        const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
        mkdirSync(tauriDir, { recursive: true });
        mkdirSync(scriptsDir, { recursive: true });
        copyScriptFixture(scriptsDir);
        writeFileSync(pathJoin(tauriDir, "updater_key.pub"), keypair.pubText);
        writeFileSync(pathJoin(tauriDir, "updater_key"), keypair.privText);
        const b64ofB64 = Buffer.from(keypair.pubText, "utf-8").toString("base64");
        writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
          JSON.stringify({ plugins: { updater: { pubkey: b64ofB64 } } }, null, 2));
        const env = { ...process.env };
        delete env.UPDATER_KEY_B64;
        const r2 = spawnSync(process.execPath,
          [pathJoin(scriptsDir, "verify-updater-key.mjs")],
          { cwd: fixtureRoot, env, encoding: "utf8" });
        assert.strictEqual(r2.status, 0,
          `expected exit 0 but got ${r2.status}; stderr: ${r2.stderr}; stdout: ${r2.stdout}`);
        const combined = r2.stdout + r2.stderr;
        assert.match(combined, /local updater_key key id:/);
        assert.match(combined, new RegExp(keypair.keyId));
      } finally {
        try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
      }
    },
  );

  it(
    "❌ Check 4: encrypted local updater_key + no UPDATER_KEY_PASSWORD → exit 1, names `rm updater_key` recovery",
    { skip: skipReason },
    () => {
      const repoKeypair = generateMinisignKeypair(false);
      const localEncrypted = generateMinisignKeypair(true);
      assert.notStrictEqual(repoKeypair.keyId, localEncrypted.keyId);

      const fixtureRoot = mkdtempSync(pathJoin(tmpdir(), "verify-check4-enc-"));
      try {
        const tauriDir = pathJoin(fixtureRoot, "src-tauri");
        const scriptsDir = pathJoin(fixtureRoot, "scripts", "lib");
        mkdirSync(tauriDir, { recursive: true });
        mkdirSync(scriptsDir, { recursive: true });
        copyScriptFixture(scriptsDir);
        writeFileSync(pathJoin(tauriDir, "updater_key.pub"), repoKeypair.pubText);
        writeFileSync(pathJoin(tauriDir, "updater_key"), localEncrypted.privText);
        const repoPubB64ofB64 = Buffer.from(repoKeypair.pubText, "utf-8").toString("base64");
        writeFileSync(pathJoin(tauriDir, "tauri.conf.json"),
          JSON.stringify({ plugins: { updater: { pubkey: repoPubB64ofB64 } } }, null, 2));

        // Deliberately omit UPDATER_KEY_PASSWORD — the script must fail
        // loudly rather than silently allowing the divergence through.
        const env = { ...process.env };
        delete env.UPDATER_KEY_B64;
        delete env.UPDATER_KEY_PASSWORD;
        const r = spawnSync(process.execPath,
          [pathJoin(scriptsDir, "verify-updater-key.mjs")],
          { cwd: fixtureRoot, env, encoding: "utf8" });
        assert.strictEqual(r.status, 1);
        assert.match(r.stderr, /encrypted minisign secret key but no password was provided/);
        assert.match(r.stderr, /rm .*updater_key/);
        assert.match(r.stderr, /extract-pubkey-from-privkey\.mjs/);
      } finally {
        try { rmSync(fixtureRoot, { recursive: true, force: true }); } catch {}
      }
    },
  );
});
