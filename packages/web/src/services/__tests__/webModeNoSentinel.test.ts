/**
 * ⭐⭐⭐ **web 形态不得吐出内部控制流哨兵**守卫（v1.0.33 fix-16）。
 *
 * ## 那个 bug 长什么样
 *
 * 2026-10-23 用户实测：浏览器形态下进「空间」页**整页白屏**，
 * 报 `Minified React error #31 … object with keys {__fallbackToNative, status, detail}`。
 *
 * ## 根因（四层，缺一层都不会炸成那样）
 *
 * 1. sidecar **没实现** `get_clawdao_home` ⇒ 浏览器形态 gateway 回 **501**；
 * 2. `webInvoke()` 把 501/404 的**内部控制流哨兵**
 *    `{__fallbackToNative:true, status, detail}` 当**返回值**吐出去。
 *    ⚠️ 那个哨兵是**桌面形态专用**的「回退原生 IPC」信号 ——
 *    **浏览器形态根本没有原生 IPC 可回退** ⇒ 它**没有消费者**
 *    ⇒ 它混进了业务数据；
 * 3. `getWorkspacePath()` **不校验返回类型** ⇒ 对象被当成「工作区根目录」；
 * 4. `RootFolderSelector` 渲染 `{rootPath}` ⇒ React #31。
 *
 * ## 这里守住的不变式
 *
 * 1. ⭐ **web 形态**下 501 / 404 必须**抛错**（调用方 catch 得到），
 *    **绝不能**把哨兵对象当返回值。
 * 2. ⭐ **桌面形态**下 501 / 404 **仍然回退原生 IPC**（那条路依然有效，
 *    路由表过期时桌面端不会整个坏掉）⇒ 本次修改**不许**动它。
 * 3. ⭐ 503 的 `{webMode:true, available:false}` 是**约定形状**（不是哨兵），
 *    保持不变 —— 它是「原生能力在浏览器里不可用」的**既有契约**。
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

describe('⭐ web 形态：501 / 404 必须抛错（不得返回内部哨兵）', () => {
  beforeEach(async () => {
    nativeInvoke.mockReset();
    webFetch.mockReset();
    vi.resetModules();
    setFlag(FORCE_WEB, true);
    setFlag(FORCE_GATEWAY_ROUTING, false);
    globalThis.fetch = webFetch as unknown as typeof fetch;
  });

  it('⭐⭐⭐ 501（命令还没搬）⇒ 抛错，且结果里**没有** __fallbackToNative', async () => {
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'not implemented' }), { status: 501 }),
      );
    });

    const { invoke } = await import('../tauri');

    // ⭐ 断言「抛错」而不是「返回什么」—— 返回值就是污染源。
    await expect(invoke('get_clawdao_home')).rejects.toThrow(/501|还没有在 gateway 侧实现/);

    // ⭐ 再钉一条：即使有人把 catch 去掉，**返回的对象形状**也不该是哨兵。
    let leaked: unknown = null;
    try {
      leaked = await invoke('get_clawdao_home');
    } catch {
      /* 抛错就是期望结果 */
    }
    expect(leaked).toBeNull();
  });

  it('⭐⭐⭐ 404（路由对不上）⇒ 抛错', async () => {
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    });

    const { invoke } = await import('../tauri');

    await expect(invoke('get_clawdao_home')).rejects.toThrow(/404|没有 .* 这条路由/);
  });

  it('⭐ 503 的约定形状**不变**（原生能力不可用 ⇒ 返回 {webMode,available:false}）', async () => {
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: 'native only' }), { status: 503 }),
      );
    });

    const { invoke } = await import('../tauri');

    const res = (await invoke('voice_session_get_state')) as Record<string, unknown>;
    expect(res.webMode).toBe(true);
    expect(res.available).toBe(false);
    // ⭐ 它**不是**内部哨兵 ⇒ 不该出现 __fallbackToNative
    expect(res.__fallbackToNative).toBeUndefined();
  });
});

describe('⭐ 桌面形态：501 / 404 仍然回退原生 IPC（这次修改不许动它）', () => {
  beforeEach(async () => {
    nativeInvoke.mockReset();
    webFetch.mockReset();
    vi.resetModules();
    setFlag(FORCE_WEB, false);
    // ⭐ 桌面形态下要真的走 gateway 分支 ⇒ 必须开这个开关
    //   （否则测试环境默认走原生 invoke，测不到「回退」这一步）。
    setFlag(FORCE_GATEWAY_ROUTING, true);
    globalThis.fetch = webFetch as unknown as typeof fetch;
    nativeInvoke.mockResolvedValue('native-fallback-value');
  });

  it('⭐⭐⭐ gateway 回 501 ⇒ 回退到原生 IPC，并把原生结果返回给调用方', async () => {
    webFetch.mockImplementation((input: unknown) => {
      const url = String(input);
      if (url.includes('/api/session')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(new Response('not implemented', { status: 501 }));
    });

    const { invoke } = await import('../tauri');

    // ⚠️ v1.0.36 / plan 135：示例命令从 `list_directory` 换成 `org_list` ——
    //   `list_directory` 现在属于**原生旁路表**（桌面形态走 Rust 原生 IPC，
    //   压根不发 HTTP）⇒ 用它测「gateway 回 501」已经测不到这条路径了。
    // ⭐⭐ v1.0.39 / plan 186 W1：`employee_list` **也**进了旁路表（员工命令族整族
    //   走原生 IPC）⇒ 「非旁路」的样本再换一个 ⇒ `org_list`。
    const res = await invoke('org_list');
    expect(nativeInvoke).toHaveBeenCalled();
    expect(res).toBe('native-fallback-value');
  });
});
