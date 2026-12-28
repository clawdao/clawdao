/**
 * modelCatalog 单元测试（v2.11 P0）
 * 覆盖：createModelEntry / toProviderConfig / validateModel
 *
 * 2026-08-20 — Plan 36 deep refactor. BUILTIN_MODEL_TEMPLATES (the
 * 7-provider mini-set) was gutted in favour of BUILTIN_PROVIDERS
 * (mirrors pi-ai's catalog, 30+ providers). The template shape tests
 * now covered alongside builtinProviders.ts. This file covers the
 * createModelEntry / toProviderConfig / validateModel helpers only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Δ118：只有 `validateModel` 的 LLM 探活分支会用到 llmClient。
// `catalog.ts` 对 `./client` **只有一处动态 import**（第 362 行，且只取 `llmClient`），
// 所以整模块替换是安全的 —— 本文件其余测试走的是 apiKey 短路与纯函数，碰不到它。
const llmChatMock = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({
  llmClient: { chat: llmChatMock },
}))

import {
  createModelEntry,
  modelInputFromCapabilities,
  toProviderConfig,
  typeToDefaultCapability,
  type ModelEntry,
} from './catalog'

beforeEach(() => {
  llmChatMock.mockReset()
})

describe('modelCatalog', () => {
  describe('createModelEntry', () => {
    it('generates an id from name + category + type', () => {
      const entry = createModelEntry({
        name: 'OpenAI Test',
        type: 'llm',
        category: 'api',
        models: ['gpt-4o'],
        baseUrl: 'https://api.openai.com',
      })
      expect(entry.id).toMatch(/^api-llm-openai-test-/)
      expect(entry.enabled).toBe(true)
    })

    it('respects explicit enabled flag', () => {
      const entry = createModelEntry({
        name: 'Custom',
        type: 'llm',
        category: 'api',
        models: [],
        enabled: false,
      })
      expect(entry.enabled).toBe(false)
    })

    it('replaces whitespace in name with dashes', () => {
      const entry = createModelEntry({
        name: 'My Model Name',
        type: 'llm',
        category: 'api',
        models: [],
      })
      expect(entry.id).toContain('my-model-name')
    })

    it('defaults capabilities from type when not specified', () => {
      const entry = createModelEntry({
        name: 'Test',
        type: 'llm',
        category: 'api',
        models: [],
      })
      expect(entry.capabilities).toEqual(['text-generation'])
    })

    it('preserves explicit capabilities when provided', () => {
      const entry = createModelEntry({
        name: 'Test',
        type: 'vision',
        category: 'api',
        models: [],
        capabilities: ['image-understanding', 'image-generation'],
      })
      expect(entry.capabilities).toEqual(['image-understanding', 'image-generation'])
    })

    it('type llm defaults to text-generation', () => {
      expect(typeToDefaultCapability('llm')).toEqual(['text-generation'])
    })

    it('type stt defaults to speech-recognition', () => {
      expect(typeToDefaultCapability('stt')).toEqual(['speech-recognition'])
    })

    it('type tts defaults to speech-synthesis', () => {
      expect(typeToDefaultCapability('tts')).toEqual(['speech-synthesis'])
    })

    it('type vision defaults to image-understanding', () => {
      expect(typeToDefaultCapability('vision')).toEqual(['image-understanding'])
    })

    it('type image defaults to image-generation', () => {
      expect(typeToDefaultCapability('image')).toEqual(['image-generation'])
    })
  })

  // ⭐⭐⭐ 2026-12（用户批注 #1 / #2）—— 「模型能力标签」→「模型输入模态」。
  //
  // 标签的用途是「告诉程序这个模型能理解图片」，不是技能、也不该变成技能；
  // 它必须被翻译成 pi-ai 的 `Model.input`，否则 SDK 把「不知道」当成
  // 「不支持」⇒ 图片被静默丢弃（详见 providerSync.test.ts 里那段链路）。
  describe('modelInputFromCapabilities — 能力标签 → 输入模态（唯一翻译口径）', () => {
    it('capabilities 含 image-understanding ⇒ [text, image]', () => {
      expect(
        modelInputFromCapabilities({
          capabilities: ['text-generation', 'image-understanding'],
        }),
      ).toEqual(['text', 'image'])
    })

    it('type=vision ⇒ [text, image]', () => {
      expect(modelInputFromCapabilities({ type: 'vision' })).toEqual(['text', 'image'])
    })

    it('Ollama 探测能力含 vision ⇒ [text, image]', () => {
      expect(modelInputFromCapabilities({ probedCapabilities: ['completion', 'vision'] })).toEqual([
        'text',
        'image',
      ])
    })

    it('⭐ 其余情况返回 undefined（不凭空断言「仅文本」）', () => {
      // 「用户没勾那一项」≠「模型不能看图」⇒ 留空交给下游 fail-open 兜底。
      expect(modelInputFromCapabilities({ capabilities: ['text-generation'] })).toBeUndefined()
      expect(modelInputFromCapabilities({ capabilities: [] })).toBeUndefined()
      expect(modelInputFromCapabilities({})).toBeUndefined()
      // `image` 是「图像生成」，不是「能读图」。
      expect(modelInputFromCapabilities({ probedCapabilities: ['image'] })).toBeUndefined()
    })

    it('⭐ 与 typeToDefaultCapability 互逆（vision ⇄ image-understanding）', () => {
      const caps = typeToDefaultCapability('vision')
      expect(modelInputFromCapabilities({ capabilities: caps })).toEqual(['text', 'image'])
    })
  })

  describe('toProviderConfig', () => {
    it('maps entry fields to provider config', () => {
      const entry: ModelEntry = {
        id: 'test-1',
        name: 'OpenAI',
        type: 'llm',
        category: 'api',
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-test',
        models: ['gpt-4o'],
        defaultModel: 'gpt-4o',
        enabled: true,
      }
      const cfg = toProviderConfig(entry)
      expect(cfg.id).toBe('test-1')
      expect(cfg.name).toBe('OpenAI')
      expect(cfg.category).toBe('llm')
      expect(cfg.baseUrl).toBe('https://api.openai.com')
      expect(cfg.apiKey).toBe('sk-test')
      expect(cfg.models).toEqual(['gpt-4o'])
      expect(cfg.defaultModel).toBe('gpt-4o')
      expect(cfg.enabled).toBe(true)
    })

    it('copies the api protocol override from the entry (Plan 037-B)', () => {
      const entry: ModelEntry = {
        id: 'minimax-cn-1',
        name: 'MiniMax (CN)',
        type: 'llm',
        category: 'api',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        api: 'anthropic-messages',
        models: ['MiniMax-M3'],
        defaultModel: 'MiniMax-M3',
        enabled: true,
      }
      const cfg = toProviderConfig(entry)
      expect(cfg.api).toBe('anthropic-messages')
    })

    it('leaves api undefined when the entry has no override', () => {
      const entry: ModelEntry = {
        id: 'test-2',
        name: 'OpenAI',
        type: 'llm',
        category: 'api',
        models: ['gpt-4o'],
        enabled: true,
      }
      const cfg = toProviderConfig(entry)
      expect(cfg.api).toBeUndefined()
    })

    it('collapses vision type into llm category', () => {
      const entry: ModelEntry = {
        id: 'vision-1',
        name: 'VisionAPI',
        type: 'vision',
        category: 'api',
        models: ['vision-v1'],
        enabled: true,
      }
      const cfg = toProviderConfig(entry)
      expect(cfg.category).toBe('llm')
    })

    it('preserves stt/tts/image type directly', () => {
      for (const t of ['stt', 'tts', 'image'] as const) {
        const entry: ModelEntry = {
          id: `${t}-1`,
          name: `${t}-api`,
          type: t,
          category: 'api',
          models: [`${t}-model`],
          enabled: true,
        }
        const cfg = toProviderConfig(entry)
        expect(cfg.category).toBe(t)
      }
    })
  })

  describe('validateModel (video-generation apiKey check)', () => {
    it('requires apiKey when capabilities include video-generation', async () => {
      const { validateModel } = await import('./catalog')
      const result = await validateModel({
        id: 'hailuo-1',
        name: 'MiniMax-Hailuo',
        type: 'image',
        category: 'api',
        baseUrl: 'https://api.minimaxi.com/v1',
        apiKey: '',
        models: ['hailuo'],
        enabled: true,
        capabilities: ['video-generation'],
      })
      expect(result.valid).toBe(false)
      expect(result.error).toContain('API Key')
    })

    it('passes when apiKey is present for video-generation', async () => {
      const { validateModel } = await import('./catalog')
      const result = await validateModel({
        id: 'hailuo-2',
        name: 'MiniMax-Hailuo',
        type: 'image',
        category: 'api',
        baseUrl: 'https://api.minimaxi.com/v1',
        apiKey: 'sk-test-key',
        models: ['hailuo'],
        enabled: true,
        capabilities: ['video-generation'],
      })
      // Should not fail with apiKey error; the apiKey check passes
      // and the function proceeds to make network calls which may fail
      // but we just verify the apiKey check didn't fail
      if (result.error) {
        expect(result.error).not.toContain('API Key')
      }
    })
  })

  // ── plan 065 Δ118 ────────────────────────────────────────────────────
  // LLM/vision 条目的探活是 `validateModel` 里**唯一没有时间预算**的一条：
  // 同一个函数里 local 5s / ollama 5s / v1-models 10s / health-ping 都有。
  // 而 `pi-chat.ts` 里 timeout 零匹配、launcher 的 LlmChatRequest 也没有该字段
  // ⇒ 厂商一卡，设置里的弹窗就永远转下去，而厂商那边仍在生成、账照扣。
  //
  // ── 能力边界（说清它**不**保证什么）───────────────────────────────
  // 这条钉的是**调用点契约**（「这一次 chat 带了预算」），
  // 不是「超时真的中止了请求」—— 后者由 `client.retryAbort.test.ts` 负责
  // （`chat()` → `composeAttemptSignal` → fetch 真的断）。
  // 与 `gatewayIdempotency.test.ts` 的「带上幂等键」是同一种钉法。
  describe('validateModel — LLM 探活的时间预算（Δ118）', () => {
    it('打厂商的那次 chat 必须带 timeoutMs，且与本文件 v1-models 策略一致（10s）', async () => {
      llmChatMock.mockResolvedValueOnce({ text: 'hi' })

      const { validateModel } = await import('./catalog')
      const result = await validateModel({
        id: 'openai-probe',
        name: 'OpenAI',
        type: 'llm',
        category: 'api',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-probe',
        models: ['gpt-4o'],
        enabled: true,
      })

      const seen = llmChatMock.mock.calls[0]?.[0] as { timeoutMs?: number } | undefined
      expect(seen, '压根没调到 llmClient.chat ⇒ 探活路径变了，先确认再改这条测试')
        .toBeDefined()
      expect(seen!.timeoutMs, '这次探活没有预算 ⇒ 厂商卡住时 UI 永远转下去').toBe(10000)
      expect(result.valid).toBe(true)
    })
  })
})
