/**
 * v1.0.26 — GoalContinuation（plan 29 §6.2 / Stage 1 S1-3）。
 *
 * 延续循环的 TS 侧驱动器：监听 SessionEngine 的 idle 状态，
 * 若该 session 有 active goal 且未 defer，则把 steering 提示词作为
 * 系统消息送入下一轮 turn。
 *
 * 与 plan 设计的差异说明：
 *   * plan 写的是 `moduleBus.on('session:idle')`，但当前代码库没有 moduleBus
 *     （module bus 已收敛到 session-engine）。实际事件源是 SessionEngine 的
 *     `engine:status-change`（current === 'idle'）。本模块通过构造函数注入
 *     事件订阅函数，保持可测且不耦合引擎实现。
 *
 * @module services/goal/GoalContinuation
 */

import type { GoalService } from './GoalService';
import { GoalSteering } from './GoalSteering';
import type { SessionGoal } from './types';
import { getPlanSnapshot } from '../plan/planBridge';

/** SessionEngine 状态（与 services/session-engine/types.ts 对齐） */
export type EngineStatus = 'idle' | 'sending' | 'streaming' | 'error';

export interface EngineStatusChange {
  sessionId: string;
  previous: EngineStatus;
  current: EngineStatus;
}

/** 向 session 发送一条系统消息（由集成方实现，通常是 SessionEngine.sendMessage 包装）。 */
export type SendSystemMessageFn = (sessionId: string, text: string) => Promise<void>;

/** 订阅引擎状态变化；返回取消订阅函数。 */
export type SubscribeEngineStatusFn = (
  listener: (change: EngineStatusChange) => void,
) => () => void;

export class GoalContinuation {
  /** 防重入：同一 session 同时最多触发一次延续检查。 */
  private readonly inflight = new Set<string>();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly goalService: GoalService,
    private readonly sendSystemMessage: SendSystemMessageFn,
    private readonly subscribeEngineStatus: SubscribeEngineStatusFn,
  ) {}

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.subscribeEngineStatus((change) => {
      if (change.current === 'idle') {
        void this.onSessionIdle(change.sessionId);
      }
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.inflight.clear();
  }

  private async onSessionIdle(sessionId: string): Promise<void> {
    if (this.inflight.has(sessionId)) return;
    this.inflight.add(sessionId);
    try {
      // 1. 检查 active goal
      const goal = await this.goalService.getGoal(sessionId);
      if (!goal || goal.status !== 'active') return;

      // 2. 检查 deferral（用户暂停延续）
      if (await this.goalService.hasDeferral(sessionId)) return;

      // 3. 注入 steering：预算 >= 80% 时附加警告
      const steering = this.buildSteering(goal);
      await this.sendSystemMessage(sessionId, steering);
    } catch (error) {
      // 延续失败不能拖垮 session —— 记录后静默（goal 仍在，下次 idle 重试）。
      console.warn('[GoalContinuation] continue failed:', error);
    } finally {
      this.inflight.delete(sessionId);
    }
  }

  private buildSteering(goal: SessionGoal): string {
    // plan 30 §7.2 — 延续提示词携带当前 plan 进度快照（无 plan 时显示空态文案）
    const continuation = GoalSteering.continuationPrompt(
      goal,
      getPlanSnapshot(goal.sessionId),
    );
    if (goal.tokenBudget != null && goal.tokenBudget > 0) {
      const ratio = goal.tokensUsed / goal.tokenBudget;
      if (ratio >= 0.8) {
        return `${continuation}\n\n${GoalSteering.budgetLimitPrompt(goal)}`;
      }
    }
    return continuation;
  }
}
