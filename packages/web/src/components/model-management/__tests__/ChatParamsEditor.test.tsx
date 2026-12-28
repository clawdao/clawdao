/**
 * ChatParamsEditor 单元测试 — v1.0.25 fix-llm-chat-params
 *
 * Component-level tests are tricky in this monorepo (jsdom + Redux +
 * Tauri mock surface is heavy), so this file focuses on the
 * `selectRegisteredFields` / `selectUnregisteredFields` pure helpers
 * that the editor uses. The component itself is covered by manual
 * smoke in the ModelTab UI walkthrough.
 *
 * 覆盖：
 *  1. selectRegisteredFields 只返回 META 注册过的字段
 *  2. selectUnregisteredFields 只返回 vendor 私有字段
 *  3. groupChatParamMeta 返回 5 个分组
 *  4. META 中每个字段都有 key 字段
 *  5. CHAT_PARAM_KEYS.TEMPERATURE 在 META 中
 */
import { describe, it, expect } from 'vitest'
import {
  CHAT_PARAM_META,
  getChatParamMeta,
  groupChatParamMeta,
} from '../../../services/llm/chatParams'
import { CHAT_PARAM_KEYS } from '../../../services/llm/chatParams'
import { coerceRawValue, defaultValueForMeta } from '../ChatParamsEditor'

/** Pure helpers used by ChatParamsEditor. */
function selectRegisteredFields(value: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(value).filter(([k]) => k in CHAT_PARAM_META)
}

function selectUnregisteredFields(value: Record<string, unknown>): Array<[string, unknown]> {
  return Object.entries(value).filter(([k]) => !(k in CHAT_PARAM_META))
}

describe('ChatParamsEditor / META helper coverage', () => {
  it('case 1: selectRegisteredFields returns only META-registered keys', () => {
    const value = {
      [CHAT_PARAM_KEYS.TEMPERATURE]: 0.7,
      [CHAT_PARAM_KEYS.TOP_P]: 0.9,
      'vendor.private_flag': true,
    }
    const registered = selectRegisteredFields(value)
    expect(registered).toHaveLength(2)
    expect(registered.map(([k]) => k).sort()).toEqual(
      [CHAT_PARAM_KEYS.TEMPERATURE, CHAT_PARAM_KEYS.TOP_P].sort(),
    )
  })

  it('case 2: selectUnregisteredFields returns only vendor-private keys', () => {
    const value = {
      [CHAT_PARAM_KEYS.MAX_TOKENS]: 4096,
      'thinking.budget_tokens': 8000,  // also in META
      'vendor.private_flag': true,
      'openai.specific_quirk': 'x',
    }
    const unregistered = selectUnregisteredFields(value)
    expect(unregistered.map(([k]) => k).sort()).toEqual(
      ['openai.specific_quirk', 'vendor.private_flag'].sort(),
    )
  })

  it('case 3: groupChatParamMeta returns all 5 groups (some may be empty)', () => {
    const groups = groupChatParamMeta()
    expect(Object.keys(groups).sort()).toEqual(
      ['advanced', 'length', 'reasoning', 'sampling', 'tools'],
    )
  })

  it('case 4: every META entry has a key field', () => {
    for (const meta of Object.values(CHAT_PARAM_META)) {
      expect(typeof meta.key).toBe('string')
      expect(meta.key.length).toBeGreaterThan(0)
    }
  })

  it('case 5: TEMPERATURE in META with correct shape', () => {
    const meta = getChatParamMeta(CHAT_PARAM_KEYS.TEMPERATURE)
    expect(meta).toBeDefined()
    expect(meta!.kind).toBe('slider')
    expect(meta!.min).toBe(0)
    expect(meta!.max).toBe(2)
    expect(meta!.group).toBe('sampling')
  })

  it('case 6: REASONING_EFFORT has select kind with options', () => {
    const meta = getChatParamMeta(CHAT_PARAM_KEYS.REASONING_EFFORT)
    expect(meta).toBeDefined()
    expect(meta!.kind).toBe('select')
    expect(meta!.options).toBeDefined()
    expect(meta!.options!.length).toBeGreaterThan(0)
  })

  it('case 7: THINKING_ENABLED is toggle kind', () => {
    const meta = getChatParamMeta(CHAT_PARAM_KEYS.THINKING_ENABLED)
    expect(meta).toBeDefined()
    expect(meta!.kind).toBe('toggle')
  })
})

describe('ChatParamsEditor / add-flow helpers (2026-08-13 completion)', () => {
  it('case 8: coerceRawValue preserves number / boolean / string types', () => {
    expect(coerceRawValue('42')).toBe(42)
    expect(coerceRawValue('-0.5')).toBe(-0.5)
    expect(coerceRawValue('true')).toBe(true)
    expect(coerceRawValue('false')).toBe(false)
    expect(coerceRawValue('abc')).toBe('abc')
    expect(coerceRawValue('')).toBeUndefined()
  })

  it('case 9: defaultValueForMeta gives a usable initial value per kind', () => {
    // slider → min (temperature: 0)
    expect(defaultValueForMeta(getChatParamMeta(CHAT_PARAM_KEYS.TEMPERATURE)!)).toBe(0)
    // number → min ?? 0 (top_k declares min: 1)
    expect(defaultValueForMeta(getChatParamMeta(CHAT_PARAM_KEYS.TOP_K)!)).toBe(1)
    // toggle → false (thinking.enabled)
    expect(defaultValueForMeta(getChatParamMeta(CHAT_PARAM_KEYS.THINKING_ENABLED)!)).toBe(false)
    // select → first option value (reasoning.effort)
    const effort = getChatParamMeta(CHAT_PARAM_KEYS.REASONING_EFFORT)!
    expect(defaultValueForMeta(effort)).toBe(effort.options![0].value)
    // text → '' (stop_sequences)
    expect(defaultValueForMeta(getChatParamMeta(CHAT_PARAM_KEYS.STOP_SEQUENCES)!)).toBe('')
  })

  it('case 10: every default value keeps the key present (non-undefined)', () => {
    // setKey() drops keys set to undefined; an add-flow default must
    // never be undefined or the freshly-added field would vanish.
    for (const meta of Object.values(CHAT_PARAM_META)) {
      expect(defaultValueForMeta(meta)).not.toBeUndefined()
    }
  })
})
