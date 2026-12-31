#!/usr/bin/env bash
# macOS code signing & notarization for ClawDao bundles.
#
# Steps performed:
#   1. Decode Developer ID Application .p12 from MACOS_CERT_P12
#   2. Create a temporary keychain and import the certificate
#   3. Locate .app/.dmg artifacts (already signed by `tauri build` via
#      build-mac.mjs, which sets CSC_IDENTITY_AUTO_DISCOVERY=true)
#   4. Clean .bun-tmp/ Bun install cache (MUST precede verify — see clean_bun_tmp)
#   5. Verify signature; re-sign forced by broken seal from step 4 (safety net)
#   6. Sign nested Mach-O + re-sign the outer .app (inside-out)
#   7. Notarize + staple the .app FIRST
#   8. Derive the .dmg (layout-preserving) + the updater tarball from the
#      notarized app; sign the .dmg; notarize + staple it
#   9. Validate via spctl and codesign
#  10. Clean up the temporary keychain
#
# ⛔ This script must NEVER invoke `tauri bundle` (or any other
#    tauri-bundler run): it re-creates the .app from the compiled binary
#    + the bundle.resources sources, which throws away the Developer ID
#    signature and the nested-binary signatures (Apple rejects the bundle
#    with "The signature of the binary is invalid"). See Step 4.5.
#
# Required env vars:
#   APPLE_ID                     — Apple Developer account email
#   APPLE_APP_SPECIFIC_PASSWORD  — app-specific password (appleid.apple.com)
#   APPLE_TEAM_ID                — 10-character Apple Team ID
#   MACOS_CERT_P12               — base64 of Developer ID Application .p12
#   MACOS_CERT_PASSWORD          — .p12 passphrase
#   KEYCHAIN_PASSWORD            — passphrase for the temporary keychain
#
# Usage (from CI, after `tauri build` produced the bundle):
#   bash apps/desktop/scripts/ci/notarize-macos.sh
#
# Usage (interactive, with pre-built bundle):
#   BUNDLE_DIR=<repo>/target/release/bundle/macos \
#     bash apps/desktop/scripts/ci/notarize-macos.sh
#
# Bundle output location (after the .cargo/config.toml redirect):
#   default-arch build   → <repo>/target/release/bundle/macos
#   explicit --target    → <repo>/target/<triple>/release/bundle/macos
# The build-mac.mjs wrapper sets BUNDLE_DIR to the per-arch path so
# universal builds land in the right place.
#
# Exit codes:
#   0 — signed + notarized + validated
#   1 — required env var missing
#   2 — keychain import failed
#   3 — codesign failed
#   4 — notarytool submission failed
#   5 — spctl/codesign validation failed
set -euo pipefail

# ── Configuration ────────────────────────────────────────────────

: "${APPLE_ID:?APPLE_ID is required}"
: "${APPLE_APP_SPECIFIC_PASSWORD:?APPLE_APP_SPECIFIC_PASSWORD is required}"
: "${APPLE_TEAM_ID:?APPLE_TEAM_ID is required}"
: "${MACOS_CERT_P12:?MACOS_CERT_P12 is required (base64 of .p12)}"
: "${MACOS_CERT_PASSWORD:?MACOS_CERT_PASSWORD is required}"
: "${KEYCHAIN_PASSWORD:?KEYCHAIN_PASSWORD is required for temp keychain}"

# Default bundle dir: <repo>/target/release/bundle/macos
# (Tauri 2 + .cargo/config.toml puts the target at the monorepo root.)
# Compute from the script's own location:
#   apps/desktop/scripts/ci/notarize-macos.sh → up 4 → <repo>
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../../.." && pwd)"
BUNDLE_DIR="${BUNDLE_DIR:-${REPO_ROOT}/target/release/bundle/macos}"
# Entitlements applied to EVERY codesign in this script (nested binaries
# AND the outer .app). Required for the hardened runtime: without
# allow-jit / allow-unsigned-executable-memory the embedded JS runtimes
# (agent-server/bin/bun, PBS python) die at startup with "Ran out of
# executable memory" and the app hangs at launch — while the adhoc-signed
# `yarn build` app (no hardened runtime) works fine. Entitlements are
# per-executable: bun runs as its own process, so the nested signings in
# Step 3.5 must carry them too, not just the outer bundle. See the header
# comment in entitlements.plist. `--entitlements` must be passed on every
# invocation — codesign --force without it STRIPS the entitlements that
# tauri build applied via bundle.macOS.entitlements.
ENTITLEMENTS="${ENTITLEMENTS:-${REPO_ROOT}/apps/desktop/src-tauri/entitlements.plist}"
# ⛔ No target triple is needed any more: the .dmg is rebuilt from the .app
# that is already on disk (see Step 6.2), so it carries whatever arch this
# build produced. The old `tauri bundle --target <triple>` re-bundle is
# GONE — it re-created the .app and threw the Developer ID signature away
# (Apple rejected submission f5f4bef7-2dc4-4d7c-b466-2c0bf825eeee with
# "The signature of the binary is invalid" + "does not have the hardened
# runtime enabled" + bun "not signed with a valid Developer ID certificate").
# build-mac.mjs may still pass CLAWDAO_TARGET_TRIPLE; it is simply unused.
NOTARY_PROFILE="notary-${APPLE_TEAM_ID}"
TEMP_KEYCHAIN="build-$$-keychain.keychain-db"
TEMP_P12="build-$$-cert.p12"
TEMP_DIR="$(mktemp -d -t clawdao-notarize-XXXXXX)"

log() { echo "[notarize-macos] $*"; }
fail() { echo "[notarize-macos] ERROR: $*" >&2; cleanup; exit "$1"; }

cleanup() {
  set +e
  if [[ -f "${TEMP_DIR}/${TEMP_P12}" ]]; then
    security delete-keychain "${TEMP_DIR}/${TEMP_KEYCHAIN}" 2>/dev/null || true
    rm -f "${TEMP_DIR}/${TEMP_P12}" "${TEMP_DIR}/${TEMP_KEYCHAIN}"* 2>/dev/null || true
  fi
  rm -rf "${TEMP_DIR}" 2>/dev/null || true
}
trap cleanup EXIT

# ── Step 1: Decode .p12 ──────────────────────────────────────────

log "Decoding Developer ID .p12 into ${TEMP_DIR}/${TEMP_P12}"
echo -n "${MACOS_CERT_P12}" | base64 --decode > "${TEMP_DIR}/${TEMP_P12}" \
  || fail 2 "Failed to decode MACOS_CERT_P12 base64"
chmod 600 "${TEMP_DIR}/${TEMP_P12}"

# ── Step 2: Create temp keychain & import certificate ───────────

log "Creating temporary keychain ${TEMP_KEYCHAIN}"
security create-keychain \
  -p "${KEYCHAIN_PASSWORD}" \
  "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  || fail 2 "Failed to create temp keychain"

security set-keychain-settings \
  -lut 21600 \
  "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  || fail 2 "Failed to set keychain settings"

security unlock-keychain \
  -p "${KEYCHAIN_PASSWORD}" \
  "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  || fail 2 "Failed to unlock temp keychain"

log "Importing Developer ID .p12 into keychain"
security import "${TEMP_DIR}/${TEMP_P12}" \
  -k "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  -P "${MACOS_CERT_PASSWORD}" \
  -T /usr/bin/codesign \
  -T /usr/bin/security \
  || fail 2 "Failed to import .p12 into keychain"

# Add temp keychain to the search list so codesign can find the cert
security list-keychains -d user -s "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  $(security list-keychains -d user | tr -d '"') \
  || fail 2 "Failed to update keychain search list"

# Allow codesign to access the keychain without prompting
security set-key-partition-list \
  -S apple-tool:,apple:,codesign: \
  -s \
  -k "${KEYCHAIN_PASSWORD}" \
  "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  || fail 2 "Failed to set key partition list"

# `codesign --sign` requires the cert's *full* Common Name (CN), not a
# short form. The CN is "Developer ID Application: <Org Name> (<TEAM_ID>)"
# — the org name is variable (e.g. "Lims (beijing) Blockchain Technology
# Co., Ltd") and we cannot hardcode it. Query the keychain we just
# imported into to get the canonical identity string.
#
# Notes on the `security find-identity` flags:
#   - `-p` takes a *policy* name (codesigning, ssl-client, macappstore,
#     ...), NOT a cert type. So `-p codesigning` (not the obvious
#     `-p "Developer ID Application"`) — the latter would print usage
#     and return no matches because "Developer ID Application" isn't a
#     recognized policy name.
#   - `|| true` swallows `grep`'s exit-1 when no match is found. Without
#     it, `set -e` + `pipefail` would kill the script before our explicit
#     IMPORTED_IDENTITY-empty check below runs.
#
# Sanity-check the CN prefix: only "Developer ID Application: ..." is
# valid for notarizing .app bundles. Common wrong-cert exports:
#   - "Mac Installer Submission: ..." → for signing .pkg for App Store
#   - "Mac App Distribution: ..."     → for signing .app for App Store
#   - "Developer ID Installer: ..."   → for signing .pkg for distribution
IMPORTED_IDENTITY=$(security find-identity \
  -p codesigning \
  "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
  2>/dev/null \
  | grep -oE '"Developer ID Application:[^"]*"' \
  | head -1 \
  | tr -d '"' \
  || true)
if [[ -z "${IMPORTED_IDENTITY}" ]]; then
  # `|| true` swallows the pipeline's exit-1 when grep finds no matches.
  # Without it, `set -e` + `pipefail` would kill the script with exit 1
  # BEFORE this fail 2 line runs — giving a confusing "exited with code 1"
  # with no diagnostic. (Found this after one round of "Mac Installer
  # Submission" cert hitting this exact path.)
  ACTUAL_CERTS=$(security find-identity \
    -p codesigning \
    "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
    2>/dev/null \
    | grep -oE '"[^"]+"' \
    | tr -d '"' \
    | paste -sd ';' - \
    || true)
  if [[ -z "${ACTUAL_CERTS}" ]]; then
    ACTUAL_CERTS="<no codesigning certs found — your .p12 may contain only non-codesigning certs like 'Mac Installer Submission' or 'Mac App Distribution'>"
  fi
  fail 2 "Expected 'Developer ID Application' cert in .p12, but keychain contains: ${ACTUAL_CERTS}. Re-export from Keychain Access: 登录 → 我的证书 → pick the cert whose name starts with 'Developer ID Application: <Org>' (NOT 'Mac Installer Submission' or 'Mac App Distribution')."
fi
log "Resolved codesign identity: ${IMPORTED_IDENTITY}"

if [[ ! -f "${ENTITLEMENTS}" ]]; then
  fail 3 "Entitlements file not found: ${ENTITLEMENTS}. It is required — signing with --options runtime without entitlements produces an app that hangs at launch (embedded bun/python denied executable memory)."
fi
log "Using entitlements: ${ENTITLEMENTS}"

# ponytail: tauri build (被 build-mac.mjs 触发) 已经把 .app 签好了 — 这次 run
# 只做 verify / submit / staple，不再触发任何 codesign。
log "(signing already done by tauri build via build-mac.mjs; this step only verifies + submits + staples)"

# ── Step 3: 清理 Bun 安装缓存（必须在验证/重签之前） ──────
#
# ponytail: tauri build 的 codesign --sign 密封了所有资源文件，包括 agent-server
# 内部 .bun-tmp/ 的 1800+ 个缓存文件（Bun install 缓存，运行时不需要）。
# 如果重签之前不清理，密封就会引用这些已删除的文件，Apple 校验时 seal mismatch → Invalid。
# 清理必须在验证/重签之前执行：
#   1. 删除 .bun-tmp/
#   2. codesign --verify → FAIL（密封引用了已删除的文件）
#   3. 触发重签 → 密封不包含 .bun-tmp/ → zip 和 seal 一致
clean_bun_tmp() {
  local APP_DIR="$1"
  if [[ -d "${APP_DIR}/Contents/Resources" ]]; then
    local BUN_TMP_COUNT
    BUN_TMP_COUNT=$(find "${APP_DIR}/Contents/Resources" -type d -name ".bun-tmp" 2>/dev/null | wc -l | tr -d " ")
    if [[ "${BUN_TMP_COUNT}" -gt 0 ]]; then
      log "  ↻ removing ${BUN_TMP_COUNT} .bun-tmp/ cache dir(s) before verify (Bun install cache, not runtime-needed)"
      find "${APP_DIR}/Contents/Resources" -type d -name ".bun-tmp" -prune -exec rm -rf {} + 2>/dev/null || true
    fi
  fi
}

# ── Step 4.6 (safety net): verify every inner Mach-O is Developer-ID-signed ──
#
# After Step 4's outer re-sign, walk every Mach-O inside Contents/Resources/
# and verify each carries a Developer-ID signature. Belt-and-suspenders for
# Step 3.5's filters: catches any future extension-less native binary (e.g.
# esbuild-style) that the (1)/(2)/(3) whitelist hasn't been taught about
# — Apple would otherwise reject the bundle with "The binary is not signed
# with a valid Developer ID certificate." and we wouldn't find out until
# the 30s+ notarization round-trip. Cost: ~9s on a cold .app (file -b over
# ~1800 files in Contents/Resources/); runs once per .app, before the .dmg
# rebuild so we fail fast without wasting any hdiutil work.
verify_inner_developer_id() {
  local APP_DIR="$1"
  local UNSIGNED=()
  while IFS= read -r bin; do
    [[ -z "${bin}" ]] && continue
    # ponytail: For raw Mach-O (bun, PBS python, esbuild, *.node files)
    # `codesign -dv` does NOT print an `Authority=` line — that field
    # is only emitted for .app / .framework / .bundle CONTAINERS, not
    # for the raw executables inside them. The reliable Developer-ID
    # marker for raw Mach-O is `TeamIdentifier=<10-char team>`, e.g.
    # `TeamIdentifier=ZP974V22XW`. Ad-hoc signatures print
    # `TeamIdentifier=not set`; unsigned binaries exit non-zero with
    # `code object is not signed at all` on stderr. The regex matches
    # any 10-char [A-Z0-9] team ID, not just ours, so the check stays
    # portable across Apple Developer accounts.
    # `|| true` so codesign's non-zero exit on unsigned binaries doesn't
    # break the while loop under set -e + pipefail.
    local info
    info="$(codesign -dv "${bin}" 2>&1 || true)"
    if ! echo "${info}" | grep -qE "TeamIdentifier=[A-Z0-9]{10}"; then
      UNSIGNED+=("${bin}")
    fi
  done < <(
    # Walk all Mach-O under Contents/Resources. Skip _CodeSignature/
    # (signature metadata, not a Mach-O), .DS_Store, and anything in
    # node_modules/.cache / .bin (build artifacts never shipped in .app).
    find "${APP_DIR}/Contents/Resources" -type f \
      ! -path "*/_CodeSignature/*" \
      ! -name ".DS_Store" 2>/dev/null \
      | while IFS= read -r f; do
          if [[ "$(file -b "$f" 2>/dev/null)" == Mach-O* ]]; then
            echo "$f"
          fi
        done
  )
  if [[ ${#UNSIGNED[@]} -gt 0 ]]; then
    echo "" >&2
    log "  ✗ found ${#UNSIGNED[@]} Mach-O binary(ies) NOT Developer-ID-signed in $(basename "${APP_DIR}"):" >&2
    for b in "${UNSIGNED[@]}"; do
      log "      ${b}" >&2
    done
    echo "" >&2
    fail 3 "Inner Mach-O binaries lack a Developer ID signature — Apple will reject the bundle. Add the missing path(s) to Step 3.5's (1)/(2)/(3) filter list and rebuild."
  fi
  log "  ✓ all inner Mach-O binaries in $(basename "${APP_DIR}") carry a Developer ID signature"
}

# ── Step 3: Locate bundle artifacts ─────────────────────────────

if [[ ! -d "${BUNDLE_DIR}" ]]; then
  fail 3 "Bundle directory not found: ${BUNDLE_DIR}"
fi

# `mapfile` is bash 4+. macOS /bin/bash is stuck at 3.2 (Apple won't ship
# GPLv3 bash), so a plain `mapfile` here crashes on the very platform this
# script is named for. Use a bash 3.2-compatible while-read loop instead.
# See https://tiswww.case.edu/php/chet/bash/NEWS (3.2 was 2007-10-11).
APPS=()
while IFS= read -r line; do APPS+=("$line"); done \
  < <(find "${BUNDLE_DIR}" -maxdepth 2 -name "*.app" -type d | sort)
DMGS=()
while IFS= read -r line; do DMGS+=("$line"); done \
  < <(find "${BUNDLE_DIR}" -maxdepth 2 -name "*.dmg" -type f | sort)

if [[ ${#APPS[@]} -eq 0 && ${#DMGS[@]} -eq 0 ]]; then
  fail 3 "No .app or .dmg found under ${BUNDLE_DIR}"
fi

log "Found ${#APPS[@]} .app bundle(s) and ${#DMGS[@]} .dmg(s)"

# Move .bun-tmp/ cleanup before verify so the re-sign creates a fresh seal.
for APP in "${APPS[@]}"; do
  clean_bun_tmp "${APP}"
done

# ── Step 3.5: Sign nested Mach-O binaries (inside-out) ──────────
#
# tauri build 的 codesign 不会签到 Resources 深层的 prebuilt 原生模块
# (e.g. agent-server/deps/node_modules/**/*.node)。Apple 公证要求 .app 内
# 每个 Mach-O 都签名 + hardened runtime + secure timestamp，漏签直接 Invalid
# ("The binary is not signed" / "does not include a secure timestamp" ——
# 实测 pi-tui/darwin-modifiers.node、clipboard-darwin-*/*.node、还有
# PBS python.org 的 python/python3/python3.12 (extension-less Mach-O，linker
# 自带 adhoc 签名) 都是这么被拒的)。
#
# 必须 inside-out：先签所有 nested Mach-O，Step 4 再重签外层 .app 把它们纳入密封。
# .bun-tmp/ 已在 Step 3 清理，密封不会引用已删文件。
#
# ponytail: 三个互补过滤器，比单一 file-magic 全扫快 ~100x：
#   (1) 扩展名白名单 *.node/*.dylib/*.so：覆盖 prebuilt native modules。
#       关键：不能加 -perm -u+x！clipboard.darwin-*.node 在 bun install 后是
#       0644 (无 exec bit)，但仍是 Mach-O dylib，要走 codesign。
#   (2) agent-server/bin 的 file magic 扫描：覆盖 extension-less Mach-O
#       (PBS python*/bun)。bin 下只有 ~12 个文件，开销忽略。
#   (3) agent-server/node_modules/@esbuild/<platform>/bin/* 的 file magic
#       扫描：覆盖 esbuild 自身的 native binary（无扩展名 Mach-O）。
#       esbuild 的 npm postinstall 不签名，会让 Apple 拒掉整个 bundle
#       （"The binary is not signed with a valid Developer ID
#       certificate."—— 2026-08-15 submission 40276a49... root cause）。
#       每平台目录仅 1 个文件，开销同 (2)。新增任何 extension-less
#       Mach-O 的 npm 包时，往这里加一条；Step 4.6 safety net 会兜底
#       兜不住的。
for APP in "${APPS[@]}"; do
  NESTED_COUNT=0
  while IFS= read -r bin; do
    [[ -z "${bin}" ]] && continue
    codesign --force --options runtime --timestamp \
      --entitlements "${ENTITLEMENTS}" \
      --sign "${IMPORTED_IDENTITY}" "${bin}" \
      || fail 3 "codesign failed for nested binary ${bin}"
    NESTED_COUNT=$((NESTED_COUNT + 1))
  done < <(
    # (1) Extension whitelist: prebuilt native modules anywhere in Contents.
    find "${APP}/Contents" \( -name "*.node" -o -name "*.dylib" -o -name "*.so" \) -type f 2>/dev/null
    # (2) Magic match for extension-less Mach-O in agent-server/bin (PBS python, bun).
    #     ponytail: `if` not `&& ... || true`, to dodge set -e + pipefail killing the pipeline
    #     when the last body cmd exits non-zero (text files / shell scripts have no Mach-O magic).
    find "${APP}/Contents/Resources/embedded/agent-server/bin" -type f -mindepth 1 -maxdepth 1 2>/dev/null \
      | while IFS= read -r f; do
          if [[ "$(file -b "$f" 2>/dev/null)" == Mach-O* ]]; then
            echo "$f"
          fi
        done
    # (3) Magic match for extension-less Mach-O inside @esbuild platform packages.
    #     esbuild ships @esbuild/<platform>/bin/esbuild (no file extension) as a
    #     fully unsigned Mach-O. Without this filter the .app contains an unsigned
    #     Mach-O and Apple returns "The binary is not signed with a valid
    #     Developer ID certificate." (submission 40276a49..., 2026-08-15).
    #     Cheap (~1 file per @esbuild/<platform>/bin/); same shape as (2).
    find "${APP}/Contents/Resources/embedded/agent-server/node_modules/@esbuild" \
      -path "*/bin/*" -type f 2>/dev/null \
      | while IFS= read -r f; do
          if [[ "$(file -b "$f" 2>/dev/null)" == Mach-O* ]]; then
            echo "$f"
          fi
        done
  )
  log "Signed ${NESTED_COUNT} nested Mach-O binary(ies) in $(basename "${APP}")"
done

# ── Step 4: Re-sign outer .app (seals the now-signed nested binaries) ────
#
# Step 3.5 的 nested 签名会让外层密封失效，所以外层 .app 必须重签（inside-out
# 顺序：先内后外）。不加 --deep —— nested 已单独签好；.bun-tmp/ 已清理，密封一致。
for APP in "${APPS[@]}"; do
  log "Re-signing outer bundle: ${APP}"
  codesign --force --options runtime --timestamp \
    --entitlements "${ENTITLEMENTS}" \
    --sign "${IMPORTED_IDENTITY}" "${APP}" \
    || fail 3 "codesign failed for ${APP}"
  codesign --verify --strict --deep --verbose=2 "${APP}" \
    || fail 3 "codesign verify failed after re-sign for ${APP}"
done

# Safety net: ensure every Mach-O inside Contents/Resources/ is Developer-ID
# signed before we spend any time rebuilding .dmg or submitting to Apple.
for APP in "${APPS[@]}"; do
  verify_inner_developer_id "${APP}"
done

# ── Step 4.5: Derive the .dmg + the updater tarball from the .app ─────
#
# ⛔ NEVER call `tauri bundle` (or any other tauri-bundler invocation)
#    from this script.
#
# Every tauri-bundler run re-creates `bundle/macos/<App>.app` from the
# compiled binary + the `bundle.resources` sources:
#   - the main executable comes back with the *linker's* ad-hoc signature
#     — no Developer ID, no hardened runtime, no secure timestamp;
#   - the nested Mach-O (bun / python / *.node / esbuild) come back as
#     byte-identical copies of the working-tree sources ⇒ unsigned.
# Both are instant Apple rejections.
#
# Measured on the 2026-10-27 arm64 build: the .app inside the submitted
# zip had `Signature=adhoc` / `TeamIdentifier=not set`, and Apple rejected
# submission f5f4bef7-2dc4-4d7c-b466-2c0bf825eeee with:
#   "The signature of the binary is invalid."
#   "The signature does not include a secure timestamp."
#   "The executable does not have the hardened runtime enabled."
#   "The binary is not signed with a valid Developer ID certificate."  (bin/bun)
#
# The old comment in this file claimed that listing `app` in
# `--bundles app dmg` makes tauri-bundler *reuse* the on-disk .app. That
# is only true for the dmg step's internal lookup; the `app` package type
# ALSO triggers the CLI-level app bundling, which re-creates the .app —
# i.e. the very thing that destroys our re-sign. Measured: the .app on
# disk after that run had no `_CodeSignature` at all.
#
# It ALSO regenerates `ClawDao.app.tar.gz` (bundle.createUpdaterArtifacts
# is true) WITHOUT re-signing it ⇒ the `.app.tar.gz.sig` goes stale ⇒
# every auto-update fails the signature check.
#
# What we do instead: every artifact that CONTAINS the app is derived
# from the notarized + stapled app, by hand, after Step 6.1:
#   - the .dmg           → the donor .dmg `tauri build` produced (it
#                          carries Tauri's Finder layout: `.DS_Store` +
#                          `.VolumeIcon.icns` + the `Applications`
#                          symlink) with the signed app swapped in, then
#                          re-imaged;
#   - the updater tarball → re-created from the signed app and re-signed
#                          with the same minisign key tauri used.
#
# ── Why the .dmg needs rebuilding at all ────────────────────────────
# `tauri build` creates the .dmg BEFORE we sign the .app, so the .dmg
# wraps the OLD (ad-hoc-signed, inner binaries unsigned) .app. Even
# after we re-sign the .app on disk, the .dmg still references the old
# version, and Apple notarization rejects it with errors like:
#   "The signature of the binary is invalid."
#   "The executable does not have the hardened runtime enabled."
# So the .dmg has to be rebuilt from the re-signed .app.
#
# ── Why we EDIT the donor .dmg (and no longer `hdiutil create -srcfolder`) ─
# Tauri's dmg step hands off to bundle_dmg.sh, which drives Finder to
# stamp the volume's window layout into the image via osascript
# (bounds 660×400, icon size 96, app at 180,170 / Applications at
# 480,170 — the DmgConfig defaults, since tauri.conf.json sets no
# `bundle.macOS.dmg` at all) and then waits for Finder to flush
# `.DS_Store` before detaching. That `.DS_Store` is the whole trick:
# it is what makes a mounted volume re-open with the same window.
#
# A bare `hdiutil create -srcfolder` produces identical *contents*
# (same .app + same `Applications -> /Applications` symlink) but none
# of that metadata — Finder falls back to its own default window with
# small top-left icons. That was the shipped `yarn release` look, while
# `yarn build` (no --notarization → this step never runs) kept Tauri's
# layout. Verified on 2026-10-18 by mounting
# release/1.0.32/ClawDao_1.0.32_aarch64.dmg: volume root holds only
# `Applications` + `ClawDao.app`, with NO `.DS_Store` and NO
# `.background/`.
#
# ⇒ We take the donor .dmg `tauri build` produced, mount it read-write,
#   swap the unsigned app for the signed one, and re-compress the SAME
#   volume. Same layout as Tauri's, but the app inside is the notarized one.
#
# ⭐⭐⭐ 2026-12-14 —— 真机事故：旧实现（复制 donor 布局到 staging →
#   `hdiutil create -srcfolder` 重新成像）在 x64 公证构建里必炸，而且
#   **把错误吞了**：
#
#     [notarize-macos] ERROR: 3 failed to rebuild
#       target/x86_64-apple-darwin/release/bundle/dmg/ClawDao_1.0.39_x64.dmg
#       from the signed .app
#
#   ——只有这一行。旧实现的 `hdiutil create ... >/dev/null 2>&1` 把
#   hdiutil 的原文（唯一能说明真因的东西）丢掉了，排查只能靠猜。
#
#   本机复现（2026-12-14，同一台机器）：`hdiutil create -srcfolder <任意目录>`
#   直接失败，加 `-verbose` 才看见真因：
#     newfs_apfs: /dev/rdisk4s1: Operation not permitted   （默认 FS = APFS）
#     newfs_hfs:  cannot create filesystem on /dev/rdisk4s1:
#                 Operation not permitted                  （显式 -fs HFS+ 也一样）
#   ⇒ `hdiutil create -srcfolder` 的内部是先 newfs 一个新设备、再往里拷；
#   **给 raw device 建文件系统**这一步在受限环境（沙箱化的构建 / CI）里会被
#   拒。跟 app 内容、磁盘空间、签名都无关。
#
#   ⛔ 所以本脚本里**不再出现任何 `hdiutil create` / newfs**。改成：
#     donor .dmg → UDRW 可写副本 → attach -readwrite → 换掉 .app →
#     干净 detach → convert 回 UDZO
#   全链路只有 convert / attach / detach / ditto（用户态解压 + 内核挂载，
#   不需要格式化任何设备），产物的卷**就是 tauri 自己 newfs 出来的那个
#   HFS+ 卷**：分配块 4096、.DS_Store、.VolumeIcon.icns、`Applications`
#   软链、卷级 FinderInfo（自定义图标）全部原样，只换里面的 .app。
#
#   实测（同一个 x64 1.0.39 donor）：convert UDZO→UDRW 0.2s / attach 1s /
#   ditto 覆盖 .app 1s / detach + UDRW→UDZO 4.6s；产物 **55,967,566 B**
#   （donor 55,802,685 B，差值是 Developer ID 签名 + stapled ticket）。
#   产物校验全绿：`codesign --verify --strict --deep` ✅、
#   `spctl --assess` = "accepted, source=Notarized Developer ID" ✅、
#   `xcrun stapler validate` ✅。
#
#   ⚠️ 另一条**被否掉**的路：`hdiutil makehybrid -hfs`（tauri-bundler 的
#   `--sandbox-safe` 分支用它）。它确实不格式化设备、能在沙箱里跑通，但会给
#   镜像里**几乎每个文件**写一条 HFS FinderInfo ⇒ 挂载后文件全带
#   `com.apple.FinderInfo` xattr ⇒ `codesign --verify --strict --deep` 报
#   `file with invalid attached data: Disallowed xattr com.apple.FinderInfo`
#   并 **exit 1**（实测：抽 300 个文件，300 个都带）。公证服务跑的就是 strict
#   校验 ⇒ 不能拿它交产物。（加 `-imagekey zlib-level=9` 只是把体积从
#   61,560,722 B 压回 55,712,936 B，跟 xattr 问题无关。）
#
# NOTE on the drag arrow: a background bitmap only appears if
# `bundle.macOS.dmg.background` is configured, and this repo does NOT
# configure one — so Tauri renders no arrow either. If an arrow shows up
# in a `yarn build` dmg, it is not coming from bundle_dmg.sh; add
# `bundle.macOS.dmg.background` to tauri.conf.json to get one, and both
# paths will then render it identically.

# Rebuild a .dmg from the signed .app, keeping Tauri's Finder layout.
#
# $1 = the .dmg to rebuild (the donor: the one `tauri build` produced).
#      Rebuilt IN PLACE — the same path is both the layout donor and the
#      output (that is how the script uses it: the .dmg tauri produced is
#      replaced by one holding the notarized app).
# $2 = the signed .app to embed
# $3 = the app's name inside the volume (= its basename without ".app").
#      ⚠️ It is NOT the volume name any more: the volume keeps the donor's
#      own name (and its newfs'd HFS+ metadata) because we edit that volume
#      instead of creating a new one.
rebuild_dmg_from_signed_app() {
  local DMG="$1"
  local APP_PATH="$2"
  local APP_NAME="$3"
  local WORK_DIR MOUNT_DIR TMP_RW TMP_DMG OUT

  # Every temp lives in one dir so that ANY failure path can drop the whole
  # thing (`rm -rf "${WORK_DIR}"`). Kept out of the bundle dir on purpose:
  # a failed run must not leave a 180 MB rw image next to the release dmg.
  WORK_DIR="$(mktemp -d -t clawdao-dmg-rebuild-XXXXXX)"
  MOUNT_DIR="${WORK_DIR}/mnt"
  TMP_RW="${WORK_DIR}/rw.dmg"
  TMP_DMG="${WORK_DIR}/rebuilt.dmg"
  mkdir -p "${MOUNT_DIR}"

  # 1) Donor UDZO → UDRW writable copy.
  #    `hdiutil convert` only decompresses into a user-space file — it does
  #    NOT format any device (that is exactly what used to blow up, see the
  #    incident note above).
  if ! OUT="$(hdiutil convert -format UDRW -o "${TMP_RW}" "${DMG}" 2>&1)"; then
    echo "${OUT}" >&2
    rm -rf "${WORK_DIR}"
    fail 3 "failed to convert ${DMG} into a writable image (hdiutil output above)"
  fi

  # 2) Mount the writable copy. `-mountpoint` (NOT `-mountrandom`, which
  #    `hdiutil attach` does not accept) mounts at a path we control, so a
  #    volume named "ClawDao" that is already mounted elsewhere can't
  #    collide with us.
  if ! OUT="$(hdiutil attach -nobrowse -noautoopen -readwrite -noverify \
    -mountpoint "${MOUNT_DIR}" "${TMP_RW}" 2>&1)"; then
    echo "${OUT}" >&2
    rm -rf "${WORK_DIR}"
    fail 3 "failed to mount the writable donor image for ${DMG} (hdiutil output above)"
  fi

  if [[ -f "${MOUNT_DIR}/.DS_Store" ]]; then
    log "    ✓ keeping Tauri's Finder layout (.DS_Store + volume icon) from the donor .dmg"
  else
    log "    ⚠ the donor .dmg carries no .DS_Store — the rebuilt .dmg uses Finder's default window"
  fi

  # 3) Swap the (tauri-built, ad-hoc-signed) app for the signed one.
  #    ditto (not cp -R) preserves the code signature AND the stapled
  #    notarization ticket (xattrs).
  rm -rf "${MOUNT_DIR}/${APP_NAME}.app"
  if ! OUT="$(ditto "${APP_PATH}" "${MOUNT_DIR}/${APP_NAME}.app" 2>&1)"; then
    echo "${OUT}" >&2
    hdiutil detach "${MOUNT_DIR}" >/dev/null 2>&1 || hdiutil detach -force "${MOUNT_DIR}" >/dev/null 2>&1 || true
    rm -rf "${WORK_DIR}"
    fail 3 "failed to stage the signed app into ${DMG} (ditto output above)"
  fi

  # 4) The drag-to-Applications symlink (the donor usually provides it).
  if [[ ! -e "${MOUNT_DIR}/Applications" ]]; then
    ln -s /Applications "${MOUNT_DIR}/Applications"
  fi

  # 5) Drop the bookkeeping dirs the read-write mount just created. Tauri's
  #    own image has neither, and an installer volume has no use for them.
  #    Best effort: fseventsd may re-create them right before detach.
  rm -rf "${MOUNT_DIR}/.fseventsd" "${MOUNT_DIR}/.Spotlight-V100" || true

  # 6) Detach — must succeed before re-compressing: `hdiutil convert` reads
  #    the image file, so a still-mounted volume means we would compress a
  #    half-flushed (dirty HFS+) image.
  local DETACH_ATTEMPT=0
  while ! hdiutil detach "${MOUNT_DIR}" >/dev/null 2>&1; do
    DETACH_ATTEMPT=$((DETACH_ATTEMPT + 1))
    if [[ ${DETACH_ATTEMPT} -ge 3 ]]; then
      if ! OUT="$(hdiutil detach -force "${MOUNT_DIR}" 2>&1)"; then
        echo "${OUT}" >&2
        rm -rf "${WORK_DIR}"
        fail 3 "failed to detach ${MOUNT_DIR} — the donor image is still mounted (hdiutil detach -force failed too)"
      fi
      break
    fi
    sleep 2
  done

  # 7) Re-compress. UDZO = compressed read-only, same as Tauri's
  #    bundle_dmg.sh. `-imagekey zlib-level=9` matches the compression ratio
  #    of tauri's own artifact (default level costs ~10% of the shipped
  #    download: measured 61,560,722 B vs 55,712,936 B for 1.0.39 x64) —
  #    bundle_dmg.sh exposes the same knob as `--zlib-level=9`.
  if ! OUT="$(hdiutil convert -format UDZO -imagekey zlib-level=9 \
    -ov -o "${TMP_DMG}" "${TMP_RW}" 2>&1)"; then
    echo "${OUT}" >&2
    rm -rf "${WORK_DIR}"
    fail 3 "failed to compress the rebuilt image for ${DMG} (hdiutil output above)"
  fi

  mv -f "${TMP_DMG}" "${DMG}" || {
    rm -rf "${WORK_DIR}"
    fail 3 "failed to move ${TMP_DMG} over ${DMG}"
  }
  rm -rf "${WORK_DIR}"
  log "    ✓ rebuilt ${DMG} from the signed .app"
}

# Rebuild the updater tarball from the notarized .app and re-sign it.
#
# `tauri build` emits `<App>.app.tar.gz` + `<App>.app.tar.gz.sig` next to
# the .app — the artifact the in-app updater downloads. It is created
# from the app as it was DURING the build, i.e. BEFORE this script signed
# and notarized it. Shipping it as-is means every auto-update installs
# an un-notarized app ⇒ Gatekeeper blocks the update ("cannot be opened
# because the developer cannot be verified").
#
# Fix: re-create the tarball from the notarized + stapled app and
# re-sign it with the same minisign key tauri used
# (TAURI_SIGNING_PRIVATE_KEY, injected by load-updater-key.mjs →
# build-mac.mjs → this script).
#
# $1 = the notarized .app
# $2 = the app name (basename without the .app extension)
rebuild_updater_tarball() {
  local APP_PATH="$1"
  local APP_NAME="$2"
  local TARBALL SIG MACOS_DIR TMP_TARBALL KEY_FILE SIG_RAW MINISIGN_BIN PASSWORD

  MACOS_DIR="$(dirname "${APP_PATH}")"
  TARBALL="${MACOS_DIR}/${APP_NAME}.app.tar.gz"
  SIG="${TARBALL}.sig"

  if [[ ! -f "${TARBALL}" ]]; then
    log "  ⚠ no updater tarball at ${TARBALL} — skipping rebuild"
    return 0
  fi
  if [[ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]]; then
    log "  ⚠ TAURI_SIGNING_PRIVATE_KEY is not set — keeping the build-time updater tarball"
    log "    ⚠ it holds the pre-notarization app ⇒ in-app updates would install an un-notarized app"
    return 0
  fi

  # Same layout tauri-bundler uses: the .app at the tarball root.
  #
  # ⭐⭐⭐ 2026-11-13 —— **必须禁用 macOS 的 AppleDouble 元数据（`._*`）**。
  #
  #   现场（用户实测，1.0.33 → 1.0.34 自动更新 100% 失败）：
  #     download/install failed: failed to unpack `._ClawDao.app`
  #       into `/var/folders/…/T/tauri_updated_appXXXX`
  #
  #   根因链（逐条实测，非推测）：
  #   1. macOS 自带的 **bsdtar** 默认会把 xattr / 资源叉元数据打成
  #      `._<name>` 条目 ⇒ 我们这个 tar 里有 **2483 个** `._*` 条目，
  #      而**第一条**就是 `._ClawDao.app`。
  #   2. tauri-plugin-updater 2.10.1 的 macOS 解包逻辑是
  #      `entry.path()?.iter().skip(1)` —— 本意是**剥掉顶层 `<App>.app/`**
  #      （因为最后要把解包目录整体 rename 成 `/Applications/<App>.app`）。
  #   3. `._ClawDao.app` 的 path **只有 1 个分量** ⇒ `skip(1)` 把唯一分量
  #      也吃掉 ⇒ `extraction_path` 落到**临时目录本身**（是目录，不是文件）
  #      ⇒ tar crate 的 `Entry::unpack` 无法把文件写进目录
  #      ⇒ **报 "failed to unpack"**。
  #   ⇒ 与网络、签名、磁盘空间**全都无关** ⇒ 只要是这个 tar 打的包，
  #     macOS 用户自动更新**必炸**（1.0.33 / 1.0.34 的 tar 结构完全相同）。
  #
  #   `COPYFILE_DISABLE=1` 是 macOS 官方开关（等价 bsdtar 的
  #   `--no-mac-metadata`）⇒ 产物里不再有任何 `._*` 条目。
  #   ⚠️ 顺带修正上面那句注释：tauri-bundler 实际打的是 `./<App>.app/…`
  #   （带 `./` 前缀），我们这里打的是 `<App>.app/…`（无前缀）——
  #   **后者才与插件的 `skip(1)` 语义匹配**（剥掉顶层后 `<tmp>/Contents/…`
  #   ⇒ rename 后正好是 `/Applications/<App>.app/Contents/…`）。
  #   ⇒ **不要**改成带 `./` 前缀的形态。
  TMP_TARBALL="${TARBALL}.new"
  rm -f "${TMP_TARBALL}"
  COPYFILE_DISABLE=1 tar -czf "${TMP_TARBALL}" -C "${MACOS_DIR}" "${APP_NAME}.app" \
    || fail 3 "failed to re-create the updater tarball ${TARBALL}"

  # ⭐⭐⭐ **打包后立刻自检**（坏产物绝不能流出去）。
  #   ⚠️ **不能用 `tar -tzf` 检查**：macOS 自带的 bsdtar 把 AppleDouble 条目
  #   当作 **xattr** 处理 ⇒ **`tar -tzf` 根本看不见它们** ⇒ 用它检查等于
  #   **没检查**（本仓实测踩过：守卫恒绿、变异直接漏过）。
  #   ⇒ 改用 `scripts/ci/check-updater-tarball.py`（python 的 tarfile 按标准
  #   读头，能看见），且判据直接对齐插件的解包语义：
  #   ① 无 `._*` 条目 ② 每个文件条目 path 分量数 ≥ 2 ③ 首条目是 `<App>.app/`。
  if ! command -v python3 >/dev/null 2>&1; then
    fail 3 "python3 is required to verify the updater tarball structure"
  fi
  if ! python3 "${SCRIPT_DIR}/check-updater-tarball.py" "${TMP_TARBALL}"; then
    fail 3 "updater tarball ${TMP_TARBALL} cannot be unpacked by the Tauri updater (see the errors above)"
  fi

  mv -f "${TMP_TARBALL}" "${TARBALL}"

  # Re-sign with minisign. TAURI_SIGNING_PRIVATE_KEY is the base64 of the
  # minisign secret key file (Tauri base64-decodes it once internally);
  # minisign wants the decoded text on disk.
  MINISIGN_BIN="$(command -v minisign || true)"
  if [[ -z "${MINISIGN_BIN}" ]]; then
    log "  ⚠ minisign not found — the updater tarball was rebuilt but NOT re-signed"
    log "    ⚠ the stale .sig no longer matches it ⇒ in-app updates would fail the signature check"
    return 0
  fi
  KEY_FILE="${TEMP_DIR}/updater-secret.key"
  printf '%s' "${TAURI_SIGNING_PRIVATE_KEY}" | base64 --decode > "${KEY_FILE}" 2>/dev/null \
    || { log "  ⚠ could not decode TAURI_SIGNING_PRIVATE_KEY — tarball left unsigned"; return 0; }
  chmod 600 "${KEY_FILE}"

  SIG_RAW="${TEMP_DIR}/updater-tarball.minisig"
  PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  # -W reads the passphrase from stdin (empty ⇒ EOF ⇒ unencrypted key).
  # `|| true` — a failed sign must NOT abort the run under `set -e`; we
  # check the output file right below and report it properly.
  if [[ -n "${PASSWORD}" ]]; then
    printf '%s\n' "${PASSWORD}" | "${MINISIGN_BIN}" -S -s "${KEY_FILE}" -m "${TARBALL}" \
      -W -t "file:${APP_NAME}.app.tar.gz" -x "${SIG_RAW}" >/dev/null 2>&1 || true
  else
    "${MINISIGN_BIN}" -S -s "${KEY_FILE}" -m "${TARBALL}" \
      -t "file:${APP_NAME}.app.tar.gz" -x "${SIG_RAW}" >/dev/null 2>&1 || true
  fi
  if [[ ! -s "${SIG_RAW}" ]]; then
    log "  ⚠ minisign failed — the updater tarball was rebuilt but NOT re-signed"
    log "    ⚠ the stale .sig no longer matches it ⇒ in-app updates would fail the signature check"
    return 0
  fi

  # ⭐⭐⭐ 2026-11-13 —— 写**明文** minisig 文件，**不是** base64 单行。
  #
  #   旧写法（`base64 < SIG_RAW | tr -d '\n' > SIG`）的注释声称
  #   「Tauri bundler 写的就是 base64」—— **那是错的**：
  #     · Tauri bundler 写的是**明文** 4~5 行的 minisig 文件；
  #     · generate-manifest.mjs 的 readSignature() 读的是 `.sig` 文件的
  #       **内容**再 base64 编码进清单 ⇒ 它期望的输入就是明文；
  #     · 线上清单的 `signature` 字段解码一次即明文 minisig（实测）。
  #   ⇒ 若这里写 base64 单行，清单里就会变成**双重 base64**
  #     ⇒ tauri-plugin-updater 验签必然失败 ⇒ 自动更新全挂。
  #
  #   当前 CI 里 `generate-manifest --sign` 会重新签名并覆盖本文件，
  #   所以线上侥幸没出事；但只要有人跳过 --sign（只跑 upload-release），
  #   或者将来 readSignature() 改成「已存在就不重签」，就会炸。
  #   ⇒ 统一写成明文：与 Tauri bundler 逐字一致，minisign -V 也能直接验。
  cp -f "${SIG_RAW}" "${SIG}.new" || true
  mv -f "${SIG}.new" "${SIG}"
  log "  ✓ rebuilt + re-signed the updater tarball (${APP_NAME}.app.tar.gz)"
}

# ── Step 5: Configure notarytool credentials ────────────────────
#
# Two auth modes, API key preferred:
#
#   A) App Store Connect API key (recommended for CI):
#      APPLE_API_KEY_P8     — .p8 key content (NOT a path; the script
#                             writes it to a temp file — GitHub secrets
#                             can't reference files)
#      APPLE_API_KEY_ID     — the key's 10-char ID
#      APPLE_API_KEY_ISSUER — the Issuer ID (UUID) from ASC
#      Why: notarytool's apple-id/app-specific-password auth goes through
#      appleid.apple.com, which rejects GitHub Actions datacenter IPs
#      (4 consecutive v1.0.41 CI rounds got 401 "Invalid credentials"
#      with credentials that validate fine locally). The API key path is
#      JWT-based and has no such IP filtering.
#
#   B) Apple ID + app-specific password (local / interactive):
#      APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID — as before
#
# Force the credentials into the same temp keychain that holds the .p12
# cert (Step 2). Without --keychain, `notarytool store-credentials`
# writes to whichever keychain is "default" on this host — usually
# login.keychain, but on CI runners or when the user's login keychain is
# locked it can land in System.keychain or silently fail. Then
# `notarytool submit --keychain-profile X` looks in the search list and
# doesn't find the profile, exiting with:
#   "Error: No Keychain password item found for profile: notary-..."
# which aborts the whole notarization. Pinning both store and submit
# to the temp keychain makes the flow self-contained — no dependency on
# the host's login keychain state, and the temp keychain is already in
# the search list (Step 2 adds it).
if [[ -n "${APPLE_API_KEY_P8:-}" && -n "${APPLE_API_KEY_ID:-}" && -n "${APPLE_API_KEY_ISSUER:-}" ]]; then
  log "Using App Store Connect API key auth (key-id ${APPLE_API_KEY_ID})"
  P8_FILE="${TEMP_DIR}/notary-api-key.p8"
  # printf '%s' to avoid appending a stray newline; .p8 content is multi-line.
  printf '%s' "${APPLE_API_KEY_P8}" > "${P8_FILE}"
  xcrun notarytool store-credentials "${NOTARY_PROFILE}" \
    --key "${P8_FILE}" \
    --key-id "${APPLE_API_KEY_ID}" \
    --issuer "${APPLE_API_KEY_ISSUER}" \
    --keychain "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
    || fail 4 "Failed to store notarytool credentials (API key mode)"
  rm -f "${P8_FILE}"
else
  log "Using Apple ID + app-specific password auth (fallback; API key env not set)"
  xcrun notarytool store-credentials "${NOTARY_PROFILE}" \
    --apple-id "${APPLE_ID}" \
    --password "${APPLE_APP_SPECIFIC_PASSWORD}" \
    --team-id "${APPLE_TEAM_ID}" \
    --keychain "${TEMP_DIR}/${TEMP_KEYCHAIN}" \
    || fail 4 "Failed to store notarytool credentials"
fi

# ── Step 6: Submit, wait, staple ────────────────────────────────

submit_and_staple() {
  local ARTIFACT="$1"

  # `.app` bundles must be wrapped in a `.zip` before `notarytool submit`
  # accepts them — Apple's notary API rejects raw directories with
  # "must be a zip archive (.zip), flat installer package (.pkg), or
  # UDIF disk image (.dmg)". The zip is just transport: once the ticket
  # is issued, we staple it to the original `.app` (the ticket is for
  # the contents, not the zip wrapper). `.dmg` files go through as-is.
  local SUBMISSION_ARTIFACT="${ARTIFACT}"
  local ZIP_PATH=""
  if [[ "${ARTIFACT}" == *.app ]]; then
    log "Zipping $(basename "${ARTIFACT}") for notarytool"
    ZIP_PATH="${ARTIFACT%.app}.zip"
    # .bun-tmp/ 已在 Step 3 的 clean_bun_tmp() 中统一清理（在 verify 之前），
    # 此处不再重复删除。见上方 clean_bun_tmp()。
    if ! ditto -c -k --sequesterRsrc --keepParent "${ARTIFACT}" "${ZIP_PATH}"; then
      fail 4 "Failed to zip ${ARTIFACT}"
    fi
    SUBMISSION_ARTIFACT="${ZIP_PATH}"
  fi

  log "Submitting $(basename "${SUBMISSION_ARTIFACT}") to notarytool (no --wait; we'll poll)"
  # Don't use `--wait`: when Apple's CloudKit backlog is congested,
  # `notarytool submit --wait` can block for 60+ min until Apple returns
  # a verdict, and the outer `yarn build` execSync timeout then kills
  # the whole notarization chain (spawnSync ETIMEDOUT). Instead:
  #   1. Submit without --wait — returns immediately with a submission id.
  #   2. Poll `notarytool info <id>` with exponential-ish backoff for up
  #      to 30 min (60 × 30s). Visible progress each tick.
  #   3. On Accepted → staple (which already has its own 5-min retry
  #      loop for the CloudKit eventual-consistency race).
  #   4. On Invalid/Rejected → fail fast with the log pointer, so the
  #      user knows immediately rather than waiting 30 min for nothing.
  local SUBMISSION_OUTPUT
  SUBMISSION_OUTPUT="$(xcrun notarytool submit "${SUBMISSION_ARTIFACT}" \
    --keychain-profile "${NOTARY_PROFILE}" \
    --keychain "${TEMP_DIR}/${TEMP_KEYCHAIN}" 2>&1)" \
    || {
      echo "${SUBMISSION_OUTPUT}" >&2
      rm -f "${ZIP_PATH}"
      fail 4 "notarytool submit failed for ${ARTIFACT}"
    }
  echo "${SUBMISSION_OUTPUT}"

  local SUBMISSION_ID
  SUBMISSION_ID="$(echo "${SUBMISSION_OUTPUT}" | grep -oE 'id: [a-f0-9-]+' | head -1 | awk '{print $2}')"
  if [[ -z "${SUBMISSION_ID}" ]]; then
    rm -f "${ZIP_PATH}"
    fail 4 "notarytool submit succeeded but no submission id parsed from output. Raw output above."
  fi
  log "Submission id: ${SUBMISSION_ID} (poll: xcrun notarytool info ${SUBMISSION_ID} --keychain-profile ${NOTARY_PROFILE} --keychain ${TEMP_DIR}/${TEMP_KEYCHAIN})"

  # Poll for status. Polling budget: 60 × 30s = 30 min. Apple normally
  # returns within 1–5 min; the budget is to absorb CloudKit lag and
  # the rare multi-hour outage (Aug 2023 / Nov 2024 incidents).
  # Override via $NOTARY_POLL_MAX_ATTEMPTS for CI with stricter SLAs.
  local POLL_ATTEMPT=0
  local POLL_MAX="${NOTARY_POLL_MAX_ATTEMPTS:-60}"
  local POLL_STATUS=""
  while [[ ${POLL_ATTEMPT} -lt ${POLL_MAX} ]]; do
    POLL_ATTEMPT=$((POLL_ATTEMPT + 1))
    POLL_STATUS="$(xcrun notarytool info "${SUBMISSION_ID}" \
      --keychain-profile "${NOTARY_PROFILE}" \
      --keychain "${TEMP_DIR}/${TEMP_KEYCHAIN}" 2>&1)" || true

    if echo "${POLL_STATUS}" | grep -q "status: Accepted"; then
      log "  ✓ Accepted on poll attempt ${POLL_ATTEMPT}/${POLL_MAX}"
      break
    fi
    if echo "${POLL_STATUS}" | grep -qE "status: (Invalid|Rejected)"; then
      rm -f "${ZIP_PATH}"
      fail 4 "notarization REJECTED (status: $(echo "${POLL_STATUS}" | grep -oE 'status: [A-Za-z]+' | head -1 | awk '{print $2}')) for $(basename "${ARTIFACT}"). Run: xcrun notarytool log ${SUBMISSION_ID} --apple-id \"\$APPLE_ID\" --password \"\$APPLE_APP_SPECIFIC_PASSWORD\" --team-id \"\$APPLE_TEAM_ID\" — fix the reported binaries, then rebuild."
    fi

    # Backoff: 30s × attempt with a soft cap at 60s to keep the loop
    # bounded. Visible progress so a slow notarization doesn't read as
    # "hung" in the user's terminal.
    local POLL_SLEEP=$(( POLL_ATTEMPT < 10 ? 30 : 60 ))
    if (( POLL_ATTEMPT % 5 == 0 )); then
      # Show the raw status line every 5 attempts so the user can see
      # what's happening (In Progress / Accepted / etc.) without flooding.
      log "  ↻ polling ${POLL_ATTEMPT}/${POLL_MAX} ($(echo "${POLL_STATUS}" | grep -oE 'status: [A-Za-z]+' | head -1)) — sleeping ${POLL_SLEEP}s"
    fi
    sleep "${POLL_SLEEP}"
  done

  if ! echo "${POLL_STATUS}" | grep -q "status: Accepted"; then
    rm -f "${ZIP_PATH}"
    fail 4 "notarytool poll budget exhausted (${POLL_MAX} attempts × 30–60s = ~30 min) for ${SUBMISSION_ID}. Last status: $(echo "${POLL_STATUS}" | grep -oE 'status: [A-Za-z]+' | head -1). Apple is congested — retry later with: xcrun notarytool log ${SUBMISSION_ID} --apple-id \"\$APPLE_ID\" --password \"\$APPLE_APP_SPECIFIC_PASSWORD\" --team-id \"\$APPLE_TEAM_ID\""
  fi

  log "Stapling notarization ticket to $(basename "${ARTIFACT}")"
  # ponytail: Apple 把 ticket 落到 CloudKit 是 eventual consistent —
  # notarytool submit 已经成功，但 stapler 立刻去取可能拿到 "Record not found"。
  # 经验值 30s~5min 之内 ticket 会出现，重试到 5 分钟为止。
  #
  # ⭐⭐⭐ 2026-12-14 —— 装订循环必须能分清「两种失败」，否则会白等 5 分钟
  #   而且给出**错**的结论（真机事故，见 plan 192 §7）：
  #
  #     A. "Record not found" / ticket 还没同步   → 重试是有意义的（Apple 侧延迟）
  #     B. 产物**文件已经不存在**                → 重试毫无意义：不是 Apple 的问题，
  #        是有人（最常见的：并发跑的另一个构建的 clean）把 bundle 删了。
  #
  #   旧实现把 stapler 的输出 `2>/dev/null` 丢掉 + 一味重试 ⇒ B 也被当成 A：
  #   15×20s 之后报「Apple has no ticket for this bundle」，把「文件没了」
  #   这件真因彻底埋掉（我的 x64 构建就是这么被误导了 5 分钟）。
  #   ⇒ 现在：捕获输出；一旦 `! -e "${ARTIFACT}"` 立刻 fail 4 并说清原因。
  #
  #   两个 env 旋钮是为了让**行为级测试**能在秒级跑完这条重试链
  #   （与上面 notarytool 轮询的 NOTARY_POLL_MAX_ATTEMPTS 同一套做法）：
  #     STAPLE_MAX_ATTEMPTS            默认 15
  #     STAPLE_RETRY_SLEEP_SECONDS     默认 20（15×20s = 5 min）
  local STAPLE_ATTEMPTS=0
  local STAPLE_MAX="${STAPLE_MAX_ATTEMPTS:-15}"
  local STAPLE_SLEEP="${STAPLE_RETRY_SLEEP_SECONDS:-20}"
  local STAPLE_OUT=""
  while :; do
    if STAPLE_OUT="$(xcrun stapler staple "${ARTIFACT}" 2>&1)"; then
      break
    fi
    if [[ ! -e "${ARTIFACT}" ]]; then
      echo "${STAPLE_OUT}" >&2
      rm -f "${ZIP_PATH}"
      fail 4 "${ARTIFACT} 在 notarytool 提交成功后消失了 —— 装订无从下手。这不是 Apple 的 ticket 延迟：通常是**另一个构建**同时跑了同一 arch（它会清掉 bundle 目录；macOS 侧没有 build lock），也可能是有人手动删了产物。确认没有第二个构建在跑，然后重跑本次构建。"
    fi
    STAPLE_ATTEMPTS=$((STAPLE_ATTEMPTS + 1))
    if [[ ${STAPLE_ATTEMPTS} -ge ${STAPLE_MAX} ]]; then
      # 兜底：staple 一直失败说明 CloudKit 这条 bundle 没 ticket，
      # 但 notarization 本身可能已经 Accepted — 用 spctl 做 online check 兜底。
      # online check 通过 = 用户安装时 macOS 联网向 Apple 拉 ticket，能正常用；
      # 只是 offline 环境会拦。仅警告，不 fail（仍可分发到有网的机器）。
      echo "${STAPLE_OUT}" >&2
      log "  ⚠ stapler retry exhausted (${STAPLE_MAX}×${STAPLE_SLEEP}s). Falling back to spctl online check..."
      if spctl --assess --type execute --verbose=2 "${ARTIFACT}" 2>&1 | grep -q "accepted"; then
        log "  ✓ spctl ACCEPTED — notarization valid, only offline Gatekeeper would complain. Continuing."
        log "    (To force a stapled ticket later, run: xcrun stapler staple '${ARTIFACT}')"
        break
      else
        rm -f "${ZIP_PATH}"
        fail 4 "stapler failed AND spctl rejected — Apple has no ticket for this bundle. Check 'xcrun notarytool log ${SUBMISSION_ID:-<id>}' — submission may have been rejected after 'Accepted' was reported (e.g. hardended runtime / inner-binary issue)."
      fi
    fi
    log "  ↻ stapler retry ${STAPLE_ATTEMPTS}/${STAPLE_MAX} (Apple CloudKit ticket not propagated yet, waiting ${STAPLE_SLEEP}s...)"
    sleep "${STAPLE_SLEEP}"
  done

  # Cleanup the temporary .zip we created (if any)
  rm -f "${ZIP_PATH}"
}

# ── Step 6.1: Notarize + staple the .app FIRST ─────────────────────
#
# Order matters: every artifact that CONTAINS the app (the .dmg, the
# updater tarball) must be derived from the notarized + stapled app.
# Deriving them earlier would ship a pre-notarization copy — the .dmg
# would embed an unsigned app and the updater would install one.
for APP in "${APPS[@]}"; do
  submit_and_staple "${APP}"
done

# ── Step 6.2: Derive the .dmg + the updater tarball from it ───────
if [[ ${#APPS[@]} -gt 0 ]]; then
  PRIMARY_APP="${APPS[0]}"
  PRIMARY_APP_NAME="$(basename "${PRIMARY_APP}" .app)"
  log "Deriving .dmg + updater tarball from the notarized ${PRIMARY_APP_NAME}.app"
  for DMG in "${DMGS[@]}"; do
    rebuild_dmg_from_signed_app "${DMG}" "${PRIMARY_APP}" "${PRIMARY_APP_NAME}"
  done
  rebuild_updater_tarball "${PRIMARY_APP}" "${PRIMARY_APP_NAME}"
fi

# ── Step 6.3: Sign the rebuilt .dmg ───────────────────────────────
#
# A freshly-built .dmg (a plain UDIF from `hdiutil convert`, no
# _CodeSignature inside) has NO signature at all
# (verified by `codesign -dv` returning "code object is not signed at
# all"). Apple notarization requires the .dmg to be signed with the
# same Developer ID + hardened runtime as the .app inside it;
# otherwise the submit succeeds but the resulting ticket is rejected
# at staple time with `spctl --assess "rejected source=no usable
# signature"`. Tauri's bundle_dmg.sh also doesn't sign the final
# .dmg (it only sets up the volume layout + icon), so we must do it
# here.
#
# Note: no `--entitlements` for the .dmg itself — entitlements only
# apply to executable Mach-O binaries. The .dmg's signing is purely
# for the seal that notarization attaches to.
log "Signing rebuilt .dmg with Developer ID + hardened runtime"
for DMG in "${DMGS[@]}"; do
  codesign --force --options runtime --timestamp \
    --sign "${IMPORTED_IDENTITY}" "${DMG}" \
    || fail 3 "codesign failed for ${DMG}"
  codesign --verify --strict --verbose=2 "${DMG}" \
    || fail 3 "codesign verify failed after re-sign for ${DMG}"
  log "  signed ${DMG}"
done

# ── Step 6.4: Notarize + staple the .dmg ──────────────────────────
for DMG in "${DMGS[@]}"; do
  submit_and_staple "${DMG}"
done

# ── Step 7: Validate ────────────────────────────────────────────

for APP in "${APPS[@]}"; do
  log "Validating ${APP} via spctl"
  spctl --assess --type execute --verbose=2 "${APP}" \
    || fail 5 "spctl validation failed for ${APP}"
  codesign --verify --strict --deep --verbose=2 "${APP}" \
    || fail 5 "codesign verification failed for ${APP}"
done

for DMG in "${DMGS[@]}"; do
  log "Validating ${DMG} via stapler"
  xcrun stapler validate "${DMG}" \
    || fail 5 "stapler validate failed for ${DMG}"
done

log "✓ All bundles signed, notarized, stapled, and validated."
