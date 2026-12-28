#!/usr/bin/env bash
# ⭐ plan 126 · 客户端侧 ABAB 变异纪律 —— 改坏 ⇒ 必须红 ⇒ 还原 ⇒ 必须绿。
# 用法：bash packages/web/scripts/plan126-abab-mutation.sh
set -u

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT" || exit 1

SIDECAR_TEST="packages/clawdao/src/server/__tests__/issue-mode-routing.test.ts"
WEB_TEST="packages/web/src/features/feedback/__tests__/plan126IssueHandoff.test.tsx"

ROUTES="packages/clawdao/src/server/routes/employee.ts"
OPENBOSS="packages/web/src/features/feedback/openInBoss.ts"

BACKUP="$(mktemp -d)"
cp "$ROUTES" "$BACKUP/routes.ts"
cp "$OPENBOSS" "$BACKUP/openInBoss.ts"

restore() {
  cp "$BACKUP/routes.ts" "$ROUTES"
  cp "$BACKUP/openInBoss.ts" "$OPENBOSS"
}
trap 'restore' EXIT

# 变异：精确字符串替换；找不到 ⇒ 退出码 2（变异没生效 = 无效实验）
mutate() {
  local file="$1" old="$2" new="$3"
  python3 - "$file" "$old" "$new" <<'PY'
import io, sys
path, old, new = sys.argv[1], sys.argv[2], sys.argv[3]
with io.open(path, encoding='utf-8') as f:
    src = f.read()
if old not in src:
    sys.stderr.write('MUTATION-TARGET-NOT-FOUND\n')
    sys.exit(2)
with io.open(path, 'w', encoding='utf-8') as f:
    f.write(src.replace(old, new, 1))
PY
}

run() {
  local label="$1" file="$2"
  cd "$ROOT" || exit 1
  if [ "$file" = "$SIDECAR_TEST" ]; then
    (cd packages/clawdao && bun test src/server/__tests__/issue-mode-routing.test.ts 2>&1 | tail -4)
  else
    (cd packages/web && yarn test src/features/feedback/__tests__/plan126IssueHandoff.test.tsx 2>&1 | grep -E "Tests |Test Files " | head -2)
  fi
}

echo "=============================================================="
echo "[M1] sidecar 采信 web 传来的 issueToolContext（令牌过渲染进程）"
echo "=============================================================="
# ⚠️ 变异必须打在**函数层真正构造 context 的那一步** ——
#   「记 warn 日志」那个 if 与路由层的 `...restBody` 排除都**不是**被测路径：
#   · 打坏 warn ⇒ 行为不变（无效实验，实测 7 pass / 0 fail）；
#   · 打坏路由层排除 ⇒ 守卫只测纯函数、不测接线 ⇒ 同样无效（实测 7 pass / 0 fail）。
# ⇒ 唯一能验证「web 塞的 issueToolContext 会被丢弃」这条断言的变异 =
#   让**函数层优先采信** client 提供的 context。
mutate "$ROUTES" \
  "      issueToolContext: {
        client: issueAgentClientFromCredentials()," \
  "      issueToolContext: (body.issueToolContext as any) || {
        client: issueAgentClientFromCredentials()," || { echo "❌ 变异目标未找到（无效实验）"; exit 2; }
echo "变异后:"; run M1 "$SIDECAR_TEST"
restore
echo "还原后:"; run M1 "$SIDECAR_TEST"

echo "=============================================================="
echo "[M1b] ⭐ 已知的**无效变异**（记录在案：证明路由层第二道防线当前无守卫覆盖）"
echo "=============================================================="
mutate "$ROUTES" \
  "          ...restBody
        } = body as unknown as Record<string, unknown> & {" \
  "          ...body
        } = body as unknown as Record<string, unknown> & {" || { echo "❌ 变异目标未找到"; exit 2; }
echo "变异后（预期仍绿 ⇒ 证实盲区）:"; run M1b "$SIDECAR_TEST"
restore
echo "还原后:"; run M1b "$SIDECAR_TEST"

echo "=============================================================="
echo "[M2] 交接稿无条件带 crash（无租约也带私有栈）"
echo "=============================================================="
mutate "$OPENBOSS" \
  "issue.crash" \
  "issue.crash ?? { signal: 'LEAK' }" || { echo "❌ 变异目标未找到（无效实验）"; exit 2; }
echo "变异后:"; run M2 "$WEB_TEST"
restore
echo "还原后:"; run M2 "$WEB_TEST"

echo "=============================================================="
echo "ABAB 变异实验结束"
