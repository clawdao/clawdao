/**
 * plan 122 W7 · **命令面 + client 端点形状 + G6** 的守卫 —— v1.0.35。
 *
 * 三件事必须钉死：
 * 1. **前端命令形状**（`managed_issue_list` / `enqueue` / `execute_now`）—— 已与
 *    desktop-web 逐字段定死，漂移就是「前端读不到字段」的静默空值；
 * 2. **deviceToken 端点形状**（`/instances` / `view=auto-managed` / `/lease` /
 *    `/terminal`）—— 这是与服务端 W1 冻结契约的接缝，路径/字段名错了整条链路不通；
 * 3. **G6**：渲染进程能拿到的返回值里**绝不出现** `cld_…` / `lt_…` 明文。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { IssueAgentApiError, IssueAgentClient, type AgentIssue } from '../issue-agent/client';
import { ensureInstanceIdentity } from '../issue-agent/instance';
import { issueAgentStatus } from '../commands/issue-agent';
import {
  managedIssueEnqueue,
  managedIssueExecuteNow,
  managedIssueList,
} from '../commands/managed-issue';
import { _setManagedOrchestratorForTests } from '../managed-issues/boot';
import { ManagedOrchestrator } from '../managed-issues/orchestrator';
import { getManagedIssue } from '../managed-issues/store';

let tmpAppData: string;
let tmpConfig: string;
let savedAppData: string | undefined;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-w7cmd-app-'));
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-w7cmd-cfg-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfig;
  _resetMainDbForTests();
  _setManagedOrchestratorForTests(null);
});

afterEach(() => {
  _setManagedOrchestratorForTests(null);
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  rmSync(tmpAppData, { recursive: true, force: true });
  rmSync(tmpConfig, { recursive: true, force: true });
});

/* ------------------------------------------------------------ client 端点形状 */

function response(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  } as unknown as Response;
}

function captureClient(handler: (url: string, init: RequestInit) => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const client = new IssueAgentClient({
    baseUrl: 'https://hub.test',
    token: 'cld_secret_device_token',
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return handler(String(url), init);
    }) as unknown as typeof fetch,
  });
  return { client, calls };
}

describe('⭐⭐ 设备级端点形状（与服务端 W1 冻结契约的接缝）', () => {
  test('registerInstance ⇒ POST /api/v1/agent/instances + {instanceId, deviceName}', async () => {
    const { client, calls } = captureClient(() => response(200, { status: 0, data: { registered: true } }));
    await client.registerInstance({ instanceId: 'cli-mac-1234abcd', deviceName: 'Mac' });
    expect(calls[0].url).toBe('https://hub.test/api/v1/agent/instances');
    expect(calls[0].init.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      instanceId: 'cli-mac-1234abcd',
      deviceName: 'Mac',
    });
    expect((calls[0].init.headers as Record<string, string>).Authorization)
      .toBe('Bearer cld_secret_device_token');
  });

  test('listAutoManaged ⇒ GET ?view=auto-managed&instanceId=…&wait=', async () => {
    const { client, calls } = captureClient(() =>
      response(200, { status: 0, data: { items: [ { publicNo: 'CL-1' } ] } }));
    const list = await client.listAutoManaged({ instanceId: 'cli-mac-1234abcd', wait: 25, limit: 10 });
    const url = calls[0].url;
    expect(url).toContain('/api/v1/agent/issues?');
    expect(url).toContain('view=auto-managed');
    expect(url).toContain('instanceId=cli-mac-1234abcd');
    expect(url).toContain('wait=25');
    expect(url).toContain('limit=10');
    expect(list.items.length).toBe(1);
  });

  test('requestManagedLease ⇒ POST /api/v1/agent/issues/:no/lease（拿不到不伪造）', async () => {
    const { client, calls } = captureClient(() =>
      response(404, { status: 404, msg: 'not found' }));
    await expect(client.requestManagedLease('CL-9')).rejects.toBeInstanceOf(IssueAgentApiError);
    expect(calls[0].url).toBe('https://hub.test/api/v1/agent/issues/CL-9/lease');
    expect(calls[0].init.method).toBe('POST');
  });

  test('reportTerminal ⇒ POST /terminal，body 只有 {state, finishedAt, error?}', async () => {
    const { client, calls } = captureClient(() =>
      response(200, { status: 0, data: { terminalAt: '2026-11-16T00:00:00.000Z' } }));
    await client.reportTerminal('CL-10', {
      state: 'done',
      finishedAt: '2026-11-16T00:00:00.000Z',
    });
    expect(calls[0].url).toBe('https://hub.test/api/v1/agent/issues/CL-10/terminal');
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([ 'finishedAt', 'state' ]);
    expect(body.state).toBe('done');
  });

  test('外部唤醒（abort）⇒ 显式 ABORTED 而不是 NETWORK_ERROR（编排器据此立即重发）', async () => {
    const controller = new AbortController();
    const client = new IssueAgentClient({
      baseUrl: 'https://hub.test',
      token: 'cld_x',
      fetchImpl: (async () => {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      }) as unknown as typeof fetch,
    });
    await expect(
      client.listAutoManaged({ instanceId: 'i-1', wait: 25, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });
});

/* ------------------------------------------------------------ 前端命令形状 */

describe('⭐⭐ `managed_issue_list`：形状定死 + 无编排器时如实例报（不伪造）', () => {
  test('未配对/未启动 ⇒ instanceId=null、orchestrator=null、daemon.running=false、items=[]', async () => {
    const result = await managedIssueList();
    expect(result.instanceId).toBeNull();
    expect(result.orchestrator).toBeNull();
    expect(result.capacity).toBeNull();
    expect((result.daemon as Record<string, unknown>).running).toBe(false);
    expect(result.items).toEqual([]);
  });

  test('有 instanceId（持久化）⇒ 命令如实返回（同源）', async () => {
    const identity = ensureInstanceIdentity('mac');
    const result = await managedIssueList();
    expect(result.instanceId).toBe(identity.instanceId);
  });

  test('G6：命令返回值里绝不出现 deviceToken / leaseToken 明文（只有 instanceId）', async () => {
    ensureInstanceIdentity('mac');
    const result = await managedIssueList();
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('cld_');
    expect(serialized).not.toContain('lt_');
    expect(serialized).not.toContain('deviceToken');
    expect(serialized).not.toContain('leaseToken');
  });
});

describe('⭐⭐ `managed_issue_enqueue` / `managed_issue_execute_now`', () => {
  test('编排器没起 ⇒ 仍登记执行态，但如实说 orchestratorRunning=false（不假装会跑）', async () => {
    const enqueued = await managedIssueEnqueue({ publicNo: 'CL-100', title: '标题', workdir: '/repo/a' });
    expect(enqueued.ok).toBe(true);
    expect(enqueued.orchestratorRunning).toBe(false);
    expect(enqueued.state).toBe('queued');
    expect(enqueued.queuePosition).toBeNull();
    const row = getManagedIssue('CL-100');
    expect(row?.workdir).toBe('/repo/a');
    expect(row?.polled_at).toBeNull();
  });

  test('缺 publicNo ⇒ 明确报错（不静默写一条空编号的行）', async () => {
    await expect(managedIssueEnqueue({})).rejects.toThrow(/publicNo/);
  });

  function makeStartedOrchestrator() {
    const client = {
      items: [] as AgentIssue[],
      async registerInstance() { return {}; },
      async listAutoManaged() { return { items: this.items }; },
      async requestManagedLease(): Promise<{ leaseToken: string; leaseExpiresAt: string }> {
        throw new Error('404');
      },
      async reportTerminal() { return { terminalAt: new Date().toISOString() }; },
    };
    const identity = ensureInstanceIdentity('mac');
    const orchestrator = new ManagedOrchestrator({
      client,
      instanceId: identity.instanceId,
      deviceName: 'mac',
      pool: { maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 0 },
      defaultWorkdir: '/default',
      autoPoll: false,
      runManaged: async () => ({ success: true, reply: 'ok', artifact: null }),
      log: () => {},
    });
    return { orchestrator, client };
  }

  test('编排器在跑 ⇒ enqueue 入队并声称 orchestratorRunning=true', async () => {
    const { orchestrator } = makeStartedOrchestrator();
    await orchestrator.start();
    _setManagedOrchestratorForTests(orchestrator);
    const result = await managedIssueEnqueue({ publicNo: 'CL-101' });
    expect(result.orchestratorRunning).toBe(true);
    expect(result.state).toBe('queued');
    const list = await managedIssueList();
    expect(list.orchestrator).not.toBeNull();
    expect((list.orchestrator as Record<string, unknown>).maxParallel).toBe(2);
    orchestrator.stop();
  });

  test('execute_now ⇒ accepted=true + pickedUp=polling（唤醒长轮询）', async () => {
    const { orchestrator } = makeStartedOrchestrator();
    await orchestrator.start();
    _setManagedOrchestratorForTests(orchestrator);
    const result = await managedIssueExecuteNow({ publicNo: 'CL-102' });
    expect(result.accepted).toBe(true);
    expect(result.pickedUp).toBe('polling');
    orchestrator.stop();
  });

  test('execute_now 在编排器没起时 ⇒ accepted=false + pickedUp=queued（不吹牛）', async () => {
    const result = await managedIssueExecuteNow({ publicNo: 'CL-103' });
    expect(result.accepted).toBe(false);
    expect(result.pickedUp).toBe('queued');
  });
});

describe('⭐⭐ `issue_agent_status` 追加 instanceId（同源）', () => {
  test('未初始化 ⇒ instanceId=null；初始化后 ⇒ 与持久化一致', async () => {
    expect((await issueAgentStatus()).instanceId).toBeNull();
    const identity = ensureInstanceIdentity('mac');
    const status = await issueAgentStatus();
    expect(status.instanceId).toBe(identity.instanceId);
    // G6：status 仍然不含明文
    expect(JSON.stringify(status)).not.toContain('cld_');
  });
});
