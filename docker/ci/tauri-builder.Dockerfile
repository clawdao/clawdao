# ClawDao Tauri Builder
#
# Docker image for building ClawDao Linux bundles via `tauri build`.
# Used by GitLab CI build:linux job.
#
# Build locally:
#   docker build \
#     --build-arg BASE_IMAGE=harbor.limschain.com/library/node:22-bookworm-slim \
#     -t harbor.limschain.com/library/clawdao-tauri-builder:node22 \
#     -f docker/ci/tauri-builder.Dockerfile \
#     .

ARG BASE_IMAGE=harbor.limschain.com/library/node:22-bookworm-slim
FROM ${BASE_IMAGE}

LABEL maintainer="ClawDao Labs"

# Prevent interactive prompts during apt install
ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# ── System dependencies for Tauri + Rust + native modules ───────────────────
#
# Tauri Linux build requirements:
#   - webkit2gtk-4.1   → WebView rendering engine
#   - libsoup-3.0       → HTTP/HTTPS transport for WebKit
#   - libgtk-3-dev      → GTK3 development headers
#   - libayatana-appindicator3-dev → system tray icon
#   - librsvg2-dev       → SVG rendering for Tauri icons
#   - libjavascriptcoregtk-4.1-dev → JavaScript core for WebKit
#   - build-essential, pkg-config, cmake, libssl-dev, libayatana-appindicator3-dev
#
# Node.js native module build deps:
#   - python3, make, g++, bzip2

RUN \
  apt-get update && \
  apt-get install -y --no-install-recommends \
    # Tauri Linux system libs
    libwebkit2gtk-4.1-dev \
    libsoup-3.0-dev \
    libgtk-3-dev \
    libayatana-appindicator3-dev \
    librsvg2-dev \
    libjavascriptcoregtk-4.1-dev \
    # Rust build deps
    build-essential \
    pkg-config \
    cmake \
    libssl-dev \
    libclang-dev \
    # Node native modules
    python3 \
    make \
    g++ \
    bzip2 \
    # Tauri packaging tools
    dpkg-dev \
    rpm \
    && \
  rm -rf /var/lib/apt/lists/*

# ── Rust toolchain via rustup ─────────────────────────────────────────────
# Stable Rust is sufficient for Tauri 2.0 builds.

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- \
    -y --default-toolchain stable --profile minimal

ENV PATH="/root/.cargo/bin:${PATH}"

# ── Rust cross-compilation targets for Linux ──────────────────────────────
# Tauri 2.0 doesn't cross-compile to macOS/Windows from Linux.
# These are for different Linux architectures if needed later.
RUN rustup target add x86_64-unknown-linux-gnu && \
    rustup target add aarch64-unknown-linux-gnu

# ── Corepack & yarn setup ─────────────────────────────────────────────────
RUN corepack enable && \
    corepack prepare yarn@1.22.22 --activate

# ── Cache configuration ───────────────────────────────────────────────────
# These environment variables are consumed by scripts/ci/*.mjs at build time.
# They are *not* set here; instead, the CI job's `before_script` sets them.
# We declare them as ENV so derived images can override them.
ENV YARN_NPM_REGISTRY_SERVER=""
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# Verify installations
RUN node --version && \
    npm --version && \
    rustc --version && \
    cargo --version && \
    pkg-config --version
