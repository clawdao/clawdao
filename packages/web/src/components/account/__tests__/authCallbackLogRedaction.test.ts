/**
 * plan 065 Δ221 —— 登录回调的诊断日志**不得**把整个 payload 交给 logger。
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `DesktopAuthCallbackHandler.tsx` 的 HTTP loopback 回调（v1.0.31 主路径，
 * Rust → 前端事件 `desktop-auth://callback`）原本这么写：
 *
 *     const p = event.payload;                      // 类型 { state, token }
 *     if (!p || !p.state || !p.token) {
 *       console.warn('… missing state/token:', p);  // ⛔ 把 p 整对象交给 logger
 *
 * ⛔ 这条分支的条件恰恰是「`p` 存在、但 `state` 或 `token` 缺了」
 * ⇒ **另一半仍然完整**：缺 `state` 就把**完整的 token** 打进日志，
 * 缺 `token` 就把 OAuth `state`（CSRF 令牌）打进去。
 *
 * 「整对象打印」最隐蔽的一种形态：**诊断分支自己成了泄漏点** ——
 * 而且它只在出错时触发，而出错时人正打算把这段日志贴进 issue。
 * 与 Δ144/Δ145「逐字段白名单，不把整个对象丢给 logger」是同一条纪律，
 * 那两处守的是 ddn-hub 服务端 openaiCompat 的日志出口；这是客户端侧的第一个。
 *
 * ── 本文件为什么用静态守卫而不是行为测试 ──────────────────────────────
 * 这段代码在 `useEffect` 里注册 Tauri `listen`，payload 形状由 Rust 侧决定。
 * 真跑它需要伪造一个 Tauri 事件总线 ⇒ 那是在测**我的 mock**，不是测这段逻辑。
 * 而缺陷是**「哪几个字段被交给了 logger」**——这是纯文本可判定的事实。
 * ⭐ 能力边界写明：本守卫只证明**这段 listener 里没有把 payload 整对象交给
 *   logger**；它**不**证明 Rust 侧发出的 payload 里没有别的敏感字段，
 *   也**不**覆盖该文件以外的其他日志出口（那些要各自单独立守卫）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
// __dirname = src/components/account/__tests__ → 上溯**三**级到 src（不是两级：
// 两级只到 components/，而 test-utils 住在 src/ 下 —— 算错会被 vite 的
// "Failed to resolve import" 当场抓住，别让它变成"读不到就跳过"）。
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const TARGET = path.resolve(__dirname, '..', 'DesktopAuthCallbackHandler.tsx');
const ANCHOR = "'desktop-auth://callback'";

/** 从 anchor 行起，取到本 `listen(...)` 调用收尾的那一行。 */
function loopbackBlock(): string[] {
  const lines = stripComments(readFileSync(TARGET, 'utf-8')).split('\n');
  const start = lines.findIndex((l) => l.includes(ANCHOR));
  if (start === -1) return [];
  for (let i = start; i < lines.length; i++) {
    // listen(…, (event) => { … }) 的收尾
    if (/^\s*\}\)/.test(lines[i])) return lines.slice(start, i + 1);
  }
  return lines.slice(start);
}

describe('plan 065 Δ221 · 登录回调日志不外泄 payload', () => {
  it('防空抽：locate 得到 listener 块，且块内确有 console 调用（否则下面全是恒真）', () => {
    expect(existsSync(TARGET)).toBe(true);
    const block = loopbackBlock();
    expect(block.length, '没找到 desktop-auth://callback 这个 listener 块 —— 守卫扫不到东西会静默通过').toBeGreaterThan(3);
    expect(block.filter((l) => /console\.(log|warn|error|info|debug)\s*\(/.test(l)).length).toBeGreaterThan(0);
  });

  it('payload 变量没有被任何 console 调用当作直接实参', () => {
    const block = loopbackBlock();
    // 从 `const X = event.payload` 反推 payload 变量名 —— 不硬编码变量名
    const decl = block.map((l) => /const\s+([A-Za-z_$][\w$]*)\s*=\s*event\.payload/.exec(l)).find(Boolean);
    expect(decl, '块里找不到 `const X = event.payload` —— 判据失效，必须响亮失败').toBeTruthy();
    const varName = decl![1];

    // 「直接实参」= 前面是 `(` 或 `,`、后面是 `,` 或 `)`。
    // ⭐ `hasPayload: !!p` 这种**不**算 —— 它不是把 p 当实参传出去。
    const asBareArg = new RegExp('[(,]\\s*' + varName + '\\s*[,)]');
    const offenders = block.filter((l) => /console\.(log|warn|error|info|debug)\s*\(/.test(l) && asBareArg.test(l));
    expect(
      offenders,
      `这些 console 调用把 payload 变量 \`${varName}\` 整对象交给了 logger：\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('不退化：逐字段的存在性标记仍在（防止「干脆把这条日志删掉」这种规避）', () => {
    const block = loopbackBlock();
    // 诊断能力本身是有价值的：出错时要能看出**缺的是哪一个**。
    // 删掉整条日志会让守卫的主判据变成恒真（没有 offending 可查），
    // 所以这里钉住「它还在，且是逐字段的」。
    expect(block.some((l) => l.includes('hasState'))).toBe(true);
    expect(block.some((l) => l.includes('hasToken'))).toBe(true);
  });
});
