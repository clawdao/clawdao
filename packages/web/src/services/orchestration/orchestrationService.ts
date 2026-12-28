/**
 * v1.0.26 — OrchestrationService（plan 31 Stage A~C 的 TS 侧 IPC 封装）。
 *
 * 与 GoalService 同一形态：invoke 薄封装 + 进程内事件分发。
 *
 * ⭐ plan 076 W3/W4：所有读写必须走 `@/services/tauri` 的**路由版**
 *   `invoke`（sidecar 已实现 ⇒ 走 gateway HTTP；桌面端 501/404 ⇒ 回退原生 IPC）
 *   ⇒ 浏览器形态也能用。⛔ 不要直连 `@tauri-apps/api/core` 的 `tauriInvoke`
 *   （绕过路由表 ⇒ 浏览器形态必然失败）。
 *
 * @module services/orchestration/orchestrationService
 */

import type {
  OrchestrationStrategy,
  OrchestrationSubStrategy,
  StrategyStatus,
  SubStrategyStatus,
} from '@clawdao/shared-types';

/** 带子策略的完整策略视图（与 Rust StrategyWithSubs camelCase 对齐） */
export interface StrategyWithSubs {
  strategy: OrchestrationStrategy;
  subStrategies: OrchestrationSubStrategy[];
}

export interface OrchestrationChangedEvent {
  strategyId: string;
}

export type OrchestrationEventListener = (event: OrchestrationChangedEvent) => void;

/**
 * ⭐ 走**路由表**的 `invoke`（`@/services/tauri`）。
 *
 * 命名必须是 `invoke` —— 功能对账脚本与参数契约守卫都按
 * `invoke('cmd', { ... })` **字面量**抽调用点；换名字 ⇒ 这批命令
 * 会从对账表里消失 ⇒ 覆盖率分母不完整。
 */
async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: routedInvoke } = await import('@/services/tauri');
  return await routedInvoke<T>(cmd, args);
}

export class OrchestrationService {
  private readonly listeners = new Set<OrchestrationEventListener>();

  subscribe(listener: OrchestrationEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(strategyId: string): void {
    for (const listener of this.listeners) listener({ strategyId });
  }

  async createStrategy(
    goalId: string,
    mode: string,
    description: string,
  ): Promise<OrchestrationStrategy> {
    const strategy = await invoke<OrchestrationStrategy>(
      'create_orchestration_strategy',
      { goalId, mode, description },
    );
    this.emit(strategy.id);
    return strategy;
  }

  async createSubStrategy(input: {
    strategyId: string;
    parentId?: string | null;
    employeeId: string;
    employeeName: string;
    mode: string;
    taskDescription: string;
    outputKey?: string | null;
    retryPolicy: string;
    timeoutMs: number;
    sortOrder: number;
  }): Promise<OrchestrationSubStrategy> {
    const sub = await invoke<OrchestrationSubStrategy>(
      'create_orchestration_sub_strategy',
      {
        strategyId: input.strategyId,
        parentId: input.parentId ?? null,
        employeeId: input.employeeId,
        employeeName: input.employeeName,
        mode: input.mode,
        taskDescription: input.taskDescription,
        outputKey: input.outputKey ?? null,
        retryPolicy: input.retryPolicy,
        timeoutMs: input.timeoutMs,
        sortOrder: input.sortOrder,
      },
    );
    this.emit(input.strategyId);
    return sub;
  }

  async getStrategy(strategyId: string): Promise<StrategyWithSubs | null> {
    return await invoke<StrategyWithSubs | null>('get_orchestration_strategy', {
      strategyId,
    });
  }

  async listStrategies(goalId: string): Promise<OrchestrationStrategy[]> {
    return await invoke<OrchestrationStrategy[]>('list_orchestration_strategies', {
      goalId,
    });
  }

  async updateStrategyStatus(
    strategyId: string,
    status: StrategyStatus,
  ): Promise<OrchestrationStrategy> {
    const strategy = await invoke<OrchestrationStrategy>(
      'update_orchestration_strategy_status',
      { strategyId, status },
    );
    this.emit(strategyId);
    return strategy;
  }

  async markSubRunning(subId: string, strategyId: string): Promise<void> {
    await invoke('mark_orchestration_sub_running', { subId });
    this.emit(strategyId);
  }

  async markSubCompleted(
    subId: string,
    strategyId: string,
    outputContext?: string,
  ): Promise<void> {
    await invoke('mark_orchestration_sub_completed', {
      subId,
      outputContext: outputContext ?? null,
    });
    this.emit(strategyId);
  }

  async markSubFailed(subId: string, strategyId: string, error: string): Promise<void> {
    await invoke('mark_orchestration_sub_failed', { subId, errorMessage: error });
    this.emit(strategyId);
  }

  async setSubStatus(
    subId: string,
    strategyId: string,
    status: SubStrategyStatus,
  ): Promise<void> {
    await invoke('set_orchestration_sub_status', { subId, status });
    this.emit(strategyId);
  }

  async setSubInputContext(subId: string, strategyId: string, input: string): Promise<void> {
    await invoke('set_orchestration_sub_input_context', {
      subId,
      inputContext: input,
    });
    this.emit(strategyId);
  }
}

/** 进程级单例 */
export const orchestrationService = new OrchestrationService();
