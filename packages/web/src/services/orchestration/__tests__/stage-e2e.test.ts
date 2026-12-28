/**
 * v1.0.26 — plan 31 Stage F F-4：编排端到端串联测试。
 *
 * create_orchestration（CEO 工具）→ 审批（execute_orchestration）→
 * Orchestrator 执行 → 子任务 mini-goal → 策略 completed。
 * 全链路用注入的 in-memory store / mock dispatch / mock goalService，
 * 不碰真实 SQLite / LLM / 员工 session。
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  OrchestrationStrategy,
  OrchestrationSubStrategy,
} from '@clawdao/shared-types';
import { createOrchestrationTools } from '../ceo-tools';
import { Orchestrator } from '../orchestrator';
import { createSubGoal } from '../goal-integration';
import type { PlannedStrategy } from '../strategy-planner';

// in-memory 持久化（模拟 Rust store 行为）
class MemStore {
  strategies = new Map<string, OrchestrationStrategy>();
  subs = new Map<string, OrchestrationSubStrategy[]>();
  private seq = 0;

  async createStrategy(goalId: string, mode: string, description: string) {
    this.seq += 1;
    const strategy: OrchestrationStrategy = {
      id: `st-${this.seq}`,
      goalId,
      mode: mode as OrchestrationStrategy['mode'],
      description,
      status: 'pending',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.strategies.set(strategy.id, strategy);
    this.subs.set(strategy.id, []);
    return strategy;
  }

  async createSubStrategy(input: Record<string, unknown> & { strategyId: string }) {
    this.seq += 1;
    const sub: OrchestrationSubStrategy = {
      id: `sub-${this.seq}`,
      parentId: null,
      inputContext: null,
      outputContext: null,
      outputKey: null,
      expectedOutput: null,
      startedAt: null,
      completedAt: null,
      errorMessage: null,
      ...(input as Partial<OrchestrationSubStrategy>),
      strategyId: input.strategyId,
      status: 'pending',
      retryCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    } as OrchestrationSubStrategy;
    this.subs.get(input.strategyId)!.push(sub);
    return sub;
  }

  async getStrategy(strategyId: string) {
    const strategy = this.strategies.get(strategyId);
    return strategy ? { strategy, subStrategies: this.subs.get(strategyId) ?? [] } : null;
  }

  async updateStrategyStatus(strategyId: string, status: OrchestrationStrategy['status']) {
    const strategy = this.strategies.get(strategyId);
    if (!strategy) throw new Error('not found');
    strategy.status = status;
    strategy.updatedAt = Date.now();
    return strategy;
  }

  private patchSub(subId: string, patch: Partial<OrchestrationSubStrategy>) {
    for (const list of this.subs.values()) {
      const sub = list.find((s) => s.id === subId);
      if (sub) {
        Object.assign(sub, patch, { updatedAt: Date.now() });
        return;
      }
    }
    throw new Error(`sub not found: ${subId}`);
  }

  async markSubRunning(subId: string) {
    this.patchSub(subId, { status: 'running', startedAt: Date.now() });
  }

  async markSubCompleted(subId: string, _strategyId: string, output?: string) {
    this.patchSub(subId, { status: 'completed', outputContext: output ?? null, completedAt: Date.now() });
  }

  async markSubFailed(subId: string, _strategyId: string, error: string) {
    this.patchSub(subId, { status: 'failed', errorMessage: error });
  }

  async setSubStatus(subId: string, _strategyId: string, status: OrchestrationSubStrategy['status']) {
    this.patchSub(subId, { status });
  }

  async setSubInputContext(subId: string, _strategyId: string, input: string) {
    this.patchSub(subId, { inputContext: input });
  }
}

const PLANNED: PlannedStrategy[] = [
  {
    mode: 'serial',
    description: '制作夏日饮品短视频',
    subStrategies: [
      {
        employeeId: 'emp-topic',
        employeeName: '选题员工',
        mode: 'serial',
        taskDescription: '调研夏日冰饮 TOP5',
        outputKey: 'topic',
        retryPolicy: 'none',
        timeoutMs: 60_000,
      },
      {
        employeeId: 'emp-copy',
        employeeName: '文案员工',
        mode: 'serial',
        taskDescription: '基于选题写 15 秒脚本',
        outputKey: 'script',
        retryPolicy: 'none',
        timeoutMs: 60_000,
      },
    ],
  },
];

describe('E2E：create → 审批 → execute → complete', () => {
  it('全链路：策略落库 → 审批执行 → 产出沿 serial 链传递 → completed', async () => {
    const mem = new MemStore();
    const dispatched: Array<{ employeeId: string; task: string }> = [];
    const orchestrator = new Orchestrator({
      store: mem,
      dispatchSub: async (sub, fullTask) => {
        dispatched.push({ employeeId: sub.employeeId, task: fullTask });
        return { reply: `产出(${sub.outputKey ?? sub.id})` };
      },
      sleep: async () => {},
    });
    const tools = createOrchestrationTools({
      planner: { plan: async () => PLANNED },
      store: mem,
      orchestrator,
    });

    // 1. CEO 创建编排（默认审批）
    const created = await tools.createOrchestration.execute!('c1', {
      goalId: 'g-1',
      objective: '制作夏日饮品短视频，发小红书',
    });
    const createdPayload = JSON.parse(created.content[0].text);
    expect(createdPayload.status).toBe('awaiting_ceo');
    const strategyId = createdPayload.strategies[0].strategyId as string;
    expect(mem.strategies.get(strategyId)?.status).toBe('awaiting_ceo');

    // 2. 审批通过 → 执行
    const executed = await tools.executeOrchestration.execute!('e1', { strategyId });
    const executedPayload = JSON.parse(executed.content[0].text);
    expect(executedPayload.ok).toBe(true);
    expect(executedPayload.status).toBe('completed');

    // 3. serial 顺序派发 + 产出传递
    expect(dispatched.map((d) => d.employeeId)).toEqual(['emp-topic', 'emp-copy']);
    expect(dispatched[1].task).toContain('产出(topic)');

    // 4. 终态：所有子任务 completed，产出落库
    const final = await mem.getStrategy(strategyId);
    expect(final?.strategy.status).toBe('completed');
    expect(final?.subStrategies.every((s) => s.status === 'completed')).toBe(true);
    expect(final?.subStrategies[1].inputContext).toContain('产出(topic)');
  });

  it('mini-goal：子任务执行时为员工建 goal（幂等复用）', async () => {
    const created: string[] = [];
    const goalService = {
      createGoal: vi.fn(async (sessionId: string) => {
        created.push(sessionId);
        return { sessionId };
      }),
      getGoal: vi.fn(async () => null),
    };
    const sub = {
      id: 'sub-x',
      employeeId: 'emp-1',
      employeeName: '文案员工',
      taskDescription: '写脚本',
    } as OrchestrationSubStrategy;
    await createSubGoal(goalService as never, sub);
    expect(created).toEqual(['employee:emp-1:sub-x']);

    // 已有未完成 goal 时幂等跳过（不告警、不抛错）
    goalService.createGoal.mockRejectedValueOnce(new Error('session has unfinished goal'));
    await expect(createSubGoal(goalService as never, sub)).resolves.toBeUndefined();
  });
});
