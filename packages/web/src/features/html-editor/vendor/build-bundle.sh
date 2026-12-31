#!/usr/bin/env bash
# 重建 vendored 的 slide-editor bundle（见 PROVENANCE.md）。
#
# ⚠️ 用 ClawDao 自带的 esbuild —— 不在 slide-editor 仓库里 npm install，
#    免得污染别人的仓库 / 引入 lockfile 漂移。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
: "${SLIDE_EDITOR_SRC:?需设置 SLIDE_EDITOR_SRC 指向 slide-editor 上游源码目录}"
UPSTREAM="$SLIDE_EDITOR_SRC"
OUT_DIR="$REPO_ROOT/packages/web/src/features/html-editor/vendor"
ESBUILD="$REPO_ROOT/node_modules/.bin/esbuild"

if [ ! -d "$UPSTREAM" ]; then
  echo "找不到上游源码：$UPSTREAM（可用 SLIDE_EDITOR_SRC=... 覆盖）" >&2
  exit 1
fi
if [ ! -x "$ESBUILD" ]; then
  echo "找不到 esbuild：$ESBUILD" >&2
  exit 1
fi

TMP="$(mktemp -d)/slide-editor.bundle.js"
(cd "$UPSTREAM" && "$ESBUILD" src/index.ts --bundle --minify --outfile="$TMP" --format=iife --global-name=SlideEditor)

for sym in __openclawEditor exportClean enable; do
  if ! grep -q "$sym" "$TMP"; then
    echo "构建产物缺少关键符号：$sym" >&2
    exit 1
  fi
done

cp "$TMP" "$OUT_DIR/slide-editor.bundle.js"
echo "已更新 $OUT_DIR/slide-editor.bundle.js（$(wc -c < "$OUT_DIR/slide-editor.bundle.js") 字节）"
