/**
 * plan 065 Δ196 —— **「放行理由」不是错误码：它一旦被当成错误码登记，账本就在撒谎。**
 *
 * ── 缺陷 ────────────────────────────────────────────────────────────
 * `gatewayErrorContractLedger.test.ts` 的 `SERVER_EMITTED` 声称是
 * 「服务端会发出的码」。而它里面有一个 **`allowlist_disabled`** ——
 * 服务端 `service/ai/openaiCompat.js` 的白名单闸门**确实产出**这个字面量，
 * 但只在 **`allowed: true`**（放行）时返回：
 *
 * ```js
 * return policy.failClosedOnEmptyAllowlist
 *   ? { allowed: false, reason: 'allowlist_not_configured' }
 *   : { allowed: true,  reason: 'allowlist_disabled' };
 * ```
 *
 * 而 controller 只在 `allowed.allowed === false` 时才把 `reason` 当错误码用
 * （`controller/ai/openaiCompat.js:522-538`）⇒ **`allowlist_disabled` 永远到不了响应体。**
 *
 * ⭐ 服务端那边**早就有一张测试明令不许它成为码**：
 * `gatewayEventCodeDomain.e2e.test.js` 的「值域里没有 admin 那个死条目
 * `allowlist_disabled`」—— 理由写得很清楚：「它是 `isModelAllowed()` 的**放行**
 * reason（`allowed: true`），而闸门事件只记失败，所以它**永远不可能**被写到事件表。」
 *
 * ⇒ **两侧都写着「它不是码」，而客户端的清单里偏偏有它。**
 *
 * ── 为什么 Δ187 的跨仓锚点没抓到 ──────────────────────────────────────
 * `crossRepoErrorCodeAnchor.test.ts` 收的是 `code: '...'` 与 `.code = '...'`
 * 两种**错误码形态**；`allowlist_disabled` 在服务端出现的地方是 **`reason:`**，
 * 按那份守卫的**口径判据**（这个 `code` 是不是错误码）本来就不该被收 ——
 * ⭐ **那条守卫是对的，错的是清单。** 缺的是**反方向**：没人检查
 * 「清单里的码，在服务端是否真的以错误码形态存在」。
 *
 * ── 本文件刻意**不做什么** ────────────────────────────────────────────
 * ❌ 不做「`SERVER_EMITTED` ⊆ 服务端全部错误码」这种完备性断言。
 *   做不到：`daily_cap_reached` 在服务端是 `error.code = result.reason || 'insufficient_balance'`
 *   （`service/ai/openaiCompat.js:545`）—— 走的是**运行时值**，**任何静态扫都拿不到它**。
 *   ⭐ 与 Δ187「扫不到的那一跳」同源：把做不到的写成断言，只会让它恒红或恒绿。
 * ✅ 只做**能证明的那一条**：服务端以 `allowed: true` 产出的理由，
 *    不得出现在客户端「已发出码」清单里。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { probeDdnHubFile, crossRepoUnavailable } from '../../../test-utils/ddnHubRoot'

// ⚠️⚠️ `__dirname` = `src/services/llm/__tests__` → 上溯**四级**才是 `apps/desktop`
//   （tests→llm→services→**src**→desktop）。第一版写成三级 ⇒ 落在 `src/`
//   ⇒ 又拼一段 `src/services/…` ⇒ **双 src** ⇒ 三条断言一起 ENOENT。
//   ⭐ 「三条一起红」在这里不是「判据太严」，是**路径错了** —— 与 Δ187a / Δ191a 同族。
const ROOT = path.resolve(__dirname, '../../../..')      // apps/desktop
const REPO = path.resolve(__dirname, '../../../../../..') // clawdao 仓根
// ⚠️ Δ291：定位与降级策略改为**共享件**（本文件此前自带一份 `return` 静默通过，
//   而它自己的注释就写着「必须显式 skip 且不假装通过」—— 注释说了规矩、代码没照做）。
const GATE_PROBE = probeDdnHubFile(ROOT, 'server/app/service/platform/openaiCompat.js')
const GATE = GATE_PROBE.abs
const crossRepo = it.skipIf(crossRepoUnavailable(ROOT, 'server/app/service/platform/openaiCompat.js'))
const LEDGER = path.join(ROOT, 'src/services/llm/__tests__/gatewayErrorContractLedger.test.ts')

/** 白名单闸门里两种形态的 reason。⚠️ 不用 lookbehind / 命名捕获组（ADR-024 同族）。 */
const RE_REASON = /allowed:\s*(true|false)\s*,\s*reason:\s*'([a-z_]+)'/g

type Gate = { allowOnly: string[]; denyReasons: string[]; scanned: string[] }

function scanGate(): Gate {
  if (!GATE_PROBE.available) return { allowOnly: [], denyReasons: [], scanned: [] }
  const src = readFileSync(GATE, 'utf-8')
  const allowOnly: string[] = []
  const denyReasons: string[] = []
  for (const m of src.matchAll(RE_REASON)) {
    if (m[ 1 ] === 'true') allowOnly.push(m[ 2 ]!)
    else denyReasons.push(m[ 2 ]!)
  }
  return { allowOnly, denyReasons, scanned: [ GATE ] }
}

/** 从账本测试里**字面**取出 `SERVER_EMITTED` 数组。
 *
 *  ⚠️⚠️ **必须先剥注释**再提取 —— Δ187 同族教训：
 *  数组里那条「`allowlist_disabled` 刻意不在这里」的说明注释**本身带引号**，
 *  不剥注释就会被当成清单项提取出来 ⇒ 守卫对着自己的说明文字报错。
 *  （症状：改完缺陷反而更红，而真缺陷已经不在清单里了。）
 */
function clientEmitted(): string[] {
  const src = readFileSync(LEDGER, 'utf-8')
  const at = src.indexOf('const SERVER_EMITTED')
  if (at < 0) return []
  const open = src.indexOf('[', at)
  const close = src.indexOf(']', open)
  if (open < 0 || close < 0) return []
  const slice = src
    .slice(open + 1, close)
    .replace(/\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length))   // 块注释
    .replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length))         // 行注释
  return (slice.match(/'([a-z_]+)'/g) || []).map(s => s.replace(/'/g, ''))
}

describe('Δ196 放行理由不是错误码 不得进已发出码清单', () => {
  // ⭐ 防空抽与主判据**同族同命**（一起豁免）：豁免的语义是
  //   「这一族契约本次不跑」，把它单独留在外面会导致「显式豁免了却还是红的」。
  //   它仍然保留 `available` 断言 —— 对端在时就地验证「真的读到了」，
  //   对端不在且未豁免时它红（fail-closed），豁免时它进 skipped 计数。
  crossRepo('⚠️ 防空抽：闸门读得到 且 两种形态都扫到了 且 清单非空', () => {
    expect(GATE_PROBE.available, GATE_PROBE.reason).toBe(true)
    const gate = scanGate()
    expect(gate.scanned.length, '闸门文件没被扫到').toBe(1)
    // 两种形态都要扫到，否则「没扫到 allowed:true」会被读成「没有放行理由」
    expect(gate.allowOnly.length, '一个 `allowed: true` 的 reason 都没扫到 ⇒ 判据已失配')
      .toBeGreaterThan(0)
    expect(gate.denyReasons.length, '一个 `allowed: false` 的 reason 都没扫到 ⇒ 判据已失配')
      .toBeGreaterThan(0)
    expect(clientEmitted().length, '取不到客户端 SERVER_EMITTED ⇒ 判据已失配')
      .toBeGreaterThan(5)
  })

  crossRepo('⚠️ 反向对照：`allowed: false` 的 reason **必须**都在客户端清单里', () => {
    const gate = scanGate()
    const emitted = clientEmitted()
    const missing = gate.denyReasons.filter(r => !emitted.includes(r))
    // ⭐ 这条证明本文件**不是**「把闸门里的 reason 一律剔除」——
    //   同一个闸门里，被放行的 reason 要挡、被拒绝的 reason 要留在清单里。
    expect(
      missing,
      '这些 `allowed: false` 的 reason 不在客户端清单里了：'
      + `${missing.join(', ')}。它们**确实**会作为错误码进响应体（controller 只在 `
      + '`allowed.allowed === false` 时把 reason 当 code），所以必须登记。',
    ).toEqual([])
  })

  crossRepo('⭐⭐⭐ `allowed: true` 的放行理由 不得出现在已发出码清单里', () => {
    const gate = scanGate()
    const emitted = clientEmitted()
    const leaked = gate.allowOnly.filter(r => emitted.includes(r))
    expect(
      leaked,
      '⚠️ 客户端「服务端会发出的码」清单里混进了**放行理由**：'
      + `${leaked.join(', ')}。\n`
      + '服务端只在 `allowed: true`（放行）时返回它，而 controller 只在 '
      + '`allowed.allowed === false` 时把 reason 当错误码 ⇒ **它永远到不了响应体**。\n'
      + '后果：① 账本高估了服务端码域，让「每个码都被显式决定过」这个保证失真；'
      + '② 为它准备的 reason 映射与不可重试登记是**永不触发的死配置**，'
      + '读起来却像活覆盖；③ 服务端 `gatewayEventCodeDomain.e2e.test.js` 有一张测试'
      + '明令它不得成为码，两边口径已经打架。\n'
      + '请把它从 SERVER_EMITTED 移出；若确有理由保留映射，请在原处写明「前向防御，'
      + '当前服务端不可达」并指向本文件。',
    ).toEqual([])
  })
})
