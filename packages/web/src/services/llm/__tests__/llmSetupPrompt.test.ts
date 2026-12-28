/**
 * services/llm/llmSetupPrompt — fresh-install "LLM not configured" detector.
 *
 * The screenshot that triggered this work shows the raw bubble
 *   `处理失败: Gateway error: 500 Internal Server Error — No API key found for openai-codex.`
 * Every chat surface funnels through `isLlmConfigError`, so this suite
 * pins both the screenshot string and the false-positive guard rails.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isLlmConfigError,
  promptLlmSetup,
  LLM_REQUIRED_EVENT,
} from '../llmSetupPrompt';

describe('isLlmConfigError', () => {
  it('matches the first-run screenshot error verbatim', () => {
    expect(
      isLlmConfigError(
        '处理失败: Gateway error: 500 Internal Server Error — No API key found for openai-codex.',
      ),
    ).toBe(true);
  });

  it('matches common provider / credential errors', () => {
    const positives = [
      'No API key found for openai-codex.',
      'Missing API Key',
      'apikey is required',
      'api_key not found',
      'not authenticated',
      'No credentials provided',
      '尚未配置模型提供商',
      '模型未配置',
    ];
    for (const message of positives) {
      expect(isLlmConfigError(message), message).toBe(true);
    }
  });

  it('accepts Error instances', () => {
    expect(isLlmConfigError(new Error('Missing API Key'))).toBe(true);
  });

  it('does not match unrelated failures', () => {
    const negatives = [
      '',
      '   ',
      '处理失败: Network timeout',
      'Gateway error: 502 Bad Gateway',
      'Rate limit exceeded',
      null,
      undefined,
    ];
    for (const message of negatives) {
      expect(isLlmConfigError(message as unknown), String(message)).toBe(false);
    }
  });
});

describe('promptLlmSetup', () => {
  const handlers: Array<(e: Event) => void> = [];

  beforeEach(() => {
    handlers.length = 0;
  });

  afterEach(() => {
    handlers.forEach((h) => window.removeEventListener(LLM_REQUIRED_EVENT, h));
  });

  it('dispatches only the reason enum (never the raw provider error)', () => {
    const listener = vi.fn();
    const wrapped = (e: Event) => listener((e as CustomEvent).detail);
    handlers.push(wrapped);
    window.addEventListener(LLM_REQUIRED_EVENT, wrapped);

    promptLlmSetup({ reason: 'no-api-key' });

    expect(listener).toHaveBeenCalledWith({ reason: 'no-api-key' });
  });

  it('defaults reason to unknown', () => {
    const listener = vi.fn();
    const wrapped = (e: Event) => listener((e as CustomEvent).detail);
    handlers.push(wrapped);
    window.addEventListener(LLM_REQUIRED_EVENT, wrapped);

    promptLlmSetup();

    expect(listener).toHaveBeenCalledWith({ reason: 'unknown' });
  });
});
