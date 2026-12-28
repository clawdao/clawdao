/**
 * Plan 053 §3.7 — v2Tools.test.ts.
 *
 * Test seams:
 *   - createOrchestrationV2: validates params, persists via store,
 *     returns aggregation in summary
 *   - executeOrchestrationV2: re-uses store + orchestrator, gates on
 *     pending/awaiting_ceo status
 *   - reportTaskCompletion: validates score range, console.info echo,
 *     returns structured received payload
 *
 * Ponytail: store / orchestrator are full mocks; no real Tauri.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createV2Tools, type V2TaskInput, type V2ToolDeps } from '../v2Tools';

function parseText(result: { content: Array<{ type: 'text'; text: string }> }): unknown {
  return JSON.parse(result.content[0].text);
}

const makeTasks: V2TaskInput[] = [
  {
    employeeId: 'emp-a',
    employeeName: 'Alice',
    taskDescription: 'Write spec',
    outputKey: 'spec',
    retryPolicy: 'none',
    timeoutMs: 60000,
  },
  {
    employeeId: 'emp-b',
    employeeName: 'Bob',
    taskDescription: 'Review spec',
    outputKey: 'review',
    retryPolicy: 'skip_on_fail',
    timeoutMs: 30000,
  },
];

interface StoreMock {
  // ponytail: vi.fn() generics are easier left to inference; the test only
  // reads `.mock.calls` and `.mockResolvedValueOnce` which both work
  // through the loose `any` signature.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createStrategy: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createSubStrategy: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getStrategy: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  updateStrategyStatus: any;
}

function makeStoreMock(): StoreMock {
  return {
    createStrategy: vi.fn(async (goalId: string, mode: string, description: string) => ({
      id: `strat-${goalId}-${mode}`,
      goalId,
      mode,
      description,
      status: 'pending',
      createdAt: 0,
      updatedAt: 0,
    })),
    createSubStrategy: vi.fn(
      async (input: {
        strategyId: string;
        parentId?: string | null;
        sortOrder: number;
      }) => ({
        id: `sub-${input.strategyId}-${input.sortOrder}`,
        strategyId: input.strategyId,
        parentId: input.parentId ?? null,
        employeeId: '',
        employeeName: '',
        mode: 'serial' as const,
        taskDescription: '',
        retryPolicy: 'none' as const,
        retryCount: 0,
        timeoutMs: 0,
        sortOrder: input.sortOrder,
        status: 'pending' as const,
        createdAt: 0,
        updatedAt: 0,
      }),
    ),
    getStrategy: vi.fn(async () => ({
      strategy: {
        id: 'strat-1',
        goalId: 'g1',
        mode: 'serial' as const,
        description: 'd',
        status: 'awaiting_ceo' as const,
        createdAt: 0,
        updatedAt: 0,
      },
      subStrategies: [],
    })),
    updateStrategyStatus: vi.fn(async (id: string, status: string) => ({
      id,
      goalId: 'g1',
      mode: 'serial' as const,
      description: 'd',
      status,
      createdAt: 0,
      updatedAt: 0,
    })),
  };
}

describe('v2Tools', () => {
  let store: StoreMock;
  // ponytail: orchestrator only needs `executeStrategy`; typed as the
  // structural slice V2ToolDeps accepts (Promise<unknown>).
  let orchestrator: { executeStrategy(strategyId: string, desc: string): Promise<unknown> };
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    store = makeStoreMock();
    orchestrator = { executeStrategy: vi.fn(async () => undefined) };
    consoleSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined) as any;
  });

  // ponytail: the test files only call a handful of methods on the
  // store; cast at the boundary so the test code stays readable.
  function buildDeps(): V2ToolDeps {
    return {
      store: store as unknown as V2ToolDeps['store'],
      orchestrator,
    };
  }

  describe('createOrchestrationV2', () => {
    it('persists a serial strategy with parent links', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute(
        'call-1',
        {
          goalId: 'g1',
          tasks: makeTasks,
          mode: 'serial',
          aggregation: 'merge',
          objective: 'ship spec',
        },
      );
      const payload = parseText(result) as {
        ok: boolean;
        status: string;
        strategies: Array<{ subTasks: unknown[]; aggregation: string }>;
        objective?: string | null;
      };
      expect(payload.ok).toBe(true);
      expect(payload.status).toBe('awaiting_ceo');
      expect(payload.strategies).toHaveLength(1);
      expect(payload.strategies[0].aggregation).toBe('merge');
      expect(payload.strategies[0].subTasks).toHaveLength(2);
      expect(payload.objective).toBe('ship spec');
      expect(store.createStrategy).toHaveBeenCalledWith('g1', 'serial', 'v2 plan (merge)');
      expect(store.createSubStrategy).toHaveBeenCalledTimes(2);
      const firstCall = store.createSubStrategy.mock.calls[0][0];
      const secondCall = store.createSubStrategy.mock.calls[1][0];
      expect(firstCall.parentId).toBeNull();
      expect(secondCall.parentId).toBe('sub-strat-g1-serial-0');
      expect(store.updateStrategyStatus).toHaveBeenCalledWith(expect.any(String), 'awaiting_ceo');
    });

    it('omits parent links when mode=parallel', async () => {
      const tools = createV2Tools(buildDeps());
      await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: 'g1',
        tasks: makeTasks,
        mode: 'parallel',
      });
      expect(store.createSubStrategy.mock.calls[0][0].parentId).toBeNull();
      expect(store.createSubStrategy.mock.calls[1][0].parentId).toBeNull();
    });

    it('defaults aggregation to merge when omitted', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: 'g1',
        tasks: makeTasks,
        mode: 'parallel',
      });
      const payload = parseText(result) as { strategies: Array<{ aggregation: string }> };
      expect(payload.strategies[0].aggregation).toBe('merge');
    });

    it('rejects empty goalId', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: '',
        tasks: makeTasks,
        mode: 'serial',
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_GOAL_ID');
      expect(store.createStrategy).not.toHaveBeenCalled();
    });

    it('rejects empty tasks array', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: 'g1',
        tasks: [],
        mode: 'serial',
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_TASKS');
    });

    it('rejects invalid mode', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: 'g1',
        tasks: makeTasks,
        mode: 'conditional',
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_MODE');
    });

    it('returns EXECUTION_FAILED when createStrategy throws', async () => {
      store.createStrategy.mockRejectedValueOnce(new Error('sqlite locked'));
      const tools = createV2Tools(buildDeps());
      const result = await (tools.createOrchestrationV2 as any).execute('call-1', {
        goalId: 'g1',
        tasks: makeTasks,
        mode: 'serial',
      });
      const payload = parseText(result) as { ok: boolean; code: string; error: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('EXECUTION_FAILED');
      expect(payload.error).toContain('sqlite locked');
    });
  });

  describe('executeOrchestrationV2', () => {
    it('runs pending strategy and reports fresh status', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.executeOrchestrationV2 as any).execute('call-1', {
        strategyId: 'strat-1',
      });
      const payload = parseText(result) as { ok: boolean; strategyId: string; status: string };
      expect(payload.ok).toBe(true);
      expect(payload.strategyId).toBe('strat-1');
      expect(payload.status).toBe('awaiting_ceo');
      expect(orchestrator.executeStrategy).toHaveBeenCalledWith('strat-1', 'd');
    });

    it('rejects running strategy with INVALID_STATE', async () => {
      store.getStrategy.mockResolvedValueOnce({
        strategy: {
          id: 'strat-1',
          goalId: 'g1',
          mode: 'serial' as const,
          description: 'd',
          status: 'running' as const,
          createdAt: 0,
          updatedAt: 0,
        },
        subStrategies: [],
      });
      const tools = createV2Tools(buildDeps());
      const result = await (tools.executeOrchestrationV2 as any).execute('call-1', {
        strategyId: 'strat-1',
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_STATE');
      expect(orchestrator.executeStrategy).not.toHaveBeenCalled();
    });

    it('rejects unknown strategy', async () => {
      store.getStrategy.mockResolvedValueOnce(null);
      const tools = createV2Tools(buildDeps());
      const result = await (tools.executeOrchestrationV2 as any).execute('call-1', {
        strategyId: 'nope',
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('NOT_FOUND');
    });
  });

  describe('reportTaskCompletion', () => {
    it('echoes received payload + console.info with structured log', async () => {
      const tools = createV2Tools({ ...buildDeps(), now: () => 12345 });
      const result = await (tools.reportTaskCompletion as any).execute('call-1', {
        taskId: 'sub-1',
        score: 0.85,
        learnings: 'Need more context up front',
        blockers: ['unclear scope', 'missing API key'],
      });
      const payload = parseText(result) as {
        ok: boolean;
        received: { taskId: string; score: number; ts: number };
      };
      expect(payload.ok).toBe(true);
      expect(payload.received.taskId).toBe('sub-1');
      expect(payload.received.score).toBe(0.85);
      expect(payload.received.ts).toBe(12345);
      expect(consoleSpy).toHaveBeenCalledWith(
        '[v2.report_task_completion]',
        expect.objectContaining({ taskId: 'sub-1', score: 0.85, ts: 12345 }),
      );
    });

    it('rejects score outside [0, 1]', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.reportTaskCompletion as any).execute('call-1', {
        taskId: 'sub-1',
        score: 1.5,
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_SCORE');
    });

    it('rejects empty taskId', async () => {
      const tools = createV2Tools(buildDeps());
      const result = await (tools.reportTaskCompletion as any).execute('call-1', {
        taskId: '',
        score: 0.5,
      });
      const payload = parseText(result) as { ok: boolean; code: string };
      expect(payload.ok).toBe(false);
      expect(payload.code).toBe('INVALID_TASK_ID');
    });
  });
});