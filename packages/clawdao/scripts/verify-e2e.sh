#!/usr/bin/env bash
# scripts/verify-e2e.sh — v1.0.33 / plan 074：上下文预算治理的**端到端**验证
#
# 单元测试证明的是「函数对不对」；这个脚本证明的是「**真跑起来**对不对」。
# 覆盖 plan 074 W2 / W3 / W4 的三个关键闭环：
#
#   ① W2：侧写自记的 systemPromptChars —— 恒定层 vs 完整目录的**真实**差值
#   ② W2：`load_skill` 工具真的注册了、且清单里有全部技能
#   ③ W4：真的能发出 `session.stalled` 事件，且**回合没有被打断**
#
# ⚠️⚠️ **隔离要求（踩过坑）**：
#   ① 必须同时设 `CLAWDAO_HOME` **和** `CLAWDAO_CONFIG_HOME`。
#      只设前者 ⇒ sidecar 启动时的 `migrateLegacySessionsDir()` 会把
#      **用户真实的 `~/.clawdao/sessions` 搬走**（源路径 = configHome/sessions）。
#   ② auth.json 复制到临时 config home（脚本自己做），跑完**删掉**（里面有 API key）。
#   ③ 端口要挑一个**没被占用**的（应用自己的 sidecar 占 5291/5292）。
#
# 用法：bash scripts/verify-e2e.sh [端口]
set -uo pipefail

PORT="${1:-18811}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIDECAR_DIR="$(cd "$HERE/.." && pwd)"
SMOKE_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/clawdao-e2e-XXXXXX")"
SMOKE_HOME="$SMOKE_ROOT/home"
SMOKE_CONFIG="$SMOKE_ROOT/config"
LOG="$SMOKE_ROOT/sidecar.log"
PROVIDER="${CLAWDAO_E2E_PROVIDER:-minimax-cn}"
MODEL="${CLAWDAO_E2E_MODEL:-MiniMax-M3}"
BASE="http://127.0.0.1:$PORT"

cleanup() {
  if [[ -n "${SIDECAR_PID:-}" ]] && kill -0 "$SIDECAR_PID" 2>/dev/null; then
    kill "$SIDECAR_PID" 2>/dev/null || true
    wait "$SIDECAR_PID" 2>/dev/null || true
  fi
  # ⭐ 临时 config home 里有 auth.json 副本 ⇒ 必须删
  rm -rf "$SMOKE_ROOT"
}
trap cleanup EXIT

fail=0
step() { printf '\n\033[1m▶ %s\033[0m\n' "$1"; }
ok()   { printf '  ✅ %s\n' "$1"; }
bad()  { printf '  ❌ %s\n' "$1"; fail=1; }

# ── 0. 准备隔离环境 ────────────────────────────────────────────────────
step "准备隔离环境（双 HOME + auth 副本）"
mkdir -p "$SMOKE_HOME" "$SMOKE_CONFIG"
AUTH_SRC="${CLAWDAO_CONFIG_HOME:-$HOME/.clawdao}/auth.json"
if [[ ! -f "$AUTH_SRC" ]]; then
  bad "找不到 auth.json（${AUTH_SRC}）⇒ 无法做真实请求；跳过需要模型的检查"
  exit 2
fi
cp "$AUTH_SRC" "$SMOKE_CONFIG/auth.json"
chmod 600 "$SMOKE_CONFIG/auth.json"
ok "隔离环境就绪：$SMOKE_ROOT"

# ── 1. 起 sidecar ─────────────────────────────────────────────────────
step "启动 sidecar（端口 ${PORT}，停滞阈值 5s 便于观察）"
cd "$SIDECAR_DIR"
env CLAWDAO_HOME="$SMOKE_HOME" \
    CLAWDAO_CONFIG_HOME="$SMOKE_CONFIG" \
    CLAWDAO_AGENT_SERVER_OPEN=1 \
    CLAWDAO_STALL_THRESHOLD_MS=5000 \
    PORT="$PORT" HOST=127.0.0.1 \
    bun bin/launcher.js > "$LOG" 2>&1 &
SIDECAR_PID=$!

for _ in $(seq 1 40); do
  curl -sf -m 2 "$BASE/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
if ! curl -sf -m 3 "$BASE/api/health" >/dev/null 2>&1; then
  bad "sidecar 起不来（见 ${LOG}）"; tail -20 "$LOG"; exit 1
fi
ok "sidecar 已启动（pid ${SIDECAR_PID}）"

# ── 2. W2：system prompt 体积（侧写自记口径）───────────────────────────
step "W2 — system prompt 体积（恒定层 vs 完整目录）"
OLD_SP_FILE="$SMOKE_ROOT/sp-old.txt"; NEW_SP_FILE="$SMOKE_ROOT/sp-new.txt"
bun -e "
    import { SCANNED_SKILLS } from '../../../../src/services/skills/scannedSkills';
    import { buildSkillCatalog, buildSkillCatalogShort } from '../../../../src/services/skills/scannedCatalog';
    import { writeFileSync } from 'node:fs';
    const base = '# 角色\n你是 ClawDao 的 CEO。\n';
    writeFileSync('$OLD_SP_FILE', base + '\n' + buildSkillCatalog(SCANNED_SKILLS));
    writeFileSync('$NEW_SP_FILE', base + '\n' + buildSkillCatalogShort(SCANNED_SKILLS));
  "

prompt_with_sp() { # $1=id $2=file
  python3 - "$1" "$2" "$BASE" "$PROVIDER" "$MODEL" <<'PY'
import json, sys, urllib.request
sid, spfile, base, provider, model = sys.argv[1:6]
sp = open(spfile, encoding='utf-8').read()
req = urllib.request.Request(f'{base}/api/employee/{sid}/prompt',
    data=json.dumps({'prompt': '用一句话介绍你能做什么。', 'systemPrompt': sp,
                     'modelProvider': provider, 'modelName': model}).encode('utf-8'),
    headers={'Content-Type': 'application/json'}, method='POST')
try:
    with urllib.request.urlopen(req, timeout=120) as r:
        body = json.loads(r.read().decode('utf-8'))
    print('OK' if body.get('success') else 'FAIL:' + str(body.get('error'))[:80])
except Exception as e:
    print('EXC:' + str(e)[:80])
PY
}

echo "  发 OLD（完整目录）…"; prompt_with_sp "ceo:e2e-old" "$OLD_SP_FILE"
echo "  发 NEW（恒定层）…";   prompt_with_sp "ceo:e2e-new" "$NEW_SP_FILE"

OLD_CHARS=$(grep -oE 'systemPromptChars: *[0-9]+' "$LOG" | grep -oE '[0-9]+' | sed -n '1p')
NEW_CHARS=$(grep -oE 'systemPromptChars: *[0-9]+' "$LOG" | grep -oE '[0-9]+' | sed -n '2p')
if [[ -n "${OLD_CHARS:-}" && -n "${NEW_CHARS:-}" && "$NEW_CHARS" -lt "$OLD_CHARS" ]]; then
  ok "systemPromptChars: $OLD_CHARS → ${NEW_CHARS}（省 $(( 100 - NEW_CHARS * 100 / OLD_CHARS ))%）"
else
  bad "system prompt 体积异常：old=${OLD_CHARS:-?} new=${NEW_CHARS:-?}"
fi

# ── 3. W2：load_skill 工具注册 + 技能清单 ─────────────────────────────
step "W2 — load_skill 工具与技能清单"
TOOLS=$(curl -sf -m 10 "$BASE/api/employee/ceo:e2e-new/tools" || echo '{"tools":[]}')
if echo "$TOOLS" | grep -q '"load_skill"'; then
  ok "load_skill 已注册"
else
  bad "load_skill 未注册"
fi
CATALOG=$(grep -oE 'load_skill catalog for "[^"]+": [0-9]+ skill' "$LOG" | tail -1 | grep -oE '[0-9]+ skill' | grep -oE '[0-9]+' || echo 0)
if [[ "${CATALOG:-0}" -gt 100 ]]; then
  ok "sidecar 侧技能清单：$CATALOG 个（load_skill 能取全文）"
else
  bad "sidecar 侧技能清单异常：${CATALOG:-0} 个"
fi

# ── 4. W4：停滞事件真的发出，且回合没被打断 ───────────────────────────
step "W4 — 停滞告警（只告警，绝不 abort）"
STALL_OUT=$(timeout 120 python3 "$HERE/verify-stall-e2e.py" "$BASE" 2>&1 || true)
if echo "$STALL_OUT" | grep -q 'session.stalled'; then
  ok "收到 session.stalled：$(echo "$STALL_OUT" | grep -m1 'waitedMs' | tr -d ' ')"
else
  bad "没收到 session.stalled（${STALL_OUT}）"
fi
if echo "$STALL_OUT" | grep -q 'success=True'; then
  ok "回合**没有被打断**（模型照常完成并回复）"
else
  bad "回合疑似被打断"
fi

# ── 5. W3：归档端点 ───────────────────────────────────────────────────
step "W3 — 会话归档端点"
ARCH=$(curl -sf -m 10 "$BASE/api/sessions/clawdao:ceo:e2e-new/archives" || echo '')
if echo "$ARCH" | grep -q '"archives"'; then
  ok "归档端点可用：$ARCH"
else
  bad "归档端点异常：$ARCH"
fi

printf '\n\033[1m%s\033[0m\n' "────────────────────────────────────────"
if [[ "$fail" -eq 0 ]]; then
  printf '\033[32m✅ 端到端验证全部通过\033[0m\n'
else
  printf '\033[31m❌ 有检查未通过\033[0m\n'
fi
exit "$fail"
