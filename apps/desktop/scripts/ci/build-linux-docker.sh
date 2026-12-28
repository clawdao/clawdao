#!/usr/bin/env bash
# build-linux-docker.sh — Linux build inside a Docker container.
#
# Designed for Apple Silicon Mac (or any host without a native Linux
# toolchain). Replaces the WSL/VM path described in AGENTS.md v1.0.24+
# VM scheme, which only works on x86_64 Windows hosts.
#
# Run from macOS host (Docker Desktop required; OrbStack also works):
#
#   docker run -it --rm \
#     -v ~/Projects/clawdao:/workspace \
#     -w /workspace \
#     ubuntu:24.04 \
#     bash /workspace/apps/desktop/scripts/ci/build-linux-docker.sh
#
# Output (on the host, via bind mount):
#   <monorepo-root>/target/release/bundle/deb/*.deb
#   <monorepo-root>/target/release/bundle/appimage/*.AppImage
#
# Idempotent on a warm container cache; cold container takes ~25 min.

set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export CARGO_TERM_COLOR=never

banner() { printf "\n\033[1;36m=== %s ===\033[0m\n" "$1"; }
ok()     { printf "\033[1;32m✓ %s\033[0m\n" "$1"; }

# ── 1. system packages ─────────────────────────────────────────────
banner "1/7  System packages (apt)"
apt-get update
apt-get install -y --no-install-recommends \
  build-essential curl wget file ca-certificates unzip \
  libssl-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
  libxml2-utils libasound2-dev nsis squashfs-tools \
  git rsync minisign
# Tauri 2 webkit2gtk backend — 4.1 on Ubuntu 22.04+, 4.0 fallback.
if apt-cache show libwebkit2gtk-4.1-dev >/dev/null 2>&1; then
  apt-get install -y --no-install-recommends libwebkit2gtk-4.1-dev libxdo-dev
  ok "webkit2gtk-4.1 installed"
else
  apt-get install -y --no-install-recommends libwebkit2gtk-4.0-dev
  echo "⚠ using webkit2gtk-4.0 (Tauri 2 prefers 4.1)"
fi

# ── 2. Rust (rustup nightly — apt rustc 1.75 too old for edition2024) ─
banner "2/7  Rust (rustup nightly)"
if ! command -v cargo >/dev/null 2>&1; then
  # Try Tuna mirror first, then default rustup CDN.
  RUSTUP_MIRRORS=(
    "https://mirrors.tuna.tsinghua.edu.cn/rustup"
    "https://mirrors.ustc.edu.cn/rust-static"
    "https://mirrors.aliyun.com/rustup"
  )
  installed=0
  for mirror in "${RUSTUP_MIRRORS[@]}"; do
    echo "trying RUSTUP_DIST_SERVER=$mirror"
    if RUSTUP_DIST_SERVER="$mirror" \
       curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 180 -sSf \
         https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal --no-modify-path; then
      installed=1; break
    fi
  done
  if [[ $installed -eq 0 ]]; then
    curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 180 -sSf \
      https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal --no-modify-path
  fi
fi
# shellcheck disable=SC1091
source "$HOME/.cargo/env"
ok "$(rustc --version)"

# ── 3. Node 22 (via nvm) ───────────────────────────────────────────
banner "3/7  Node 22 (nvm)"
export NVM_DIR="$HOME/.nvm"
if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
fi
# shellcheck disable=SC1091
source "$NVM_DIR/nvm.sh"
nvm install 22
nvm use 22
nvm alias default 22
ok "node $(node --version)"

# ── 4. Cargo registry mirror (rsproxy.cn) ─────────────────────────
banner "4/7  Cargo mirror (rsproxy.cn)"
mkdir -p "$HOME/.cargo"
if ! grep -q '^\[source\.crates-io\]' "$HOME/.cargo/config.toml" 2>/dev/null; then
  cat >> "$HOME/.cargo/config.toml" <<'EOF'

# clawdao build: Cargo registry mirror (rsproxy.cn, sparse protocol)
[source.crates-io]
replace-with = 'rsproxy-sparse'
[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"
[registries.rsproxy]
index = "sparse+https://rsproxy.cn/index/"
EOF
  ok "rsproxy mirror configured"
else
  ok "rsproxy mirror already configured (skip)"
fi

# ── 5. yarn install ────────────────────────────────────────────────
banner "5/7  yarn install (2-5 min on warm cache)"
corepack enable
yarn --version
yarn install

# ── 6. tauri build ─────────────────────────────────────────────────
banner "6/7  yarn build:linux (15-30 min on Apple Silicon)"
# Bound peak memory for aws-lc-sys CMake compile. Apple Silicon
# Docker has 2-4 GB container default; -j2 keeps it sane.
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
export CMAKE_BUILD_PARALLEL_LEVEL="${CMAKE_BUILD_PARALLEL_LEVEL:-2}"
echo "CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS  CMAKE_BUILD_PARALLEL_LEVEL=$CMAKE_BUILD_PARALLEL_LEVEL"

if ! yarn build:linux 2>&1 | tee /tmp/clawdao-docker-build.log; then
  echo
  echo "✗ build failed. Last 80 lines of log:"
  tail -n 80 /tmp/clawdao-docker-build.log
  exit 1
fi
ok "yarn build:linux succeeded"

# ── 7. verify bundle ───────────────────────────────────────────────
banner "7/7  Verify bundle output"
# apps/desktop/src-tauri/.cargo/config.toml sets target-dir = "../../../target"
# so the bundle lands in <monorepo-root>/target/release/bundle/.
BUNDLE_BASE="/workspace/target/release/bundle"
if [[ ! -d "$BUNDLE_BASE" ]]; then
  echo "✗ bundle base dir missing: $BUNDLE_BASE"
  echo "  (build claimed success but produced nothing)"
  exit 1
fi

shopt -s nullglob
deb_files=( "$BUNDLE_BASE"/deb/*.deb )
appimage_files=( "$BUNDLE_BASE"/appimage/*.AppImage )
shopt -u nullglob

if [[ ${#deb_files[@]} -eq 0 && ${#appimage_files[@]} -eq 0 ]]; then
  echo "✗ no .deb or .AppImage in $BUNDLE_BASE"
  echo "  subdirs: $(ls "$BUNDLE_BASE")"
  exit 1
fi

echo
echo "Bundle output (visible on macOS host at the same paths):"
for f in "${deb_files[@]}" "${appimage_files[@]}"; do
  [[ -f "$f" ]] || continue
  size=$(stat -c %s "$f")
  sha=$(sha256sum "$f" | awk '{print $1}')
  printf "  %s\n    size=%d  sha256=%s\n" "$f" "$size" "$sha"
done
