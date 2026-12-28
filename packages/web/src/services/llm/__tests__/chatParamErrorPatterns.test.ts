/**
 * chatParamErrorPatterns 单元测试 — v1.0.25 fix-llm-chat-params
 *
 * 覆盖 6 个核心 pattern + 1 个反例（无关错误不匹配）。
 *
 * ── Δ185（plan 065）：其中 3 条的 `adjust` 期望被改写 ──────────────────
 * 原来 pattern 1 / 2 / 4 断言「删掉（或减半）那个键然后重试」。
 * Δ185 证明那些改动**到不了对端** —— `/api/llm/chat` 的对端只解构顶层
 * `temperature` / `maxTokens`，`reasoning.effort` / `thinking.*` / `tools`
 * 在那条路上**没有槽位** ⇒ 那样重试等于原样重发，必然再失败一次。
 * 契约里本就写好的出路是 `adjust` 返回 `null`（abort retry）⇒ 期望改为 `toBeNull()`。
 *
 * ⭐ 但**「匹配」部分一行没动也一行不能动**：pattern 1/2/4 仍然必须被
 * 那些报文命中（`expect(p).toBeDefined()` 守着）。Δ185 改的是命中**之后**
 * 做什么，不是「还认不认得这句报错」。
 *
 * ⭐⭐ 顺带修正一处**靠崩溃守的断言**：原先那 3 条有效 pattern 写成
 * `expect(adjusted!.temperature).toBe(1)` —— `adjusted` 为 `null` 时它
 * 确实会红，但理由是抛 `TypeError: Cannot read properties of null`，
 * 读失败信息的人看不出「到底哪条不变式破了」。现在显式先钉「不得为 null」。
 */
import { describe, it, expect } from 'vitest'
import { CHAT_PARAM_ERROR_PATTERNS } from '../chatParams'

const matchFirst = (body: string) =>
  CHAT_PARAM_ERROR_PATTERNS.find((p) => p.match.test(body))

/**
 * 命中之后：`adjust` 必须真的改出**不同**的 params。
 *
 * ⭐ 本函数**只用于「有效」的那几条**（温度 / max_tokens / context length）——
 * 它们经 `toWireBody` 派生成对端有槽位的顶层字段，所以必须真的重试。
 * 「无效」的那几条断言的是 `toBeNull()`，不要用本函数。
 *
 * ⚠️⚠️ Δ185 第一版这里写着「`out === null` 就提前返回」，那是个**空抽**：
 *   它让「把所有 pattern 都改成 abort」这条降级能悄悄通过（实测：温度那条
 *   在那种变异下**照样绿**）。凡是「这里应该发生什么」的守卫，
 *   提前返回 = 什么都没断言。
 */
const expectEffectiveAdjust = (
  p: { describe: string; adjust: (r: Record<string, unknown>) => Record<string, unknown> | null },
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) => {
  const out = p.adjust({ ...before })
  expect(out, `「${p.describe}」返回了 null —— 它改的键在 /api/llm/chat 上有槽位，必须重试`).not.toBeNull()
  expect(out, `「${p.describe}」既没中止，也没改变任何键`).not.toEqual(before)
  expect(out, `「${p.describe}」改出来的键与期望不符`).toEqual(after)
}

describe('CHAT_PARAM_ERROR_PATTERNS', () => {
  it('matches Kimi temperature rejection → adjust to 1', () => {
    const p = matchFirst('{"error":"invalid temperature: must be 1"}')
    expect(p).toBeDefined()
    expectEffectiveAdjust(p!, { temperature: 0, max_tokens: 4096 },
      { temperature: 1, max_tokens: 4096 })
  })

  it('matches reasoning.effort not supported → abort retry (键无槽位，改了也到不了对端)', () => {
    const p = matchFirst('{"error":"reasoning_effort not supported on this model"}')
    // 匹配能力本身没有被 Δ185 削弱 —— 它仍然认得这句报错。
    expect(p).toBeDefined()
    // 命中之后**中止重试**：改 `reasoning.effort` 到达不了 `/api/llm/chat` 的对端。
    expect(p!.adjust({ temperature: 0.7, 'reasoning.effort': 'high' })).toBeNull()
  })

  it('matches thinking budget too large → abort retry (键无槽位，减半也到不了对端)', () => {
    const p = matchFirst('{"error":"thinking.budget_tokens too large: 32000 > 16000"}')
    expect(p).toBeDefined()
    expect(p!.adjust({ 'thinking.budget_tokens': 32000 })).toBeNull()
  })

  it('matches max_tokens too large → clamp to 4096', () => {
    const p = matchFirst('{"error":"max_tokens too large for model"}')
    expect(p).toBeDefined()
    // ⭐ 显式钉「不得为 null」：max_tokens 经 `toWireBody` 派生成顶层 `maxTokens`，
    //   对端有槽位 ⇒ 这一条**必须**真的重试。
    expectEffectiveAdjust(p!, { max_tokens: 200000 }, { max_tokens: 4096 })
  })

  it('matches tool calls not supported → abort retry (键无槽位，删了也到不了对端)', () => {
    const p = matchFirst('{"error":"function calling unavailable on this model"}')
    expect(p).toBeDefined()
    expect(p!.adjust({
      temperature: 0.7,
      tools: [{ type: 'function', function: { name: 'x', description: '', parameters: {} } }],
      tool_choice: 'auto',
    })).toBeNull()
  })

  it('matches context length exceeded → halve max_tokens (min 256)', () => {
    const p = matchFirst('{"error":"context length exceeded: 200k tokens"}')
    expect(p).toBeDefined()
    expectEffectiveAdjust(p!, { max_tokens: 8192 }, { max_tokens: 4096 })
  })

  it('does NOT match unrelated 4xx errors (e.g. 401 unauthorized)', () => {
    const p = matchFirst('{"error":"unauthorized: invalid api key"}')
    expect(p).toBeUndefined()
  })
})
