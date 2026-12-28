/**
 * ⭐⭐⭐ **本地服务没起来 ⇒ 报错要说人话**守卫（v1.0.33 fix-20）。
 *
 * ## 用户实测症状（2026-10-23）
 *
 * 桌面端首启向导第一步「创建组织」报：
 * `[tauri/web] Command "org_create" failed: HTTP 403 — {"error":"Invalid token"}`
 *
 * 看着像**鉴权**问题，真因却是：**端口 18791 被另一个 ClawDao 实例占着**
 * ⇒ 桌面端起不来自己的 sidecar ⇒ 它仍发**自己那套** token
 * ⇒ 而 18791 上跑的是**别人的** gateway（token 不同）⇒ 403。
 *
 * ⇒ 用户看到「Invalid token」根本不知道要去关掉那个后台实例。
 *
 * ## 这里守住的
 *
 * 1. ⭐ 桌面形态下 401/403 且**本地 sidecar 没起来** ⇒ 抛出的错误必须
 *    **包含 Rust 侧写的真因**（端口被占 / 拒绝接管），而不是只说 Invalid token。
 * 2. ⭐ 本地 sidecar **在跑** ⇒ 保留原文（那才是真的鉴权问题）。
 * 3. ⭐ **浏览器形态不受影响**（那边没有「本地 sidecar」这个概念）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const nativeInvoke = vi.fn();
const webFetch = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

const FORCE_WEB = '__CLAWDAO_FORCE_WEB_MODE__';
const FORCE_GATEWAY_ROUTING = '__CLAWDAO_FORCE_GATEWAY_ROUTING__';

function setFlag(name: string, on: boolean): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (on) g[name] = '1';
  else delete g[name];
}

/** 桌面形态：底层原生 IPC 探针（`__TAURI_INTERNALS__`）。 */
function installNativeBridge(): { invoke: (cmd: string) => Promise<unknown> } {
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === 'gateway_get_status') {
      return { name: 'agent-server', status: 'error', error: 'port 18791 held by foreign process; refusing to adopt' };
    }
    return undefined;
  });
  (globalThis as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke };
  return { invoke };
}

describe('桌面形态：本地服务没起来 ⇒ 403 要说人话（v1.0.33 fix-20）', () => {
  beforeEach(async () => {
    nativeInvoke.mockReset();
    webFetch.mockReset();
    vi.resetModules();
    setFlag(FORCE_WEB, false);
    setFlag(FORCE_GATEWAY_ROUTING, true);
    globalThis.fetch = webFetch as unknown as typeof fetch;
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'Invalid token' }), { status: 403 }));
    });
  });

  it('⭐⭐⭐ 本地 sidecar 没起来 ⇒ 错误里必须有**真因**（端口被占），不能只有 Invalid token', async () => {
    installNativeBridge();

    const { invoke } = await import('../tauri');

    let message = '';
    try {
      await invoke('org_create');
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    expect(message).toContain('本地服务');
    expect(message).toContain('port 18791 held by foreign process');
    // ⭐ 关键：不能只剩一句误导人的「Invalid token」
    expect(message).not.toMatch(/^.*failed: HTTP 403.*Invalid token.*$/s);
  });

  it('⭐ 本地 sidecar **在跑** ⇒ 保留原文（那才是真的鉴权问题）', async () => {
    const invokeNative = vi.fn(async (cmd: string) => {
      if (cmd === 'gateway_get_status') {
        return { name: 'agent-server', status: 'running', error: null };
      }
      return undefined;
    });
    (globalThis as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke: invokeNative };

    const { invoke } = await import('../tauri');

    let message = '';
    try {
      await invoke('org_create');
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    expect(message).toContain('HTTP 403');
    expect(message).not.toContain('本地服务');
  });
});

describe('浏览器形态：不受影响（fix-20）', () => {
  beforeEach(async () => {
    nativeInvoke.mockReset();
    webFetch.mockReset();
    vi.resetModules();
    setFlag(FORCE_WEB, true);
    setFlag(FORCE_GATEWAY_ROUTING, false);
    globalThis.fetch = webFetch as unknown as typeof fetch;
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ error: 'Invalid token' }), { status: 403 }));
    });
  });

  it('⭐ 浏览器形态的 403 保持原样（那边没有「本地 sidecar」概念）', async () => {
    const { invoke } = await import('../tauri');

    let message = '';
    try {
      await invoke('org_create');
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }

    expect(message).toContain('HTTP 403');
    expect(message).not.toContain('本地服务');
  });
});
