/**
 * scriptRunnerTimeout.test.ts — 脚本调用超时必须端到端透传。
 *
 * 真机事故：合并按钮报 `Script timed out after 30000ms`。根因是前端
 * `scriptRunner.run()` 只把 `{name, input}` POST 给 `/api/scripts/run`，
 * 丢掉了 timeoutMs ⇒ 后端 runScript 用自己 30s 默认，即使前端 fetch
 * 给了更长超时也没用（本地 ollama 27B 跑合并实测近 5min）。
 *
 * 钉住：POST body 里带 timeoutMs，且 fetchWithAuth 也收到同一个值。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockFetchWithAuth } = vi.hoisted(() => ({
  mockFetchWithAuth: vi.fn(),
}));

vi.mock('../http/gatewayService', () => ({
  fetchWithAuth: mockFetchWithAuth,
}));
vi.mock('../http/gatewayBase', () => ({ getGatewayUrl: () => '' }));

import { scriptRunner } from '../scriptRunner';

describe('scriptRunner timeout propagation', () => {
  beforeEach(() => {
    mockFetchWithAuth.mockReset();
    mockFetchWithAuth.mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ success: true, data: {}, durationMs: 1 }),
    } as Response);
  });

  it('POST body 带调用方指定的 timeoutMs，后端 runScript 才能同步放宽', async () => {
    await scriptRunner.run('daily-consolidate', { memories: [] }, { timeoutMs: 300_000 });
    expect(mockFetchWithAuth).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetchWithAuth.mock.calls[0];
    expect(url).toBe('/api/scripts/run');
    const body = JSON.parse(init.body);
    expect(body.name).toBe('daily-consolidate');
    expect(body.timeoutMs).toBe(300_000);
    expect(init.timeoutMs).toBe(300_000);
  });

  it('未指定 timeoutMs 时用 5min 默认，前后端一致', async () => {
    await scriptRunner.run('memory-extract', { sessionId: 's1' });
    const [, init] = mockFetchWithAuth.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.timeoutMs).toBe(5 * 60_000);
    expect(init.timeoutMs).toBe(5 * 60_000);
  });
});
