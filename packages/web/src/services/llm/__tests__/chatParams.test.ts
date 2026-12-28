/**
 * resolveChatParams 单元测试 — v1.0.25 fix-llm-chat-params + v1.0.27 L4 session-override
 *
 * 覆盖矩阵（13 个 case）：
 *  1. 4 段优先级：per-call > session > user > model
 *  2. perCall undefined 不覆盖（defer to next layer）
 *  3. entry.chatParams 缺失时回退到 user/perCall
 *  4. entry 整个为 null（缺省 modelEntry）
 *  5. 空 userOverrides / perCallOptions（不破坏）
 *  6. 嵌套 key 按字面 key 处理（不做 deep merge）
 *  7. 不在 model 也不在 user 的 perCall key 被加上
 *  8. user 设置 temperature: 0.5，per-call 不动，仍得 0.5
 *  9. Boolean false / number 0 / empty string 显式覆盖（与 undefined 区别）
 *  10. v1.0.27 — sessionOverride 覆盖 user
 *  11. v1.0.27 — sessionOverride null = "以员工为准"，跳过本层
 *  12. v1.0.27 — sessionOverride empty {} = "以员工为准"，跳过本层
 *  13. v1.0.27 — perCall 仍然最高（压过 sessionOverride）
 */
import { describe, it, expect } from 'vitest'
import { resolveChatParams } from '../chatParams'
import { CHAT_PARAM_KEYS } from '../chatParams'
import type { ModelEntry } from '../catalog'

const baseEntry = (overrides?: Partial<ModelEntry['chatParams']>): ModelEntry => ({
  id: 'test-entry',
  name: 'Test',
  type: 'llm',
  category: 'api',
  models: ['m1'],
  enabled: true,
  chatParams: {
    [CHAT_PARAM_KEYS.TEMPERATURE]: 0.7,
    [CHAT_PARAM_KEYS.TOP_P]: 0.9,
    [CHAT_PARAM_KEYS.MAX_TOKENS]: 4096,
    'thinking.budget_tokens': 8000,
    ...overrides,
  },
})

/** Δ58 用：模型默认温度（baseEntry 里的那份），断言「保底」时的期望值。 */
const MODEL_TEMPERATURE = baseEntry().chatParams[CHAT_PARAM_KEYS.TEMPERATURE] as number

describe('resolveChatParams', () => {
  it('case 1: per-call overrides user overrides model', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const perCall = { temperature: 0 }
    const result = resolveChatParams(entry, user, perCall)
    expect(result.temperature).toBe(0)
  })

  it('case 2: perCall undefined defers to next layer (not override)', () => {
    const entry = baseEntry()
    const user = { temperature: 0.3 }
    const perCall = { temperature: undefined }
    const result = resolveChatParams(entry, user, perCall)
    expect(result.temperature).toBe(0.3) // user wins because perCall is undefined
  })

  it('case 3: entry.chatParams missing falls back to user/perCall', () => {
    const entry: ModelEntry = { ...baseEntry(), chatParams: undefined }
    const user = { top_p: 0.5 }
    const perCall = { max_tokens: 1024 }
    const result = resolveChatParams(entry, user, perCall)
    expect(result.top_p).toBe(0.5)
    expect(result.max_tokens).toBe(1024)
    expect(result.temperature).toBeUndefined()
  })

  it('case 4: entry is null entirely (caller has no modelEntry)', () => {
    const user = { temperature: 0.4 }
    const perCall = { top_p: 0.6 }
    const result = resolveChatParams(null, user, perCall)
    expect(result.temperature).toBe(0.4)
    expect(result.top_p).toBe(0.6)
  })

  it('case 5: empty userOverrides / perCallOptions does not break', () => {
    const entry = baseEntry()
    const result1 = resolveChatParams(entry, undefined, undefined)
    expect(result1.temperature).toBe(0.7)
    expect(result1.max_tokens).toBe(4096)
    const result2 = resolveChatParams(entry, {}, {})
    expect(result2.temperature).toBe(0.7)
  })

  it('case 6: nested key (thinking.budget_tokens) treated as literal key (no deep merge)', () => {
    const entry = baseEntry({ 'thinking.budget_tokens': 8000 })
    const user = { 'thinking.budget_tokens': 4000 }
    const result = resolveChatParams(entry, user, undefined)
    // user 完全覆盖 model（不做 partial merge）
    expect(result['thinking.budget_tokens']).toBe(4000)
  })

  it('case 7: perCall key not in model or user is added', () => {
    const entry = baseEntry()
    const result = resolveChatParams(
      entry,
      undefined,
      { [CHAT_PARAM_KEYS.REASONING_EFFORT]: 'high' as const },
    )
    expect(result[CHAT_PARAM_KEYS.REASONING_EFFORT]).toBe('high')
    expect(result.temperature).toBe(0.7) // model default preserved
  })

  it('case 8: user setting persists when per-call does not touch it', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const perCall = { top_p: 0.95 }
    const result = resolveChatParams(entry, user, perCall)
    expect(result.temperature).toBe(0.5) // user wins (per-call doesn't touch)
    expect(result.top_p).toBe(0.95) // per-call wins over model default 0.9
  })

  it('case 9: explicit falsy values (false / 0 / "") DO override (only undefined defers)', () => {
    const entry = baseEntry()
    const perCall = {
      [CHAT_PARAM_KEYS.THINKING_ENABLED]: false,
      [CHAT_PARAM_KEYS.TEMPERATURE]: 0,
      [CHAT_PARAM_KEYS.STOP_SEQUENCES]: '',
    }
    const result = resolveChatParams(entry, undefined, perCall)
    expect(result[CHAT_PARAM_KEYS.THINKING_ENABLED]).toBe(false)
    expect(result[CHAT_PARAM_KEYS.TEMPERATURE]).toBe(0)
    expect(result[CHAT_PARAM_KEYS.STOP_SEQUENCES]).toBe('')
  })

  // ── v1.0.27 — L4 per-session override ──
  it('case 10: sessionOverride beats user (L4 > L2)', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const session = { temperature: 0.2 }
    const result = resolveChatParams(entry, user, undefined, session)
    expect(result.temperature).toBe(0.2)
  })

  it('case 11: sessionOverride = null = "以员工为准"，跳过 L4 走 L2', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const result = resolveChatParams(entry, user, undefined, null)
    expect(result.temperature).toBe(0.5)
  })

  it('case 12: sessionOverride = empty {} = "以员工为准"，跳过 L4 走 L2', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const result = resolveChatParams(entry, user, undefined, {})
    expect(result.temperature).toBe(0.5)
  })

  // ── Δ58：同一句契约，三层必须**行为一致** ────────────────────────────
  //
  // `services/llm/types.ts:125` 声明的契约是：
  //   > Undefined defers to the next layer; explicit `false`/`0`/`""` does override.
  //
  // 修复前只有 Layer 4（perCall）真的这么做了；Layer 2 / Layer 3 用对象展开，
  // **展开不过滤 undefined**，于是「键存在但值是 undefined」会把低层默认值擦掉。
  //
  // 为什么这个洞一直没被发现：**上面的 case 2 测的正是 perCall 的 undefined 语义** ——
  // 也就是说测试覆盖了唯一实现正确的那一层，另外两层一个用例都没有。
  // 「覆盖了正确的那层」很容易被误读成「覆盖了这条契约」。

  it('Δ58-a: userOverrides 里值为 undefined 的键，不得擦掉模型默认值', () => {
    // 破坏①：把 Layer 2 改回 `{ ...modelDefaults, ...userOverrides }` → 本条会红。
    const entry = baseEntry()
    const result = resolveChatParams(entry, { temperature: undefined }, undefined)
    expect(result.temperature, '模型配好的温度被 undefined 擦掉了').toBe(MODEL_TEMPERATURE)
  })

  it('Δ58-b: sessionOverride 里值为 undefined 的键，同理', () => {
    // 破坏②：把 Layer 3 改回展开 → 本条会红。
    const entry = baseEntry()
    const result = resolveChatParams(entry, undefined, undefined, { temperature: undefined })
    expect(result.temperature).toBe(MODEL_TEMPERATURE)
  })

  it('Δ58-c: undefined 让位与显式 falsy 覆盖，两半在三层都成立', () => {
    // 破坏③：把 mergeDefinedLayer 的 `!== undefined` 写成真值判断
    //   （`if (value)`）→ 本条会红：显式 0 / false / '' 会被当没设置。
    //   契约是两半，缺任何一半都不对。
    const entry = baseEntry()
    for (const layer of [ 'user', 'session', 'perCall' ] as const) {
      const undefinedCase = layer === 'user'
        ? resolveChatParams(entry, { temperature: undefined }, undefined)
        : layer === 'session'
          ? resolveChatParams(entry, undefined, undefined, { temperature: undefined })
          : resolveChatParams(entry, undefined, { temperature: undefined })
      expect(undefinedCase.temperature, `${layer} 层：undefined 应让位`).toBe(MODEL_TEMPERATURE)

      const falsyCase = layer === 'user'
        ? resolveChatParams(entry, { temperature: 0 }, undefined)
        : layer === 'session'
          ? resolveChatParams(entry, undefined, undefined, { temperature: 0 })
          : resolveChatParams(entry, undefined, { temperature: 0 })
      expect(falsyCase.temperature, `${layer} 层：显式 0 应覆盖`).toBe(0)
    }
  })

  it('Δ58-d: 同一个对象同时进 userOverrides 与 perCall（SessionPanel 的真实调用形状）', () => {
    // 破坏④：Layer 2 的 undefined 过滤被去掉 → 本条会红。
    //
    // `SessionPanel` 就是这么调的（`llm.chatParams` 传了两次）：
    //   chatParams: llm.chatParams,     → perCallLayer（Layer 4）
    //   userOverrides: llm.chatParams,  → Layer 2
    // 修复前 Layer 2 先把键擦掉，Layer 4 的 undefined 跳过**补不回来** ——
    // 两层都"正确"地处理了 undefined，结果仍然丢值。
    const entry = baseEntry()
    const same = { temperature: undefined, top_p: 0.9 }
    const result = resolveChatParams(entry, same, same)
    expect(result.temperature, '模型默认温度被同一个对象在 Layer 2 擦掉了').toBe(MODEL_TEMPERATURE)
    expect(result.top_p, '同对象里显式设置的那个键应正常生效').toBe(0.9)
  })

  it('Δ58-e: 低层没有的键，值为 undefined 时不应凭空出现', () => {
    // 反向：也不能因为跳过 undefined 就把键**加进来**。
    // 破坏⑤：mergeDefinedLayer 改成先把 overlay 的所有键写进 out → 本条会红。
    //
    // ⚠️ 键必须挑一个**模型默认值里本来就没有**的 ——
    //   第一版挑了 top_p，而 baseEntry 里恰好有 top_p: 0.9，
    //   于是 \`in\` 判定测的其实是「底层有没有」，与本条要测的东西无关。
    const entry = baseEntry()
    expect(entry.chatParams[CHAT_PARAM_KEYS.STOP_SEQUENCES], '先确认这个键底层确实没有')
      .toBeUndefined()

    const result = resolveChatParams(entry, { [CHAT_PARAM_KEYS.STOP_SEQUENCES]: undefined }, undefined)
    expect(CHAT_PARAM_KEYS.STOP_SEQUENCES in result).toBe(false)
  })

  it('case 13: perCall still beats sessionOverride (L4 < L3 per-call)', () => {
    const entry = baseEntry()
    const user = { temperature: 0.5 }
    const session = { temperature: 0.2 }
    const perCall = { temperature: 0 }
    const result = resolveChatParams(entry, user, perCall, session)
    expect(result.temperature).toBe(0) // perCall wins
  })
})
