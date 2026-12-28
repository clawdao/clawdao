#!/usr/bin/env node
/**
 * Parse the --notarization flag from process.argv.
 *
 * Mirrors the AIScreen `yarn build --notarization` ergonomics for
 * ClawDao. Used by build-desktop.mjs and build-mac.mjs so the flag
 * works uniformly across:
 *
 *   yarn build                          --notarization
 *   yarn build:mac                      --notarization
 *   yarn build:mac:arm64                --notarization
 *   yarn build:mac:x64                  --notarization
 *   yarn build:mac:universal            --notarization
 *
 * On macOS, the flag triggers a post-build call to notarize-macos.sh,
 * which:
 *   1. Decodes MACOS_CERT_P12 → temp keychain
 *   2. Re-runs `tauri build --bundles app,dmg` with CSC env set
 *      (signing + notarization happen during the re-run)
 *   3. Submits .app/.dmg to notarytool, staples the ticket
 *   4. Validates via spctl + codesign
 *
 * Apple credential validation is deferred to notarize-macos.sh so its
 * per-var error messages stay close to the failure.
 *
 * Returns:
 *   notarize       — boolean, true when --notarization was present
 *   remainingArgs  — argv copy with --notarization removed (callers
 *                    pass these to tauri to avoid unknown-flag errors)
 */
export function parseNotarizationFlag(argv = process.argv.slice(2)) {
  const idx = argv.indexOf("--notarization");
  if (idx === -1) {
    return { notarize: false, remainingArgs: [...argv] };
  }
  const remainingArgs = [...argv];
  remainingArgs.splice(idx, 1);
  return { notarize: true, remainingArgs };
}
