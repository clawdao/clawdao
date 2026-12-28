/**
 * sidecarCmd.test.ts —— v1.0.36 / plan 135：**原生 IPC 通道**的守卫。
 *
 * 盯的是「桌面形态把 fs 命令族交给 Rust 代发」这条通道的**行为契约**：
 *
 *   1. sidecar 正常返回 ⇒ 值原样透出（200 + JSON）。
 *   2. sidecar 说「需要 Tauri 原生运行时」（503）⇒ 转成 `native-unavailable`
 *      （前端据此条件隐藏 UI）。
 *   3. 真错误（400 等）⇒ 转成 `error`，**带上状态码与回执**。
 *   4. ⭐ **失败绝不重复执行**：sidecar 已经回过错误状态 ⇒ **不得**再回落 fetch
 *      跑一遍（写文件 / 删目录会执行两次）。
 *   5. 只有「**IPC 命令本身不存在**」（老桌面端 / dev 形态）才回落 fetch ——
 *      那种情况下请求**从未到达 sidecar** ⇒ 回落是安全的。
 */

import { describe, it, expect, vi } from 'vitest';

import {
  invokeViaNativeIpc,
  isIpcCommandMissing,
  NATIVE_IPC_COMMAND_TIMEOUT_MS,
} from '../sidecarCmd';

/** 造一条「IPC 可用」的桥。 */
function bridgeWith(ipcImpl: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>) {
  const fallback = vi.fn().mockResolvedValue('FALLBACK');
  return {
    bridge: { nativeInvoke: ipcImpl, fallback },
    fallback,
  };
}

/** Rust 侧 `gateway_cmd` 的信封（与 `gateway_post` 同形）。 */
function envelope(status: number, body: string): string {
  return JSON.stringify({ status, body });
}

describe('原生 IPC 通道（plan 135）', () => {
  it('① sidecar 正常返回 ⇒ 值原样透出', async () => {
    const { bridge } = bridgeWith(async () => envelope(200, '[{"name":"a.txt"}]'));
    const out = await invokeViaNativeIpc('list_directory', { root: '/p', path: '.' }, bridge);
    expect(out).toEqual({ kind: 'ok', value: [{ name: 'a.txt' }] });
  });

  it('①b 命令名与参数按约定透传给 IPC（cmd 原样、args JSON 化）', async () => {
    const nativeInvoke = vi.fn().mockResolvedValue(envelope(200, 'null'));
    const { bridge } = bridgeWith(nativeInvoke as never);
    await invokeViaNativeIpc('read_text_file', { root: '/p', path: 'a.txt' }, bridge);
    expect(nativeInvoke).toHaveBeenCalledWith('gateway_cmd', {
      cmd: 'read_text_file',
      args: JSON.stringify({ root: '/p', path: 'a.txt' }),
    });
  });

  it('①c 没有参数时 args 传空对象（不是 undefined）', async () => {
    const nativeInvoke = vi.fn().mockResolvedValue(envelope(200, 'null'));
    const { bridge } = bridgeWith(nativeInvoke as never);
    await invokeViaNativeIpc('list_directory', undefined, bridge);
    expect(nativeInvoke).toHaveBeenCalledWith('gateway_cmd', {
      cmd: 'list_directory',
      args: '{}',
    });
  });

  it('② sidecar 回 503 ⇒ native-unavailable（前端据此条件隐藏 UI）', async () => {
    const { bridge } = bridgeWith(async () =>
      envelope(503, '{"error":"Command requires Tauri native runtime","webMode":true,"available":false}'),
    );
    const out = await invokeViaNativeIpc('some_native_only', {}, bridge);
    expect(out.kind).toBe('native-unavailable');
    expect(out.kind === 'native-unavailable' && out.message).toContain('Tauri native runtime');
  });

  it('③ sidecar 回 400 ⇒ error（带状态码与回执）', async () => {
    const { bridge } = bridgeWith(async () => envelope(400, '{"error":"boom"}'));
    const out = await invokeViaNativeIpc('list_directory', {}, bridge);
    expect(out.kind).toBe('error');
    expect(out.kind === 'error' && out.status).toBe(400);
    expect(out.kind === 'error' && out.message).toContain('boom');
  });

  it('⭐ ④ sidecar 回过错误状态 ⇒ **绝不回落**（不重复执行）', async () => {
    const { bridge, fallback } = bridgeWith(async () => envelope(400, '{"error":"boom"}'));
    await invokeViaNativeIpc('write_text_file', { root: '/p', path: 'a.txt', content: 'x' }, bridge);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('⭐ ⑤ 只有「IPC 命令不存在」才回落（老桌面端 / dev 形态）', async () => {
    const { bridge, fallback } = bridgeWith(async () => {
      // ⭐ 真机文案：tauri 2.x `webview/mod.rs` ⇒ `Command gateway_cmd not found`
      throw new Error('Command gateway_cmd not found');
    });
    const out = await invokeViaNativeIpc('list_directory', { root: '/p' }, bridge);
    expect(out).toEqual({ kind: 'ok', value: 'FALLBACK' });
    expect(fallback).toHaveBeenCalledWith('list_directory', { root: '/p' });
  });

  it('⭐ ⑤b IPC 因网络/超时失败 ⇒ **不回落**（命令可能已经执行过）', async () => {
    const { bridge, fallback } = bridgeWith(async () => {
      throw new Error('gateway_cmd: request failed: connection refused');
    });
    const out = await invokeViaNativeIpc('write_text_file', {}, bridge);
    expect(out.kind).toBe('error');
    expect(fallback).not.toHaveBeenCalled();
  });

  it('⑤c 回落通道自己也失败 ⇒ error（两条路都失败要说人话）', async () => {
    const fallback = vi.fn().mockRejectedValue(new Error('sidecar down'));
    const bridge = {
      nativeInvoke: vi.fn().mockRejectedValue(new Error('Command gateway_cmd not found')),
      fallback,
    };
    const out = await invokeViaNativeIpc('list_directory', {}, bridge);
    expect(out.kind).toBe('error');
    expect(out.kind === 'error' && out.message).toContain('sidecar down');
  });

  it('⑥ 回执不是合法信封 ⇒ error（不是静默成功）', async () => {
    const { bridge } = bridgeWith(async () => 'not-json');
    const out = await invokeViaNativeIpc('list_directory', {}, bridge);
    expect(out.kind).toBe('error');
  });

  it('⑥b 成功回执的 body 不是合法 JSON ⇒ error', async () => {
    const { bridge } = bridgeWith(async () => envelope(200, '{oops'));
    const out = await invokeViaNativeIpc('list_directory', {}, bridge);
    expect(out.kind).toBe('error');
  });

  it('⑦ 识别「命令不存在」的报错文案', () => {
    // ⭐ 真机文案（tauri 2.x）
    expect(isIpcCommandMissing(new Error('Command gateway_cmd not found'))).toBe(true);
    expect(isIpcCommandMissing(new Error('Command not found'))).toBe(true);
    expect(isIpcCommandMissing('Command gateway_cmd not found')).toBe(true);
    // ⭐ ACL 拒绝**不是**「命令不存在」⇒ 不许回落
    expect(isIpcCommandMissing(new Error('Command gateway_cmd not allowed on origin [tauri://localhost]'))).toBe(false);
    expect(isIpcCommandMissing(new Error('gateway_cmd: request failed'))).toBe(false);
    expect(isIpcCommandMissing(new Error('list_directory timed out after 20000ms'))).toBe(false);
  });

  it('⑧ IPC 通道的命令上限与「短请求」口径一致', () => {
    expect(NATIVE_IPC_COMMAND_TIMEOUT_MS).toBe(20_000);
  });
});
