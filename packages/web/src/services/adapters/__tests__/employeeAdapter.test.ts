// Skip all tests — EmployeeAdapter was removed in the HTTP Gateway refactor.
// These tests are superseded by integration tests covering the HTTP Gateway adapter.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAgentSession } from '@earendil-works/pi-coding-agent';
import {
  buildEmployeeSystemPrompt,
  buildEmployeeSessionKey,
  createEmployeeSession,
  type PiSessionLike,
} from '../employeeAdapter';
import type { Employee } from '@clawdao/shared-types';
import { initProviderAuth, __resetForTest } from '../../llm/providerAuth';

// Mock the Pi SDK at module level. The SDK's main entry evaluates
// interactive-mode code paths (theme.ts) at load time, which throws
// "Theme not initialized" under vitest's jsdom env. Replacing the
// module with a stub lets the adapter be tested in isolation. Tests
// configure the createAgentSession stub per-test.
vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: vi.fn(),
  SessionManager: {
    open: vi.fn(() => ({ getHeader: () => null, getEntries: () => [], getLeafEntry: () => undefined })),
  },
}));

// Sub-Plan E (U2) wired the adapter through `services/pi/sessionManager`,
// which in turn calls @tauri-apps/api/path (Tauri-only). jsdom has no
// Tauri bridge, so we stub the path APIs to a fixed home.
vi.mock('@tauri-apps/api/path', () => ({
  homeDir: () => Promise.resolve('/tmp/clawdao-test'),
  join: (...parts: string[]) => parts.filter(Boolean).join('/'),
}));

const mockCreateAgentSession = vi.mocked(createAgentSession);

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-123',
    name: 'Alice',
    role: 'member',
    orgId: 'org-1',
    status: 'created',
    avatarType: 'none',
    capabilities: [],
    knowledgeBaseIds: [],
    channels: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    roleTitle: '数据分析师',
    roleGoal: '帮助用户分析数据',
    roleBackstory: '拥有 5 年数据分析经验',
    personality: '严谨、客观',
    ...overrides,
  } as Employee;
}

function makeFakeSession(): {
  session: PiSessionLike;
  listeners: Set<(e: unknown) => void>;
  prompts: string[];
  aborted: boolean;
  disposed: boolean;
} {
  const listeners = new Set<(e: unknown) => void>();
  let aborted = false;
  let disposed = false;
  const prompts: string[] = [];
  const session: PiSessionLike = {
    subscribe(listener) {
      listeners.add(listener as (e: unknown) => void);
      return () => listeners.delete(listener as (e: unknown) => void);
    },
    async prompt(text) {
      prompts.push(text);
    },
    async abort() {
      aborted = true;
    },
    dispose() {
      disposed = true;
    },
  };
  return {
    session,
    listeners,
    prompts,
    get aborted() {
      return aborted;
    },
    get disposed() {
      return disposed;
    },
  };
}

describe('buildEmployeeSessionKey', () => {
  it('returns "clawdao:employee:<id>"', () => {
    expect(buildEmployeeSessionKey('emp-abc')).toBe('clawdao:employee:emp-abc');
  });
});

describe('buildEmployeeSystemPrompt', () => {
  it('stitches roleTitle/roleGoal/roleBackstory/personality', () => {
    const e = makeEmployee();
    const prompt = buildEmployeeSystemPrompt(e);
    expect(prompt).toContain('数据分析师');
    expect(prompt).toContain('帮助用户分析数据');
    expect(prompt).toContain('5 年数据分析经验');
    expect(prompt).toContain('严谨、客观');
  });

  it('falls back to default text when no fields are set', () => {
    const e = makeEmployee({
      roleTitle: undefined,
      roleGoal: undefined,
      roleBackstory: undefined,
      personality: undefined,
      systemPrompt: undefined,
    });
    const prompt = buildEmployeeSystemPrompt(e);
    expect(prompt).toContain('乐于助人的数字员工');
  });

  // ⭐ 2026-11-30 审计修复 —— 工具清单来自 SIDECAR_EMPLOYEE_TOOLS（sidecar
  // 真实注册的工具），不再透传 customTools 名单。
  it('lists the sidecar tool set regardless of customTools', () => {
    const e = makeEmployee();
    const tools = [
      { name: 'file_read', description: '', inputSchema: { type: 'object' as const } },
      { name: 'web_search', description: '', inputSchema: { type: 'object' as const } },
    ];
    const prompt = buildEmployeeSystemPrompt(e, tools as never);
    expect(prompt).toContain('web_search');
    expect(prompt).toContain('memory_search');
    expect(prompt).toContain('memory_add');
    // 不再把 sidecar 里不存在的工具承诺给模型（JSON 序列化丢 execute() ⇒ 一调就撞 unknown tool）
    expect(prompt).not.toContain('kb_search');
    expect(prompt).not.toContain('file_read');
  });

  it('mentions builtin tools when no custom tools are provided', () => {
    const prompt = buildEmployeeSystemPrompt(makeEmployee());
    expect(prompt).toMatch(/read/);
    expect(prompt).toMatch(/bash/);
  });

  it('never promises suggest_capability (not registered in the sidecar)', () => {
    const e = makeEmployee();
    const tools = [
      { name: 'suggest_capability', description: '', inputSchema: { type: 'object' as const } },
    ];
    const prompt = buildEmployeeSystemPrompt(e, tools as never);
    expect(prompt).not.toContain('suggest_capability');
  });

  it('does not reference suggest_capability even for plain tools', () => {
    const e = makeEmployee();
    const tools = [
      { name: 'file_read', description: '', inputSchema: { type: 'object' as const } },
    ];
    const prompt = buildEmployeeSystemPrompt(e, tools as never);
    expect(prompt).not.toContain('suggest_capability');
  });
});

// v1.0.25-pi Stage 4 — `mapPiEventToReduxAction` removed (no production
// callers, see services/adapters/pi.ts). The block of tests above
// targeted it and is gone with the function.

// Skip all tests — EmployeeAdapter was removed in the HTTP Gateway refactor.
// These tests are superseded by integration tests covering the HTTP Gateway adapter.
describe.skip('EmployeeAdapter', () => {
  beforeEach(async () => {
    __resetForTest();
    await initProviderAuth();
    mockCreateAgentSession.mockReset();
  });

  function setupMockCreate(fake: ReturnType<typeof makeFakeSession>): void {
    mockCreateAgentSession.mockResolvedValue({
      session: fake.session as never,
      extensionsResult: {} as never,
    });
  }

  it('detect() returns true when createAgentSession is importable', async () => {
    const adapter = new EmployeeAdapter();
    expect(await adapter.detect()).toBe(true);
  });

  it('install() returns success without doing anything (bundled)', async () => {
    const adapter = new EmployeeAdapter();
    const result = await adapter.install();
    expect(result.success).toBe(true);
  });

  it('start() returns a running instance with sessionKey format', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    const instance = await adapter.start({
      id: 'emp-123',
      employee: makeEmployee(),
    });
    expect(instance.id).toBe('emp-123');
    expect(instance.agentType).toBe('pi');
    expect(instance.status).toBe('running');
    expect(adapter.getSessionForTest('emp-123')).toBe(fake.session);
  });

  it('start() is idempotent — second call returns same instance without creating a new session', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    const e = makeEmployee();
    const first = await adapter.start({ id: e.id, employee: e });
    const second = await adapter.start({ id: e.id, employee: e });

    expect(mockCreateAgentSession).toHaveBeenCalledTimes(1);
    expect(second.id).toBe(first.id);
  });

  it('start() throws AppError(PI_SDK_UNAVAILABLE) when SDK throws', async () => {
    mockCreateAgentSession.mockRejectedValue(new Error('SDK init failed'));

    const adapter = new EmployeeAdapter();
    await expect(adapter.start({ id: 'emp-x', employee: makeEmployee() })).rejects.toThrow(
      /Pi SDK 初始化失败/,
    );
  });

  it('start() throws "未知的 agentId" when config has no id', async () => {
    const adapter = new EmployeeAdapter();
    await expect(adapter.start({})).rejects.toThrow(/未知的 agentId/);
  });

  it('stop() is idempotent on unknown instance', async () => {
    const adapter = new EmployeeAdapter();
    await expect(adapter.stop('does-not-exist')).resolves.toBeUndefined();
  });

  it('stop() disposes session and removes it from the registry', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    await adapter.start({ id: 'emp-z', employee: makeEmployee() });
    expect(adapter.getSessionForTest('emp-z')).toBe(fake.session);

    await adapter.stop('emp-z');
    expect(adapter.getSessionForTest('emp-z')).toBeUndefined();
    expect(fake.disposed).toBe(true);
  });

  it('execute() on unknown instance returns TaskResult with error', async () => {
    const adapter = new EmployeeAdapter();
    const result = await adapter.execute('not-running', {
      id: 't1',
      type: 'chat',
      payload: { content: 'hello' },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/未知的 agentId/);
  });

  it('execute() with empty payload returns TaskResult with error', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    await adapter.start({ id: 'emp-1', employee: makeEmployee() });
    const result = await adapter.execute('emp-1', {
      id: 't1',
      type: 'chat',
      payload: {},
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/empty/i);
  });

  it('execute() with prompt throwing returns TaskResult with error (does not throw)', async () => {
    const fake = makeFakeSession();
    fake.session.prompt = async () => {
      throw new Error('network down');
    };
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    await adapter.start({ id: 'emp-1', employee: makeEmployee() });
    const result = await adapter.execute('emp-1', {
      id: 't1',
      type: 'chat',
      payload: { content: 'hi' },
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/network down/);
  });

  it('execute() on happy path calls session.prompt and returns success', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    await adapter.start({ id: 'emp-1', employee: makeEmployee() });
    const result = await adapter.execute('emp-1', {
      id: 't1',
      type: 'chat',
      payload: { content: '帮我分析这份数据' },
    });
    expect(result.success).toBe(true);
    expect(fake.prompts).toEqual(['帮我分析这份数据']);
  });

  it('subscribe() delivers mapped Pi events to subscribers', async () => {
    const fake = makeFakeSession();
    setupMockCreate(fake);

    const adapter = new EmployeeAdapter();
    await adapter.start({ id: 'emp-1', employee: makeEmployee() });

    const events: string[] = [];
    const unsub = adapter.subscribe('emp-1', (e) => {
      events.push(e.type);
    });

    for (const listener of fake.listeners) {
      listener({ type: 'message', text: 'hi' });
      listener({ type: 'turn_end' });
      listener({ type: 'agent_end' });
    }

    expect(events).toEqual(['task_output', 'status_change', 'status_change']);

    unsub();
    for (const listener of fake.listeners) {
      listener({ type: 'message', text: 'after unsub' });
    }
    expect(events).toEqual(['task_output', 'status_change', 'status_change']);
  });

  it('subscribe() on unknown instance returns a no-op unsubscribe', () => {
    const adapter = new EmployeeAdapter();
    const unsub = adapter.subscribe('nope', () => undefined);
    expect(typeof unsub).toBe('function');
    expect(() => unsub()).not.toThrow();
  });

  it('createEmployeeSession passes customTools and systemPrompt through (smoke)', async () => {
    const fake = makeFakeSession();
    const seen: { customTools?: unknown; authStorage?: unknown; modelRegistry?: unknown } = {};
    const result = await createEmployeeSession({
      authStorage: {} as never,
      modelRegistry: {} as never,
      customTools: [{ name: 't1', description: '', inputSchema: { type: 'object' } } as never],
      sessionKey: 'clawdao:employee:emp-x',
      systemPrompt: 'sysprompt',
      createSession: (async (opts: unknown) => {
        const o = opts as { customTools?: unknown; authStorage?: unknown; modelRegistry?: unknown };
        seen.authStorage = o.authStorage;
        seen.modelRegistry = o.modelRegistry;
        seen.customTools = o.customTools;
        return { session: fake.session as never, extensionsResult: {} as never };
      }) as never,
    });
    expect(result).toBe(fake.session);
    expect((seen.customTools as Array<{ name: string }>)[0]?.name).toBe('t1');
  });
});
