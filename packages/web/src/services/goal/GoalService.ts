/**
 * v1.0.26 — GoalService（plan 29 §Stage 1 S1-1）。
 *
 * IPC 薄封装 + 进程内事件分发。
 *
 * 设计要点：
 *   * 所有读写走 `invoke()` —— ⭐ plan 076 W3/W4：**必须**用
 *     `@/services/tauri` 的**路由版** `invoke`（按「sidecar 是否已实现」
 *     决定问 gateway 还是问 Tauri）⇒ 浏览器形态走 HTTP、桌面端可回退原生 IPC。
 *     ⛔ 不要再写直连 `@tauri-apps/api/core` 的 `tauriInvoke`：
 *        它绕过路由表 ⇒ 浏览器形态必然失败（`window.__TAURI_INTERNALS__`
 *        根本不存在）。
 *   * 进程内订阅用简单 listener 集合（不引入 EventEmitter 依赖），
 *     UI / GoalContinuation 通过 `subscribe()` 监听 `goal:updated`。
 *   * 动态 import `@/services/tauri` 以便 Vitest 环境下可 mock / 纯逻辑测试。
 *
 * @module services/goal/GoalService
 */

import type {
  GoalAccountingOutcome,
  SessionGoal,
  SessionGoalStatus,
} from './types';
import type { PlanItem } from '@clawdao/shared-types';

/** goal:updated 事件负载 */
export interface GoalUpdatedEvent {
  sessionId: string;
  goal: SessionGoal | null;
}

export type GoalEventListener = (event: GoalUpdatedEvent) => void;

/**
 * ⭐ 走**路由表**的 `invoke`（`@/services/tauri`）。
 *
 * 命名必须是 `invoke` —— 功能对账脚本（`scripts/audit/feature-reconciliation.mjs`）
 * 与参数契约守卫都按 `invoke('cmd', { ... })` **字面量**抽调用点；
 * 换成别的名字 ⇒ 这批命令会从对账表里**消失** ⇒ 覆盖率分母不完整。
 */
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: routedInvoke } = await import('@/services/tauri');
  return await routedInvoke<T>(cmd, args);
}

export class GoalService {
  private readonly listeners = new Set<GoalEventListener>();

  /** 订阅 goal:updated。返回取消订阅函数。 */
  subscribe(listener: GoalEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(sessionId: string, goal: SessionGoal | null): void {
    for (const listener of this.listeners) {
      listener({ sessionId, goal });
    }
  }

  async createGoal(
    sessionId: string,
    objective: string,
    tokenBudget?: number,
    planSteps?: PlanItem[],
  ): Promise<SessionGoal> {
    const goal = await invoke<SessionGoal>('create_goal', {
      sessionId,
      objective,
      // ponytail: Tauri 2 反序列化 `Option<i64>` 时收到显式 `null` 在某些版本会抛
      // `invalid type: null, expected i64`；undefined 让字段缺失 → Rust 走 None。
      // Bug fix (v1.0.29 multi-session review) — /goal 一直失败的真因之一。
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    });
    // plan 30 §7.3 — 创建 goal 时可选附带初始 plan（写入 planSlice + 消息流）。
    // 动态 import 避免 services/goal → store 的硬耦合（保持单测可 mock）。
    if (planSteps && planSteps.length > 0) {
      const { emitPlanUpdated } = await import('../plan/planBridge');
      emitPlanUpdated(sessionId, { plan: planSteps });
    }
    this.emit(sessionId, goal);
    return goal;
  }

  async getGoal(sessionId: string): Promise<SessionGoal | null> {
    return await invoke<SessionGoal | null>('get_goal', { sessionId });
  }

  /** 全量列表（BossPage 目标管理 / Sidebar 指示器）。 */
  async listGoals(): Promise<SessionGoal[]> {
    return await invoke<SessionGoal[]>('list_goals');
  }

  /** Agent 侧状态更新（仅 complete/blocked，需 expectedGoalId）。 */
  async updateGoal(
    sessionId: string,
    status: SessionGoalStatus,
    expectedGoalId: string,
  ): Promise<SessionGoal> {
    const goal = await invoke<SessionGoal>('update_goal', {
      sessionId,
      status,
      expectedGoalId,
    });
    this.emit(sessionId, goal);
    return goal;
  }

  async pauseGoal(sessionId: string): Promise<SessionGoal> {
    const goal = await invoke<SessionGoal>('pause_goal', { sessionId });
    this.emit(sessionId, goal);
    return goal;
  }

  async resumeGoal(sessionId: string): Promise<SessionGoal> {
    const goal = await invoke<SessionGoal>('resume_goal', { sessionId });
    this.emit(sessionId, goal);
    return goal;
  }

  async updateObjective(sessionId: string, objective: string): Promise<SessionGoal> {
    const goal = await invoke<SessionGoal>('update_goal_objective', {
      sessionId,
      objective,
    });
    this.emit(sessionId, goal);
    return goal;
  }

  async clearGoal(sessionId: string): Promise<boolean> {
    const cleared = await invoke<boolean>('clear_goal', { sessionId });
    if (cleared) this.emit(sessionId, null);
    return cleared;
  }

  /** 系统内部计费（token tracker 每轮调用）。 */
  async accountUsage(
    sessionId: string,
    tokenDelta: number,
    timeDeltaSeconds: number,
  ): Promise<GoalAccountingOutcome> {
    const outcome = await invoke<GoalAccountingOutcome>('account_goal_usage', {
      sessionId,
      tokenDelta,
      timeDeltaSeconds,
    });
    this.emit(sessionId, outcome.goal);
    return outcome;
  }

  async hasDeferral(sessionId: string): Promise<boolean> {
    return await invoke<boolean>('has_goal_deferral', { sessionId });
  }

  async setDeferral(sessionId: string): Promise<void> {
    await invoke('set_goal_deferral', { sessionId });
  }

  async clearDeferral(sessionId: string): Promise<void> {
    await invoke('clear_goal_deferral', { sessionId });
  }
}

/** 进程级单例 —— GoalContinuation / goalSlice / MCP 工具共享。 */
export const goalService = new GoalService();
