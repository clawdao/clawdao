/**
 * v1.0.26 — Goal 计费接线（plan 29 §Stage 2 S2-2/S2-4 的 TS 实现）。
 *
 * 与 plan 设计的差异说明：
 *   * plan 的 token_usage_handler 监听 `goal:token-usage` module bus 事件；
 *     当前代码库没有这条总线通道，token 用量直接由 LLM 调用方拿到
 *     （`ChatResult.usage`）。因此接线方式改为：turn 完成后调用本模块的
 *     `accountGoalTurnUsage()`。
 *   * 无 active goal 时不产生任何写操作（只读一次 get_goal 短路返回）。
 *   * 计费失败只告警不抛出 —— 绝不能因为计费拖垮聊天主路径。
 *
 * @module services/goal/GoalAccounting
 */

import { goalService, type GoalService } from './GoalService';
import type { GoalAccountingOutcome } from './types';

/** 与 `ChatResult.usage` 结构对齐的最小接口（避免反向依赖 llm/types）。 */
export interface TurnTokenUsage {
  totalTokens?: number;
}

/**
 * turn 完成后的计费入口。
 *
 * @param sessionId  chat session id（goal 按 session 归属）
 * @param usage      LLM 返回的 token 用量（streaming 场景可能缺失，按 0 计）
 * @param durationMs 本轮耗时（毫秒，换算为秒累计到 time_used_seconds）
 * @returns 计费结果；无 active goal 或计费失败返回 null
 */
export async function accountGoalTurnUsage(
  sessionId: string,
  usage: TurnTokenUsage | undefined,
  durationMs: number,
  service: GoalService = goalService,
): Promise<GoalAccountingOutcome | null> {
  try {
    const goal = await service.getGoal(sessionId);
    if (!goal || goal.status !== 'active') return null;

    const tokenDelta = Math.max(0, Math.round(usage?.totalTokens ?? 0));
    const timeDeltaSeconds = Math.max(0, Math.round(durationMs / 1000));
    return await service.accountUsage(sessionId, tokenDelta, timeDeltaSeconds);
  } catch (error) {
    console.warn('[GoalAccounting] accountGoalTurnUsage failed:', error);
    return null;
  }
}
