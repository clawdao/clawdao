import { describe, expect, it, vi } from 'vitest';
import {
  Orchestrator,
  buildFullTask,
  type DispatchSubFn,
  type SessionResolverFn,
} from '../orchestrator';
import type { OrchestrationSubStrategy, PipelineContext } from '@clawdao/shared-types';
import type { AgentServerSession } from '../../adapters/agent-server';
import {
  createPipelineContext,
  recordArtifact,
  recordError,
  renderProgress,
  resolveInputContext,
} from '../pipeline-context';

function makeSub(overrides: Partial<OrchestrationSubStrategy> = {}): OrchestrationSubStrategy {
  return {
    id: 'sub-1',
    strategyId: 'st-1',
    parentId: null,
    employeeId: 'emp-1',
    employeeName: '员工A',
    mode: 'serial',
    taskDescription: '做任务',
    inputContext: null,
    outputContext: null,
    outputKey: null,
    expectedOutput: null,
    status: 'pending',
    retryPolicy: 'none',
    retryCount: 0,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    timeoutMs: 300_000,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeStore(subs: OrchestrationSubStrategy[]) {
  const statuses = new Map<string, string>();
  const calls: string[] = [];
  return {
    calls,
    statuses,
    store: {
      getStrategy: vi.fn().mockResolvedValue({
        strategy: {
          id: 'st-1',
          goalId: 's-1',
          mode: 'serial',
          description: 'd',
          status: 'pending',
          createdAt: 0,
          updatedAt: 0,
        },
        subStrategies: subs,
      }),
      updateStrategyStatus: vi.fn(async (_id: string, status: string) => {
        calls.push(`strategy:${status}`);
        return {
          id: 'st-1',
          goalId: 's-1',
          mode: 'serial' as const,
          description: 'd',
          status: 'pending' as const,
          createdAt: 0,
          updatedAt: 0,
        };
      }),
      markSubRunning: vi.fn(async (id: string) => {
        statuses.set(id, 'running');
        calls.push(`running:${id}`);
      }),
      markSubCompleted: vi.fn(async (id: string) => {
        statuses.set(id, 'completed');
        calls.push(`completed:${id}`);
      }),
      markSubFailed: vi.fn(async (id: string) => {
        statuses.set(id, 'failed');
        calls.push(`failed:${id}`);
      }),
      setSubStatus: vi.fn(async (id: string, _sid: string, status: string) => {
        statuses.set(id, status);
        calls.push(`status:${id}:${status}`);
      }),
      setSubInputContext: vi.fn(async () => undefined),
    },
  };
}

const noSleep = () => Promise.resolve();

/**
 * Plan 053 §3.3 — fake AgentServerSession for the orchestrator tests.
 * Each sub gets its own object reference so the test can detect
 * reuse vs new allocations.
 */
function makeFakeSession(label: string): AgentServerSession {
  return {
    subscribe: () => () => undefined,
    prompt: async (text: string) => ({ reply: `${label}:${text.length}` }),
    abort: async () => undefined,
    dispose: () => undefined,
  } as unknown as AgentServerSession;
}

describe('Orchestrator serial execution', () => {
  it('runs subs in order and completes the strategy', async () => {
    const subs = [makeSub({ id: 'a', sortOrder: 0 }), makeSub({ id: 'b', sortOrder: 1 })];
    const { store, calls } = makeStore(subs);
    const dispatchSub: DispatchSubFn = async (_sub, task) => ({ reply: `done:${task.length}` });
    const orch = new Orchestrator({ store, dispatchSub, sleep: noSleep });
    const ctx = await orch.executeStrategy('st-1', '原始请求');
    expect(calls).toContain('running:a');
    expect(calls).toContain('completed:a');
    expect(calls.indexOf('completed:a')).toBeLessThan(calls.indexOf('running:b'));
    expect(calls[calls.length - 1]).toBe('strategy:completed');
    expect(Object.keys(ctx.artifacts)).toHaveLength(2);
  });

  it('serial failure with retryPolicy=none aborts and marks strategy failed', async () => {
    const subs = [makeSub({ id: 'a', retryPolicy: 'none' }), makeSub({ id: 'b' })];
    const { store, calls } = makeStore(subs);
    const dispatchSub: DispatchSubFn = async () => {
      throw new Error('employee down');
    };
    const orch = new Orchestrator({ store, dispatchSub, sleep: noSleep });
    await expect(orch.executeStrategy('st-1', 'req')).rejects.toThrow('employee down');
    expect(calls).toContain('failed:a');
    expect(calls).toContain('strategy:failed');
    expect(calls).not.toContain('running:b');
  });

  it('retry_once retries then succeeds', async () => {
    const subs = [makeSub({ id: 'a', retryPolicy: 'retry_once' })];
    const { store, calls } = makeStore(subs);
    let attempt = 0;
    const dispatchSub: DispatchSubFn = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error('flaky');
      return { reply: 'ok' };
    };
    const orch = new Orchestrator({ store, dispatchSub, sleep: noSleep });
    await orch.executeStrategy('st-1', 'req');
    expect(attempt).toBe(2);
    expect(calls).toContain('status:a:retrying');
    expect(calls).toContain('strategy:completed');
  });

  it('skip_on_fail marks skipped and continues', async () => {
    const subs = [
      makeSub({ id: 'a', retryPolicy: 'skip_on_fail' }),
      makeSub({ id: 'b' }),
    ];
    const { store, statuses, calls } = makeStore(subs);
    const dispatchSub: DispatchSubFn = async (sub) => {
      if (sub.id === 'a') throw new Error('nope');
      return { reply: 'fine' };
    };
    const orch = new Orchestrator({ store, dispatchSub, sleep: noSleep });
    await orch.executeStrategy('st-1', 'req');
    expect(statuses.get('a')).toBe('skipped');
    expect(calls).toContain('running:b');
    expect(calls[calls.length - 1]).toBe('strategy:completed');
  });

  it('escalate_to_ceo notifies and does not throw', async () => {
    const subs = [makeSub({ id: 'a', retryPolicy: 'escalate_to_ceo' })];
    const { store, statuses } = makeStore(subs);
    const notifyCeo = vi.fn();
    const dispatchSub: DispatchSubFn = async () => {
      throw new Error('bad');
    };
    const orch = new Orchestrator({ store, dispatchSub, notifyCeo, sleep: noSleep });
    await orch.executeStrategy('st-1', 'req');
    expect(statuses.get('a')).toBe('awaiting_ceo');
    expect(notifyCeo).toHaveBeenCalledTimes(1);
    expect(String(notifyCeo.mock.calls[0][0])).toContain('员工A');
  });
});

describe('Orchestrator parallel execution', () => {
  it('runs all subs and merges artifacts', async () => {
    const subs = [makeSub({ id: 'a', mode: 'parallel' }), makeSub({ id: 'b', mode: 'parallel' })];
    const { store, calls } = makeStore(subs);
    store.getStrategy.mockResolvedValue({
      strategy: {
        id: 'st-1',
        goalId: 's-1',
        mode: 'parallel',
        description: 'd',
        status: 'pending',
        createdAt: 0,
        updatedAt: 0,
      },
      subStrategies: subs,
    });
    const dispatchSub: DispatchSubFn = async (sub) => ({ reply: `out-${sub.id}` });
    const orch = new Orchestrator({ store, dispatchSub, sleep: noSleep });
    const ctx = await orch.executeStrategy('st-1', 'req');
    expect(Object.keys(ctx.artifacts).sort()).toEqual(['a', 'b']);
    expect(calls[calls.length - 1]).toBe('strategy:completed');
  });

  /**
   * Plan 053 §3.3 — load-bearing test: parallel subs targeting the
   * same employee MUST each receive their own session. Before this
   * change, the dispatch path cached by `instanceId` and parallel
   * subs on the same employee shared one session, serializing their
   * awaits on the sidecar.
   */
  it('resolves a unique session for every parallel sub (Plan 053 §3.3)', async () => {
    const subs = [
      makeSub({ id: 'a', mode: 'parallel', employeeId: 'emp-1' }),
      makeSub({ id: 'b', mode: 'parallel', employeeId: 'emp-1' }),
    ];
    const { store, calls } = makeStore(subs);
    store.getStrategy.mockResolvedValue({
      strategy: {
        id: 'st-1',
        goalId: 's-1',
        mode: 'parallel',
        description: 'd',
        status: 'pending',
        createdAt: 0,
        updatedAt: 0,
      },
      subStrategies: subs,
    });
    const sessionsSeen: AgentServerSession[] = [];
    const dispatchSub: DispatchSubFn = async (_sub, _task, _ms, session) => {
      sessionsSeen.push(session);
      return { reply: 'x' };
    };
    const resolveSession: SessionResolverFn = async (sub) => makeFakeSession(`s-${sub.id}`);
    const orch = new Orchestrator({ store, dispatchSub, resolveSession, sleep: noSleep });
    await orch.executeStrategy('st-1', 'req');
    expect(sessionsSeen).toHaveLength(2);
    expect(sessionsSeen[0]).not.toBe(sessionsSeen[1]);
    expect(calls[calls.length - 1]).toBe('strategy:completed');
  });
});

describe('pipeline-context', () => {
  it('records and resolves artifacts by outputKey', () => {
    let ctx: PipelineContext = createPipelineContext('run-1', 'g-1', 'req');
    const first = makeSub({ id: 's1', outputKey: 'research' });
    ctx = recordArtifact(ctx, first, '调研结果');
    const second = makeSub({ id: 's2', parentId: 'research' });
    expect(resolveInputContext(ctx, second)).toBe('调研结果');
  });

  it('resolveInputContext returns null without parent', () => {
    const ctx = createPipelineContext('run-1', 'g-1', 'req');
    expect(resolveInputContext(ctx, makeSub())).toBeNull();
  });

  it('renderProgress summarizes artifacts', () => {
    let ctx = createPipelineContext('run-1', 'g-1', 'req');
    expect(renderProgress(ctx)).toBe('(尚无产出)');
    ctx = recordArtifact(ctx, makeSub({ id: 's1', outputKey: 'k' }), '产出');
    expect(renderProgress(ctx)).toContain('- k (by emp-1): 产出');
  });

  it('recordError appends entries', () => {
    let ctx = createPipelineContext('run-1', 'g-1', 'req');
    ctx = recordError(ctx, 's1', 'boom', 'retry');
    expect(ctx.errors).toEqual([{ stepId: 's1', error: 'boom', action: 'retry' }]);
  });
});

describe('buildFullTask', () => {
  it('includes background, progress, task, predecessor output, requirements', () => {
    const ctx = createPipelineContext('run-1', 'g-1', '用户原始请求');
    const sub = makeSub({ taskDescription: '写报告', expectedOutput: 'Markdown 报告' });
    const task = buildFullTask(sub, ctx, '前驱产出内容');
    expect(task).toContain('用户原始请求');
    expect(task).toContain('写报告');
    expect(task).toContain('前驱产出内容');
    expect(task).toContain('Markdown 报告');
  });

  it('shows first-step placeholder without input', () => {
    const ctx = createPipelineContext('run-1', 'g-1', 'req');
    const task = buildFullTask(makeSub(), ctx, null);
    expect(task).toContain('(你是第一步)');
  });
});
