/**
 * deleteSessionTimeout.test.ts — v1.0.34「删除请求不许永远挂住」守卫。
 *
 * ⭐ 为什么需要它：`right-panel` 的「点了删除没反应」有**两个**原因 ——
 *   ① 失败信息用 alert 输出（WKWebView no-op ⇒ 静默）；
 *   ② DELETE 没有任何超时 ⇒ sidecar 卡住时请求**永不返回**，连「失败」
 *      都不会发生。
 *   本用例钉死 ②：一个**永不 resolve** 的 fetch，在 `timeoutMs` 到点后
 *   必须变成 `SidecarTimeoutError`（可被上层格式化成一条 toast），
 *   而不是把 Promise 永远挂着。
 *
 * ⚠️ `timeoutMs` 必须是**显式开启**的（`fetchWithAuth` 的既定契约）——
 *   所以这里同时验「传了就生效」与「签名接受 options」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const RUNNING = {
  status: 'running',
  port: 5291,
  hostname: '127.0.0.1',
  pid: 1,
  token: 'tok',
  startedAt: null,
  error: null,
};

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('deleteSessionOnDisk — timeoutMs 透传（v1.0.34）', () => {
  it('G6 永不 resolve 的 DELETE：到点后抛 TimeoutError，不永远 pending', async () => {
    // 先真实定时器下把模块加载完（boot gate 依赖微任务即可，不该被假时钟影响）
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      return null;
    });

    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { deleteSessionOnDisk } = await import(
      '../../../services/http/gatewayService'
    );

    vi.useFakeTimers();
    const pending = deleteSessionOnDisk('clawdao:ceo:ceo-1', { timeoutMs: 5000 });
    // 立刻挂上拒绝断言，避免 unhandled rejection
    const assertion = expect(pending).rejects.toThrow(/timed out after 5000ms/);
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // DELETE 方法 + 正确的 URL（encodeURIComponent 过）
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/sessions/clawdao%3Aceo%3Aceo-1');
    expect(init.method).toBe('DELETE');
  });
});
