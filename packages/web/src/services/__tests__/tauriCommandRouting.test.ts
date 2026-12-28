/**
 * plan 076 W3/W4 —— ⭐ **命令路由**守卫。
 * v1.0.36 / plan 135 —— ⭐⭐⭐ 追加「**原生旁路**」用例。
 *
 * ## 它守什么
 *
 * 业务逻辑正在从 Rust 搬到 sidecar ⇒ 前端每条命令都要知道「现在该问谁」：
 *
 * | 命令在 sidecar 注册表里 | 走哪条路 |
 * |---|---|
 * | 是 | **gateway**（HTTP）—— 浏览器形态本来就只有这一条 |
 * | 否 | Tauri 原生 IPC（Rust 那边还在） |
 *
 * ⭐⭐⭐ **plan 135 追加的第三种**（桌面形态专用）：
 *
 * | 命令在**原生旁路表**里 | 走哪条路 |
 * |---|---|
 * | 是 | **Rust 原生 IPC**（`gateway_cmd`）—— Rust 有自己独立的连接池 ⇒ 渲染进程的 WKWebView 连接池被 SSE 占满也照样通 |
 *
 * ⭐ 这条路由的**容错**比路由本身更重要 —— 桌面端**绝不能**因为
 * sidecar 没起来 / 路由表过期而白屏：
 *   1. gateway 拉不到清单 ⇒ 全走原生 IPC
 *   2. gateway 回 **501**（命令还没搬过去）⇒ 回退原生 IPC
 *   3. gateway 回 **404**（路由对不上）⇒ 回退原生 IPC
 *
 * ⚠️ **2026-11-20 真机事故改变了「①」的答案**：
 *   `list_directory`（目录树取子项）原先走 gateway 的 fetch ⇒ 与 SSE 共用
 *   WKWebView 每主机 6 条连接池 ⇒ 池被 6 条 SSE 占满 ⇒ **排队等死**
 *   ⇒ 右栏「空间」的目录树永远转圈、零报错。
 *   ⇒ 它现在属于**原生旁路表** ⇒ 走 Rust 原生 IPC。
 *   ⇒ 因此下面的 fetch 用例改用**非旁路**命令（`org_list`），
 *     旁路由由新增的 ⑦ ~ ⑩ 覆盖。
 *
 * ⭐⭐⭐ **v1.0.39 / plan 186 W1 —— 「非旁路命令」换成了 `org_list`**：
 *   `employee_list` **进了旁路表**（员工命令族整族走原生 IPC ——
 *   真机事故：「给数字员工换模型 ⇒ 保存」卡在渲染进程连接池里，
 *   报 `employee_update timed out after 20000ms`，**而写其实落库了**）。
 *   ⇒ 「非旁路」的样本必须换一个 ⇒ 换 `org_list`（gateway 托管、**不在**旁路表）。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── 受控环境：Tauri 形态（window.__TAURI_INTERNALS__ 存在）────────────
const nativeInvoke = vi.fn();
const tauriFetch = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => nativeInvoke(...args),
}));

vi.mock('../http/gatewayService', () => ({
  getGatewayToken: vi.fn().mockResolvedValue('test-token'),
}));

/**
 * ⭐ 断言「这条**业务**命令没有走原生 IPC」。
 *
 * ⚠️ **引导豁免**（2026-10-22）：gateway 形态下每次请求都要先拿 token，
 * 而 token 只能走**原生 IPC**（`gateway_get_token` 是原生能力）——
 *   否则就是「用需要 token 的通道去取 token」⇒ **无限递归** ⇒ 渲染进程 OOM
 *   ⇒ 桌面端白屏。所以 nativeInvoke 可能被调用过，但**只能是取 token 那一次**。
 */
function nativeCallsFor(cmd: string): unknown[][] {
  return nativeInvoke.mock.calls.filter((c) => c[0] === cmd);
}

describe('命令路由 —— sidecar 托管的命令走 gateway，其余走原生 IPC', () => {
  beforeEach(() => {
    nativeInvoke.mockReset();
    tauriFetch.mockReset();
    // Tauri 形态
    (window as any).__TAURI_INTERNALS__ = { invoke: nativeInvoke };
    // ⭐ 显式打开「路由到 gateway」（测试环境默认走原生 IPC —— 理由见
    //   services/tauri.ts 的注释）。
    (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true;
    globalThis.fetch = tauriFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__;
    vi.resetModules();
  });

  /**
   * 造一个 gateway。
   *
   * ⭐ 路由表是**构建期生成的静态常量**（`services/gatewayCommands.ts`），
   *   **不是**运行时拉取 ⇒ 测试里不需要 mock 清单端点。
   */
  function gatewayWith(_commands: string[], handler?: (url: string, init?: RequestInit) => Response) {
    tauriFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      return handler ? handler(String(url), init) : new Response('{}', { status: 200 });
    });
  }

  it('① sidecar 托管的命令 ⇒ 走 gateway（不进原生 IPC）', async () => {
    gatewayWith(['org_list'], () => new Response('[{"name":"a.txt"}]', { status: 200 }));
    const mod = await import('../tauri');

    // ⭐ 参数键必须与 sidecar 契约一致（command-arg-contract.test.ts 逐条对账
    //   连测试夹具的调用点也扫）——org_list 读 args.orgId，
    //   传旧签名 { root, path } 会被静默丢弃。
    const out = await mod.invoke('org_list', { orgId: 'org-x' });
    expect(out).toEqual([{ name: 'a.txt' }]);
    expect(nativeCallsFor('org_list')).toEqual([]);
    const called = tauriFetch.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => u.includes('/api/tauri/org_list'))).toBe(true);
  });

  it('② sidecar **没**托管的命令 ⇒ 走原生 IPC', async () => {
    gatewayWith(['org_list']);
    const mod = await import('../tauri');
    nativeInvoke.mockResolvedValue('native-result');

    const out = await mod.invoke('update_tray_menu', { menu: [] });
    expect(out).toBe('native-result');
    expect(nativeInvoke).toHaveBeenCalledWith('update_tray_menu', { menu: [] });
  });

  it('③ gateway 完全不可达 ⇒ 明确报错（不静默吞，也不假装成功）', async () => {
    tauriFetch.mockRejectedValue(new Error('ECONNREFUSED'));
    const mod = await import('../tauri');
    nativeInvoke.mockResolvedValue('native-result');

    // ⭐ 注意：路由表是静态的 ⇒ sidecar 没起来时**仍然**会走 gateway ⇒ 抛错。
    //   这是刻意的：命令既然已经「搬给 sidecar 了」，静默回退原生会掩盖问题。
    await expect(mod.invoke('org_list', { orgId: 'org-x' })).rejects.toThrow();
    expect(nativeCallsFor('org_list')).toEqual([]);
  });

  it('④ gateway 回 501（命令还没搬过去）⇒ 回退原生 IPC', async () => {
    gatewayWith(['org_list'], () => new Response('{"error":"not implemented"}', { status: 501 }));
    const mod = await import('../tauri');
    nativeInvoke.mockResolvedValue('native-result');

    // ⭐ 参数键必须与 sidecar 契约一致（command-arg-contract.test.ts 逐条对账
    //   连测试夹具的调用点也扫）——org_list 读 args.orgId，
    //   传旧签名 { root, path } 会被静默丢弃。
    const out = await mod.invoke('org_list', { orgId: 'org-x' });
    expect(out).toBe('native-result');
    expect(nativeInvoke).toHaveBeenCalled();
  });

  it('⑤ gateway 回 404（路由对不上）⇒ 回退原生 IPC', async () => {
    gatewayWith(['org_list'], () => new Response('not found', { status: 404 }));
    const mod = await import('../tauri');
    nativeInvoke.mockResolvedValue('native-result');

    // ⭐ 参数键必须与 sidecar 契约一致（command-arg-contract.test.ts 逐条对账
    //   连测试夹具的调用点也扫）——org_list 读 args.orgId，
    //   传旧签名 { root, path } 会被静默丢弃。
    const out = await mod.invoke('org_list', { orgId: 'org-x' });
    expect(out).toBe('native-result');
    expect(nativeInvoke).toHaveBeenCalled();
  });

  it('⑥ gateway 回 500（真错误）⇒ 抛出（不静默吞）', async () => {
    gatewayWith(['org_list'], () => new Response('boom', { status: 500 }));
    const mod = await import('../tauri');

    await expect(mod.invoke('org_list', { orgId: 'org-x' })).rejects.toThrow();
    expect(nativeCallsFor('org_list')).toEqual([]);
  });
});

// ── plan 135：原生旁路（桌面形态） ─────────────────────────────────────
describe('⭐⭐ plan 135 —— 旁路命令走 Rust 原生 IPC（绕开 WKWebView 连接池）', () => {
  beforeEach(() => {
    nativeInvoke.mockReset();
    tauriFetch.mockReset();
    (window as any).__TAURI_INTERNALS__ = { invoke: nativeInvoke };
    (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true;
    globalThis.fetch = tauriFetch as unknown as typeof fetch;
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
    delete (window as any).__CLAWDAO_FORCE_GATEWAY_ROUTING__;
    vi.resetModules();
  });

  /** Rust 侧 `gateway_cmd` 的回执信封。 */
  function ipcEnvelope(status: number, body: string): string {
    return JSON.stringify({ status, body });
  }

  it('⑦ 旁路命令（list_directory）⇒ 走 `gateway_cmd` 原生 IPC，**不走 fetch**', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_cmd') return ipcEnvelope(200, '[{"name":"a.txt"}]');
      return 'native-result';
    });
    const mod = await import('../tauri');

    const out = await mod.invoke('list_directory', { root: '/p', path: '.' });
    expect(out).toEqual([{ name: 'a.txt' }]);
    // ⭐ 必须走原生 IPC，且**一次 fetch 都不能发**
    expect(nativeCallsFor('gateway_cmd')).toHaveLength(1);
    expect(tauriFetch).not.toHaveBeenCalled();
  });

  it('⑦b 原生 IPC 的参数按约定透传（cmd 原样、args JSON 化）', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_cmd') return ipcEnvelope(200, 'null');
      return 'native-result';
    });
    const mod = await import('../tauri');

    await mod.invoke('read_text_file', { root: '/p', path: 'a.txt' });
    expect(nativeInvoke).toHaveBeenCalledWith('gateway_cmd', {
      cmd: 'read_text_file',
      args: JSON.stringify({ root: '/p', path: 'a.txt' }),
    });
  });

  it('⑧ sidecar 回错误状态 ⇒ **抛错**且**不回落**（绝不重复执行）', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_cmd') return ipcEnvelope(400, '{"error":"boom"}');
      return 'native-result';
    });
    const mod = await import('../tauri');

    await expect(mod.invoke('write_text_file', { root: '/p', path: 'a.txt' })).rejects.toThrow();
    // ⭐ 回落通道（fetch）一次都不能被触发 ⇒ 命令不会被执行两次
    expect(tauriFetch).not.toHaveBeenCalled();
  });

  it('⑨ IPC 命令不存在（老桌面端 / dev 形态）⇒ 回落 fetch（命令从未到达 sidecar）', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_cmd') throw new Error('Command not found');
      return 'native-result';
    });
    tauriFetch.mockResolvedValue(new Response('[{"name":"a.txt"}]', { status: 200 }));
    const mod = await import('../tauri');

    const out = await mod.invoke('list_directory', { root: '/p', path: '.' });
    expect(out).toEqual([{ name: 'a.txt' }]);
    const called = tauriFetch.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => u.includes('/api/tauri/list_directory'))).toBe(true);
  });

  it('⑩ 非旁路命令**仍然**走 fetch（现状不变）', async () => {
    nativeInvoke.mockResolvedValue('native-result');
    tauriFetch.mockResolvedValue(new Response('[]', { status: 200 }));
    const mod = await import('../tauri');

    await mod.invoke('org_list', {});
    expect(nativeCallsFor('gateway_cmd')).toEqual([]);
    const called = tauriFetch.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => u.includes('/api/tauri/org_list'))).toBe(true);
  });

  // ── plan 186 W1：员工命令族（保存 / 新建 / 删除）走原生 IPC ────────────
  //
  // ⭐ 真机事故（2026-12-11）：「给数字员工更换模型 ⇒ 点保存」报
  //   `[tauri/web] Command "employee_update" timed out after 20000ms
  //   (sidecar 无响应或连接池被占满)`，
  //   而 sidecar 15ms 就干完了、**写也确实落库了**
  //   ⇒ 请求卡在**渲染进程的每主机 6 条连接池**里（SSE + 长回合占满）。
  //   ⇒ 这条命令现在**必须**走 `gateway_cmd`（Rust 自己的连接池）。
  it('⭐ ⑪ employee 族（employee_update / create / delete）⇒ 走原生 IPC，**不走 fetch**', async () => {
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_cmd') return ipcEnvelope(200, '{"id":"e1"}');
      return 'native-result';
    });
    const mod = await import('../tauri');

    for (const cmd of ['employee_update', 'employee_create', 'employee_delete']) {
      nativeInvoke.mockClear();
      tauriFetch.mockClear();
      // ⭐ payload 用真实形状（employee_update 的入参是 { input }，见 command-arg-contract 守卫）。
      await mod.invoke(cmd, { input: { id: 'e1' } });
      expect(nativeCallsFor('gateway_cmd'), `${cmd} 没走 gateway_cmd 原生 IPC`).toHaveLength(1);
      expect(tauriFetch, `${cmd} 仍然走了渲染进程的 fetch`).not.toHaveBeenCalled();
    }
  });

  it('⭐ ⑫ employee 族在**浏览器形态**下仍然走 gateway 的 HTTP（没有 Rust ⇒ 只能走 HTTP）', async () => {
    // ⭐ 旁路表**只在桌面形态生效** ⇒ 浏览器形态一条都不能少（否则功能直接没了）。
    (window as any).__CLAWDAO_FORCE_WEB_MODE__ = true;
    tauriFetch.mockResolvedValue(new Response('{"id":"e1"}', { status: 200 }));
    const mod = await import('../tauri');

    const out = await mod.invoke('employee_update', { input: { id: 'e1' } });
    expect(out).toEqual({ id: 'e1' });
    expect(nativeCallsFor('gateway_cmd')).toEqual([]);
    const called = tauriFetch.mock.calls.map((c) => String(c[0]));
    expect(called.some((u) => u.includes('/api/tauri/employee_update'))).toBe(true);
    delete (window as any).__CLAWDAO_FORCE_WEB_MODE__;
  });
});
