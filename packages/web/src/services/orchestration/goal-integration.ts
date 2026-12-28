/**
 * v1.0.26 — Goal + Orchestration 联动（plan 31 §Stage C C-3）。
 *
 * 每个子策略执行时为对应员工创建 mini-goal（session key:
 * `employee:{employeeId}:{subId}`），让员工侧 GoalContinuation / 计费
 * 机制自然生效（§10：复用 B1 Goal System，不另建跟踪机制）。
 *
 * @module services/orchestration/goal-integration
 */

import type { OrchestrationSubStrategy } from '@clawdao/shared-types';
import type { GoalService } from '../goal/GoalService';

/** 子策略 mini-goal 的 session key（plan 31 §5.3 §3）。 */
export function subGoalSessionId(sub: OrchestrationSubStrategy): string {
  return `employee:${sub.employeeId}:${sub.id}`;
}

/**
 * 为子策略创建员工 mini-goal。已存在未完成 goal 时静默复用
 * （编排重跑幂等）。失败不阻塞编排主流程。
 */
export async function createSubGoal(
  goalService: Pick<GoalService, 'createGoal' | 'getGoal'>,
  sub: OrchestrationSubStrategy,
): Promise<void> {
  const sessionId = subGoalSessionId(sub);
  const objective = `子任务: ${sub.taskDescription.slice(0, 200)}`;
  try {
    await goalService.createGoal(sessionId, objective);
  } catch (error) {
    // AlreadyExists → 已有未完成 goal，幂等跳过；其他错误仅告警
    if (!String(error).includes('unfinished goal')) {
      console.warn('[goal-integration] createSubGoal failed:', error);
    }
  }
}
