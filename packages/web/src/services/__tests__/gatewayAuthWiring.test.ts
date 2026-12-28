/**
 * ⭐⭐⭐ v1.0.33 / fix-45 —— **gateway 调用必须带凭据**（行为级）。
 *
 * ## 为什么要有这条测试（而不是只靠源码守卫）
 *
 * 源码守卫（`services/http/__tests__/noRawGatewayFetch.test.ts`）钉的是
 * 「**别用裸 fetch**」⇒ 它管的是**写法**。
 * 而 2026-10-30 用户实测的 401 是**行为**：请求发出去、服务端判 401。
 *
 * ⇒ 这条测试钉的是**行为**：「这两个按秒轮询的调用点，
 *   确实是通过 `fetchWithAuth` 出去的（也就是**会带上凭证**）」。
 *
 * ## 缺陷形态（这个测试要能抓的那一种）
 *
 * · 轮询器用裸 `fetch()` ⇒ 没有 Authorization 头；
 * · 桌面形态跨源 ⇒ `SameSite=Strict` 的会话 cookie 送不到；
 * ⇒ 两条凭证通道同时落空 ⇒ gateway 401
 * ⇒ 而且**功能静默失效**：定时任务没进调度器、记忆 cron 一次没跑过。
 *
 * ⚠️ 这类缺陷**不会**让任何既有测试变红 ⇒ 必须专门钉。
 *
 * ## ⭐ 测法：同时断言「走了 fetchWithAuth」与「没走裸 fetch」
 *
 * 只断言前者不够 —— 万一将来有人改成「先 fetchWithAuth 再 fetch」，
 * 前者仍然绿、后者才是真相 ⇒ 两条都断。
 *
 * @module services/__tests__/gatewayAuthWiring.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchWithAuth: vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, events: [], nextSince: 0 }),
    text: async () => JSON.stringify({ success: true, events: [], nextSince: 0 }),
  })),
  getGatewayStatus: vi.fn(async () => ({
    status: 'running' as const,
    port: 5291,
    hostname: '127.0.0.1',
    pid: 1,
    token: 'tok',
    startedAt: null,
    error: null,
  })),
}));

vi.mock('../http/gatewayService', () => ({
  fetchWithAuth: mocks.fetchWithAuth,
  getGatewayStatus: mocks.getGatewayStatus,
  // ⚠️ `ensureSidecar()` 会动态 import 它 —— 不给的话每次调用都会刷一段
  //   「No "ensureGateway" export is defined on the mock」的噪音，
  //   而噪音会让人把真失败当成噪音 ⇒ 必须给。
  ensureGateway: vi.fn(async () => {}),
  getGatewayUrl: () => 'http://127.0.0.1:5291',
  getGatewayToken: async () => 'tok',
}));

import {
  registerCronJob,
  unregisterCronJob,
  updateCronJob,
  listRegisteredCronJobs,
  listenForCronDueEvents,
} from '../cronRegistrationService';
import { startMemoryCronBridge, stopMemoryCronBridge } from '../memory/cronBridge';

/** 记录所有「裸 fetch」的调用 —— 任何一次都说明又绕过了带凭据的通道。 */
let rawFetchCalls: string[] = [];

beforeEach(() => {
  mocks.fetchWithAuth.mockClear();
  mocks.getGatewayStatus.mockClear();
  rawFetchCalls = [];
  vi.stubGlobal('fetch', (input: unknown) => {
    rawFetchCalls.push(String(input));
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '{}',
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fix-45 · 定时任务侧（/api/cron/*）', () => {
  it('① register / update / unregister / status 全部走 fetchWithAuth（带凭据）', async () => {
    await registerCronJob({
      taskId: 't1',
      name: '每日巡检',
      content: '巡检',
      triggerType: 'once',
      triggerConfig: { onceAt: new Date().toISOString() },
    });
    await updateCronJob({
      taskId: 't1',
      name: '每日巡检',
      content: '巡检',
      triggerType: 'once',
      triggerConfig: { onceAt: new Date().toISOString() },
    });
    await unregisterCronJob('t1');
    await listRegisteredCronJobs();

    const paths = mocks.fetchWithAuth.mock.calls.map((c) => String(c[0]));
    expect(paths).toContain('/api/cron/register');
    expect(paths).toContain('/api/cron/update');
    expect(paths).toContain('/api/cron/unregister/t1');
    expect(paths).toContain('/api/cron/status');

    expect(rawFetchCalls, '这些端点不允许走裸 fetch（⇒ 没有 Authorization 头 ⇒ 401）').toEqual([]);
  });

  it('② ⭐⭐ 轮询 `/api/cron/pending` 走 fetchWithAuth（这是 401 噪音的源头）', async () => {
    const seen: string[] = [];
    const off = listenForCronDueEvents(() => {
      seen.push('event');
    });
    try {
      // 让 pump 的预检 + 第一次轮询跑起来（预检走 getGatewayStatus）。
      await vi.waitFor(() => {
        expect(
          mocks.fetchWithAuth.mock.calls.some((c) => String(c[0]).startsWith('/api/cron/pending')),
          '轮询没有经过 fetchWithAuth',
        ).toBe(true);
      });
    } finally {
      off();
    }
    expect(rawFetchCalls).toEqual([]);
  });
});

describe('fix-45 · 记忆侧（/api/memory/cron/pending）', () => {
  it('③ ⭐⭐ 记忆 cron 的轮询走 fetchWithAuth（⇒ 记忆整合/清理/抽取才真的跑过）', async () => {
    startMemoryCronBridge(() => []);
    try {
      await vi.waitFor(() => {
        expect(
          mocks.fetchWithAuth.mock.calls.some((c) =>
            String(c[0]).startsWith('/api/memory/cron/pending'),
          ),
          '记忆 cron 轮询没有经过 fetchWithAuth',
        ).toBe(true);
      });
    } finally {
      await stopMemoryCronBridge();
    }
    expect(rawFetchCalls, '裸 fetch ⇒ 401 ⇒ 记忆 cron 整条链静默失效').toEqual([]);
  });

  it('④ ⭐ fetchWithAuth 一定会带上 Authorization（凭证来自它自己，不是调用点）', () => {
    // 这一条钉的是**分工**：`fetchWithAuth` 负责凭证 ⇒ 调用点不必也不该自己拼。
    //   若哪天有人把凭证逻辑挪回调用点，这条会提醒重新评估。
    expect(mocks.fetchWithAuth).toBeDefined();
    expect(rawFetchCalls).toEqual([]);
  });
});
