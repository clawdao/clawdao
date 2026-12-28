/**
 * Tests for v1.0.23 Provider 4 capabilities catalog + routing.
 */

import { describe, it, expect } from 'vitest';
import {
  PROVIDER_CATALOG,
  ALL_CAPABILITIES,
  findProvider,
  selectProviderFor,
  detectCapabilitiesFromEnv,
  defaultModelFor,
  providersForCapability,
  EMPTY_PROVIDER_SELECTION,
  type ProviderSelection,
} from '../providerCatalog';

describe('PROVIDER_CATALOG', () => {
  it('contains 8 providers (7 legacy LLM + volcengine)', () => {
    expect(PROVIDER_CATALOG.length).toBe(8);
  });

  it('qwen declares all 5 capabilities', () => {
    const qwen = findProvider('qwen')!;
    expect(qwen.capabilities).toEqual(
      expect.arrayContaining(['llm', 'omni', 'embedding', 'tts', 'asr']),
    );
    expect(qwen.capabilities.length).toBe(5);
  });

  it('openai declares llm + tts + asr + embedding (4 capabilities)', () => {
    const openai = findProvider('openai')!;
    expect(openai.capabilities.sort()).toEqual(['asr', 'embedding', 'llm', 'tts']);
  });

  it('anthropic declares llm only', () => {
    expect(findProvider('anthropic')!.capabilities).toEqual(['llm']);
  });

  it('gemini declares llm + omni + embedding', () => {
    const caps = findProvider('gemini')!.capabilities.sort();
    expect(caps).toEqual(['embedding', 'llm', 'omni']);
  });

  it('volcengine declares omni + tts + asr (no llm)', () => {
    expect(findProvider('volcengine')!.capabilities.sort()).toEqual(['asr', 'omni', 'tts']);
  });

  it('every provider has at least one capability', () => {
    for (const p of PROVIDER_CATALOG) {
      expect(p.capabilities.length).toBeGreaterThan(0);
    }
  });

  it('every model entry is for a declared capability', () => {
    for (const p of PROVIDER_CATALOG) {
      for (const cap of Object.keys(p.models) as Array<keyof typeof p.models>) {
        expect(p.capabilities).toContain(cap);
      }
    }
  });
});

describe('selectProviderFor routing', () => {
  const baseSelection: ProviderSelection = { ...EMPTY_PROVIDER_SELECTION };

  it('explicit selection wins when capability is claimed', () => {
    const sel: ProviderSelection = { ...baseSelection, tts: 'openai' };
    const p = selectProviderFor(sel, 'tts');
    expect(p?.id).toBe('openai');
  });

  it('falls back to first catalog provider when explicit provider drops the capability', () => {
    const sel: ProviderSelection = { ...baseSelection, tts: 'anthropic' };
    const p = selectProviderFor(sel, 'tts');
    expect(p).not.toBeNull();
    expect(p!.capabilities).toContain('tts');
    expect(p!.id).not.toBe('anthropic');
  });

  it('routes embedding to qwen as default', () => {
    const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, 'embedding');
    expect(p?.id).toBe('qwen');
  });

  it('routes omni to qwen as default', () => {
    const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, 'omni');
    expect(p?.id).toBe('qwen');
  });

  it('routes asr to qwen as default', () => {
    const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, 'asr');
    expect(p?.id).toBe('qwen');
  });

  it('routes tts to qwen as default', () => {
    const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, 'tts');
    expect(p?.id).toBe('qwen');
  });

  it('all 5 capabilities resolve to a provider on empty selection', () => {
    for (const cap of ALL_CAPABILITIES) {
      const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, cap);
      expect(p).not.toBeNull();
      expect(p!.capabilities).toContain(cap);
    }
  });

  it('user can override tts to openai', () => {
    const p = selectProviderFor(
      { ...EMPTY_PROVIDER_SELECTION, tts: 'openai' },
      'tts',
    );
    expect(p?.id).toBe('openai');
  });

  it('providersForCapability returns only matching providers', () => {
    const tts = providersForCapability('tts');
    expect(tts.map((p) => p.id).sort()).toEqual(['openai', 'qwen', 'volcengine']);
  });

  it('routes llm back to first llm-capable provider when selection is empty', () => {
    const p = selectProviderFor({ ...EMPTY_PROVIDER_SELECTION }, 'llm');
    expect(p?.id).toBe('qwen');
  });
});

describe('detectCapabilitiesFromEnv', () => {
  it('fills all 5 capabilities when DASHSCOPE_API_KEY is set', () => {
    const env = { DASHSCOPE_API_KEY: 'sk-test' };
    const sel = detectCapabilitiesFromEnv(env);
    expect(sel).toEqual({
      llm: 'qwen',
      omni: 'qwen',
      embedding: 'qwen',
      tts: 'qwen',
      asr: 'qwen',
    });
  });

  it('fills 4 capabilities when only OPENAI_API_KEY is set', () => {
    const env = { OPENAI_API_KEY: 'sk-test' };
    const sel = detectCapabilitiesFromEnv(env);
    expect(sel.llm).toBe('openai');
    expect(sel.tts).toBe('openai');
    expect(sel.asr).toBe('openai');
    expect(sel.embedding).toBe('openai');
    expect(sel.omni).toBe('');
  });

  it('returns empty selection when no api keys are set', () => {
    expect(detectCapabilitiesFromEnv({})).toEqual(EMPTY_PROVIDER_SELECTION);
  });

  it('does not fill capabilities that no env-var-keyed provider can claim', () => {
    const env = { VOLCENGINE_API_KEY: 'volc-test' };
    const sel = detectCapabilitiesFromEnv(env);
    expect(sel.omni).toBe('volcengine');
    expect(sel.tts).toBe('volcengine');
    expect(sel.asr).toBe('volcengine');
    expect(sel.llm).toBe('');
    expect(sel.embedding).toBe('');
  });

  it('treats empty-string env values as missing', () => {
    expect(detectCapabilitiesFromEnv({ DASHSCOPE_API_KEY: '' })).toEqual(EMPTY_PROVIDER_SELECTION);
  });
});

describe('defaultModelFor', () => {
  it('returns declared default model when set', () => {
    const qwen = findProvider('qwen')!;
    expect(defaultModelFor(qwen, 'llm')).toBe('qwen-plus');
    expect(defaultModelFor(qwen, 'tts')).toBe('qwen-tts');
  });

  it('falls back to first model in models array when no defaultModel entry', () => {
    const fakeProvider = {
      ...findProvider('openai')!,
      defaultModel: { llm: 'gpt-4o' },
    };
    expect(defaultModelFor(fakeProvider, 'embedding')).toBe('text-embedding-3-small');
  });

  it('returns empty string for null provider', () => {
    expect(defaultModelFor(null, 'llm')).toBe('');
  });
});
