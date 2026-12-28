#!/usr/bin/env bash
# Linux VM 一键引导脚本
#
# 在 Ubuntu 22.04 / 24.04 (或其他 Debian 系) 上装齐 ClawDao 桌面端
# 构建依赖。VM 必须是真文件系统（不要走主机共享文件夹 / NFS / 9P），
# 否则会撞到跟 Windows psf 同样的 reparse point 限制。
#
# 用法（在 VM 内）:
#   bash scripts/lib/vm-bootstrap.sh
#
# 完成后:
#   git clone <repo> /workspace/clawdao
#   cd /workspace/clawdao
#   yarn install
#   yarn build:linux
#
# 关联:
#   - docs/guides/multi-platform-vm-dev.md
#   - docs/adr/021-multi-platform-vm-dev.md

set -euo pipefail

# Prevent apt from prompting for tzdata / conffile / etc. mid-install.
# Setting it as an env var (rather than `env VAR=... apt-get`) is more
# robust when wrapping in `$SUDO apt-get install` — without `env`,
# the empty `$SUDO` would leave a bare `DEBIAN_FRONTEND=noninteractive`
# token that bash tries to execute as a command.
export DEBIAN_FRONTEND=noninteractive

# ── 0. sudo 检查 ──────────────────────────────────────────────────
if [[ $EUID -eq 0 ]]; then
  SUDO=""
else
  if ! command -v sudo >/dev/null 2>&1; then
    echo "[vm-bootstrap] 需要 sudo 来装系统包。请用 root 运行或先装 sudo。"
    exit 1
  fi
  SUDO="sudo"
fi

echo "[vm-bootstrap] ClawDao Linux VM 引导 (host=$(uname -a | cut -d' ' -f1-2))"

# ── 1. 系统包（Tauri 2 桌面 + 通用工具）──────────────────────────
echo "[vm-bootstrap] 1/4: 装系统包..."
$SUDO apt-get update
$SUDO apt-get install -y --no-install-recommends \
  build-essential \
  curl \
  wget \
  file \
  libssl-dev \
  libgtk-3-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  libxml2-utils \
  libasound2-dev \
  nsis \
  squashfs-tools \
  git \
  ca-certificates \
  unzip \
  # minisign: signs the updater manifest. Tauri 2 + ClawDao's
  # `bundle.createUpdaterArtifacts: true` flow requires it on the
  # build host. The Windows host uses the .exe at C:\Tools\minisign\
  # (per AGENTS.md); on Linux we install via apt.
  minisign \
  # rsync: build-linux-vm.mjs uses it to stage the project from
  # /mnt/c (Windows NTFS) to ~/projects/clawdao-linux-build (ext4)
  # before running the Tauri build. Without it the wrapper falls
  # back to cp -a which is much slower on incremental re-runs.
  rsync

# Tauri 2 webkit 后端（Ubuntu 22.04 / 24.04 用 webkit2gtk-4.1）
if apt-cache show libwebkit2gtk-4.1-dev >/dev/null 2>&1; then
  $SUDO apt-get install -y --no-install-recommends \
    libwebkit2gtk-4.1-dev \
    libxdo-dev
elif apt-cache show libwebkit2gtk-4.0-dev >/dev/null 2>&1; then
  echo "[vm-bootstrap] ⚠ 装了 webkit2gtk-4.0（Tauri 2 官方推荐 4.1，可能有兼容问题）"
  $SUDO apt-get install -y --no-install-recommends \
    libwebkit2gtk-4.0-dev
else
  echo "[vm-bootstrap] ✗ 找不到 webkit2gtk-* 包。请确认是 Ubuntu 22.04+ 或 Debian 12+。"
  exit 2
fi

# ── 2. Rust ──────────────────────────────────────────────────────
echo "[vm-bootstrap] 2/4: Rust..."

# ClawDao currently pulls in crates that require edition2024 (e.g. moxcms
# 0.8.1, image 0.25+), which only landed in stable as of Rust 1.85.
# Ubuntu 24.04's apt rustc is 1.75 — too old. We install rustup and
# default to **nightly** so Tauri builds always work; users can
# `rustup default stable` later if they want a non-rolling toolchain.
#
# China / restricted networks: the default rustup CDN
# (static.rust-lang.org) is often slow or connection-reset. Try the
# user's RUSTUP_DIST_SERVER first (manual override wins), then the
# built-in Tuna + USTC mirrors, then the default.
RUSTUP_MIRRORS=(
  "https://mirrors.tuna.tsinghua.edu.cn/rustup"
  "https://mirrors.ustc.edu.cn/rust-static"
  "https://mirrors.aliyun.com/rustup"
)

# Cargo registry mirror (rsproxy.cn). rustup gets installed from the
# mirrors above, but cargo itself still pulls crates from crates.io by
# default — and crates.io is unreachable / super-slow from many
# restricted networks, manifesting as:
#   "transfer too slow: failed to transfer more than 10 bytes in 30s"
# when fetching transitive deps like `web-sys` (pulled in by `cpal`).
# We append a registry-replacement block to ~/.cargo/config.toml so
# cargo uses rsproxy.cn's sparse mirror. Idempotent: if the user (or a
# previous bootstrap) already configured [source.crates-io], we skip.
configure_cargo_registry_mirror() {
  local cargo_config="$HOME/.cargo/config.toml"
  if [[ -f "$cargo_config" ]] && grep -q '^\[source\.crates-io\]' "$cargo_config"; then
    echo "[vm-bootstrap] ✓ Cargo registry 镜像已配置（跳过）"
    return 0
  fi
  mkdir -p "$(dirname "$cargo_config")"
  # Append (do not overwrite) so user-defined [net], [http], custom
  # [source.*] blocks above remain intact.
  cat >> "$cargo_config" <<'CARGO_CONFIG_EOF'

# clawdao-vm-bootstrap: Cargo registry mirror (rsproxy.cn, sparse protocol).
# Required when crates.io is unreachable / slow. Override or remove this
# block to fall back to the default crates.io. See:
#   https://doc.rust-lang.org/cargo/reference/source-replacement.html
[source.crates-io]
replace-with = 'rsproxy-sparse'

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"

[registries.rsproxy]
index = "sparse+https://rsproxy.cn/index/"
CARGO_CONFIG_EOF
  echo "[vm-bootstrap] ✓ Cargo registry 镜像已配置: rsproxy.cn (sparse)"
}

install_rustup() {
  local dist_server="$1"
  if [[ -n "$dist_server" ]]; then
    echo "[vm-bootstrap]   trying RUSTUP_DIST_SERVER=$dist_server"
    RUSTUP_DIST_SERVER="$dist_server" \
      curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 120 \
           -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal --no-modify-path \
      && return 0 || return 1
  else
    echo "[vm-bootstrap]   trying default static.rust-lang.org"
    curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 120 \
         -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal --no-modify-path \
      && return 0 || return 1
  fi
}

if ! command -v cargo >/dev/null 2>&1; then
  # No cargo at all — install rustup from scratch.
  if [[ -n "$RUSTUP_DIST_SERVER" ]]; then
    install_rustup "$RUSTUP_DIST_SERVER" || {
      echo "[vm-bootstrap] ✗ user RUSTUP_DIST_SERVER=$RUSTUP_DIST_SERVER failed"
      exit 3
    }
  else
    installed=0
    for mirror in "${RUSTUP_MIRRORS[@]}"; do
      if install_rustup "$mirror"; then installed=1; break; fi
    done
    if [[ $installed -eq 0 ]]; then
      echo "[vm-bootstrap] ✗ all rustup mirrors failed. Last: static.rust-lang.org"
      echo "[vm-bootstrap]   Fix: export RUSTUP_DIST_SERVER=https://your-mirror"
      exit 3
    fi
  fi
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
  if ! command -v cargo >/dev/null 2>&1; then
    echo "[vm-bootstrap] ✗ rustup install completed but cargo still not found"
    exit 3
  fi
  echo "[vm-bootstrap] Rust 安装完成: $(rustc --version)"
else
  # cargo exists — but might be the apt version (1.75 on Ubuntu 24.04),
  # which is too old for ClawDao's edition2024 deps. Detect and warn.
  existing_ver="$(rustc --version 2>/dev/null | awk '{print $2}')"
  existing_major="$(echo "$existing_ver" | cut -d. -f1)"
  existing_minor="$(echo "$existing_ver" | cut -d. -f2)"
  if [[ "$existing_major" -lt 1 ]] || { [[ "$existing_major" -eq 1 ]] && [[ "$existing_minor" -lt 85 ]]; }; then
    echo "[vm-bootstrap] ⚠ 检测到 rustc $existing_ver (来自 apt) — ClawDao 依赖需要 edition2024 (≥ 1.85)"
    echo "[vm-bootstrap]   自动安装 rustup + nightly 工具链（apt rustc 保留作为 fallback）"
    if [[ -z "$RUSTUP_DIST_SERVER" ]]; then
      RUSTUP_DIST_SERVER="${RUSTUP_MIRRORS[0]}"
    fi
    RUSTUP_INIT_SKIP_PATH_CHECK=yes \
      curl --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 120 \
           -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly --profile minimal --no-modify-path \
      || echo "[vm-bootstrap]   ✗ rustup 安装失败 — 继续用 apt rustc，build 可能会撞 edition2024"
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
    echo "[vm-bootstrap]   rustup nightly: $(rustc --version 2>/dev/null || echo 未安装)"
  else
    echo "[vm-bootstrap] Rust 已存在: $(rustc --version)"
  fi
fi

# Configure Cargo registry mirror. Run after rustup so ~/.cargo/ exists
# (it does even when cargo is the apt one — apt installs to /usr/bin/cargo
# but ~/.cargo/ is created on first `cargo new` or by the env file).
# If ~/.cargo/ doesn't exist yet (very fresh apt-only install), the
# mkdir -p inside the function will handle it.
configure_cargo_registry_mirror

# Persist toolchain env for future non-interactive wsl invocations.
# Without this, `wsl -e bash -c "yarn ..."` from PowerShell gets a
# clean PATH (no /root/.cargo/bin, no nvm shim) because each wsl
# invocation is a fresh login shell.
{
  echo ""
  echo "# clawdao-vm-bootstrap: persist toolchain env"
  echo "[ -f /root/.cargo/env ] && source /root/.cargo/env"
  echo "[ -f /root/.nvm/nvm.sh ] && source /root/.nvm/nvm.sh 2>/dev/null"
} >> /root/.bashrc

# ── 3. Node.js 22 ────────────────────────────────────────────────
echo "[vm-bootstrap] 3/4: Node.js 22..."

need_node_install=0
if ! command -v node >/dev/null 2>&1; then
  need_node_install=1
else
  current_major="$(node -v | sed -E 's/^v([0-9]+)\..*/\1/')"
  if [[ "$current_major" -lt 22 ]]; then
    echo "[vm-bootstrap] 当前 node v$current_major < 22，需要升级"
    need_node_install=1
  fi
fi

if [[ "$need_node_install" -eq 1 ]]; then
  if [[ ! -d "$HOME/.nvm" ]]; then
    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  fi
  # shellcheck disable=SC1091
  source "$HOME/.nvm/nvm.sh"
  nvm install 22
  nvm use 22
  nvm alias default 22
fi
echo "[vm-bootstrap] Node: $(node -v)"

# ── 4. Yarn (via corepack) ───────────────────────────────────────
echo "[vm-bootstrap] 4/4: Yarn (via corepack)..."
corepack enable 2>/dev/null || {
  echo "[vm-bootstrap] corepack 不可用，尝试装 npm + yarn"
  $SUDO apt-get install -y --no-install-recommends npm
  $SUDO npm install -g yarn
}
yarn --version

echo ""
echo "[vm-bootstrap] ✓ 全部完成。"
echo ""
echo "下一步："
echo "  cd /workspace/clawdao    # 或你 clone 的路径"
echo "  yarn install"
echo "  yarn build:linux"
echo ""
echo "提示：tier 2 公证 + S3 上传需装额外的 .p12 / minisign / awscli，"
echo "     日常打 unsigned dev build 不需要。详见 docs/guides/multi-platform-vm-dev.md。"
