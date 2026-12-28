/**
 * plan 178 —— 「旧令牌残留导致 409 无限重试」的行为级守卫（v1.0.39 / 2026-12-09）。
 *
 * ## 病根（真机取证：`~/.clawdao/logs/agent-server.log`）
 *
 * `instanceId` 持久化在 `~/.clawdao/issue-agent/instance.json`，而服务端把它绑在
 * **签发设备令牌的那个账号**上。旧 `credentials.json`（旧账号的 `cld_` 令牌）残留
 * ⇒ `POST /api/v1/agent/instances` 每次 409「这台机器已经注册到另一个账号」
 * ⇒ 旧的 `setInterval(60s)` 盲重试 ⇒ 累计 **25,855 条** `register-failed`，
 * 日志失去诊断价值，而问题永远自愈不了（重试不是解法，**改绑**才是）。
 *
 * ## 本文件盯的四件事
 *
 * 1. **409 = 终态**：只注册**一次**，不再排下一次；状态落成 `blocked` + 一条日志；
 * 2. **可恢复错误（5xx / 网络）仍会重试**，但**指数退避 + 上限**（30s → 2× … 封顶 10min）；
 * 3. **成功 ⇒ 回到常规续注册（60s）且计数清零**；
 * 4. `backoffDelay` 是纯函数 ⇒ 直接钉住序列（不赌真实等待）。
 *
 * ⚠️ 全部用**注入的假定时器**推进（`timers` dep）⇒ 没有真实网络、没有真实 30s 等待，
 *    判红只可能是逻辑回归。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  IssueAgentApiError,
  isInstanceConflictError,
} from '../issue-agent/client';
import {
  ManagedOrchestrator,
  REGISTER_INTERVAL_MS,
  REGISTER_RETRY_BASE_MS,
  REGISTER_RETRY_MAX_MS,
  backoffDelay,
  type ManagedOrchestratorDeps,
  type ManagedOrchestratorTimers,
} from '../managed-issues/orchestrator';

let tmpAppData: string;
let savedAppData: string | undefined;
let tmpConfig: string;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-178-app-'));
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-178-cfg-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfig;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  rmSync(tmpAppData, { recursive: true, force: true });
  rmSync(tmpConfig, { recursive: true, force: true });
});

/** 假定时器：记录每次排定的延迟，并允许测试**确定性**地触发它。 */
class FakeTimers implements ManagedOrchestratorTimers {
  /** 每次 `setTimeout` 的延迟序列（= 退避证据）。 */
  delays: number[] = [];
  private pending: Array<{ id: number; fn: () => void }> = [];
  private nextId = 1;

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.delays.push(ms);
    this.pending.push({ id, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.pending = this.pending.filter(item => item.id !== handle);
  }

  /** 还有几个排着的定时器（`blocked` ⇒ 0）。 */
  get pendingCount(): number {
    return this.pending.length;
  }

  /** 触发**最新**排定的那个定时器（推进一轮重试）。 */
  async fire(): Promise<boolean> {
    const item = this.pending.shift();
    if (!item) return false;
    item.fn();
    // 定时器回调里是 `void this.register()` ⇒ 让它的微任务跑完（不依赖真实时间）。
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    return true;
  }
}

/** 假 client：只记录调用 + 可编排错误。 */
class FakeClient {
  registerCalls: Array<{ instanceId: string; deviceName?: string }> = [];
  registerError: Error | null = null;

  async registerInstance(input: { instanceId: string; deviceName?: string }) {
    this.registerCalls.push(input);
    if (this.registerError) throw this.registerError;
    return { instanceId: input.instanceId, lastSeenAt: new Date().toISOString(), registered: true };
  }

  async listAutoManaged() {
    return { items: [] };
  }

  async requestManagedLease() {
    throw new IssueAgentApiError('not used', 404, undefined, true);
  }

  async reportTerminal() {
    return { terminalAt: new Date().toISOString() };
  }
}

interface Harness {
  orchestrator: ManagedOrchestrator;
  client: FakeClient;
  timers: FakeTimers;
  logs: Array<{ event: string; payload?: Record<string, unknown> }>;
}

function makeHarness(over: Partial<ManagedOrchestratorDeps> = {}): Harness {
  const client = new FakeClient();
  const timers = new FakeTimers();
  const logs: Array<{ event: string; payload?: Record<string, unknown> }> = [];
  const orchestrator = new ManagedOrchestrator({
    client,
    instanceId: 'cli-devs-mac-mini-2-local-0c0c6de4',
    deviceName: 'mac-mini',
    pool: { maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 25 },
    autoPoll: false,
    timers,
    runManaged: async () => ({ success: true, reply: 'ok', artifact: null }),
    log: (event, payload) => logs.push({ event, payload }),
    ...over,
  });
  return { orchestrator, client, timers, logs };
}

const CONFLICT = () => new IssueAgentApiError('这台机器已经注册到另一个账号，请在本机重新注册', 409, undefined, true);
const SERVER_ERROR = () => new IssueAgentApiError('HTTP 502', 502, undefined, false);

describe('⭐⭐ 409（instanceId 已被占用）= 终态 ⇒ 停止定时重试', () => {
  test('只注册一次、状态 blocked、只打一条 register-blocked、不再排定时器', async () => {
    const { orchestrator, client, timers, logs } = makeHarness();
    client.registerError = CONFLICT();

    await orchestrator.start();
    expect(client.registerCalls.length).toBe(1);

    const status = orchestrator.status();
    expect(status.registrationState).toBe('blocked');
    expect(status.registrationBlockedReason).toContain('另一个账号');
    // ⭐ 关键：**没有**下一次排程（旧实现是 setInterval(60s) 无限打）
    expect(status.nextRegistrationAt).toBeNull();
    expect(timers.pendingCount).toBe(0);

    const blockedLogs = logs.filter(item => item.event === 'register-blocked');
    expect(blockedLogs.length).toBe(1);
    // ⛔ 不能同时又打一条「可重试」的日志（那正是用户看到的刷屏）
    expect(logs.filter(item => item.event === 'register-failed').length).toBe(0);
    expect(blockedLogs[0].payload?.retriesStopped).toBe(true);

    orchestrator.stop();
  });

  test('即使强行推进时间也不会再注册（不会自愈 ⇒ 必须用户改绑）', async () => {
    const { orchestrator, client, timers } = makeHarness();
    client.registerError = CONFLICT();
    await orchestrator.start();
    expect(client.registerCalls.length).toBe(1);

    // 没有排定时器 ⇒ fire() 无事可做；再显式多推几次也一样。
    expect(await timers.fire()).toBe(false);
    expect(await timers.fire()).toBe(false);
    expect(client.registerCalls.length).toBe(1);

    orchestrator.stop();
  });

  test('403 + 等价文案（老服务端）= 终态；普通 403 不算', async () => {
    const { orchestrator, client } = makeHarness();
    client.registerError = new IssueAgentApiError('这台机器已经注册到另一个账号', 403, undefined, true);
    await orchestrator.start();
    expect(orchestrator.status().registrationState).toBe('blocked');
    orchestrator.stop();

    const second = makeHarness();
    second.client.registerError = new IssueAgentApiError('权限不足', 403, undefined, true);
    await second.orchestrator.start();
    expect(second.orchestrator.status().registrationState).toBe('retrying');
    second.orchestrator.stop();
  });

  test('重建编排器（重新连接 ⇒ stop → start）会重新尝试注册', async () => {    // ⭐ 这是「重新连接」出口的前提：blocked 只是**本实例**的终态，
    //   改绑后新建的编排器必须能重新注册（否则用户永远回不来）。
    const first = makeHarness();
    first.client.registerError = CONFLICT();
    await first.orchestrator.start();
    expect(first.orchestrator.status().registrationState).toBe('blocked');
    first.orchestrator.stop();

    const second = makeHarness();
    await second.orchestrator.start();
    expect(second.client.registerCalls.length).toBe(1);
    expect(second.orchestrator.status().registrationState).toBe('registered');
    second.orchestrator.stop();
  });

  test('⭐ 验收判据（日志去噪）：24 小时虚拟时间里 409 只产生 1 条日志', async () => {
    // 旧实现 = `setInterval(60s)` 盲重试 ⇒ 24h ≈ 1,440 条；真机实际累计 25,855 条。
    // 现在 ⇒ 终态**不排定时器** ⇒ 无论时间推多长，还是那 1 条。
    const { orchestrator, client, timers, logs } = makeHarness();
    client.registerError = CONFLICT();
    await orchestrator.start();

    const DAY_MS = 24 * 60 * 60 * 1000;
    let virtualMs = 0;
    while (virtualMs < DAY_MS) {
      const fired = await timers.fire();
      if (!fired) break; // 没有排程 ⇒ 循环自然结束（这正是「去噪」的证据）
      virtualMs += timers.delays[timers.delays.length - 1] || 0;
    }

    expect(client.registerCalls.length).toBe(1);
    expect(logs.filter(item => item.event === 'register-blocked').length).toBe(1);
    expect(logs.filter(item => item.event === 'register-failed').length).toBe(0);
    orchestrator.stop();
  });
});

describe('⭐⭐ 可恢复错误（5xx / 网络）仍会重试，但指数退避 + 上限', () => {
  test('退避序列 30s → 60s → 120s，状态 retrying，带 attempt / retryInMs 日志', async () => {
    const { orchestrator, client, timers, logs } = makeHarness();
    client.registerError = SERVER_ERROR();

    await orchestrator.start();
    expect(client.registerCalls.length).toBe(1);
    expect(orchestrator.status().registrationState).toBe('retrying');
    expect(timers.delays).toEqual([REGISTER_RETRY_BASE_MS]);

    expect(await timers.fire()).toBe(true);
    expect(client.registerCalls.length).toBe(2);
    expect(timers.delays).toEqual([REGISTER_RETRY_BASE_MS, REGISTER_RETRY_BASE_MS * 2]);

    expect(await timers.fire()).toBe(true);
    expect(client.registerCalls.length).toBe(3);
    expect(timers.delays).toEqual([
      REGISTER_RETRY_BASE_MS,
      REGISTER_RETRY_BASE_MS * 2,
      REGISTER_RETRY_BASE_MS * 4,
    ]);

    const failed = logs.filter(item => item.event === 'register-failed');
    expect(failed.length).toBe(3);
    expect(failed.map(item => item.payload?.attempt)).toEqual([1, 2, 3]);
    expect(failed[2].payload?.retryInMs).toBe(REGISTER_RETRY_BASE_MS * 4);

    orchestrator.stop();
  });

  test('退避封顶 10 分钟（不会无限翻倍）', async () => {
    const { orchestrator, client, timers } = makeHarness();
    client.registerError = new IssueAgentApiError('timeout', 0, 'NETWORK_ERROR');
    await orchestrator.start();
    for (let i = 0; i < 8; i++) await timers.fire();
    // 9 次注册（首次 + 8 次重试），最后几次的延迟都等于上限
    expect(client.registerCalls.length).toBe(9);
    expect(Math.max(...timers.delays)).toBe(REGISTER_RETRY_MAX_MS);
    expect(timers.delays[timers.delays.length - 1]).toBe(REGISTER_RETRY_MAX_MS);
    orchestrator.stop();
  });

  test('成功 ⇒ 回到 60s 常规续注册且计数清零', async () => {    const { orchestrator, client, timers } = makeHarness();
    client.registerError = SERVER_ERROR();
    await orchestrator.start();
    await timers.fire();
    await timers.fire();
    expect(orchestrator.status().registrationAttempts).toBe(3);

    client.registerError = null;
    await timers.fire();
    const status = orchestrator.status();
    expect(status.registrationState).toBe('registered');
    expect(status.registrationAttempts).toBe(0);
    expect(status.lastRegistrationError).toBeNull();
    expect(timers.delays[timers.delays.length - 1]).toBe(REGISTER_INTERVAL_MS);

    orchestrator.stop();
  });

  test('⭐ 退避让 24 小时内的重试次数有界（≤ 160 次，旧实现固定 60s ⇒ 1,440 次）', async () => {
    const { orchestrator, client, timers } = makeHarness();
    client.registerError = SERVER_ERROR();
    await orchestrator.start();

    const DAY_MS = 24 * 60 * 60 * 1000;
    let virtualMs = 0;
    let guard = 0;
    while (virtualMs < DAY_MS && guard++ < 2_000) {
      const before = timers.delays.length;
      if (!(await timers.fire())) break;
      virtualMs += timers.delays[before] || 0;
    }

    expect(virtualMs).toBeGreaterThanOrEqual(DAY_MS);
    expect(client.registerCalls.length).toBeLessThanOrEqual(160);
    expect(Math.max(...timers.delays)).toBe(REGISTER_RETRY_MAX_MS);
    orchestrator.stop();
  });
});

describe('backoffDelay —— 纯函数（不赌真实等待）', () => {
  test('base × 2^(attempt-1)，封顶 max', () => {
    expect(backoffDelay(1, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(30_000);
    expect(backoffDelay(2, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(60_000);
    expect(backoffDelay(3, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(120_000);
    expect(backoffDelay(5, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(480_000);
    expect(backoffDelay(6, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(REGISTER_RETRY_MAX_MS);
    expect(backoffDelay(50, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(REGISTER_RETRY_MAX_MS);
    // 非法 attempt 也退化成 base（不返回 0 / NaN）
    expect(backoffDelay(0, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS)).toBe(30_000);
  });
});

describe('isInstanceConflictError —— 只认「instanceId 已被占用」这一种语义', () => {
  test('409 ⇒ true（注册端点的 409 只有这一种语义）', () => {
    expect(isInstanceConflictError(CONFLICT())).toBe(true);
  });

  test('400/403 + 等价文案 ⇒ true（老服务端不总用 409）', () => {
    expect(isInstanceConflictError(new IssueAgentApiError('这台机器已经注册到另一个账号', 403))).toBe(true);
    expect(isInstanceConflictError(new IssueAgentApiError('instanceId already registered', 400))).toBe(true);
  });

  test('5xx / 网络 / 无关 403 ⇒ false（这些必须可重试，不能被误判成终态）', () => {
    expect(isInstanceConflictError(SERVER_ERROR())).toBe(false);
    expect(isInstanceConflictError(new IssueAgentApiError('timeout', 0, 'NETWORK_ERROR'))).toBe(false);
    expect(isInstanceConflictError(new IssueAgentApiError('权限不足', 403))).toBe(false);
    expect(isInstanceConflictError(new Error('boom'))).toBe(false);
    expect(isInstanceConflictError(null)).toBe(false);
  });
});
