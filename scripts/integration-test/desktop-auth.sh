#!/bin/bash
# scripts/integration-test/desktop-auth.sh
# 跨仓 Web 登录集成验证（Plan 063）。
#
#   ClawDao 桌面端全切网页登录后的跨仓回归检查 ——
#   - desktop 端 accountBridge 不再提供客户端登录（login/loginWithWechat）
#   - desktop 端 ddn-hub URL 处理路径完整
#   - ddn-hub 端 /auth/desktop-callback 路由 + 页面 + redirect 校验
#   - 两边测试文件都在
#
# 用法：bash scripts/integration-test/desktop-auth.sh
# 退出码：0 = 全部 PASS，1 = 至少一个 FAIL
#
# ponytail: 文件存在性 + 关键 token 搜索，不跑网络；真正的端到端要
# 起 limschain.com + clawdao dev。

set -e

cd "$(dirname "$0")/../.."

echo "=== Plan 063 跨仓 Web 登录集成验证 ==="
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

# —— 1. ClawDao 端 accountBridge 不应有客户端登录方法 ——
echo "1. ClawDao accountBridge 客户端登录已下线..."

if ! grep -qE "(login|loginWithWechat|sendVerificationCode)\s*[:(]" packages/web/src/services/accountBridge.ts; then
  pass "accountBridge.ts 无客户端登录方法"
elif grep -qE "^\s*(async\s+)?(login|loginWithWechat|sendVerificationCode)\s*[(<:]" packages/web/src/services/accountBridge.ts; then
  fail "accountBridge.ts 仍有客户端登录方法定义"
else
  pass "accountBridge.ts 无客户端登录方法定义"
fi

if grep -q "loginViaCallback" packages/web/src/services/accountBridge.ts; then
  pass "accountBridge.loginViaCallback 存在"
else
  fail "accountBridge.loginViaCallback 缺失"
fi

if grep -q "syncCredentialSession" packages/web/src/services/accountBridge.ts; then
  pass "accountBridge.syncCredentialSession 保留（下游 token 入口）"
else
  fail "accountBridge.syncCredentialSession 缺失 — 下游 token 链路会断"
fi

# —— 2. ClawDao 端 deep-link 处理组件就绪 ——
echo ""
echo "2. ClawDao deep-link 处理组件..."

for f in \
  "packages/web/src/services/desktopLoginState.ts" \
  "packages/web/src/services/authCallback.ts" \
  "packages/web/src/components/account/DesktopAuthCallbackHandler.tsx"
do
  if [ -f "$f" ]; then
    pass "文件存在: $f"
  else
    fail "文件缺失: $f"
  fi
done

# —— 3. ClawDao i18n 已清理 + 新 web-login key 已加 ——
echo ""
echo "3. ClawDao i18n 清理..."

for key in \
  "accountBridgeWebLoginTitle" \
  "accountBridgeWebLoginDescription" \
  "accountBridgeWebLoginPending" \
  "accountBridgeWebLoginAction"
do
  if grep -q "\"$key\":" packages/web/src/i18n/locales/zh-CN.json \
     && grep -q "\"$key\":" packages/web/src/i18n/locales/en-US.json; then
    pass "i18n 键存在（zh+en）: $key"
  else
    fail "i18n 键缺失: $key"
  fi
done

for key in \
  "accountBridgeLoginMethodUsername" \
  "accountBridgeLoginMethodPhone" \
  "accountBridgeLoginMethodWechat" \
  "accountBridgeWechatTitle" \
  "accountBridgeSendCode" \
  "accountBridgePhone" \
  "accountBridgePassword"
do
  if grep -q "\"$key\":" packages/web/src/i18n/locales/zh-CN.json; then
    fail "i18n 旧 key 未清理: $key"
  else
    pass "i18n 旧 key 已清理: $key"
  fi
done

# —— 4. ClawDao 测试文件 ——
echo ""
echo "4. ClawDao 测试文件..."

for f in \
  "packages/web/src/services/__tests__/authCallback.test.ts" \
  "packages/web/src/services/__tests__/desktopLoginState.test.ts"
do
  if [ -f "$f" ]; then
    pass "测试存在: $f"
  else
    fail "测试缺失: $f"
  fi
done

# —— 5. ddn-hub 端 desktop-callback ——
echo ""
echo "5. ddn-hub /auth/desktop-callback..."

DDN_HUB_ROOT="${DDN_HUB_ROOT:-../ddn-hub}"

if [ -d "$DDN_HUB_ROOT" ]; then
  if grep -q "desktop-callback" "$DDN_HUB_ROOT/admin/config/routes/auth.ts"; then
    pass "ddn-hub 路由注册: desktop-callback"
  else
    fail "ddn-hub 路由未注册 desktop-callback"
  fi

  if [ -f "$DDN_HUB_ROOT/admin/src/pages/Auth/DesktopCallback/index.tsx" ]; then
    pass "ddn-hub 页面存在: DesktopCallback/index.tsx"
  else
    fail "ddn-hub 页面缺失: DesktopCallback/index.tsx"
  fi

  if [ -f "$DDN_HUB_ROOT/admin/test/e2e/desktop-callback.spec.ts" ]; then
    pass "ddn-hub E2E 测试存在: desktop-callback.spec.ts"
  else
    fail "ddn-hub E2E 测试缺失: desktop-callback.spec.ts"
  fi
else
  fail "ddn-hub 仓库不可访问: $DDN_HUB_ROOT"
fi

echo ""
echo "=== 结果：PASS=$PASS, FAIL=$FAIL ==="

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi

echo "全部检查通过 ✅"
