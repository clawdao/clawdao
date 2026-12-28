/**
 * v1.0.26 — 编排生产装配（plan 31 §6 / Stage D 接线 + Stage E UI 执行入口）。
 *
 * 把前面各模块的注入点接到生产实现：
 *   * dispatchSub → employeeAdapter.execute（与 ceoTools dispatch 同一通道，
 *     §10 单一机制），超时用 AbortSignal.timeout
 *   * mini-goal → goal-integration.createSubGoal（员工侧 B1 机制复用）
 *   * notifyCeo → notify-ceo.createCeoNotifier（写 CEO 会话消息流）
 *   * planner.complete → Plan 037-A 统一 dispatch
 *     （llmComplete({ useCase: 'strategy' })，替代原直 fetch + 自有
 *     resolveActiveLlmEntry —— 旧实现读的 entry.config 在 ModelEntry
 *     上不存在，恒 undefined）
 *   * planner.listEmployees → Redux employee slice
 *
 * 所有 getter 都是幂等单例；测试里不 import 本模块（用注入版本）。
 *
 * @module services/orchestration/runtime
 */

import { store } from '../../store';
import { CEO_SESSION_KEY, employeeSessionManager } from '../piRuntimeManager';
import { getConcurrencyLimiter } from '../pi/concurrencyLimiter';
import { llmComplete } from '../llm';
import { buildLlmDispatchContext } from '../llm/dispatchContext';
import { goalService } from '../goal/GoalService';
import { orchestrationService } from './orchestrationService';
import {
  Orchestrator,
  type DispatchSubFn,
  type SessionResolverFn,
} from './orchestrator';
import { createSubGoal } from './goal-integration';
import { createCeoNotifier } from './notify-ceo';
import { StrategyPlanner, type EmployeeBrief } from './strategy-planner';
import { createOrchestrationTools, type OrchestrationTools } from './ceo-tools';

/** 生产 LLM complete（Plan 037-A 统一 dispatch，useCase='strategy'）。 */
async function strategyLlmComplete(prompt: string): Promise<string> {
  const { text } = await llmComplete(
    { useCase: 'strategy', prompt },
    buildLlmDispatchContext(),
  );
  return text;
}

function listEmployees(): Promise<EmployeeBrief[]> {
  const employees = (store.getState() as {
    employee?: { items: Array<{ id: string; name: string; roleTitle?: string; capabilities?: string[] }> };
  }).employee?.items ?? [];
  return Promise.resolve(
    employees.map((e) => ({
      id: e.id,
      name: e.name,
      roleTitle: e.roleTitle,
      capabilities: e.capabilities,
    })),
  );
}

/**
 * Plan 053 §3.3 — production SessionResolver. Each sub is keyed by
 * `<employeeId>:<sub.id>` on the `employeeSessionManager` so two
 * parallel subs with the same employeeId no longer share a session
 * (the old `employeeAdapter.execute` path used an `activeSessions[employeeId]`
 * cache that serialized parallel work onto one session).
 */
const productionResolveSession: SessionResolverFn = async (sub) => {
  return employeeSessionManager.getOrCreate(sub.employeeId, sub.id);
};

/**
 * 生产 dispatchSub — uses the per-sub session resolved by
 * `productionResolveSession`. The orchestrator now owns the
 * "resolve the session" step (Plan 053 §3.3); this function just
 * drives the prompt + timeout.
 */
const productionDispatchSub: DispatchSubFn = async (sub, fullTask, timeoutMs, session) => {
  await createSubGoal(goalService, sub);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const result = await session.prompt(fullTask);
    if (signal.aborted) {
      // 超时后主动 abort 取消远端执行；best-effort，不抛出 abort 失败。
      session.abort().catch(() => undefined);
      throw new Error(`子任务超时（${timeoutMs}ms）`);
    }
    return { reply: result.reply };
  } catch (err) {
    if (signal.aborted) {
      session.abort().catch(() => undefined);
    }
    throw err;
  }
};

let orchestratorSingleton: Orchestrator | null = null;

/** 编排执行器单例（UI 审批「执行」按钮与 CEO 工具共用）。 */
export function getOrchestrator(): Orchestrator {
  if (!orchestratorSingleton) {
    orchestratorSingleton = new Orchestrator({
      store: orchestrationService,
      dispatchSub: productionDispatchSub,
      resolveSession: productionResolveSession,
      notifyCeo: createCeoNotifier(CEO_SESSION_KEY),
      // Plan 053 §3.4 — share the per-employee limiter with
      // `dispatch_to_employee` (when that path is wired up).
      // Default singleton reads `EmployeeProfile.maxConcurrentTasks`
      // + `canRequestScaling` from the Redux store.
      concurrencyLimiter: getConcurrencyLimiter(),
    });
  }
  return orchestratorSingleton;
}

/**
 * UI 审批出口（plan 31 §8.3 「执行」按钮）：
 * 校验策略处于 pending / awaiting_ceo 后交给编排执行器。
 */
export async function executeApprovedStrategy(strategyId: string): Promise<void> {
  const withSubs = await orchestrationService.getStrategy(strategyId);
  if (!withSubs) throw new Error(`策略不存在: ${strategyId}`);
  const { strategy } = withSubs;
  if (strategy.status !== 'pending' && strategy.status !== 'awaiting_ceo') {
    throw new Error(`策略当前状态为 ${strategy.status}，只有 pending / awaiting_ceo 可以执行`);
  }
  await getOrchestrator().executeStrategy(strategyId, strategy.description);
}

let ceoToolsSingleton: OrchestrationTools | null = null;

/** CEO 编排工具单例（挂到 CEO session 工具列表）。 */
export function getCeoOrchestrationTools(): OrchestrationTools {
  if (!ceoToolsSingleton) {
    ceoToolsSingleton = createOrchestrationTools({
      planner: new StrategyPlanner(listEmployees, strategyLlmComplete),
      store: orchestrationService,
      orchestrator: getOrchestrator(),
    });
  }
  return ceoToolsSingleton;
}
