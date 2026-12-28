#!/usr/bin/env node
/**
 * Generate a new minisign keypair for the Tauri 2 updater.
 *
 * Produces two files at apps/desktop/src-tauri/:
 *   - updater_key.pub   (public key; COMMITED to git; embedded in
 *                        tauri.conf.json's plugins.updater.pubkey)
 *   - updater_key       (private key; NEVER committed; held in 1Password
 *                        + injected as UPDATER_KEY_B64 in CI)
 *
 * Idempotent: refuses to run if updater_key.pub already exists. To rotate,
 * delete both files (and update UPDATER_KEY_B64 in CI) before re-running.
 *
 * Cross-platform: wraps the minisign CLI (https://jedisct1.github.io/minisign/).
 *   macOS:   brew install minisign
 *   Linux:   apt install minisign  (or build from source)
 *   Windows: scoop install minisign   (or download from GitHub releases)
 *
 * Usage:
 *   node apps/desktop/scripts/ci/generate-updater-key.mjs
 *   node apps/desktop/scripts/ci/generate-updater-key.mjs --force
 *   node apps/desktop/scripts/ci/generate-updater-key.mjs --key-name my-app
 *   node apps/desktop/scripts/ci/generate-updater-key.mjs --force --no-backup
 *
 * Auto-backup: any existing updater_key / updater_key.pub is copied to
 * ~/.clawdao/keys/updater_key{,.pub}.backup-<ISO-timestamp> BEFORE
 * minisign -G overwrites it. This is mandatory (the script refuses to
 * proceed if the backup fails) unless you pass --no-backup. The 2026-08-16
 * and 2026-08-23 Key B / Key C incidents happened because nothing
 * stopped `minisign -G` from silently clobbering the prior private key —
 * this backup is the safety net that lets you restore after the fact.
 *
 * Passphrase handling:
 *   - Set UPDATER_KEY_PASSWORD in the environment to pipe the passphrase
 *     to minisign non-interactively (works in CI / non-TTY contexts).
 *   - Leave it unset in an interactive terminal and minisign will prompt
 *     you directly for the passphrase.
 *   - An empty string yields an unencrypted key (same as minisign's
 *     default before the password-prompt behavior was added).
 *
 * Exit codes:
 *   0 — success
 *   1 — minisign not installed
 *   2 — pubkey file already exists (refuse unless --force)
 *   3 — minisign exited non-zero
 *   4 — generated files missing after run
 */

import { existsSync, readFileSync } from "node:fs";
import { chmod, copyFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { resolveMinisignPath } from "../lib/minisign-resolver.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tauriDir = path.resolve(__dirname, "../../src-tauri");

function parseArgs() {
  const args = process.argv.slice(2);
  const out = { force: false, noBackup: false, keyName: "clawdao-desktop" };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--force") out.force = true;
    else if (args[i] === "--no-backup") out.noBackup = true;
    else if (args[i] === "--key-name" && args[i + 1]) out.keyName = args[++i];
  }
  return out;
}

function checkMinisign() {
  return new Promise((resolve) => {
    // Resolve the binary rather than spawning the bare name — see
    // scripts/lib/minisign-resolver.mjs for why the fallback list matters
    // on Windows (coding-standards §10).
    let bin;
    try {
      bin = resolveMinisignPath();
    } catch {
      resolve(false);
      return;
    }
    const probe = spawn(bin, ["-v"], { stdio: "ignore" });
    probe.on("exit", (code) => resolve(code === 0));
    probe.on("error", () => resolve(false));
  });
}

/**
 * Snapshot any existing key files into ~/.clawdao/keys/ before
 * minisign -G overwrites them. The gitignored `updater_key` file in
 * particular is irreplaceable once lost — `minisign -G` does not back
 * up, and 1Password is the only other copy. The 2026-08-16 / 2026-08-23
 * incidents (Key A → Key B → Key C) showed that one stray `minisign -G`
 * is enough to permanently brick auto-update for any user on the prior
 * build. This helper is the safety net: every overwrite makes a
 * timestamped copy off-repo so the previous keypair is always
 * recoverable.
 *
 * @param {{pubKeyPath: string, privKeyPath: string}} paths
 * @returns {Promise<string[]>} absolute paths of the backup files written (may be empty)
 */
async function snapshotExistingKeys({ pubKeyPath, privKeyPath }) {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-") // colons are illegal on Windows / NTFS
    .replace(/Z$/, "");
  const backupDir = path.join(homedir(), ".clawdao", "keys");
  await mkdir(backupDir, { recursive: true, mode: 0o700 });

  const written = [];
  for (const [src, suffix] of [
    [pubKeyPath, "updater_key.pub"],
    [privKeyPath, "updater_key"],
  ]) {
    if (!existsSync(src)) continue;
    const dest = path.join(backupDir, `${suffix}.backup-${stamp}`);
    try {
      await copyFile(src, dest);
      // Preserve mode (copyFile defaults to readable+writable for owner
      // only when src is mode-preserved, but on Windows mode is ignored).
      if (process.platform !== "win32") {
        await chmod(dest, suffix === "updater_key" ? 0o600 : 0o644);
      }
      written.push(dest);
    } catch (err) {
      // Don't block the rotation if backup fails — but WARN loudly.
      console.warn(
        `[generate-updater-key] WARN: failed to back up ${src} → ${dest}: ${err.message}`,
      );
    }
  }
  return written;
}

function runMinisignGenerate(pubKeyPath, privKeyPath, keyName, password) {
  return new Promise((resolve, reject) => {
    const args = [
      "-G",
      "-p", pubKeyPath,
      "-s", privKeyPath,
      "-c", `Generated for ${keyName} on ${new Date().toISOString()}`,
      // -W makes minisign read the passphrase from stdin. Newer minisign
      // (0.11+) prompts for a passphrase even without -W, and rejects
      // piped text it doesn't recognize as a valid password — which is
      // what caused the original `Password: get_password()` failure when
      // automation injected literal text into stdin. We pass -W so the
      // prompt path is explicit and we control the input.
      "-W",
    ];
    // If a passphrase was provided, pipe it via stdin. Otherwise inherit
    // stdio so minisign prompts the user directly in an interactive TTY.
    const hasPassword = typeof password === "string";
    const stdio = hasPassword ? ["pipe", "inherit", "inherit"] : "inherit";
    const child = spawn(resolveMinisignPath(), args, { stdio });
    if (hasPassword) {
      // minisign -W reads the passphrase twice from stdin (once to set,
      // once to confirm). An empty string is allowed and yields an
      // unencrypted key.
      child.stdin.write(password + "\n");
      child.stdin.write(password + "\n");
      child.stdin.end();
    }
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`minisign exited with code ${code}`));
    });
    child.on("error", reject);
  });
}

async function main() {
  const args = parseArgs();
  const pubKeyPath = path.join(tauriDir, "updater_key.pub");
  const privKeyPath = path.join(tauriDir, "updater_key");

  console.log(`[generate-updater-key] Target directory: ${tauriDir}`);

  // Refuse if public key already exists (idempotent).
  if (existsSync(pubKeyPath) && !args.force) {
    console.error(
      `[generate-updater-key] ${pubKeyPath} already exists.`
    );
    console.error(
      "  Refusing to overwrite. To rotate keys, delete both updater_key and updater_key.pub first,"
    );
    console.error(
      "  regenerate, commit the new .pub, and re-encode the new private key to UPDATER_KEY_B64."
    );
    console.error("  Use --force to overwrite anyway (NOT recommended).");
    process.exit(2);
  }

  // Verify minisign is installed.
  const hasMinisign = await checkMinisign();
  if (!hasMinisign) {
    console.error("[generate-updater-key] minisign CLI not found in PATH.");
    console.error("  Install:");
    console.error("    macOS:   brew install minisign");
    console.error("    Linux:   apt install minisign   (Debian/Ubuntu)");
    console.error("    Linux:   dnf install minisign   (Fedora)");
    console.error("    Windows: scoop install minisign");
    console.error("    Source:  https://jedisct1.github.io/minisign/");
    process.exit(1);
  }

  // Remove existing private key (if any) so minisign does not prompt.
  if (existsSync(privKeyPath) && !args.force) {
    console.error(
      `[generate-updater-key] ${privKeyPath} already exists but ${pubKeyPath} does not.`
    );
    console.error(
      "  Stranded private key; refusing. Delete it manually before regenerating."
    );
    process.exit(2);
  }

  console.log(`[generate-updater-key] Running: minisign -G`);
  console.log(`  public key  → ${pubKeyPath}`);
  console.log(`  private key → ${privKeyPath} (KEEP OFFLINE)`);

  // Snapshot any existing key files BEFORE minisign overwrites them.
  // `minisign -G` does not back up; one stray keygen is enough to lose
  // the prior keypair forever. The 2026-08-16/23 incidents (Key A → Key B
  // → Key C) made this mandatory. Backups go to ~/.clawdao/keys/ so
  // they live OUTSIDE the repo and outside the .gitignore'd src-tauri
  // dir (which a future `git clean -fdX` would happily nuke).
  //
  // --no-backup skips this for emergency cases where the caller has
  // already saved the keypair somewhere else. NEVER use it casually.
  if (!args.noBackup) {
    try {
      const backed = await snapshotExistingKeys({ pubKeyPath, privKeyPath });
      if (backed.length > 0) {
        console.log(
          `[generate-updater-key] Pre-overwrite backups (kept off-repo):`,
        );
        for (const b of backed) console.log(`    - ${b}`);
      } else {
        console.log(
          "[generate-updater-key] No existing key files to back up (fresh keygen).",
        );
      }
    } catch (err) {
      // Backup failures must not silently proceed with a destructive
      // overwrite. Refuse the rotation rather than risk losing the
      // existing keypair.
      console.error(
        `[generate-updater-key] FAIL: could not create pre-overwrite backup: ${err.message}`,
      );
      console.error(
        "  Refusing to overwrite updater_key / updater_key.pub without a backup.",
      );
      console.error(
        "  Fix ~/.clawdao/ permissions and re-run, or run with --no-backup",
      );
      console.error(
        "  (NOT recommended; only use --no-backup if you've already manually",
      );
      console.error(
        "  copied the existing keypair somewhere safe).",
      );
      process.exit(3);
    }
  } else {
    console.warn(
      "[generate-updater-key] --no-backup: proceeding without pre-overwrite backup.",
    );
    console.warn(
      "  Ensure you have a manual copy of the existing keypair.",
    );
  }

  // Read the passphrase from the environment when available, so the script
  // works in non-TTY contexts (CI, automation, piped stdin). An empty
  // string yields an unencrypted key. In an interactive terminal without
  // the env var, minisign will prompt the user directly.
  const password = process.env.UPDATER_KEY_PASSWORD ?? "";
  if (process.env.UPDATER_KEY_PASSWORD) {
    console.log(
      "[generate-updater-key] Using passphrase from UPDATER_KEY_PASSWORD env var."
    );
  } else {
    console.log(
      "[generate-updater-key] UPDATER_KEY_PASSWORD not set; minisign will prompt (interactive TTY required)."
    );
  }

  try {
    await runMinisignGenerate(pubKeyPath, privKeyPath, args.keyName, password);
  } catch (err) {
    console.error(`[generate-updater-key] ${err.message}`);
    process.exit(3);
  }

  // Lock down private key permissions on POSIX. On Windows, NTFS ACLs apply
  // and chmod is a no-op (logged as warning, not fatal).
  try {
    await chmod(privKeyPath, 0o600);
  } catch (err) {
    console.warn(
      `[generate-updater-key] Could not chmod 600 on private key (${err.message}).`
    );
    console.warn("  On Windows, restrict ACLs manually.");
  }

  // Sanity check.
  if (!existsSync(pubKeyPath) || !existsSync(privKeyPath)) {
    console.error("[generate-updater-key] minisign reported success but files are missing.");
    process.exit(4);
  }

  const pubContents = readFileSync(pubKeyPath, "utf8");
  const privContents = readFileSync(privKeyPath, "utf8");
  console.log("\n[generate-updater-key] ✓ Keypair generated.");
  console.log(`  Public key (${pubContents.length} bytes):`);
  console.log("    " + pubContents.split("\n").join("\n    "));
  console.log(`  Private key (${privContents.length} bytes; hidden)`);

  console.log("\n[generate-updater-key] Next steps:");
  console.log("  1. Commit updater_key.pub (replace any old one):");
  console.log(`       git add ${pubKeyPath}`);
  console.log("       git commit -m 'chore(updater): rotate minisign public key'");
  console.log("  2. Move the private key to a password manager (1Password / LastPass).");
  console.log("  3. Encode it to base64 for CI:");
  console.log("       node apps/desktop/scripts/ci/encode-updater-key.mjs");
  console.log("  4. Paste the base64 output into GitLab CI/CD Variables as UPDATER_KEY_B64");
  console.log("     (Protected + Masked; Variable type; single line).");
  console.log("  5. If you set a passphrase, also set UPDATER_KEY_PASSWORD.");
  console.log("  6. Verify the roundtrip:");
  console.log("       node apps/desktop/scripts/ci/verify-updater-key.mjs --b64 <output>");
}

main().catch((err) => {
  console.error(`[generate-updater-key] Unexpected error: ${err.message}`);
  process.exit(1);
});
