/**
 * gatewayService.ipcPost.test.ts — v1.0.33：短 POST 的 IPC 通道。
 *
 * ## 为什么有这条通道
 *
 * 渲染进程的 `fetch` 和 SSE 长连接共用 WKWebView 的**每主机连接池**
 * （6 条上限）。每个 session topic 的 SSE 常驻一条；6 个 topic 就把池
 * 占满，之后 `fetch` 不是失败，而是**排队等一个永远不来的 socket** ——
 * 不报错、不超时、Promise 永不 settle。
 *
 * 受害的恰好是 sidecar 正在阻塞等待的那几条（审批决定 / 用户答案），
 * 表现是：审批超时后被 sidecar fail-closed（用户看到「审批超时」），
 * 提问弹窗停在 0s、「提交」点了没反应。
 *
 * Rust 侧 `gateway_post` 有自己独立的连接池，SSE 挤不到它。
 * 这里钉住三件事：
 *   1. IPC 通道可用时走 IPC（不走直连 fetch）；
 *   2. IPC 不可用（老桌面端 / web 模式）时**回落到直连**，且直连带上限；
 *   3. IPC 卡死时有上限 —— 绝不返回一个永不 settle 的 Promise。
 *
 * ## ⭐⭐ v1.0.34 / plan 082 —— 本文件的**盲区**（如实登记）
 *
 * ⚠️ **本文件量的是「测试环境里的替身」**：它 mock 的是
 *   `@tauri-apps/api/core` 的原生 `invoke`，而 `services/tauri.ts` 在
 *   `MODE === 'test'` 时会**跳过路由表** ⇒ 这里 `gateway_post` 永远走原生
 *   ⇒ 「IPC 被调到了」这条断言**恒绿** ⇒ 而**生产环境**走的是
 *   `webInvoke` 的浏览器 fetch ⇒ 通道名存实亡且**无报错**。
 *
 * ⇒ 「生产路径」的判据在
 *   `packages/web/src/services/__tests__/plan082-blocking-post-transport.test.ts`
 *   （它打开 `__CLAWDAO_FORCE_GATEWAY_ROUTING__` 量真身）。
 * ⇒ 本文件继续守的是「IPC 通道的**语义**」（信封透传 / 404 如实 / 回落 / 上限）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import { postSidecarJson } from '../http/sidecarPost';
import { SidecarTimeoutError } from '../http/sidecarTimeout';

const RUNNING = {
  status: 'running',
  port: 5291,
  hostname: '127.0.0.1',
  token: 'tok',
};

describe('postSidecarJson（IPC 通道）', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invoke.mockReset();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      throw new Error(`unexpected command: ${cmd}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('走 IPC 命令，并把 envelope 的 status 原样带回', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      if (cmd === 'gateway_post') {
        return JSON.stringify({ status: 200, body: '{"ok":true}' });
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    const res = await postSidecarJson('/api/approval/abc-123', { approved: true });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    // 关键：直连 fetch 完全没被用到 —— 它正是会被 SSE 挤掉的那条路。
    expect(fetchMock).not.toHaveBeenCalled();
    const postCall = invoke.mock.calls.find((c) => c[0] === 'gateway_post');
    expect(postCall).toBeTruthy();
    expect(postCall![1]).toEqual({
      path: '/api/approval/abc-123',
      body: JSON.stringify({ approved: true }),
    });
  });

  it('IPC 返回 404 时如实报 404（调用方据此判定「已过期」）', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      if (cmd === 'gateway_post') {
        return JSON.stringify({ status: 404, body: '{"error":"Unknown or expired callId"}' });
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    const res = await postSidecarJson('/api/ask-user-question/answer', { callId: 'c1' });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(404);
  });

  it('老桌面端没有这个命令时回落到直连 fetch', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      throw new Error('Command gateway_post not found');
    });
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    const res = await postSidecarJson('/api/cancel', { sessionKey: 's1' });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('IPC 卡死时有上限：不会返回一个永不 settle 的 Promise', async () => {
    // 复现线上故障：IPC 调用挂住（Rust 侧卡住 / 通道半死）。
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      if (cmd === 'gateway_post') return new Promise<string>(() => {});
      throw new Error(`unexpected command: ${cmd}`);
    });
    fetchMock.mockResolvedValue({ ok: true, status: 200 });

    const res = await postSidecarJson(
      '/api/ask-user-question/answer',
      { callId: 'c1' },
      { timeoutMs: 50 },
    );

    // IPC 超时 → 回落直连 → 直连也带上限 → 有结果，不挂死。
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  }, 10_000);

  it('直连也不通时如实报失败（status 0），而不是假装成功', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_status') return RUNNING;
      if (cmd === 'gateway_get_token') return 'tok';
      throw new Error('Command gateway_post not found');
    });
    fetchMock.mockRejectedValue(new Error('network down'));

    const res = await postSidecarJson('/api/approval/abc', { approved: true });

    expect(res.ok).toBe(false);
    expect(res.status).toBe(0);
    expect(res.error).toContain('network down');
  });
});

describe('SidecarTimeoutError', () => {
  it('名字不是 AbortError —— 上层不会把它误当成用户点了「停止」', () => {
    const err = new SidecarTimeoutError('x');
    expect(err.name).toBe('TimeoutError');
    expect(err.name).not.toBe('AbortError');
    expect(err.code).toBe('SIDECAR_TIMEOUT');
  });
});
