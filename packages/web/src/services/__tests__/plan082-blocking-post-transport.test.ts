/**
 * services/__tests__/plan082-blocking-post-transport.test.ts —— v1.0.34 / plan 082
 *
 * 盯的是「**阻塞型 POST 真的走独立连接池**」这件事。
 *
 * ── 为什么这条守卫必须存在（plan 082 §0.5 的病理）────────────────────────
 *   既有守卫 `gatewayService.ipcPost.test.ts` mock 的是
 *   `@tauri-apps/api/core` 的原生 `invoke`。
 *   ⚠️ 但 `services/tauri.ts` 在**测试环境**下会**跳过路由表**
 *   （`MODE === 'test'` 且没设 `__CLAWDAO_FORCE_GATEWAY_ROUTING__`）
 *   ⇒ 测试里 `gateway_post` 走的是**原生 invoke**（被 mock 的那个）
 *   ⇒ 断言「`gateway_post` 被 invoke 调到了」**恒绿**。
 *   ⚠️ 而**生产环境**走的是 `webInvoke` 的**浏览器 fetch**
 *   ⇒ **守卫量的是替身**（AGENTS.md Δ317 记的同一个病理）。
 *
 *   ⇒ 本文件用 `__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true` 把**生产路径**
 *     打开（那个开关就是「按生产路由表走」的开关）⇒ 量的是真身。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments } from '../../test-utils/stripSourceComments';

const nativeInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => nativeInvoke(...a) }));

import { postSidecarJson } from '../http/sidecarPost';
import { invoke } from '../tauri';
import { GATEWAY_HOSTED_COMMANDS } from '../gatewayCommands';

const REPO_ROOT = resolve(__dirname, '../../../../..');

/** 把「按生产路由表走」打开（= 生产的路由判定）。 */
function forceProductionRouting(): void {
  (window as unknown as Record<string, unknown>).__CLAWDAO_FORCE_GATEWAY_ROUTING__ = true;
}

describe('G1 —— 阻塞型 POST 在**生产路径**下不碰渲染进程的 fetch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    nativeInvoke.mockReset();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    forceProductionRouting();
    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'gateway_post') {
        return JSON.stringify({ status: 200, body: '{"ok":true}' });
      }
      throw new Error(`unexpected command: ${cmd}`);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__CLAWDAO_FORCE_GATEWAY_ROUTING__;
  });

  it('⭐ postSidecarJson ⇒ 原生 IPC 1 次、`fetch` 0 次', async () => {
    const res = await postSidecarJson('/api/approval/abc-123', { approved: true });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    // ⭐ 关键：直连 fetch 完全没被用到 —— 它正是会被 SSE 挤掉的那条路。
    expect(fetchMock, '阻塞型 POST 走了渲染进程的 fetch ⇒ 连接池占满时它会永远排队').not.toHaveBeenCalled();
    const call = nativeInvoke.mock.calls.find((c) => c[0] === 'gateway_post');
    expect(call).toBeTruthy();
    expect(call![1]).toEqual({
      path: '/api/approval/abc-123',
      body: JSON.stringify({ approved: true }),
    });
  });

  it('⭐⭐ 核心台架：**连接池占满**时审批决定仍能立刻送达', async () => {
    // 复现 2026-10-19 用户遇到的现场：前 6 个请求永远挂着
    // （WKWebView 每主机连接池 6 条，被 SSE 占满）。
    fetchMock.mockImplementation(() => new Promise(() => {}));

    const started = Date.now();
    const res = await postSidecarJson('/api/approval/abc-123', { approved: true });
    const elapsed = Date.now() - started;

    expect(res.ok).toBe(true);
    expect(elapsed, '连接池满时审批决定必须仍然立刻送达（< 2s）').toBeLessThan(2000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('⭐ 通用出口 `invoke(\'gateway_post\')` 也不得落回浏览器的 fetch（denylist 生效）', async () => {
    // 这一条测的是**根**：路由表。若 `gateway_post` 进了路由表，
    // `invoke` 就会走 `webInvoke` 的 fetch ⇒ 通道名存实亡。
    await invoke('gateway_post', { path: '/api/cancel', body: '{}' });

    expect(fetchMock, 'gateway_post 进了路由表 ⇒ invoke 落回浏览器 fetch').not.toHaveBeenCalled();
    expect(nativeInvoke.mock.calls.find((c) => c[0] === 'gateway_post')).toBeTruthy();
  });
});

describe('G2 —— 路由表不得收录「用来绕开 fetch 的那两条」', () => {
  it('gateway_post / gateway_prompt 都不在「gateway 托管」路由表里', () => {
    expect(GATEWAY_HOSTED_COMMANDS.has('gateway_post')).toBe(false);
    expect(GATEWAY_HOSTED_COMMANDS.has('gateway_prompt')).toBe(false);
  });
});

describe('G1c —— 「叶」层修复必须在位（不许退回 invoke）', () => {
  it('⭐ postSidecarJson 用的是 `invokeNative`（绕开路由表），不是 `invoke`', () => {
    const src = stripSourceComments(
      readFileSync(resolve(__dirname, '..', 'http', 'sidecarPost.ts'), 'utf8'),
    );
    expect(
      src.includes("invokeNative<string>('gateway_post'"),
      'postSidecarJson 必须显式走 invokeNative ⇒ 路由表哪天漂了也不会退回去',
    ).toBe(true);
    expect(
      /invoke<[^>]*>\(\s*['"]gateway_post['"]/.test(src),
      'postSidecarJson 不许直接用 invoke ⇒ 那会重新落进「路由表说了算」的陷阱',
    ).toBe(false);
  });
});

describe('G4 —— 第 4、5 条阻塞型回填也进了同一条通道', () => {
  const BRIDGES = [
    'packages/web/src/services/bus/createEmployeeBridge.tsx',
    'packages/web/src/services/bus/installAppBridge.ts',
  ];

  for (const rel of BRIDGES) {
    it(`⭐ ${rel} 不得直连 fetch 回填（读源码，先剥注释）`, () => {
      const src = stripSourceComments(readFileSync(resolve(REPO_ROOT, rel), 'utf8'));
      expect(
        /fetchWithAuth\(\s*['"]\/api\/desktop-command\/result/.test(src),
        `${rel} 还在用 fetchWithAuth 直连回填 ⇒ 它与审批/问答/停止不是一个命运`,
      ).toBe(false);
      expect(
        src.includes("postSidecarJson('/api/desktop-command/result'"),
        `${rel} 应当走 postSidecarJson（独立连接池）`,
      ).toBe(true);
    });
  }
});
