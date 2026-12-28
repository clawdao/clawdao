/**
 * plan 076 W3 —— ⭐ **目标族（goal_*）与编排族（orchestration_*）**的守卫。
 *
 * 这 22 条命令原本**只存在于 Rust** ⇒ 浏览器形态下必然失败
 * （前端直连原生 IPC 绕过 gateway 路由）⇒ 现在由 sidecar 托管。
 *
 * 覆盖三件事：
 * 1. ⭐ **往返**：create → get → list → update → delete。
 * 2. ⭐ **deferral** 的 set / has / clear。
 * 3. ⭐ **子策略状态流转**（running → completed / failed / 直写状态）。
 *
 * ⭐⭐ 另有一条**外键语义**的守卫：Rust 的 sqlx **默认不开外键**
 *   （见 `goal_store.rs` 的注释）⇒ sidecar 开着外键时这几件事会挂：
 *   - 给「还没建目标」的 session 打 deferral 标记；
 *   - 用 `goal.goalId`（UUID，不是 `session_id`）建编排策略；
 *   - 清目标（被 `orchestration_strategies` 反向引用）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  goalAccountUsage,
  goalClear,
  goalClearDeferral,
  goalCreate,
  goalGet,
  goalHasDeferral,
  goalSetDeferral,
  goalList,
  goalPause,
  goalResume,
  goalUpdate,
  goalUpdateObjective,
} from '../commands/goal';
import {
  orchestrationCreateStrategy,
  orchestrationCreateSubStrategy,
  orchestrationGetStrategy,
  orchestrationListStrategies,
  orchestrationMarkSubCompleted,
  orchestrationMarkSubFailed,
  orchestrationMarkSubRunning,
  orchestrationSetSubInputContext,
  orchestrationSetSubStatus,
  orchestrationUpdateStrategyStatus,
} from '../commands/orchestration';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-goal-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* -------------------------------------------------------------- 目标族 */

describe('goal 族', () => {
  test('⭐ create → get → list 往返（字段名是 camelCase）', () => {
    const goal = goalCreate({ sessionId: 's-1', objective: '  ship v1  ', tokenBudget: 1000 });
    expect(goal.sessionId).toBe('s-1');
    expect(goal.objective).toBe('ship v1'); // trim 过了
    expect(goal.status).toBe('active');
    expect(goal.tokenBudget).toBe(1000);
    expect(goal.tokensUsed).toBe(0);
    expect(goal.timeUsedSeconds).toBe(0);
    expect(goal.goalId).toBeTruthy();
    expect(goal.createdAt).toBeGreaterThan(0);

    const fetched = goalGet({ sessionId: 's-1' });
    expect(fetched).toEqual(goal);

    expect(goalList().map((g) => g.sessionId)).toEqual(['s-1']);
    expect(goalGet({ sessionId: 'nope' })).toBeNull();
  });

  test('⭐ 一个 session 只允许一个未完成的目标', () => {
    goalCreate({ sessionId: 's-1', objective: '第一个' });
    expect(() => goalCreate({ sessionId: 's-1', objective: '第二个' })).toThrow(
      /unfinished goal/,
    );
  });

  test('⭐ 目标完成后可以被新目标替换（计数清零）', () => {
    const first = goalCreate({ sessionId: 's-1', objective: '第一个', tokenBudget: 10 });
    goalUpdate({ sessionId: 's-1', status: 'complete', expectedGoalId: first.goalId });
    const second = goalCreate({ sessionId: 's-1', objective: '第二个' });
    expect(second.goalId).not.toBe(first.goalId);
    expect(second.objective).toBe('第二个');
    expect(second.tokensUsed).toBe(0);
  });

  test('⭐ objective 为空 / 超长 ⇒ 报错', () => {
    expect(() => goalCreate({ sessionId: 's-1', objective: '   ' })).toThrow(/must not be empty/);
    expect(() =>
      goalCreate({ sessionId: 's-1', objective: 'x'.repeat(4001) }),
    ).toThrow(/exceeds 4000/);
  });

  test('⭐ update_goal：goalId 不匹配 / 越权状态 / 非法迁移 ⇒ 报错', () => {
    const goal = goalCreate({ sessionId: 's-1', objective: 'obj' });
    expect(() =>
      goalUpdate({ sessionId: 's-1', status: 'complete', expectedGoalId: 'wrong-id' }),
    ).toThrow(/expected_goal_id/);
    // Agent 只能置 complete / blocked
    expect(() =>
      goalUpdate({ sessionId: 's-1', status: 'paused', expectedGoalId: goal.goalId }),
    ).toThrow(/invalid goal status transition/);

    const done = goalUpdate({
      sessionId: 's-1',
      status: 'complete',
      expectedGoalId: goal.goalId,
    });
    expect(done.status).toBe('complete');
    // complete 是终态
    expect(() =>
      goalUpdate({ sessionId: 's-1', status: 'active', expectedGoalId: goal.goalId }),
    ).toThrow(/invalid goal status transition/);
  });

  test('⭐ pause / resume 走用户侧迁移守卫', () => {
    const goal = goalCreate({ sessionId: 's-1', objective: 'obj' });
    expect(goalPause({ sessionId: 's-1' }).status).toBe('paused');
    // 原地不动 ⇒ 非法迁移
    expect(() => goalPause({ sessionId: 's-1' })).toThrow(/invalid goal status transition/);
    expect(goalResume({ sessionId: 's-1' }).status).toBe('active');
    expect(goalGet({ sessionId: 's-1' })?.status).toBe('active');
    expect(goal.status).toBe('active');
  });

  test('⭐ update_goal_objective：改写 + 重新校验', () => {
    goalCreate({ sessionId: 's-1', objective: '旧目标' });
    const updated = goalUpdateObjective({ sessionId: 's-1', objective: '  新目标  ' });
    expect(updated.objective).toBe('新目标');
    // goalId 不变（Rust 的 update_objective 不改 goal_id）
    expect(() => goalUpdateObjective({ sessionId: 'nope', objective: 'x' })).toThrow(
      /not found/,
    );
  });

  test('⭐ clear_goal：返回是否真的删掉了', () => {
    goalCreate({ sessionId: 's-1', objective: 'obj' });
    expect(goalClear({ sessionId: 's-1' })).toBe(true);
    expect(goalGet({ sessionId: 's-1' })).toBeNull();
    expect(goalClear({ sessionId: 's-1' })).toBe(false);
  });

  test('⭐ account_goal_usage：累计 token / time，超预算转 budget_limited', () => {
    goalCreate({ sessionId: 's-1', objective: 'obj', tokenBudget: 500 });

    const first = goalAccountUsage({ sessionId: 's-1', tokenDelta: 100, timeDeltaSeconds: 5 });
    expect(first.goal.tokensUsed).toBe(100);
    expect(first.goal.timeUsedSeconds).toBe(5);
    expect(first.statusChanged).toBe(false);
    expect(first.goal.status).toBe('active');

    // 恰好达到预算 ⇒ 也算超限
    const second = goalAccountUsage({ sessionId: 's-1', tokenDelta: 400, timeDeltaSeconds: 0 });
    expect(second.goal.tokensUsed).toBe(500);
    expect(second.statusChanged).toBe(true);
    expect(second.goal.status).toBe('budget_limited');

    // 非 active 状态不再转态，但仍然累计
    const third = goalAccountUsage({ sessionId: 's-1', tokenDelta: 10, timeDeltaSeconds: 1 });
    expect(third.statusChanged).toBe(false);
    expect(third.goal.status).toBe('budget_limited');
    expect(third.goal.tokensUsed).toBe(510);
  });

  test('⭐ 负增量被忽略；没有预算永不超限', () => {
    goalCreate({ sessionId: 's-1', objective: 'obj' });
    const negative = goalAccountUsage({
      sessionId: 's-1',
      tokenDelta: -50,
      timeDeltaSeconds: -10,
    });
    expect(negative.goal.tokensUsed).toBe(0);
    expect(negative.goal.timeUsedSeconds).toBe(0);
    expect(negative.statusChanged).toBe(false);

    goalCreate({ sessionId: 's-2', objective: 'obj', tokenBudget: 1000000 });
    const big = goalAccountUsage({ sessionId: 's-2', tokenDelta: 999999, timeDeltaSeconds: 0 });
    expect(big.statusChanged).toBe(false);
    expect(big.goal.status).toBe('active');
  });

  test('⭐ 没有目标时计费 ⇒ 报错', () => {
    expect(() =>
      goalAccountUsage({ sessionId: 'nope', tokenDelta: 1, timeDeltaSeconds: 1 }),
    ).toThrow(/not found/);
  });

  test('⭐ deferral：set → has → clear', () => {
    expect(goalHasDeferral({ sessionId: 's-1' })).toBe(false);
    goalSetDeferral({ sessionId: 's-1' });
    expect(goalHasDeferral({ sessionId: 's-1' })).toBe(true);
    // 幂等
    goalSetDeferral({ sessionId: 's-1' });
    expect(goalHasDeferral({ sessionId: 's-1' })).toBe(true);
    goalClearDeferral({ sessionId: 's-1' });
    expect(goalHasDeferral({ sessionId: 's-1' })).toBe(false);
  });

  test('⭐⭐ deferral 允许打在「还没建目标」的 session 上（与 Rust 无外键一致）', () => {
    expect(() => goalSetDeferral({ sessionId: 'ghost' })).not.toThrow();
    expect(goalHasDeferral({ sessionId: 'ghost' })).toBe(true);
  });

  test('⭐⭐ 清目标会连带清掉 deferral 标记', () => {
    goalCreate({ sessionId: 's-1', objective: 'obj' });
    goalSetDeferral({ sessionId: 's-1' });
    goalClear({ sessionId: 's-1' });
    expect(goalHasDeferral({ sessionId: 's-1' })).toBe(false);
  });
});

/* -------------------------------------------------------------- 编排族 */

describe('orchestration 族', () => {
  test('⭐ create → get（带子策略）→ list 往返', () => {
    const goal = goalCreate({ sessionId: 's-1', objective: 'obj' });
    const strategy = orchestrationCreateStrategy({
      goalId: goal.goalId,
      mode: 'serial',
      description: '三人接力',
    });
    expect(strategy.id).toBeTruthy();
    expect(strategy.goalId).toBe(goal.goalId);
    expect(strategy.mode).toBe('serial');
    expect(strategy.status).toBe('pending');

    const sub = orchestrationCreateSubStrategy({
      strategyId: strategy.id,
      parentId: null,
      employeeId: 'e-1',
      employeeName: '小李',
      mode: 'serial',
      taskDescription: '第一步',
      outputKey: 'result',
      retryPolicy: 'retry_once',
      timeoutMs: 300000,
      sortOrder: 0,
    });
    expect(sub.id).toBeTruthy();
    expect(sub.strategyId).toBe(strategy.id);
    expect(sub.status).toBe('pending');
    expect(sub.retryCount).toBe(0);
    expect(sub.startedAt).toBeNull();
    expect(sub.completedAt).toBeNull();
    expect(sub.errorMessage).toBeNull();

    const withSubs = orchestrationGetStrategy({ strategyId: strategy.id });
    expect(withSubs?.strategy.id).toBe(strategy.id);
    expect(withSubs?.subStrategies).toHaveLength(1);
    expect(withSubs?.subStrategies[0].id).toBe(sub.id);

    expect(orchestrationListStrategies({ goalId: goal.goalId }).map((s) => s.id)).toEqual([
      strategy.id,
    ]);
    expect(orchestrationGetStrategy({ strategyId: 'nope' })).toBeNull();
  });

  test('⭐ 子策略状态流转：running → completed', () => {
    const strategy = orchestrationCreateStrategy({
      goalId: 'g-1',
      mode: 'parallel',
      description: '并行',
    });
    const sub = orchestrationCreateSubStrategy({
      strategyId: strategy.id,
      parentId: null,
      employeeId: 'e-1',
      employeeName: '小李',
      mode: 'serial',
      taskDescription: '干活',
      outputKey: null,
      retryPolicy: 'none',
      timeoutMs: 1000,
      sortOrder: 0,
    });

    const running = orchestrationMarkSubRunning({ subId: sub.id });
    expect(running.status).toBe('running');
    expect(running.startedAt).toBeGreaterThan(0);

    const done = orchestrationMarkSubCompleted({ subId: sub.id, outputContext: '产出' });
    expect(done.status).toBe('completed');
    expect(done.outputContext).toBe('产出');
    expect(done.completedAt).toBeGreaterThan(0);
  });

  test('⭐ 子策略失败：写 error_message 且 retry_count + 1', () => {
    const strategy = orchestrationCreateStrategy({
      goalId: 'g-1',
      mode: 'serial',
      description: '串行',
    });
    const sub = orchestrationCreateSubStrategy({
      strategyId: strategy.id,
      parentId: null,
      employeeId: 'e-1',
      employeeName: '小李',
      mode: 'serial',
      taskDescription: '干活',
      outputKey: null,
      retryPolicy: 'retry_once',
      timeoutMs: 1000,
      sortOrder: 0,
    });

    const failed = orchestrationMarkSubFailed({ subId: sub.id, errorMessage: '炸了' });
    expect(failed.status).toBe('failed');
    expect(failed.errorMessage).toBe('炸了');
    expect(failed.retryCount).toBe(1);
  });

  test('⭐ 子策略状态直写（retrying / skipped / awaiting_ceo）+ input_context', () => {
    const strategy = orchestrationCreateStrategy({
      goalId: 'g-1',
      mode: 'serial',
      description: '串行',
    });
    const sub = orchestrationCreateSubStrategy({
      strategyId: strategy.id,
      parentId: null,
      employeeId: 'e-1',
      employeeName: '小李',
      mode: 'serial',
      taskDescription: '干活',
      outputKey: null,
      retryPolicy: 'retry_once',
      timeoutMs: 1000,
      sortOrder: 0,
    });

    expect(orchestrationSetSubStatus({ subId: sub.id, status: 'retrying' }).status).toBe(
      'retrying',
    );
    expect(orchestrationSetSubStatus({ subId: sub.id, status: 'awaiting_ceo' }).status).toBe(
      'awaiting_ceo',
    );
    expect(orchestrationSetSubStatus({ subId: sub.id, status: 'skipped' }).status).toBe(
      'skipped',
    );
    expect(() => orchestrationSetSubStatus({ subId: sub.id, status: 'wat' })).toThrow(
      /unknown sub-strategy status/,
    );

    orchestrationSetSubInputContext({ subId: sub.id, inputContext: '上游产出' });
    const fresh = orchestrationGetStrategy({ strategyId: strategy.id });
    expect(fresh?.subStrategies[0].inputContext).toBe('上游产出');
  });

  test('⭐ 策略状态流转', () => {
    const strategy = orchestrationCreateStrategy({
      goalId: 'g-1',
      mode: 'serial',
      description: '串行',
    });
    expect(
      orchestrationUpdateStrategyStatus({ strategyId: strategy.id, status: 'awaiting_ceo' })
        .status,
    ).toBe('awaiting_ceo');
    expect(
      orchestrationUpdateStrategyStatus({ strategyId: strategy.id, status: 'running' }).status,
    ).toBe('running');
    expect(() =>
      orchestrationUpdateStrategyStatus({ strategyId: strategy.id, status: 'nope' }),
    ).toThrow(/unknown strategy status/);
    expect(() =>
      orchestrationUpdateStrategyStatus({ strategyId: 'nope', status: 'running' }),
    ).toThrow(/not found/);
  });

  test('⭐⭐ 用「还没建目标」的 goalId 建策略也允许（与 Rust 无外键一致）', () => {
    expect(() =>
      orchestrationCreateStrategy({ goalId: 'ghost-goal', mode: 'serial', description: 'x' }),
    ).not.toThrow();
  });

  test('⭐⭐ 清目标时已有编排策略引用它 ⇒ 仍然能删（与 Rust 无外键一致）', () => {
    const goal = goalCreate({ sessionId: 's-1', objective: 'obj' });
    orchestrationCreateStrategy({
      goalId: goal.goalId,
      mode: 'serial',
      description: '引用了这个目标',
    });
    expect(() => goalClear({ sessionId: 's-1' })).not.toThrow();
    expect(goalGet({ sessionId: 's-1' })).toBeNull();
  });
});
