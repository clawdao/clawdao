/**
 * v1.0.23 Provider 4 能力抽象测试
 *
 * 覆盖：
 * - capabilities.ts CAPABILITY_CATALOG 含 omni-realtime
 * - 5 个核心 provider 的 capabilities 字段正确
 * - tts.ts synthesizeByCapability 路由正确
 * - stt.ts transcribeByCapability 路由正确
 * - embedding.ts FakeEmbeddingProvider + getEmbeddingProviderByCapability
 */

import { describe, it, expect } from 'vitest';
import { CAPABILITY_CATALOG, isKnownCapability } from '../capabilities';
import { pickTtsProviderId, synthesizeByCapability } from '../tts';
import { pickSttProviderId, transcribeByCapability } from '../stt';
// 038 P1.1：旧 FakeEmbeddingProvider / getEmbeddingProviderByCapability
// 已删除（embedding.ts 收为 llmEmbed 的 thin shell），对应两个 describe
// （'v1.0.23 FakeEmbeddingProvider' / 'v1.0.23 getEmbeddingProviderByCapability'）
// 在文件底部已移除。原 8 个测试测的是不再存在的实现，删测试不是删覆盖。
// 真实 embedding 行为由 services/llm/dispatch.ts 的 llmEmbed 覆盖
// （dispatch.test.ts / capability resolve 链路）。

describe('v1.0.23 CAPABILITY_CATALOG', () => {
  it('contains omni-realtime capability', () => {
    expect(isKnownCapability('omni-realtime')).toBe(true);
    const omni = CAPABILITY_CATALOG.find((c) => c.value === 'omni-realtime');
    expect(omni).toBeDefined();
    expect(omni?.kind).toBe('generation');
  });

  it('contains all 9 base capabilities', () => {
    const values = CAPABILITY_CATALOG.map((c) => c.value);
    expect(values).toContain('text-generation');
    expect(values).toContain('text-understanding');
    expect(values).toContain('image-generation');
    expect(values).toContain('image-understanding');
    expect(values).toContain('video-generation');
    expect(values).toContain('speech-synthesis');
    expect(values).toContain('speech-recognition');
    expect(values).toContain('embedding');
    expect(values).toContain('omni-realtime');
  });
});

// 2026-08-20 — Plan 36 deep refactor. The BUILTIN_MODEL_TEMPLATES
// capabilities-fields tests (OpenAI / Anthropic / Qwen / Gemini /
// 火山引擎) were removed when the 7-provider mini-set was gutted in
// favour of BUILTIN_PROVIDERS (mirrors pi-ai's catalog, 30+ providers).
// The provider-4 capabilities data is now sourced from
// `apps/desktop/src-tauri/resources/embedded/agent-server/node_modules/
// @earendil-works/pi-ai/dist/providers/*.models.js` — there's no
// renderer-side copy to test against. CAPABILITY_CATALOG and the
// provider-pickers (pickTtsProviderId / pickSttProviderId /
// getEmbeddingProviderByCapability) below are unaffected.

describe('v1.0.23 pickTtsProviderId', () => {
  const emptyCtx = { activeModelByCapability: {}, entriesById: {} };

  it('returns web-speech-api when no entry bound', () => {
    expect(pickTtsProviderId(emptyCtx.activeModelByCapability, emptyCtx.entriesById)).toBe('web-speech-api');
  });

  it('returns openai for OpenAI entries', () => {
    const activeModelByCapability = { 'speech-synthesis': 'openai-1' };
    const entriesById = { 'openai-1': { id: 'openai-1', name: 'OpenAI', apiKey: 'sk-test' } };
    expect(pickTtsProviderId(activeModelByCapability, entriesById)).toBe('openai');
  });

  it('returns openai-compatible for Qwen / DashScope entries', () => {
    const activeModelByCapability = { 'speech-synthesis': 'qwen-1' };
    const entriesById = { 'qwen-1': { id: 'qwen-1', name: 'Qwen (DashScope)', apiKey: 'sk-qwen' } };
    expect(pickTtsProviderId(activeModelByCapability, entriesById)).toBe('openai-compatible');
  });

  it('returns aigc-local for CosyVoice / 本地 entries', () => {
    const activeModelByCapability = { 'speech-synthesis': 'cosy-1' };
    const entriesById = { 'cosy-1': { id: 'cosy-1', name: 'CosyVoice Local' } };
    expect(pickTtsProviderId(activeModelByCapability, entriesById)).toBe('aigc-local');
  });

  it('falls back to web-speech-api for unknown entries', () => {
    const activeModelByCapability = { 'speech-synthesis': 'unknown-1' };
    const entriesById = { 'unknown-1': { id: 'unknown-1', name: 'Mystery Provider' } };
    expect(pickTtsProviderId(activeModelByCapability, entriesById)).toBe('web-speech-api');
  });
});

describe('v1.0.23 pickSttProviderId', () => {
  const emptyCtx = { activeModelByCapability: {}, entriesById: {} };

  it('returns web-speech-api when no entry bound', () => {
    expect(pickSttProviderId(emptyCtx.activeModelByCapability, emptyCtx.entriesById)).toBe('web-speech-api');
  });

  it('returns openai for OpenAI entries', () => {
    const activeModelByCapability = { 'speech-recognition': 'openai-1' };
    const entriesById = { 'openai-1': { id: 'openai-1', name: 'OpenAI' } };
    expect(pickSttProviderId(activeModelByCapability, entriesById)).toBe('openai');
  });

  it('returns openai-compatible for Qwen entries', () => {
    const activeModelByCapability = { 'speech-recognition': 'qwen-asr' };
    const entriesById = { 'qwen-asr': { id: 'qwen-asr', name: 'Qwen (DashScope)' } };
    expect(pickSttProviderId(activeModelByCapability, entriesById)).toBe('openai-compatible');
  });

  it('returns funasr-local for FunASR entries', () => {
    const activeModelByCapability = { 'speech-recognition': 'funasr-1' };
    const entriesById = { 'funasr-1': { id: 'funasr-1', name: 'FunASR (Local)' } };
    expect(pickSttProviderId(activeModelByCapability, entriesById)).toBe('funasr-local');
  });
});

// 038 P1.1：以下两个 describe 块（FakeEmbeddingProvider /
// getEmbeddingProviderByCapability）整段删除 — 旧实现已不存在。
