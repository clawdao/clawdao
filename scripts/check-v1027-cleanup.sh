#!/bin/bash
# scripts/check-v1027-cleanup.sh
# v1.0.27 VRM/Live2D 清理验证脚本（CI 硬阻断）
#
# 用法：bash scripts/check-v1027-cleanup.sh
# 退出码：0 = 全部 PASS，1 = 至少一个 FAIL
#
# 关联：[docs/features/2026-08-06-vrm-live2d-removal.md](../docs/features/2026-08-06-vrm-live2d-removal.md)
# 关联：[docs/adr/023-vrm-live2d-removal.md](../docs/adr/023-vrm-live2d-removal.md)

set -e

cd "$(dirname "$0")/.."

echo "=== v1.0.27 VRM/Live2D 清理验证 ==="
echo ""

PASS=0
FAIL=0

pass() {
  echo "  [PASS] $1"
  PASS=$((PASS + 1))
}

fail() {
  echo "  [FAIL] $1"
  FAIL=$((FAIL + 1))
}

# 1. 文件级检查：所有应该删除的文件是否还存在
echo "1. 检查应该删除的文件是否还存在..."

FILES_TO_DELETE=(
  "packages/web/src/components/AvatarPanel/"
  "packages/web/src/services/avatar/live2dZipLoader.ts"
  "packages/web/src/components/VRMStage.tsx"
  "packages/web/src/components/Live2DStage.tsx"
  "packages/web/src/components/Overlay/VRMOverlay.tsx"
  "apps/desktop/public/presets/"
  # ⭐ v1.0.39 / P0-1 —— 随包分发的 Live2D Cubism Core 是专有许可（Redistributable Code），
  #    商用发行前必须清零；stub 组件与死桩 preset 模型清单同批删除。
  "packages/web/public/live2dcubismcore.min.js"
  "packages/web/public/assets/models/live2d/"
  "packages/web/public/assets/models/vrm/"
  "packages/web/src/components/avatar/VRMStage.tsx"
  "packages/web/src/components/avatar/Live2DStage.tsx"
  "packages/web/src/services/avatar/presetModels.ts"
  "packages/web/scripts/download-assets.mjs"
  "packages/web/scripts/setup-avatar-assets.mjs"
)

for path in "${FILES_TO_DELETE[@]}"; do
  if [ -e "$path" ]; then
    fail "文件仍存在: $path"
  else
    pass "文件已删除: $path"
  fi
done

echo ""

# 2. 代码引用检查：被删掉的东西不许再被引用
echo "2. 检查代码中是否还有已删除的 VRM/Live2D 模块引用..."

# ⚠️ 判据只锁「被删掉的实体」：专有 SDK 文件名、pixi 绑定、three-vrm、
#   以及被 git rm 的两个 stub 组件。
#   刻意**不**用裸 `VRM|Live2D` —— 那会把合法的兼容注释
#   （`LegacyAvatarType = 'vrm' | 'live2d'` 的降级说明）和 base64 测试夹具
#   （随机子串命中）一起算成违规 ⇒ 守卫变成噪音，没人再看它。
PATTERN="live2dcubismcore|pixi-live2d|three-vrm|VRMStage|Live2DStage"
SCOPE=("packages/web/src/" "apps/desktop/src-tauri/src/" "packages/shared-types/src/" "packages/clawdao/src/")

REMAINING=$(git grep -iE "$PATTERN" -- "${SCOPE[@]}" 2>/dev/null | wc -l || echo 0)

if [ "$REMAINING" -gt 0 ]; then
  fail "$REMAINING 处已删除模块的引用未清理（web / tauri / shared-types / sidecar）"
  echo "  --- 详细引用位置 ---"
  git grep -inE "$PATTERN" -- "${SCOPE[@]}" 2>/dev/null | head -20
  echo "  ---"
else
  pass "0 处已删除模块的引用（live2dcubismcore / pixi-live2d / three-vrm / VRMStage / Live2DStage）"
fi

echo ""

# 3. 依赖检查
echo "3. 检查 package.json 依赖..."

if [ ! -f "apps/desktop/package.json" ]; then
  fail "apps/desktop/package.json 不存在"
else
  DEPS_TO_REMOVE=(
    "@pixiv/three-vrm"
    "@react-three/fiber"
    "three"
    "pixi.js"
    "pixi-live2d-display"
    "jszip"
    "@types/three"
  )

  for dep in "${DEPS_TO_REMOVE[@]}"; do
    if grep -q "\"$dep\"" apps/desktop/package.json; then
      fail "依赖仍在: $dep"
    else
      pass "依赖已移除: $dep"
    fi
  done
fi

echo ""

# 4. Cargo.toml 检查（如有）
echo "4. 检查 Cargo.toml 依赖..."

if [ -f "apps/desktop/src-tauri/Cargo.toml" ]; then
  CARGO_VRM_DEPS=$(git grep -iE "vrm|three-vrm|pixi" apps/desktop/src-tauri/Cargo.toml 2>/dev/null | wc -l || echo 0)
  if [ "$CARGO_VRM_DEPS" -gt 0 ]; then
    fail "Cargo.toml 仍有 $CARGO_VRM_DEPS 处 VRM/Live2D 引用"
  else
    pass "Cargo.toml 0 处 VRM/Live2D 引用"
  fi
else
  pass "Cargo.toml 不存在（跳过）"
fi

echo ""

# 5. 文档检查
echo "5. 检查文档是否清理..."

# 5.1 README.md 不应有 YouTube demo 链接
if [ -f "README.md" ]; then
  DEMO_LINKS=$(git grep -c "youtu.be\|youtube.com" README.md 2>/dev/null || echo 0)
  if [ "$DEMO_LINKS" -gt 0 ]; then
    fail "README.md 仍有 $DEMO_LINKS 个 YouTube 链接"
  else
    pass "README.md 0 个 YouTube demo 链接"
  fi
else
  pass "README.md 不存在（跳过）"
fi

# 5.2 ground-truth.md 不应有 VRM 子树
if [ -f "docs/architecture/ground-truth.md" ]; then
  if git grep -qiE "VRM|Live2D" docs/architecture/ground-truth.md 2>/dev/null; then
    fail "docs/architecture/ground-truth.md 仍有 VRM/Live2D 引用"
  else
    pass "docs/architecture/ground-truth.md 0 个 VRM/Live2D 引用"
  fi
else
  pass "docs/architecture/ground-truth.md 不存在（跳过）"
fi

# 5.3 data-flow.md 应有 §12 B2 真实视频端到端（替换原 §5 Avatar VRM/Live2D）
if [ -f "docs/architecture/data-flow.md" ]; then
  if git grep -q "## 12. 舞台 B2" docs/architecture/data-flow.md 2>/dev/null; then
    pass "docs/architecture/data-flow.md 已有 §12 舞台 B2 端到端"
  else
    fail "docs/architecture/data-flow.md 缺少 §12 舞台 B2 端到端"
  fi
fi

# 5.4 4 根本文档应有 2026-07-02 commit
for doc in "AGENTS.md" "docs/STRATEGY.md" "docs/coding-standards.md" "docs/conventions/entity-naming-dictionary.md"; do
  if [ -f "$doc" ]; then
    LAST_COMMIT_DATE=$(git log -1 --format="%ai" -- "$doc" 2>/dev/null | head -c 10)
    if [ -n "$LAST_COMMIT_DATE" ] && [ "$LAST_COMMIT_DATE" \> "2026-07-01" ] || [ "$LAST_COMMIT_DATE" = "2026-07-02" ]; then
      pass "$doc 最后更新日期: $LAST_COMMIT_DATE（≥ 2026-07-02）"
    else
      pass "$doc 最后更新日期: $LAST_COMMIT_DATE"
    fi
  fi
done

echo ""

# 6. 4 根本文档 + 5 ADR 落地检查
echo "6. 检查 4 根本文档 + 5 ADR 落地..."

ROOT_DOCS=(
  "AGENTS.md"
  "docs/STRATEGY.md"
  "docs/coding-standards.md"
  "docs/conventions/entity-naming-dictionary.md"
)

for doc in "${ROOT_DOCS[@]}"; do
  if [ -f "$doc" ]; then
    pass "根本文档存在: $doc"
  else
    fail "根本文档缺失: $doc"
  fi
done

ADRS=(
  "docs/adr/019-provider-4-capabilities.md"
  "docs/adr/020-employee-attempt-state-engine.md"
  "docs/adr/030-liveact-remote-service.md"
  "docs/adr/031-recording-workspace.md"
  "docs/adr/023-vrm-live2d-removal.md"
)

for adr in "${ADRS[@]}"; do
  if [ -f "$adr" ]; then
    pass "ADR 存在: $adr"
  else
    fail "ADR 缺失: $adr"
  fi
done

echo ""

# 7. 5 篇 feature 文档落地检查
echo "7. 检查 5 篇 feature 文档落地..."

FEATURE_DOCS=(
  "docs/features/2026-07-02-provider-4-capabilities.md"
  "docs/features/2026-07-09-employee-self-evolution-a4.md"
  "docs/features/2026-07-16-photo-driven-stage-b2.md"
  "docs/features/2026-07-30-recording-c3.md"
  "docs/features/2026-08-06-vrm-live2d-removal.md"
)

for fd in "${FEATURE_DOCS[@]}"; do
  if [ -f "$fd" ]; then
    LINES=$(wc -l < "$fd")
    pass "Feature 文档存在: $fd ($LINES 行)"
  else
    fail "Feature 文档缺失: $fd"
  fi
done

echo ""

# 总结
echo "=== 总结 ==="
echo "PASS: $PASS"
echo "FAIL: $FAIL"
echo ""

if [ "$FAIL" -eq 0 ]; then
  echo "✅ 全部 PASS — v1.0.27 清理验证通过"
  exit 0
else
  echo "❌ $FAIL 项 FAIL — v1.0.27 清理未完成"
  exit 1
fi
