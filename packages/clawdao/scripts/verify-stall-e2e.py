"""
 * scripts/verify-stall-e2e.py — v1.0.33 / plan 074 W4：停滞看门狗的端到端验证
 *
 * 做法：订阅会话 topic 的 SSE，然后让模型跑一个 `sleep N`
 *（执行期间**没有任何输出** ⇒ 停滞计时器不被重置）⇒
 * 应当收到 `session.stalled` 事件。
 *
 * ⭐ 同时验证**「只告警、绝不 abort」**：回合必须**照常完成**并拿到回复。
 * （如果看门狗误 abort 了，这里就会失败。）
 *
 * 用法：python3 verify-stall-e2e.py <baseUrl> [sleepSeconds]
"""
import json
import sys
import threading
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:18811'
SLEEP = sys.argv[2] if len(sys.argv) > 2 else '12'
PROVIDER = 'minimax-cn'
MODEL = 'MiniMax-M3'
TOPIC = 'clawdao:ceo:smoke-stall'
EVENTS = []


def sse_worker():
    req = urllib.request.Request(f'{BASE}/api/sse/{TOPIC}')
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            buf = b''
            deadline = time.time() + 60
            while time.time() < deadline:
                chunk = r.read(1)
                if not chunk:
                    break
                buf += chunk
                if buf.endswith(b'\n\n'):
                    for line in buf.decode('utf-8', 'replace').splitlines():
                        if not line.startswith('data:'):
                            continue
                        payload = line[5:].strip()
                        if not payload:
                            continue
                        try:
                            EVENTS.append(json.loads(payload))
                        except Exception:
                            pass
                    buf = b''
    except Exception:
        pass


th = threading.Thread(target=sse_worker, daemon=True)
th.start()
time.sleep(1.5)

payload = {
    'prompt': f'请用 bash 工具执行一次 `sleep {SLEEP}`（就只是睡 {SLEEP} 秒），执行完回复"好了"即可。',
    'systemPrompt': '# 角色\n你是 ClawDao 的 CEO。\n',
    'modelProvider': PROVIDER,
    'modelName': MODEL,
    'alwaysApprove': True,
}
req = urllib.request.Request(
    f'{BASE}/api/employee/ceo:smoke-stall/prompt',
    data=json.dumps(payload).encode('utf-8'),
    headers={'Content-Type': 'application/json'},
    method='POST',
)
try:
    with urllib.request.urlopen(req, timeout=120) as r:
        body = json.loads(r.read().decode('utf-8'))
    print(f'  prompt success={body.get("success")} reply={(body.get("reply") or "")[:40]!r}')
except Exception as e:
    print(f'  prompt EXC: {str(e)[:120]}')

time.sleep(3)
stalls = [e for e in EVENTS if e.get('type') == 'session.stalled']
for s in stalls:
    print('  session.stalled:', json.dumps(s, ensure_ascii=False))
print('  事件类型序列:', [e.get('type') for e in EVENTS][:40])
if not stalls:
    print('  ⚠️ 没收到 session.stalled')
