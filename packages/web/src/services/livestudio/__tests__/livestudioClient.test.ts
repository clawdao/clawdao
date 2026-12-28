/**
 * services/livestudio/__tests__/livestudioClient.test.ts —— 18794 连接失败刷红字的修复守卫。
 *
 * live-studio 是**外部应用**（默认 `127.0.0.1:18794`，默认没启动）。
 * 桌面端若用浏览器 `fetch()` 直连，WebView 控制台会刷
 * `Failed to load resource: Could not connect to the server`（用户 2026-12-26 真机反馈）。
 *
 * ⇒ 桌面端（Tauri）走 Tauri HTTP Proxy（`invoke('proxy_http_request')` + 本地端点标记）：
 *    连接失败只是一条命令报错（调用方显式降级），且不碰浏览器 fetch。
 * ⇒ 浏览器形态（无 Tauri）保持原 `fetch` 实现。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
const isTauriMock = vi.fn(() => true);

vi.mock('../../tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../tauri')>();
  return {
    ...actual,
    invoke: (...args: unknown[]) => invokeMock(...args),
    isTauriMode: () => isTauriMock(),
  };
});

import {
  DEFAULT_LIVE_STUDIO_URL,
  setLiveStudioBaseUrl,
  stageInfo,
  stageReset,
} from '../livestudioClient';

beforeEach(() => {
  invokeMock.mockReset();
  isTauriMock.mockReturnValue(true);
  setLiveStudioBaseUrl(DEFAULT_LIVE_STUDIO_URL);
});

describe('livestudioClient —— 桌面端走 Tauri HTTP Proxy（不再用浏览器 fetch）', () => {
  it('stageInfo：走 proxy_http_request + 本地端点标记，解析 body 为 JSON', async () => {
    const info = { reachable: true, liveact: null, local_gpu: { tier: 'apple' } };
    invokeMock.mockResolvedValueOnce({ status: 200, body: JSON.stringify(info) });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(stageInfo()).resolves.toEqual(info);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = invokeMock.mock.calls[0] as [string, { req: Record<string, unknown> }];
    expect(cmd).toBe('proxy_http_request');
    expect(args.req).toEqual({
      url: `${DEFAULT_LIVE_STUDIO_URL}/api/v1/stage/info`,
      method: 'GET',
      localEndpoint: true, // loopback ⇒ 必须带本地端点标记，否则 sidecar SSRF 判据拒绝
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('连接失败（live-studio 没起）⇒ 抛可读错误，且不落浏览器 fetch（控制台不刷红字）', async () => {
    invokeMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:18794'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(stageInfo()).rejects.toThrow(/ECONNREFUSED/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('非 2xx ⇒ 用服务端 error 字段作为错误信息', async () => {
    invokeMock.mockResolvedValueOnce({ status: 503, body: JSON.stringify({ error: 'liveact 未连接' }) });
    await expect(stageInfo()).rejects.toThrow('liveact 未连接');
  });

  it('POST（stageReset）保方法保体：bodyJson 原样交给代理', async () => {
    invokeMock.mockResolvedValueOnce({ status: 200, body: JSON.stringify({ ok: true }) });
    await expect(stageReset('sess-1')).resolves.toEqual({ ok: true });
    const [, args] = invokeMock.mock.calls[0] as [string, { req: Record<string, unknown> }];
    expect(args.req).toEqual({
      url: `${DEFAULT_LIVE_STUDIO_URL}/api/v1/stage/reset`,
      method: 'POST',
      bodyJson: { session_id: 'sess-1' },
      localEndpoint: true,
    });
  });

  it('非 loopback 地址不打本地端点标记（SSRF 判据保持严格）', async () => {
    setLiveStudioBaseUrl('http://192.168.1.20:18794');
    invokeMock.mockResolvedValueOnce({ status: 200, body: JSON.stringify({ reachable: false }) });
    await stageInfo();
    const [, args] = invokeMock.mock.calls[0] as [string, { req: Record<string, unknown> }];
    expect(args.req.localEndpoint).toBeUndefined();
  });
});

describe('livestudioClient —— 浏览器形态（无 Tauri）保持 fetch 实现', () => {
  it('web 形态用 fetch 直连', async () => {
    isTauriMock.mockReturnValue(false);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ reachable: true }), { status: 200 }),
      );
    await expect(stageInfo()).resolves.toMatchObject({ reachable: true });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_LIVE_STUDIO_URL}/api/v1/stage/info`,
      expect.anything(),
    );
    fetchSpy.mockRestore();
  });
});
