/**
 * v1.0.26 — Orchestrator Engine（plan 31 §5.3 / Stage C C-1）。
 *
 * 编排执行器：serial / parallel 两种 mode，子策略按 retryPolicy 处理失败
 * （none / retry_once / skip_on_fail / escalate_to_ceo）。
 *
 * 可测性设计：所有外部副作用通过构造注入——
 *   * `store`：OrchestrationService（Rust SQLite 持久化）
 *   * `dispatchSub`：把任务发给员工并等待产出（生产环境接 chat/session 派发，
 *     测试注入 mock）
 *   * `notifyCeo`：escalate_to_ceo 的通知出口
 *   * `sleep`：退避等待（测试注入立即返回的版本）
 *
 * @module services/orchestration/orchestrator
 */

import type {
  OrchestrationStrategy,
  OrchestrationSubStrategy,
  PipelineContext,
} from '@clawdao/shared-types';
import type { AgentServerSession } from '../adapters/agent-server';
import type { OrchestrationService, StrategyWithSubs } from './orchestrationService';
import {
  createPipelineContext,
  recordArtifact,
  recordError,
  renderProgress,
  resolveInputContexts,
  joinInputContexts,
} from './pipeline-context';

/** dispatch 结果（员工产出） */
export interface DispatchResult {
  reply: string;
}

/**
 * Plan 053 §3.3 — each sub gets its own long-lived Pi session so that
 * parallel subs targeting the same employee no longer share a session
 * (which would serialize their awaits on the same underlying channel).
 * The session is resolved by the orchestrator before `dispatchSub` is
 * called and passed in as a parameter.
 */
export type DispatchSubFn = (
  sub: OrchestrationSubStrategy,
  fullTask: string,
  timeoutMs: number,
  session: AgentServerSession,
) => Promise<DispatchResult>;

/**
 * Plan 053 §3.3 — resolves a per-sub Pi session. Production wires this
 * to `employeeSessionManager.getOrCreate(employeeId, sub.id)`; tests
 * inject a mock that returns canned sessions.
 */
export type SessionResolverFn = (
  sub: OrchestrationSubStrategy,
) => Promise<AgentServerSession>;

export type NotifyCeoFn = (message: string) => Promise<void> | void;

/**
 * Plan 053 §3.4 — gates parallel subs on each target's
 * `EmployeeProfile.maxConcurrentTasks`. The orchestrator and the
 * CEO's `dispatch_to_employee` tool share the same limiter so neither
 * path can blow past the cap silently.
 */
export interface ConcurrencyLimiterLike {
  acquire(employeeId: string): Promise<void>;
  release(employeeId: string): void;
}

export interface OrchestratorDeps {
  store: Pick<
    OrchestrationService,
    | 'getStrategy'
    | 'updateStrategyStatus'
    | 'markSubRunning'
    | 'markSubCompleted'
    | 'markSubFailed'
    | 'setSubStatus'
    | 'setSubInputContext'
  >;
  dispatchSub: DispatchSubFn;
  /**
   * Plan 053 §3.3 — resolves the per-sub session before each dispatch.
   * Production wires the `employeeSessionManager`; older tests that
   * don't care about sessions can omit it (a no-op default is used).
   * New tests SHOULD pass a mock to verify session reuse.
   */
  resolveSession?: SessionResolverFn;
  notifyCeo?: NotifyCeoFn;
  /** 测试可注入立即返回的版本 */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Plan 053 §3.4 — gates each sub on the target employee's
   * `maxConcurrentTasks`. When omitted (most existing tests), the
   * orchestrator runs unbounded. Production wires the shared
   * default singleton from `services/pi/concurrencyLimiter`.
   */
  concurrencyLimiter?: ConcurrencyLimiterLike;
}

/** 构造发给员工的完整任务文本（plan 31 §5.3 executeSubStrategy §1）。 */
export function buildFullTask(
  sub: OrchestrationSubStrategy,
  ctx: PipelineContext,
  inputContext: string | null,
): string {
  return [
    `## 背景\n${ctx.originalUserRequest}`,
    `## 当前进度\n${renderProgress(ctx)}`,
    `## 你的任务\n${sub.taskDescription}`,
    `## 前驱产出\n${inputContext ?? '(你是第一步)'}`,
    `## 输出要求\n${sub.expectedOutput ?? '完成并清晰回复'}`,
  ].join('\n\n');
}

export class Orchestrator {
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: OrchestratorDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** 执行一个策略（serial / parallel）。返回最终 pipeline 上下文。 */
  async executeStrategy(strategyId: string, originalUserRequest: string): Promise<PipelineContext> {
    const withSubs = await this.deps.store.getStrategy(strategyId);
    if (!withSubs) throw new Error(`orchestrator: strategy not found: ${strategyId}`);
    const { strategy, subStrategies } = withSubs;

    await this.deps.store.updateStrategyStatus(strategyId, 'running');
    let ctx = createPipelineContext(strategyId, strategy.goalId, originalUserRequest);

    try {
      if (strategy.mode === 'parallel') {
        const results = await Promise.all(
          subStrategies.map((sub) => this.executeSubStrategy(sub, strategy, ctx)),
        );
        // 并行分支各自拿到的是同一 ctx 快照 —— 合并产出与错误
        for (const r of results) {
          ctx = { ...ctx, artifacts: { ...ctx.artifacts, ...r.artifacts }, errors: [...ctx.errors, ...r.errors] };
        }
      } else {
        // serial / conditional 都按顺序执行（conditional 的条件求值留到 v1.1）
        for (const sub of subStrategies) {
          if (sub.status === 'skipped') continue;
          ctx = await this.executeSubStrategy(sub, strategy, ctx);
        }
      }
    } catch (err) {
      // serial 子策略失败冒泡：策略落 failed 后继续抛出给调用方
      await this.deps.store.updateStrategyStatus(strategyId, 'failed');
      throw err;
    }

    const anyFailed = await this.anySubFailed(withSubs);
    await this.deps.store.updateStrategyStatus(
      strategyId,
      anyFailed ? 'failed' : 'completed',
    );
    return ctx;
  }

  private async anySubFailed(withSubs: StrategyWithSubs): Promise<boolean> {
    const fresh = await this.deps.store.getStrategy(withSubs.strategy.id);
    return (fresh?.subStrategies ?? []).some((s) => s.status === 'failed');
  }

  /** 执行单个子策略（含重试策略）。 */
  private async executeSubStrategy(
    sub: OrchestrationSubStrategy,
    strategy: OrchestrationStrategy,
    ctx: PipelineContext,
  ): Promise<PipelineContext> {
    // v1.0.33 / plan 053 §3.9：多前驱合并 ——
    // 「C 同时拿 A 和 B 的结果」在单值 parentId 下不成立。
    // resolveInputContexts 把 string | string[] 统一归一成数组，
    // joinInputContexts 按**声明顺序**拼接（\n\n---\n\n 分隔）。
    const input = joinInputContexts(resolveInputContexts(ctx, sub));
    if (input != null) {
      await this.deps.store.setSubInputContext(sub.id, strategy.id, input);
    }
    const fullTask = buildFullTask(sub, ctx, input);
    // Plan 053 §3.4 — acquire the target's concurrency slot before
    // marking the sub `running` so a queued waiter doesn't appear in
    // the UI as `running` for minutes. If acquire throws (cap
    // reached and target doesn't accept queueing) the sub fails
    // immediately with the structured `ConcurrencyLimitError`.
    if (this.deps.concurrencyLimiter) {
      await this.deps.concurrencyLimiter.acquire(sub.employeeId);
    }
    await this.deps.store.markSubRunning(sub.id, strategy.id);

    // Plan 053 §3.3 — resolve the per-sub session BEFORE any awaits
    // so that parallel subs land on `resolveSession` concurrently
    // and the manager can memoize / LRU-evict without serializing them.
    const session = await (this.deps.resolveSession
      ? this.deps.resolveSession(sub)
      : noopResolveSession(sub));

    const maxRetries = sub.retryPolicy === 'retry_once' ? 1 : 0;
    let lastError: Error | null = null;
    try {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          if (attempt > 0) {
            await this.deps.store.setSubStatus(sub.id, strategy.id, 'retrying');
          }
          const result = await this.deps.dispatchSub(sub, fullTask, sub.timeoutMs, session);
          await this.deps.store.markSubCompleted(sub.id, strategy.id, result.reply);
          return recordArtifact(ctx, sub, result.reply);
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          await this.deps.store.markSubFailed(sub.id, strategy.id, lastError.message);
          if (attempt < maxRetries) {
            await this.sleep(2000 * (attempt + 1));
          }
        }
      }
    } finally {
      // Plan 053 §3.4 — release the target's concurrency slot so the
      // next waiter (or any new dispatch) gets a turn. Fires on
      // success, failure, and re-throw paths so the cap can never
      // leak past the orchestrator's lifetime.
      this.deps.concurrencyLimiter?.release(sub.employeeId);
    }

    // 重试耗尽 —— 按 retryPolicy 收尾
    const message = lastError?.message ?? 'unknown error';
    if (sub.retryPolicy === 'skip_on_fail') {
      await this.deps.store.setSubStatus(sub.id, strategy.id, 'skipped');
      return recordError(ctx, sub.id, message, 'skip');
    }
    if (sub.retryPolicy === 'escalate_to_ceo') {
      await this.deps.store.setSubStatus(sub.id, strategy.id, 'awaiting_ceo');
      await this.deps.notifyCeo?.(
        `员工「${sub.employeeName}」执行失败，请介入处理。错误: ${message}`,
      );
      return recordError(ctx, sub.id, message, 'escalated');
    }
    // none / retry_once 耗尽 → failed 冒泡（serial 中断，parallel 已被 Promise.all 捕获语义覆盖）
    ctx = recordError(ctx, sub.id, message, 'retry');
    if (strategy.mode === 'parallel') return ctx;
    throw lastError ?? new Error(message);
  }
}

/**
 * Default session resolver used when `OrchestratorDeps.resolveSession`
 * is omitted. Returns a noop session — every sub shares the same
 * dummy object. Tests that don't care about session reuse can skip
 * `resolveSession`; production wiring always passes the real one.
 *
 * The dummy session is enough to satisfy `session.prompt(text)`
 * for callers that ignore the return value (the orchestrator itself
 * doesn't read it — `dispatchSub` does, and the real production
 * `dispatchSub` always has a real session).
 */
function noopResolveSession(_sub: OrchestrationSubStrategy): AgentServerSession {
  return {
    subscribe: () => () => undefined,
    prompt: async () => ({ reply: '' }),
    abort: async () => undefined,
    dispose: () => undefined,
  } as unknown as AgentServerSession;
}
