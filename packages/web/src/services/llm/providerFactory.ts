/**
 * services/llm/providerFactory.ts — Sub-Plan G-U3
 *
 * LLM Provider configuration factory.
 * Now uses modelRegistry as the single source of truth for provider configs.
 * No longer creates ai-sdk provider instances — those are handled by llmClient.
 *
 * This module provides configuration helpers and provider name resolution.
 */
import type { ProviderConfig } from './catalog.js';
import { getProviderAuth, type ProviderAuth } from './providerAuth';

/**
 * Get the provider **credential** from the renderer-side providerAuth registry.
 * Returns null if the provider is not configured (or the registry has not been
 * initialized yet).
 *
 * ⚠️ 这里返回的是 `ProviderAuth`（`{ id, apiKey }`），不是完整的
 * `ProviderConfig` —— 后者还需要 name/category/models/enabled，凭证缓存里
 * 没有这些字段。历史上本函数靠 `require('./providerAuth')` 取模块并以
 * `any` 绕过类型检查，把 credential 冒充成 config；且 `require` 在 ESM
 * 打包产物里根本不存在。现改为静态 ESM import + 诚实的返回类型。
 */
export function getProviderConfig(providerId: string): ProviderAuth | null {
  try {
    return getProviderAuth(providerId);
  } catch {
    return null;
  }
}

/**
 * Normalize provider name to canonical form.
 * Maps various aliases to their canonical provider IDs.
 */
export function normalizeProviderName(name: string): string {
  const nameLower = name.toLowerCase().replace(/[_-]/g, '');

  const aliases: Record<string, string> = {
    openai: 'openai',
    anthropic: 'anthropic',
    deepseek: 'deepseek',
    google: 'google',
    gemini: 'google',
    qwen: 'qwen',
    aliyunqwen: 'qwen',
    openrouter: 'openrouter',
    ollama: 'ollama',
    vllm: 'vllm',
  };

  return aliases[nameLower] ?? nameLower;
}

/**
 * Check if a provider supports streaming (all our supported providers do).
 */
export function providerSupportsStreaming(_providerId: string): boolean {
  return true;
}

/**
 * Get the default model for a provider.
 * Falls back to a common default if not specified.
 */
export function getDefaultModel(providerId: string): string {
  const defaults: Record<string, string> = {
    openai: 'gpt-4o',
    anthropic: 'claude-sonnet-4-20250514',
    // ⭐ v1.0.36 —— pi-ai 1.3.0 deepseek catalog 真值（旧的 deepseek-chat 已下线）。
    deepseek: 'deepseek-flash',
    google: 'gemini-2.0-flash',
    qwen: 'qwen-plus',
    openrouter: 'anthropic/claude-sonnet-4-20250514',
    ollama: 'llama3',
    vllm: 'llama3',
  };

  return defaults[providerId.toLowerCase()] ?? 'gpt-4o';
}

/**
 * Map provider name to the internal model ID used by the LLM gateway.
 * Some providers have specific model naming conventions.
 */
export function normalizeModelForProvider(providerId: string, model: string): string {
  const providerLower = providerId.toLowerCase();

  // DeepSeek requires lowercase model names
  if (providerLower === 'deepseek') {
    return model.toLowerCase();
  }

  return model;
}

// ── backward compatibility exports ──────────────────────────────────────
// The old createLLMProvider exported ai-sdk ProviderV3 instances.
// We keep a shim for any code that still expects it, but it now
// just returns a config object instead.

/**
 * @deprecated Use llmClient.chat() instead. This function returns a
 * ProviderConfig-like object for backward compatibility only.
 */
export function createLLMProvider(config: ProviderConfig): ProviderConfig {
  // Just return the config as-is for backward compatibility
  // The actual LLM calls now go through llmClient
  return config;
}