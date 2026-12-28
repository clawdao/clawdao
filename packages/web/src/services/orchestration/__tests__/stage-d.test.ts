/**
 * v1.0.26 — plan 31 Stage D 测试：CEO 编排工具 + 通知机制 + prompt 段。
 */
import { describe, expect, it, vi } from 'vitest';
import type { OrchestrationStrategy, OrchestrationSubStrategy } from '@clawdao/shared-types';
import { createOrchestrationTools, type OrchestrationToolDeps } from '../ceo-tools';
import {
  createCeoNotifier,
  subscribeCeoNotifications,
  type CeoNotification,
} from '../notify-ceo';
import { buildCeoSystemPrompt, ORCHESTRATION_INSTRUCTION } from '../../pi/ceoSystemPrompt';
import type { PlannedStrategy } from '../strategy-planner';

// helpers

let idCounter = 0;

function makeStrategy(overrides: Partial<OrchestrationStrategy> = {}): OrchestrationStrategy {
  idCounter += 1;
  return {
    id: `st-${idCounter}`,
    goalId: 'g-1',
    mode: 'serial',
    description: '制作短视频',
    status: 'pending',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeSub(overrides: Partial<OrchestrationSubStrategy> = {}): OrchestrationSubStrategy {
  idCounter += 1;
  return {
    id: `sub-${idCounter}`,
    strategyId: 'st-1',
    parentId: null,
    employeeId: 'emp-1',
    employeeName: '文案员工',
    mode: 'serial',
    taskDescription: '写脚本',
    status: 'pending',
    retryPolicy: 'retry_once',
    retryCount: 0,
    timeoutMs: 300_000,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const PLANNED: PlannedStrategy[] = [
  {
    mode: 'serial',
    description: '制作短视频',
    subStrategies: [
      {
        employeeId: 'emp-1',
        employeeName: '文案员工',
        mode: 'serial',
        taskDescription: '写脚本',
        outputKey: 'script',
        retryPolicy: 'retry_once',
        timeoutMs: 300_000,
      },
      {
        employeeId: 'emp-2',
        employeeName: '剪辑员工',
        mode: 'serial',
        taskDescription: '剪视频',
        retryPolicy: 'skip_on_fail',
        timeoutMs: 600_000,
      },
    ],
  },
];

function makeDeps(overrides: Partial<OrchestrationToolDeps> = {}) {
  const created: Array<{ strategy: OrchestrationStrategy; subs: OrchestrationSubStrategy[] }> = [];
  const store: OrchestrationToolDeps['store'] = {
    createStrategy: vi.fn(async (goalId: string, mode: string, description: string) => {
      const strategy = makeStrategy({ goalId, mode: mode as 'serial', description });
      created.push({ strategy, subs: [] });
      return strategy;
    }),
    createSubStrategy: vi.fn(async (input: { strategyId: string } & Record<string, unknown>) => {
      const bucket = created.find((c) => c.strategy.id === input.strategyId);
      const sub = makeSub({ ...input, strategyId: input.strategyId });
      bucket?.subs.push(sub);
      return sub;
    }),
    getStrategy: vi.fn(async (strategyId: string) => {
      const bucket = created.find((c) => c.strategy.id === strategyId);
      return bucket ? { strategy: bucket.strategy, subStrategies: bucket.subs } : null;
    }),
    updateStrategyStatus: vi.fn(
      async (strategyId: string, status: OrchestrationStrategy['status']) => {
        const bucket = created.find((c) => c.strategy.id === strategyId);
        if (!bucket) throw new Error('not found');
        bucket.strategy.status = status;
        return bucket.strategy;
      },
    ),
  };
  const deps: OrchestrationToolDeps = {
    planner: { plan: vi.fn(async () => PLANNED) },
    store,
    orchestrator: { executeStrategy: vi.fn(async () => ({})) },
    ...overrides,
  };
  return { deps, created, store };
}

// D-1 create_orchestration

describe('createOrchestrationTools — create_orchestration', () => {
  it('参数校验：缺 goalId / objective 返回错误', async () => {
    const { deps } = makeDeps();
    const tools = createOrchestrationTools(deps);
    const r1 = await tools.createOrchestration.execute!('t1', { objective: 'x' });
    expect(JSON.parse(r1.content[0].text).code).toBe('INVALID_GOAL_ID');
    const r2 = await tools.createOrchestration.execute!('t2', { goalId: 'g-1' });
    expect(JSON.parse(r2.content[0].text).code).toBe('INVALID_OBJECTIVE');
  });

  it('默认 ceoConfirm=true：落库后置 awaiting_ceo，不执行', async () => {
    const { deps, store } = makeDeps();
    const tools = createOrchestrationTools(deps);
    const result = await tools.createOrchestration.execute!('t1', {
      goalId: 'g-1',
      objective: '制作短视频',
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(true);
    expect(payload.status).toBe('awaiting_ceo');
    expect(payload.strategies).toHaveLength(1);
    expect(payload.strategies[0].subTasks).toHaveLength(2);
    expect(deps.orchestrator.executeStrategy).not.toHaveBeenCalled();
    expect(store.updateStrategyStatus).toHaveBeenCalledWith(expect.any(String), 'awaiting_ceo');
  });

  it('ceoConfirm=false：落库后立即交给 orchestrator 执行', async () => {
    const { deps } = makeDeps();
    const tools = createOrchestrationTools(deps);
    const result = await tools.createOrchestration.execute!('t1', {
      goalId: 'g-1',
      objective: '制作短视频',
      ceoConfirm: false,
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(true);
    expect(payload.status).toBe('executed');
    expect(deps.orchestrator.executeStrategy).toHaveBeenCalledTimes(1);
    expect(deps.orchestrator.executeStrategy).toHaveBeenCalledWith(
      expect.any(String),
      '制作短视频',
    );
  });

  it('serial 模式子策略挂 parentId 链', async () => {
    const { deps, created } = makeDeps();
    const tools = createOrchestrationTools(deps);
    await tools.createOrchestration.execute!('t1', { goalId: 'g-1', objective: 'x' });
    const subs = created[0].subs;
    expect(subs).toHaveLength(2);
    expect(subs[0].parentId).toBeNull();
    expect(subs[1].parentId).toBe(subs[0].id);
  });

  it('planner 抛错时返回 EXECUTION_FAILED', async () => {
    const { deps } = makeDeps({
      planner: { plan: vi.fn(async () => Promise.reject(new Error('LLM down'))) },
    });
    const tools = createOrchestrationTools(deps);
    const result = await tools.createOrchestration.execute!('t1', {
      goalId: 'g-1',
      objective: 'x',
    });
    expect(JSON.parse(result.content[0].text).code).toBe('EXECUTION_FAILED');
  });
});

// D-3 execute_orchestration（审批出口）

describe('createOrchestrationTools — execute_orchestration', () => {
  it('策略不存在返回 NOT_FOUND', async () => {
    const { deps } = makeDeps();
    const tools = createOrchestrationTools(deps);
    const result = await tools.executeOrchestration.execute!('t1', { strategyId: 'nope' });
    expect(JSON.parse(result.content[0].text).code).toBe('NOT_FOUND');
  });

  it('awaiting_ceo 策略可执行；running 策略拒绝重复执行', async () => {
    const { deps, created } = makeDeps();
    const tools = createOrchestrationTools(deps);
    await tools.createOrchestration.execute!('t1', { goalId: 'g-1', objective: 'x' });
    const strategyId = created[0].strategy.id;

    const ok = await tools.executeOrchestration.execute!('t2', { strategyId });
    expect(JSON.parse(ok.content[0].text).ok).toBe(true);
    expect(deps.orchestrator.executeStrategy).toHaveBeenCalledWith(strategyId, '制作短视频');

    created[0].strategy.status = 'running';
    const dup = await tools.executeOrchestration.execute!('t3', { strategyId });
    expect(JSON.parse(dup.content[0].text).code).toBe('INVALID_STATE');
  });
});

// D-4 notify CEO

describe('createCeoNotifier', () => {
  it('写入消息流并广播给订阅者', () => {
    const posted: string[] = [];
    const received: CeoNotification[] = [];
    const unsubscribe = subscribeCeoNotifications((n) => received.push(n));
    const notify = createCeoNotifier('ceo-session', {
      postMessage: (sid, msg) => posted.push(`${sid}:${msg}`),
      now: () => 1_700_000_000_000,
    });
    notify('员工「文案员工」执行失败，请介入处理。错误: boom');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('ceo-session:');
    expect(posted[0]).toContain('文案员工');
    expect(received).toHaveLength(1);
    expect(received[0].message).toContain('boom');
    unsubscribe();
  });

  it('取消订阅后不再收到通知', () => {
    const received: CeoNotification[] = [];
    const unsubscribe = subscribeCeoNotifications((n) => received.push(n));
    unsubscribe();
    const notify = createCeoNotifier('s', { postMessage: () => {} });
    notify('x');
    expect(received).toHaveLength(0);
  });
});

// D-2 CEO prompt 编排段

describe('buildCeoSystemPrompt — 编排段', () => {
  it('包含 ORCHESTRATION_INSTRUCTION 全文', () => {
    const prompt = buildCeoSystemPrompt({ employees: [] });
    expect(prompt).toContain('## 自动编排');
    expect(prompt).toContain('create_orchestration');
    expect(prompt).toContain('execute_orchestration');
    expect(prompt).toContain(ORCHESTRATION_INSTRUCTION);
  });

  it('编排段位于调度策略之后、自我进化之前', () => {
    const prompt = buildCeoSystemPrompt({ employees: [] });
    const dispatchIdx = prompt.indexOf('# 调度策略');
    const orchIdx = prompt.indexOf('## 自动编排');
    const evolveIdx = prompt.indexOf('# 自我进化');
    expect(dispatchIdx).toBeGreaterThanOrEqual(0);
    expect(orchIdx).toBeGreaterThan(dispatchIdx);
    expect(evolveIdx).toBeGreaterThan(orchIdx);
  });
});
