/**
 * plan 076 W6 / A12 —— ⭐ **IPC 自检探针**守卫（`services/gatewayIpcProbe.ts`）。
 *
 * ## 为什么这条守卫重要
 *
 * A12 的判定完全依赖这个探针：主窗口切到 gateway 托管的前端后，
 * **桌面端会不会静默失去原生能力**（弹窗 / 文件 / 打开路径），
 * 全看页面回报的 `aclOk`。
 *
 * ⇒ 探针一旦写错（打错命令名 / 用错 invoke 出口 / 回报字段名不对），
 * **A12 就会一直判失败** ⇒ 主窗口永远回退 ⇒ 功能没做成，
 * 而日志看起来像「安全回退」⇒ **静默退化**。
 *
 * ⇒ 这条守卫把「探针打的是哪条命令、回报什么字段」钉死。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { runGatewayIpcProbe } from '../gatewayIpcProbe';

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

describe('gatewayIpcProbe（A12 自检探针）', () => {
  let calls: Array<{ cmd: string; args?: Record<string, unknown> }>;
  let invoke: Invoke;

  beforeEach(() => {
    calls = [];
    invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      return cmd === 'plugin:app|version' ? '1.0.33' : undefined;
    });
    (window as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('浏览器形态（没有 __TAURI_INTERNALS__）⇒ 什么都不做', async () => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    runGatewayIpcProbe();
    await Promise.resolve();
    expect(calls).toHaveLength(0);
  });

  it('Tauri 形态 ⇒ 先打核心插件命令（验 ACL），再回报应用命令', async () => {
    runGatewayIpcProbe();
    // 等 promise 链跑完（acl probe → report）
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const cmds = calls.map((c) => c.cmd);
    expect(cmds[0]).toBe('plugin:app|version');
    expect(cmds).toContain('gateway_frontend_ipc_probe');

    const report = calls.find((c) => c.cmd === 'gateway_frontend_ipc_probe');
    expect(report?.args?.aclOk).toBe(true);
    // origin 必须是当前页面的 origin ⇒ Rust 侧靠它区分「是目标页面回报的」
    expect(report?.args?.origin).toBe(String(window.location.origin));
  });

  it('核心插件命令被 ACL 拒绝 ⇒ 回报 aclOk=false（Rust 据此回退）', async () => {
    invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === 'plugin:app|version') throw new Error('not allowed');
      return undefined;
    });
    (window as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__ = {
      invoke,
    };

    runGatewayIpcProbe();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const report = calls.find((c) => c.cmd === 'gateway_frontend_ipc_probe');
    expect(report?.args?.aclOk).toBe(false);
  });

  it('⭐ 必须用原生 invoke 出口（不能用 services/tauri.ts 的 invoke）', () => {
    const src = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '../gatewayIpcProbe.ts'),
      'utf8',
    ) as string;
    // 用 services/tauri.ts 的 invoke 会被「按路由表改道到 gateway(HTTP)」⇒
    // 测到的是 HTTP 而不是 IPC ⇒ 自欺欺人。
    expect(src).not.toMatch(/from\s+'\.\/tauri'/);
    expect(src).toContain('__TAURI_INTERNALS__');
  });
});
