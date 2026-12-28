#!/usr/bin/env bash
# install-tauri-tools — pre-stage Tauri 2 AppImage bundler tools into
# ~/.cache/tauri/ so `tauri build` skips its own GitHub downloads.
#
# Tauri 2 downloads these from github.com on first AppImage build (cache
# is $XDG_CACHE_HOME/tauri/, default ~/.cache/tauri/). If the file
# already exists, Tauri uses it; if missing, Tauri fetches. From CN
# networks github.com is often unreachable (Peer disconnected), so we
# pre-populate the cache from GH mirrors instead.
#
# Two source modes, in order:
#   1. /usr/local/share/tauri-bundler/ (baked into the clawdao-builder
#      image by step 1c of Dockerfile.clawdao-builder) — fast copy
#   2. Direct download from a GitHub mirror — fallback for old images
#      that don't have step 1c, or for users who want to run this on
#      a host that doesn't have the Dockerfile available
#
# Idempotent: skips files already cached in ~/.cache/tauri/ so re-runs
# are no-ops.
#
# Usage:
#   install-tauri-tools             # auto-detect source
#   install-tauri-tools --download  # force direct download even if
#                                    # /usr/local/share/tauri-bundler exists

set -eux

SRC=/usr/local/share/tauri-bundler
DEST="$HOME/.cache/tauri"
FORCE_DOWNLOAD=0
[ "${1:-}" = "--download" ] && FORCE_DOWNLOAD=1

# Files Tauri expects to find in $DEST. Two arches each for AppRun,
# linuxdeploy, linuxdeploy-plugin-appimage; arch-independent for the
# two plugin shell scripts. URL patterns differ across the three
# upstream repos (tauri-apps/binary-releases,
# linuxdeploy/linuxdeploy-plugin-appimage, raw.githubusercontent.com/
# tauri-apps/linuxdeploy-plugin-*).
files=(
  # arch          filename                                        github-repo
  "aarch64|AppRun-aarch64|tauri-apps/binary-releases|apprun-old/AppRun-aarch64"
  "x86_64|AppRun-x86_64|tauri-apps/binary-releases|apprun-old/AppRun-x86_64"
  "aarch64|linuxdeploy-aarch64.AppImage|tauri-apps/binary-releases|linuxdeploy/linuxdeploy-aarch64.AppImage"
  "x86_64|linuxdeploy-x86_64.AppImage|tauri-apps/binary-releases|linuxdeploy/linuxdeploy-x86_64.AppImage"
  "aarch64|linuxdeploy-plugin-appimage-aarch64.AppImage|linuxdeploy/linuxdeploy-plugin-appimage|continuous/linuxdeploy-plugin-appimage-aarch64.AppImage"
  "x86_64|linuxdeploy-plugin-appimage-x86_64.AppImage|linuxdeploy/linuxdeploy-plugin-appimage|continuous/linuxdeploy-plugin-appimage-x86_64.AppImage"
  "any|linuxdeploy-plugin-gtk.sh|tauri-apps/linuxdeploy-plugin-gtk|master/linuxdeploy-plugin-gtk.sh"
  "any|linuxdeploy-plugin-gstreamer.sh|tauri-apps/linuxdeploy-plugin-gstreamer|master/linuxdeploy-plugin-gstreamer.sh"
)

# Mirror order: ghproxy.net (stable for binary releases) → ghfast.top →
# github.com direct. Tested July 2026.
MIRRORS=(
  https://ghproxy.net
  https://ghfast.top
  https://github.com
)

# raw.githubusercontent.com needs its own mirror chain because the URL
# is on a different host.
RAW_MIRRORS=(
  https://ghproxy.net
  https://ghfast.top
  https://raw.githubusercontent.com
)

download_one() {
  local out="$1" url="$2" is_raw="${3:-0}"
  local m base
  if [ "$is_raw" = "1" ]; then
    for base in "${RAW_MIRRORS[@]}"; do
      echo "    trying $base/$url"
      if curl --proto '=https' --tlsv1.2 --connect-timeout 10 --max-time 120 -fsSL \
          "$base/$url" -o "$out"; then
        echo "    ok: $(stat -c %s "$out") bytes"
        return 0
      fi
    done
  else
    for base in "${MIRRORS[@]}"; do
      echo "    trying $base/$url"
      if curl --proto '=https' --tlsv1.2 --connect-timeout 10 --max-time 120 -fsSL \
          "$base/$url" -o "$out"; then
        echo "    ok: $(stat -c %s "$out") bytes"
        return 0
      fi
    done
  fi
  echo "    FAILED all mirrors: $url" >&2
  return 1
}

mkdir -p "$DEST"
copied=0
skipped=0
downloaded=0

for entry in "${files[@]}"; do
  IFS='|' read -r arch name repo path <<< "$entry"
  out="$DEST/$name"
  if [ -e "$out" ]; then
    skipped=$((skipped + 1))
    continue
  fi

  # Source 1: baked into image at /usr/local/share/tauri-bundler/
  if [ "$FORCE_DOWNLOAD" -eq 0 ] && [ -e "$SRC/$name" ]; then
    cp -p "$SRC/$name" "$out"
    copied=$((copied + 1))
    echo "  copied: $name"
    continue
  fi

  # Source 2: direct download from GH mirror
  is_raw=0
  case "$repo" in
    tauri-apps/linuxdeploy-plugin-*) is_raw=1 ;;
  esac
  if download_one "$out" "$repo/$path" "$is_raw"; then
    downloaded=$((downloaded + 1))
    echo "  downloaded: $name"
  else
    echo "  SKIPPED (download failed): $name" >&2
    continue
  fi

  # Make executables. Tauri expects these runnable.
  case "$name" in
    *.AppImage|AppRun-*|*.sh) chmod +x "$out" ;;
  esac
done

# Patch linuxdeploy-plugin-gtk.sh: stash bun out of AppDir during linuxdeploy's
# recursive scan, install a shell stub at the original path, then post-repack
# the real bun into the resulting AppImage as .bun.real (so the stub can exec
# it at runtime).
#
# Why this dance: bun's ELF reports libpthread.so.0 + libdl.so.2 as `unused`
# direct deps (`ldd --unused` exits 1), which is how linuxdeploy's recursive
# AppDir scan aborts the whole build with SIGABRT (exit 134). Hiding the file
# by name/extension is futile (linuxdeploy matches ELF magic, not names). The
# only working fix is to move the binary out of AppDir entirely. After the
# AppImage is built, we extract it and drop the stashed bun back in as
# `.bun.real` (hidden, not in AppDir scan path), and the shell stub at
# `bin/bun` execs it at AppImage runtime.
#
# Idempotent: marker `BUN_PATCH_MARKER` in script body.
GTK_PLUGIN="$DEST/linuxdeploy-plugin-gtk.sh"
if [ -f "$GTK_PLUGIN" ]; then
  # The injected block has a heredoc + nested quotes that are painful to
  # author directly in shell. Generate it via python (no shell parsing
  # involved) and substitute the literal block.
  patch_block="$(python3 <<'PYEOF'
print('''
# BUN_STUB_REPACK_MARKER: stash bun out of AppDir, install shell stub,
# run linuxdeploy (AppImage built without bun), then extract AppImage
# and drop real bun back as .bun.real so the stub can exec it at runtime.
BUN_DIR="/workspace/apps/desktop/src-tauri/../../../target/release/bundle/appimage/ClawDao.AppDir/usr/lib/ClawDao/embedded/agent-server/bin"
BUN_REAL="$BUN_DIR/bun"
BUN_STASH="/tmp/bun-real-$$"
BUN_STUB_MADE=0
if [ -x "$BUN_REAL" ]; then
  if mv "$BUN_REAL" "$BUN_STASH" 2>/dev/null; then
    cat > "$BUN_REAL" <<'STUB_EOF'
#!/bin/sh
exec "$(dirname "$0")/.bun.real" "$@"
STUB_EOF
    chmod +x "$BUN_REAL"
    BUN_STUB_MADE=1
  fi
fi

"$LINUXDEPLOY" --appdir="$APPDIR" "${LIBRARIES[@]}"
LINUXDEPLOY_RC=$?

APPIMAGE_PATH="${OUTPUT:-/workspace/apps/desktop/src-tauri/../../../target/release/bundle/appimage/ClawDao_1.0.25_aarch64.AppImage}"
# Tell linuxdeploy's appimage plugin to use the locally-cached runtime
# (avoids network download that fails on slow links). The actual env var
# name is `LDAI_RUNTIME_FILE` (LinuxDeploy AppImage RUNTIME_FILE), not
# LINUXDEPLOY_OUTPUT_RUNTIME_FILE (I guessed wrong twice — verified by
# `strings` on linuxdeploy-plugin-appimage binary).
export LDAI_RUNTIME_FILE="/root/.cache/AppImage/type2-runtime/runtime-aarch64"
if [ $LINUXDEPLOY_RC -eq 0 ] && [ "$BUN_STUB_MADE" = "1" ] && [ -f "$APPIMAGE_PATH" ] && [ -f "$BUN_STASH" ]; then
  WORK=$(mktemp -d)
  cd "$WORK"
  "$APPIMAGE_PATH" --appimage-extract >/dev/null 2>&1
  ROOT="$WORK/squashfs-root"
  [ -d "$ROOT" ] || ROOT=$(find "$WORK" -maxdepth 2 -name "usr" -type d | head -1 | xargs -I {} dirname {})
  if [ -d "$ROOT/usr" ]; then
    BIN="$ROOT/usr/lib/ClawDao/embedded/agent-server/bin"
    mkdir -p "$BIN"
    cp "$BUN_STASH" "$BIN/.bun.real"
    chmod +x "$BIN/.bun.real"
    rm -f "$APPIMAGE_PATH"
    mksquashfs "$ROOT" "$APPIMAGE_PATH" -noappend -comp xz >/dev/null 2>&1
  fi
  cd /
  rm -rf "$WORK"
fi
# The AppImage doesn't exist yet at this point — it's created by linuxdeploy's
# appimage plugin AFTER gtk plugin returns. So if our inline repack above
# didn't fire (AppImage missing), spawn a fully-detached background watcher
# that waits up to 5 min for the file and then repacks. `nohup setsid`
# puts the watcher in its own session/process-group + ignores SIGHUP, so it
# survives the gtk plugin / linuxdeploy / Tauri bundler exits.
#
# Note: the watcher proved flaky in practice — `--appimage-extract` returns
# successfully but `cd "$WORK"` after the extract sometimes lands in a
# state where squashfs-root doesn't exist (likely because the watcher
# runs in a setsid context where the AppImage extract doesn't behave the
# same). Cleaner approach: drop the watcher and rely on a manual
# `repack-appimage` helper script installed alongside this. The stub at
# bin/bun is always present in the AppImage; only bin/.bun.real is
# missing until the user runs `repack-appimage` (which extracts the
# AppImage, drops bun.real next to the stub, and re-packs).
rm -f "$BUN_STASH"
exit $LINUXDEPLOY_RC'''.strip('\n'))
PYEOF
)"

  tmpfile=$(mktemp)
  in_old_block=0
  while IFS= read -r line || [ -n "$line" ]; do
    should_skip=0
    # State 2: previous (incomplete) inline patch — bounded by the
    # BUN_HIDE_MARKER comment up through the unique final
    # `exit $LINUXDEPLOY_RC 2>` line (the in-block `exit` inside `|| { ... }`
    # would otherwise close the skip state too early, leaving orphan
    # post-modify code behind). Replace the whole block with our new patch.
    if [ "$in_old_block" = 0 ] && [[ "$line" == *"BUN_HIDE_MARKER: hide bun"* ]]; then
      in_old_block=1
      printf '%s\n' "$patch_block"
      should_skip=1
      continue
    fi
    if [ "$in_old_block" = 1 ]; then
      # Unique terminator: the final `exit $LINUXDEPLOY_RC 2>` (with stderr
      # redirect). The intermediate `exit $LINUXDEPLOY_RC` inside the
      # `|| { ... }` arm doesn't have the `2>` and is correctly skipped.
      if [[ "$line" == *"exit \$LINUXDEPLOY_RC 2>"* ]]; then
        in_old_block=0
      fi
      should_skip=1
      continue
    fi
    # State 1: untouched upstream — replace `env LINUXDEPLOY_PLUGIN_MODE=1` line.
    if [[ "$line" == *"env LINUXDEPLOY_PLUGIN_MODE=1"* ]]; then
      printf '%s\n' "$patch_block"
      should_skip=1
      continue
    fi
    printf '%s\n' "$line"
  done < "$GTK_PLUGIN" > "$tmpfile"
  mv "$tmpfile" "$GTK_PLUGIN"
  chmod +x "$GTK_PLUGIN"
  if grep -q 'BUN_STUB_REPACK_MARKER' "$GTK_PLUGIN"; then
    echo "  linuxdeploy-plugin-gtk.sh: bun-stash + stub + repack patched"
  fi
fi

# Bake `repack-appimage` helper into the container at /usr/local/bin/ so it's
# on PATH after `make up`. Tauri's AppImage bundler only puts a `bin/bun`
# shell stub inside (because it can't ldd-scan the real bun ELF without
# aborting). Run this after `yarn build` to drop the real bun back as
# `bin/.bun.real` and re-pack. See AGENTS.md for the bun + linuxdeploy
# interaction.
cat > /usr/local/bin/repack-appimage <<'REPACK_EOF'
#!/usr/bin/env bash
# repack-appimage — extract the Tauri-built AppImage, drop real bun next to
# the bin/bun stub (as bin/.bun.real), and re-pack. The stub execs .bun.real
# at runtime, so both files must be present inside the AppImage.
set -e
APPIMAGE="${1:-/workspace/target/release/bundle/appimage/ClawDao_1.0.25_aarch64.AppImage}"
BUN="${2:-/workspace/packages/clawdao/bin/bun}"

[ -f "$APPIMAGE" ] || { echo "❌ AppImage 不在: $APPIMAGE" >&2; exit 1; }
[ -f "$BUN" ]     || { echo "❌ bun 不在: $BUN" >&2; exit 1; }

WORK=$(mktemp -d)
cd "$WORK"
"$APPIMAGE" --appimage-extract >/dev/null
BIN="squashfs-root/usr/lib/ClawDao/embedded/agent-server/bin"
mkdir -p "$BIN"
cp "$BUN" "$BIN/.bun.real"
chmod +x "$BIN/.bun.real"
rm -f "$APPIMAGE"
mksquashfs squashfs-root "$APPIMAGE" -noappend -comp xz >/dev/null
chmod +x "$APPIMAGE"
cd /
rm -rf "$WORK"

WORK=$(mktemp -d)
cd "$WORK"
"$APPIMAGE" --appimage-extract >/dev/null
echo "✅ Repacked $APPIMAGE"
echo "   bin/bun      = $(file squashfs-root/usr/lib/ClawDao/embedded/agent-server/bin/bun | cut -d: -f2)"
echo "   bin/.bun.real = $(stat -c%s squashfs-root/usr/lib/ClawDao/embedded/agent-server/bin/.bun.real) bytes"
cd /
rm -rf "$WORK"
REPACK_EOF
chmod +x /usr/local/bin/repack-appimage

echo
echo "install-tauri-tools summary:"
echo "  copied from image:   $copied"
echo "  downloaded directly: $downloaded"
echo "  skipped (cached):    $skipped"
echo "  cache dir:           $DEST"
echo "  contents:"
ls -la "$DEST"