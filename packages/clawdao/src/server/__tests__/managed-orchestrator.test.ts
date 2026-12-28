/**
 * 托管编排器（池 B）的**行为级守卫** —— v1.0.35 / plan 122 W7。
 *
 * 盯的是方案里最容易退化的六件事：
 * 1. **准入只认服务端下发**：本地 `enqueue` 不会让一条单被执行（`view=auto-managed`
 *    命中才算「服务端把单交给了本机」，Lead 裁决 1）；
 * 2. **长轮询定向**：请求带本机 `instanceId`；
 * 3. **定序**：urgent → normal → scheduled，`notBefore` 未到点不跑；
 * 4. **池 B 容量闸门**：`maxParallel` + 紧急预留槽，两个池各自计数；
 * 5. **D2 工作目录**：执行 cwd = 该单的 `workdir`，缺省才回落默认仓库；
 * 6. **无租约降级 + 终态幂等**：拿不到租约不伪造；终态只回传一次、重放不变。
 *
 * ⚠️ 全部用**注入的假 client**推进（`autoPoll:false` + `pollOnce()`）⇒ 没有真实网络、
 *    没有真实定时器，判红只可能是逻辑回归。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import type { AgentClaim, AgentIssue } from '../issue-agent/client';
import { listLeaseViews } from '../issue-agent/lease';
import type { ManagedRunResult } from '../issue-agent/runner';
import { ManagedOrchestrator, type ManagedOrchestratorDeps } from '../managed-issues/orchestrator';
import { getManagedIssue, listManagedIssues, updateManagedIssue } from '../managed-issues/store';

let tmpAppData: string;
let savedAppData: string | undefined;
let tmpConfig: string;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-managed-app-'));
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-managed-cfg-'));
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

function issueOf(publicNo: string, over: Partial<AgentIssue> = {}): AgentIssue {
  return {
    publicNo,
    type: 'bug',
    status: 'in_progress',
    title: `标题 ${publicNo}`,
    priority: 2,
    bodyMd: '正文',
    // ⭐ v1.0.35 —— `AgentIssue` 的 A 档字段是**必填**（plan 126 起
    //   `env` / `labels` / `answers` / `votes` / `comments` / 时间戳都必填）
    //   ⇒ fixture 漏了它们就是**旧契约**（类型系统会红，正好提醒）。
    env: {},
    labels: [],
    answers: {},
    votes: 0,
    comments: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

/** 假 client：只记录调用，不联网。 */
class FakeClient {
  items: AgentIssue[] = [];
  listError: Error | null = null;
  leaseError: Error | null = null;
  terminalError: Error | null = null;
  listCalls: Array<{ instanceId: string; wait?: number }> = [];
  registerCalls: Array<{ instanceId: string; deviceName?: string }> = [];
  leaseCalls: string[] = [];
  reportCalls: Array<{ publicNo: string; payload: Record<string, unknown> }> = [];

  async registerInstance(input: { instanceId: string; deviceName?: string }) {
    this.registerCalls.push(input);
    return { instanceId: input.instanceId, lastSeenAt: new Date().toISOString(), registered: true };
  }

  async listAutoManaged(input: { instanceId: string; wait?: number }) {
    this.listCalls.push({ instanceId: input.instanceId, wait: input.wait });
    if (this.listError) throw this.listError;
    return { items: this.items };
  }

  async requestManagedLease(publicNo: string): Promise<{ leaseToken: string; leaseExpiresAt: string }> {
    this.leaseCalls.push(publicNo);
    if (this.leaseError) throw this.leaseError;
    return {
      leaseToken: 'lt_secret_token',
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
  }

  async reportTerminal(
    publicNo: string,
    payload: { state: string; finishedAt: string; error?: string },
  ) {
    if (this.terminalError) throw this.terminalError;
    this.reportCalls.push({ publicNo, payload: payload as unknown as Record<string, unknown> });
    return { terminalAt: new Date().toISOString() };
  }
}

type RunHook = (claim: AgentClaim) => Promise<ManagedRunResult>;

interface Harness {
  orchestrator: ManagedOrchestrator;
  client: FakeClient;
  runs: Array<{ publicNo: string; workdir: string; lease: boolean }>;
}

function makeHarness(
  over: Partial<ManagedOrchestratorDeps> = {},
  runHook: RunHook = async () => ({ success: true, reply: 'done', artifact: null }),
): Harness {
  const client = new FakeClient();
  const runs: Array<{ publicNo: string; workdir: string; lease: boolean }> = [];
  const orchestrator = new ManagedOrchestrator({
    client,
    instanceId: 'cli-test-machine-0123abcd',
    deviceName: 'test-machine',
    pool: { maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 5 },
    defaultWorkdir: '/default/repo',
    autoPoll: false,
    runManaged: async (claim, opts) => {
      runs.push({ publicNo: claim.issue.publicNo, workdir: opts.workdir, lease: opts.lease });
      return runHook(claim);
    },
    log: () => {},
    ...over,
  });
  return { orchestrator, client, runs };
}

describe('⭐⭐ 准入：只认服务端下发给本机的单（Lead 裁决 1）', () => {
  test('本地 enqueue 但服务端没下发 ⇒ 不执行（polled_at 为空）', async () => {
    const { orchestrator, runs } = makeHarness();
    await orchestrator.start();
    orchestrator.enqueue({ publicNo: 'CL-1' });
    await orchestrator.pollOnce(); // 服务端列表为空
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    expect(getManagedIssue('CL-1')?.polled_at).toBeNull();
    orchestrator.stop();
  });

  test('服务端下发后 ⇒ 执行，且记录 polled_at', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-2')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-2' ]);
    expect(getManagedIssue('CL-2')?.polled_at).toBeTruthy();
    orchestrator.stop();
  });

  test('长轮询必须带本机 instanceId（定向领取）', async () => {
    const { orchestrator, client } = makeHarness();
    await orchestrator.start();
    await orchestrator.pollOnce();
    expect(client.listCalls.length).toBe(1);
    expect(client.listCalls[0].instanceId).toBe('cli-test-machine-0123abcd');
    expect(client.registerCalls[0].instanceId).toBe('cli-test-machine-0123abcd');
    orchestrator.stop();
  });

  test('服务端显式 mgEnabled=false ⇒ 本机不执行（判据在服务端）', async () => {
    const { orchestrator, client, runs } = makeHarness();
    // 先按「已托管」下发一次 ⇒ 本机已有执行态；随后服务端取消托管。
    client.items = [ issueOf('CL-3', { autoManage: { mgEnabled: true, mgMode: 'normal' } }) ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-3' ]);
    // 再下发一次「已取消托管」（同一 publicNo）⇒ 本机不复活、不执行。
    client.items = [ issueOf('CL-3', { autoManage: { mgEnabled: false, mgMode: 'normal' } }) ];
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(1);
    expect(getManagedIssue('CL-3')?.state).toBe('done');
    orchestrator.stop();
  });

  test('⭐⭐ plan 047 §9 —— 取消托管又重新勾上 ⇒ 本机 cancelled 行复活、重新执行', async () => {
    // 真机现场（2026-12-10）：用户取消托管后重新开启，服务端重新下发，
    // 但本机 cancelled 终态行永不复活 ⇒ UI 永远「已取消」、永远不跑。
    const { orchestrator, client, runs } = makeHarness();
    // ① 已托管（排期未到点）⇒ 本机纳管为 queued，未执行。
    const future = new Date(Date.now() + 3_600_000).toISOString();
    client.items = [
      issueOf('CL-9', { autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: future } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    // ② 用户取消托管 ⇒ forget（disableManaged 命令同路径）⇒ cancelled 终态。
    orchestrator.forget('CL-9');
    expect(getManagedIssue('CL-9')?.state).toBe('cancelled');

    // ③ ⭐ 服务端重新托管（urgent 重新出现在下发列表）⇒ cancelled 行必须复活并执行。
    //   （pollOnce 末尾 drain 可能立即抢占成 running ⇒ 判「可运行」而不是死判 queued）
    client.items = [ issueOf('CL-9', { autoManage: { mgEnabled: true, mgMode: 'urgent' } }) ];
    await orchestrator.pollOnce();
    expect([ 'queued', 'running' ]).toContain(getManagedIssue('CL-9')?.state);
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-9' ]);
    expect(getManagedIssue('CL-9')?.state).toBe('done');
    orchestrator.stop();
  });

  test('⭐⭐ plan 183 —— 重新托管（managedAt 变新）⇒ failed 行复活，但同一轮重放不复活', async () => {
    const { orchestrator, client, runs } = makeHarness();
    const original = { mgEnabled: true, mgMode: 'normal', managedAt: '2026-12-11T00:02:00.000Z' };
    client.items = [ issueOf('CL-33', { autoManage: original }) ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(1);

    // 08:03 本机跑失败（真机 LLM 404）。
    updateManagedIssue('CL-33', { state: 'failed', error: 'LLM 404' });
    // 同一轮 repoll（managedAt 没变）⇒ 不重跑（plan 047 §9 防重复执行仍在）。
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(1);

    // 12:02 服务端重新托管：plan 048 清了 terminalAt 并刷新 managedAt ⇒ 新一轮必须复活。
    client.items = [ issueOf('CL-33', {
      autoManage: { ...original, managedAt: '2026-12-11T04:02:00.000Z', terminalAt: null },
    }) ];
    await orchestrator.pollOnce();
    expect([ 'queued', 'running' ]).toContain(getManagedIssue('CL-33')?.state);
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(2);
    orchestrator.stop();
  });

  test('⭐ plan 047 §9 —— done/failed 行不得因服务端下发而盲目复活（防重复执行）', async () => {
    // done 行出现在下发列表只可能发生在「终态回传还没成功」的窗口里；
    // 终态回传有自己的重试链路（flushTerminalReports）⇒ 这里必须**不**复活。
    const { orchestrator, client, runs } = makeHarness();
    client.items = [ issueOf('CL-91', { autoManage: { mgEnabled: true, mgMode: 'normal' } }) ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(getManagedIssue('CL-91')?.state).toBe('done');

    // 服务端仍下发同一条（模拟终态回传未生效的窗口）⇒ 不重跑。
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(1);
    expect(getManagedIssue('CL-91')?.state).toBe('done');
    orchestrator.stop();
  });
});

describe('⭐⭐ 定序：urgent → normal → scheduled + notBefore', () => {
  test('urgent 先跑（即使 normal 先入队）', async () => {
    const { orchestrator, client, runs } = makeHarness({
      pool: { maxParallel: 1, urgentReserve: 0, pollWaitSeconds: 0 },
    });
    client.items = [
      issueOf('CL-10', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
      issueOf('CL-11', { autoManage: { mgEnabled: true, mgMode: 'urgent' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs[0].publicNo).toBe('CL-11');
    orchestrator.stop();
  });

  test('notBefore 未到点 ⇒ 不执行，排队原因 = not_before', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { orchestrator, client, runs } = makeHarness();
    client.items = [
      issueOf('CL-20', { autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: future } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    expect(getManagedIssue('CL-20')?.queue_reason).toBe('not_before');
    orchestrator.stop();
  });

  test('notBefore 已到点 ⇒ 正常执行', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const { orchestrator, client, runs } = makeHarness();
    client.items = [
      issueOf('CL-21', { autoManage: { mgEnabled: true, mgMode: 'scheduled', notBefore: past } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-21' ]);
    orchestrator.stop();
  });
});

describe('⭐⭐ 池 B 容量闸门 + 紧急预留槽', () => {
  test('maxParallel=1 ⇒ 同一时间只跑一条，另一条排队原因 = capacity', async () => {
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let callIndex = 0;
    const { orchestrator, client, runs } = makeHarness(
      { pool: { maxParallel: 1, urgentReserve: 0, pollWaitSeconds: 0 } },
      async () => {
        callIndex += 1;
        if (callIndex === 1) await firstGate;
        return { success: true, reply: 'done', artifact: null };
      },
    );
    client.items = [
      issueOf('CL-30', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
      issueOf('CL-31', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await Promise.resolve();
    expect(runs.length).toBe(1);
    expect(getManagedIssue('CL-31')?.queue_reason).toBe('capacity');
    releaseFirst();
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo).sort()).toEqual([ 'CL-30', 'CL-31' ]);
    orchestrator.stop();
  });

  test('预留槽对普通档生效：maxParallel=2 + 预留 1 ⇒ 两个 normal 只能起 1 个', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { orchestrator, client, runs } = makeHarness(
      { pool: { maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 0 } },
      async () => {
        await gate;
        return { success: true, reply: 'done', artifact: null };
      },
    );
    client.items = [
      issueOf('CL-45', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
      issueOf('CL-46', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await Promise.resolve();
    expect(runs.length).toBe(1);
    expect(getManagedIssue('CL-46')?.queue_reason).toBe('capacity');
    release();
    await orchestrator.waitForIdle();
    expect(runs.length).toBe(2);
    orchestrator.stop();
  });

  test('紧急预留槽：普通闸门占满时 urgent 仍能启动', async () => {
    const started: string[] = [];
    let releaseAll: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      releaseAll = resolve;
    });
    const { orchestrator, client } = makeHarness(
      { pool: { maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 0 } },
      async claim => {
        started.push(claim.issue.publicNo);
        await gate;
        return { success: true, reply: 'done', artifact: null };
      },
    );
    client.items = [
      issueOf('CL-40', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
      issueOf('CL-41', { autoManage: { mgEnabled: true, mgMode: 'urgent' } }),
      issueOf('CL-42', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await Promise.resolve();
    // 普通闸门 = max(1, 2-1) = 1；urgent 可再占 1 ⇒ 同时 2 条，第三条 normal 排队。
    expect(started.sort()).toEqual([ 'CL-40', 'CL-41' ]);
    expect(getManagedIssue('CL-42')?.state).toBe('queued');
    releaseAll();
    await orchestrator.waitForIdle();
    expect(started.sort()).toEqual([ 'CL-40', 'CL-41', 'CL-42' ]);
    orchestrator.stop();
  });
});

describe('⭐⭐ D2 工作目录', () => {
  test('执行 cwd = 该单 workdir（不是默认仓库）', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-50')];
    await orchestrator.start();
    orchestrator.enqueue({ publicNo: 'CL-50', workdir: '/other/product/repo' });
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs[0].workdir).toBe('/other/product/repo');
    orchestrator.stop();
  });

  test('没有 workdir ⇒ 回落默认仓库路径', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-51')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs[0].workdir).toBe('/default/repo');
    orchestrator.stop();
  });

  test('workdir 与默认都为空 ⇒ 失败但**不伪造成功**', async () => {
    const { orchestrator, client, runs } = makeHarness({ defaultWorkdir: '' });
    client.items = [issueOf('CL-52')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    const row = getManagedIssue('CL-52');
    expect(row?.state).toBe('failed');
    expect(row?.error).toContain('工作目录');
    orchestrator.stop();
  });
});

describe('⭐⭐ 租约：拿到就走完整链路，拿不到就降级（绝不伪造）', () => {
  test('lease 成功 ⇒ runManaged 收到 lease=true', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-60')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs[0].lease).toBe(true);
    expect(client.leaseCalls).toEqual([ 'CL-60' ]);
    orchestrator.stop();
  });

  test('lease 失败（端点未上线）⇒ lease=false 仍执行，且**不登记假租约**', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.leaseError = new Error('404 not found');
    client.items = [issueOf('CL-61')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs[0].lease).toBe(false);
    // ⚠️ 无租约时不得往设备侧租约登记表塞一条空令牌假租约（否则 UI 会显示假租约）。
    expect(listLeaseViews()).toEqual([]);
    orchestrator.stop();
  });
});

describe('⭐⭐ 服务端冻结契约的边界（server-core 2026-11-15 定稿）', () => {
  test('⭐ /lease 409 = 已结算 ⇒ 不执行、不重跑，本地直接结算', async () => {
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-E0')];
    client.leaseError = Object.assign(new Error('already settled'), { status: 409 });
    // FakeClient 抛的是普通 Error；用带 status 的 IssueAgentApiError 才走 409 分支
    const { IssueAgentApiError } = await import('../issue-agent/client');
    client.leaseError = new IssueAgentApiError('already settled', 409);
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    const row = getManagedIssue('CL-E0');
    expect(row?.state).toBe('cancelled');
    expect(row?.error).toContain('服务端结算');
    // 已结算 ⇒ 不需要再回传终态
    expect(client.reportCalls.length).toBe(0);
    expect(row?.sync_state).toBe('synced');
    orchestrator.stop();
  });

  test('⭐ /terminal 403（不是本机托管）⇒ 不再重试（避免每 30s 永久打服务端）', async () => {
    const { IssueAgentApiError } = await import('../issue-agent/client');
    const { orchestrator, client } = makeHarness();
    client.items = [issueOf('CL-E1')];
    client.terminalError = new IssueAgentApiError('not yours', 403);
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(getManagedIssue('CL-E1')?.sync_state).toBe('synced');
    const firstError = getManagedIssue('CL-E1')?.sync_error;
    expect(firstError).toContain('403');
    // 再 flush 一次：确定性错误不再重试 ⇒ 请求数不增长
    const before = client.reportCalls.length;
    await orchestrator.flushTerminalReports();
    expect(client.reportCalls.length).toBe(before);
    orchestrator.stop();
  });
});

describe('⭐⭐ 404 判别：路由不存在（无信封）vs 业务 404（有信封）', () => {
  test('业务 404（有信封）⇒ 不执行（不是托管给本机的单），本地 cancelled', async () => {
    const { IssueAgentApiError } = await import('../issue-agent/client');
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-D0')];
    client.leaseError = new IssueAgentApiError('not managed to this machine', 404, undefined, true);
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs).toEqual([]);
    expect(getManagedIssue('CL-D0')?.state).toBe('cancelled');
    expect(getManagedIssue('CL-D0')?.error).toContain('不是发给本机');
    orchestrator.stop();
  });

  test('路由不存在（404 无信封）⇒ 降级无租约执行（端点未上线不应阻塞闭环）', async () => {
    const { IssueAgentApiError } = await import('../issue-agent/client');
    const { orchestrator, client, runs } = makeHarness();
    client.items = [issueOf('CL-D1')];
    client.leaseError = new IssueAgentApiError('not found', 404, undefined, false);
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-D1' ]);
    expect(runs[0].lease).toBe(false);
    orchestrator.stop();
  });
});

describe('⭐⭐ 凭据失效（401/403）⇒ 停止循环，不 3s 一次地打服务端', () => {
  test('poll 返回 401 ⇒ running 变 false + lastPollError 说明「请重新登录配对」', async () => {
    const { IssueAgentApiError } = await import('../issue-agent/client');
    const { orchestrator, client } = makeHarness();
    client.listError = new IssueAgentApiError('token revoked', 401, undefined, true);
    await orchestrator.start();
    const result = await orchestrator.pollOnce();
    expect(result.ok).toBe(false);
    expect(orchestrator.status().running).toBe(false);
    expect(orchestrator.status().lastPollError).toContain('重新登录配对');
    expect(orchestrator.status().lastPollError).toContain('401');
    orchestrator.stop();
  });
});

describe('⭐⭐ 终态回传：只回传一次、只回传终态、重放结果不变', () => {
  test('成功 ⇒ 本地 done + 回传一次；再 flush 不重复', async () => {
    const { orchestrator, client } = makeHarness();
    client.items = [issueOf('CL-70')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(getManagedIssue('CL-70')?.state).toBe('done');
    expect(client.reportCalls.length).toBe(1);
    expect(client.reportCalls[0].payload.state).toBe('done');
    await orchestrator.flushTerminalReports();
    expect(client.reportCalls.length).toBe(1);
    expect(getManagedIssue('CL-70')?.sync_state).toBe('synced');
    // ⭐ 即使调用方直接重复调 reportTerminalOnce，也必须幂等（防御性短路）。
    await orchestrator.reportTerminalOnce('CL-70');
    expect(client.reportCalls.length).toBe(1);
    orchestrator.stop();
  });

  test('回传体只有 {state, finishedAt}，绝不带百分比/中间态', async () => {
    const { orchestrator, client } = makeHarness();
    client.items = [issueOf('CL-71')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(Object.keys(client.reportCalls[0].payload).sort()).toEqual([ 'finishedAt', 'state' ]);
    expect(JSON.stringify(client.reportCalls[0].payload)).not.toContain('percent');
    orchestrator.stop();
  });

  test('回传失败 ⇒ 本地保留 failed/pending，退避重试成功后才 synced（不丢终态）', async () => {
    const { orchestrator, client } = makeHarness();
    client.items = [issueOf('CL-72')];
    client.terminalError = new Error('network down');
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(getManagedIssue('CL-72')?.state).toBe('done');
    expect(client.reportCalls.length).toBe(0);
    expect(getManagedIssue('CL-72')?.sync_state).toBe('failed');
    // 端点恢复 ⇒ 重试成功
    client.terminalError = null;
    await orchestrator.flushTerminalReports();
    expect(client.reportCalls.length).toBe(1);
    expect(getManagedIssue('CL-72')?.sync_state).toBe('synced');
    orchestrator.stop();
  });

  test('执行失败 ⇒ 人话错误（不含原始异常尖括号）', async () => {
    const { orchestrator, client } = makeHarness(
      {},
      async () => ({ success: false, error: '<html>500 internal error</html>', artifact: null }),
    );
    client.items = [issueOf('CL-73')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    const row = getManagedIssue('CL-73');
    expect(row?.state).toBe('failed');
    expect(row?.error).toBeTruthy();
    expect(row?.error).not.toContain('<');
    expect(client.reportCalls[0].payload.state).toBe('failed');
    orchestrator.stop();
  });
});

describe('⭐⭐ 对账 / 重启恢复', () => {
  test('先前下发过、这次不再出现 ⇒ 本地 cancelled 且不执行', async () => {
    const { orchestrator, client, runs } = makeHarness(
      { pool: { maxParallel: 1, urgentReserve: 0, pollWaitSeconds: 0 } },
    );
    client.items = [
      issueOf('CL-80', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
      issueOf('CL-81', { autoManage: { mgEnabled: true, mgMode: 'normal' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await Promise.resolve();
    expect(runs.length).toBe(1); // CL-80 在跑，CL-81 排队
    // 服务端取消 CL-81
    client.items = [ issueOf('CL-80', { autoManage: { mgEnabled: true, mgMode: 'normal' } }) ];
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    expect(getManagedIssue('CL-81')?.state).toBe('cancelled');
    expect(runs.map(r => r.publicNo)).toEqual([ 'CL-80' ]);
    orchestrator.stop();
  });

  test('重启：上次停在 running 的行收敛成 failed 并重试终态回传', async () => {
    const first = makeHarness();
    first.client.items = [issueOf('CL-90')];
    await first.orchestrator.start();
    await first.orchestrator.pollOnce();
    await first.orchestrator.waitForIdle();
    // 人为把行改回 running（模拟「执行到一半进程被杀」）
    updateManagedIssue('CL-90', { state: 'running', started_at: new Date().toISOString() });
    first.orchestrator.stop();

    const second = makeHarness();
    await second.orchestrator.start();
    await second.orchestrator.flushTerminalReports();
    expect(getManagedIssue('CL-90')?.state).toBe('failed');
    expect(getManagedIssue('CL-90')?.error).toContain('重启');
    expect(second.client.reportCalls.length).toBe(1);
    second.orchestrator.stop();
  });
});

describe('⭐⭐ 状态（三态文案的事实供给）', () => {
  test('status 暴露 running/lastPollAt/池 B 容量，且 pool 标记为 B', async () => {
    const { orchestrator, client } = makeHarness();
    client.items = [issueOf('CL-A0')];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    const status = orchestrator.status();
    expect(status.running).toBe(true);
    expect(status.lastPollAt).toBeTruthy();
    expect(status.lastRegisteredAt).toBeTruthy();
    expect(status.capacity.pool).toBe('B');
    expect(status.capacity.max).toBe(2);
    expect(status.instanceId).toBe('cli-test-machine-0123abcd');
    orchestrator.stop();
    expect(orchestrator.status().running).toBe(false);
  });
});

describe('⭐⭐ 列表口径：本机执行态可枚举（供命令面）', () => {
  test('listManagedIssues 含执行侧状态与展示快照', async () => {
    const { orchestrator, client } = makeHarness();
    client.items = [
      issueOf('CL-B0', { title: '标题 B0', autoManage: { mgEnabled: true, mgMode: 'urgent' } }),
    ];
    await orchestrator.start();
    await orchestrator.pollOnce();
    await orchestrator.waitForIdle();
    const rows = listManagedIssues();
    expect(rows.length).toBe(1);
    expect(rows[0].public_no).toBe('CL-B0');
    expect(rows[0].title).toBe('标题 B0');
    expect(rows[0].state).toBe('done');
    orchestrator.stop();
  });
});
