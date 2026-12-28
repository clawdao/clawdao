/**
 * services/llm/__tests__/contentBlock.wire.test.ts — v1.0.30 onion
 *
 * 端到端 wire 透传测试：验证 `llmClient.chat` 不再拍扁 ContentBlock[]。
 * 这是 γ 路径（VisionAnalysisModal / 6 个 use case）能正确把 image
 * 传到 sidecar 的关键防线。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { llmClient } from '../client';
import type { ProviderConfig } from '../catalog';

const fetchWithAuthMock = vi.fn();
vi.mock('../../http/gatewayService', () => ({
  fetchWithAuth: (...args: unknown[]) => fetchWithAuthMock(...args),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const provider: ProviderConfig = {
  id: 'row-id-minimax',
  name: 'MiniMax (CN)',
  category: 'llm',
  baseUrl: 'https://api.minimaxi.com/anthropic',
  apiKey: 'sk-test',
  models: ['MiniMax-M3'],
  enabled: true,
  api: 'anthropic-messages',
};

beforeEach(() => {
  fetchWithAuthMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('llmClient.chat — ContentBlock[] wire passthrough (v1.0.30 onion)', () => {
  it('forwards ContentBlock[] content verbatim to the sidecar (no flatten)', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'ok' }));

    await llmClient.chat({
      provider,
      model: 'MiniMax-M3',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '看看这张图' },
            { type: 'image', data: 'iVBORw0KGgo...', mimeType: 'image/png' },
          ],
        },
      ],
    });

    const [, init] = fetchWithAuthMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    // Critical: the sidecar must receive content as a ContentBlock[] array,
    // NOT as a flattened string with "[image: ...40 chars...]" placeholder.
    expect(body.messages).toHaveLength(1);
    expect(Array.isArray(body.messages[0].content)).toBe(true);
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: '看看这张图' },
      { type: 'image', data: 'iVBORw0KGgo...', mimeType: 'image/png' },
    ]);
  });

  it('still forwards plain-string content unchanged', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'ok' }));

    await llmClient.chat({
      provider,
      model: 'MiniMax-M3',
      messages: [{ role: 'user', content: 'just text, no image' }],
    });

    const [, init] = fetchWithAuthMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages[0].content).toBe('just text, no image');
  });

  it('mixed history: string-only past messages + ContentBlock[] current turn', async () => {
    fetchWithAuthMock.mockResolvedValue(jsonResponse({ success: true, text: 'ok' }));

    await llmClient.chat({
      provider,
      model: 'MiniMax-M3',
      messages: [
        { role: 'user', content: 'previous turn (plain text)' },
        { role: 'assistant', content: 'reply' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'and now a picture:' },
            { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
          ],
        },
      ],
    });

    const [, init] = fetchWithAuthMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.messages[0].content).toBe('previous turn (plain text)');
    expect(body.messages[1].content).toBe('reply');
    expect(Array.isArray(body.messages[2].content)).toBe(true);
    expect(body.messages[2].content[0]).toEqual({ type: 'text', text: 'and now a picture:' });
    expect(body.messages[2].content[1]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/jpeg' });
  });
});
