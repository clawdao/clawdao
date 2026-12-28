/**
 * v1.0.26 — CEO 编排工具（plan 31 §6.2 / Stage D D-1/D-3）。
 *
 * 两个 CEO 专属工具：
 *
 *   - `create_orchestration(goalId, objective, ceoConfirm?)` — 调
 *     StrategyPlanner 把用户目标拆解为策略树并落库。`ceoConfirm=true`
 *     （默认）时策略落 `awaiting_ceo` 等待审批；`false` 时立即交给
 *     Orchestrator 执行。
 *     **@deprecated** since v1.0.30 (plan 053 §3.7) — 仍可用作 fallback；
 *     新代码请用 `create_orchestration_v2`（extensions/v2Tools.ts）。
 *   - `execute_orchestration(strategyId)` — D-3 审批流的出口：CEO（或
 *     审批对话框）确认后调用，把 `pending`/`awaiting_ceo` 的策略交给
 *     Orchestrator 执行。
 *
 * 与 plan 6.2 的差异说明：
 *   * plan 直接把工具写在 services/pi/ceoTools.ts；为保持 ceoTools.ts 聚焦
 *     dispatch/write_skill（§10 单一机制），编排工具独立成模块，形态沿用
 *     pi ToolDefinition（typebox 参数 + execute(toolCallId, params)），
 *     可直接挂进 CEO session 的工具列表。
 *   * 所有副作用（规划 / 持久化 / 执行）全部构造注入，单测不需要真实
 *     LLM / SQLite / 员工 session。
 *
 * @module services/orchestration/ceo-tools
 */

import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import type { OrchestrationStrategy } from '@clawdao/shared-types';
import type { PlannedStrategy } from './strategy-planner';
import type { OrchestrationService, StrategyWithSubs } from './orchestrationService';

/** create_orchestration 依赖面（测试注入 mock） */
export interface OrchestrationToolDeps {
  /** 策略规划器（LLM 拆解） */
  planner: { plan(objective: string): Promise<PlannedStrategy[]> };
  /** 持久化层（生产环境用 orchestrationService 单例） */
  store: Pick<
    OrchestrationService,
    | 'createStrategy'
    | 'createSubStrategy'
    | 'getStrategy'
    | 'updateStrategyStatus'
  >;
  /** 编排执行器 */
  orchestrator: {
    executeStrategy(strategyId: string, originalUserRequest: string): Promise<unknown>;
  };
  /** 注入 wall-clock（测试可固定） */
  now?: () => number;
}

export interface OrchestrationTools {
  /** @deprecated since v1.0.30 — use `createOrchestrationV2` from extensions/v2Tools. */
  createOrchestration: ToolDefinition;
  executeOrchestration: ToolDefinition;
}

/** 策略摘要（返回给 CEO/审批对话框的轻量视图） */
export interface StrategySummary {
  strategyId: string;
  mode: string;
  description: string;
  status: string;
  subTasks: Array<{
    employeeName: string;
    taskDescription: string;
    retryPolicy: string;
  }>;
}

function toSummary(strategy: OrchestrationStrategy, planned: PlannedStrategy): StrategySummary {
  return {
    strategyId: strategy.id,
    mode: strategy.mode,
    description: strategy.description,
    status: strategy.status,
    subTasks: planned.subStrategies.map((s) => ({
      employeeName: s.employeeName,
      taskDescription: s.taskDescription,
      retryPolicy: s.retryPolicy,
    })),
  };
}

function textResult(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function errorResult(tool: string, code: string, message: string) {
  return textResult({ ok: false, tool, code, error: message });
}

export function createOrchestrationTools(deps: OrchestrationToolDeps): OrchestrationTools {
  const createOrchestration: ToolDefinition = {
    name: 'create_orchestration',
    label: 'Create Orchestration',
    description:
      '把用户需求自动拆解为多个员工协作的编排策略树并落库。' +
      'ceoConfirm=true（默认）时策略进入 awaiting_ceo 等待审批，' +
      '审批通过后调用 execute_orchestration 执行；ceoConfirm=false 时立即执行。',
    parameters: Type.Object({
      goalId: Type.String({ description: '关联的 Goal ID' }),
      objective: Type.String({ description: '用户原始目标描述' }),
      ceoConfirm: Type.Optional(
        Type.Boolean({ description: '是否要求 CEO 审批策略方案（默认 true）' }),
      ),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = params as { goalId?: unknown; objective?: unknown; ceoConfirm?: unknown };
      if (typeof p.goalId !== 'string' || p.goalId.trim() === '') {
        return errorResult('create_orchestration', 'INVALID_GOAL_ID', 'goalId 必须是非空字符串');
      }
      if (typeof p.objective !== 'string' || p.objective.trim() === '') {
        return errorResult('create_orchestration', 'INVALID_OBJECTIVE', 'objective 必须是非空字符串');
      }
      const goalId = p.goalId.trim();
      const objective = p.objective.trim();
      const ceoConfirm = p.ceoConfirm !== false;

      try {
        // 1. Strategy Planner 自动拆解
        const planned = await deps.planner.plan(objective);

        // 2. 落库（策略 + 子策略）
        const persisted: Array<{ strategy: OrchestrationStrategy; planned: PlannedStrategy }> = [];
        for (const s of planned) {
          const strategy = await deps.store.createStrategy(goalId, s.mode, s.description);
          let parentId: string | null = null;
          for (const [i, sub] of s.subStrategies.entries()) {
            const created = await deps.store.createSubStrategy({
              strategyId: strategy.id,
              parentId: s.mode === 'serial' ? parentId : null,
              employeeId: sub.employeeId,
              employeeName: sub.employeeName,
              mode: sub.mode,
              taskDescription: sub.taskDescription,
              outputKey: sub.outputKey ?? null,
              retryPolicy: sub.retryPolicy,
              timeoutMs: sub.timeoutMs,
              sortOrder: i,
            });
            if (s.mode === 'serial') parentId = created.id;
          }
          persisted.push({ strategy, planned: s });
        }

        // 3. 审批流：默认 awaiting_ceo 等待确认；否则立即执行
        if (ceoConfirm) {
          const summaries: StrategySummary[] = [];
          for (const { strategy, planned: s } of persisted) {
            const updated = await deps.store.updateStrategyStatus(strategy.id, 'awaiting_ceo');
            summaries.push(toSummary(updated, s));
          }
          return textResult({
            ok: true,
            status: 'awaiting_ceo',
            message: '策略方案已生成，等待审批。审批通过后调用 execute_orchestration 执行。',
            strategies: summaries,
          });
        }

        const summaries: StrategySummary[] = [];
        for (const { strategy, planned: s } of persisted) {
          await deps.orchestrator.executeStrategy(strategy.id, objective);
          const fresh = await deps.store.getStrategy(strategy.id);
          summaries.push(toSummary(fresh?.strategy ?? strategy, s));
        }
        return textResult({ ok: true, status: 'executed', strategies: summaries });
      } catch (error) {
        return errorResult('create_orchestration', 'EXECUTION_FAILED', String(error));
      }
    },
  };

  const executeOrchestration: ToolDefinition = {
    name: 'execute_orchestration',
    label: 'Execute Orchestration',
    description:
      '审批通过后执行一个编排策略。仅接受 pending / awaiting_ceo 状态的策略，' +
      '防止重复执行已 running / completed 的策略。',
    parameters: Type.Object({
      strategyId: Type.String({ description: '要执行的策略 ID' }),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = params as { strategyId?: unknown };
      if (typeof p.strategyId !== 'string' || p.strategyId.trim() === '') {
        return errorResult('execute_orchestration', 'INVALID_STRATEGY_ID', 'strategyId 必须是非空字符串');
      }
      const strategyId = p.strategyId.trim();

      try {
        const withSubs: StrategyWithSubs | null = await deps.store.getStrategy(strategyId);
        if (!withSubs) {
          return errorResult('execute_orchestration', 'NOT_FOUND', `策略不存在: ${strategyId}`);
        }
        const { strategy } = withSubs;
        if (strategy.status !== 'pending' && strategy.status !== 'awaiting_ceo') {
          return errorResult(
            'execute_orchestration',
            'INVALID_STATE',
            `策略当前状态为 ${strategy.status}，只有 pending / awaiting_ceo 可以执行`,
          );
        }
        await deps.orchestrator.executeStrategy(strategyId, strategy.description);
        const fresh = await deps.store.getStrategy(strategyId);
        return textResult({
          ok: true,
          strategyId,
          status: fresh?.strategy.status ?? 'unknown',
          subStrategies: (fresh?.subStrategies ?? []).map((s) => ({
            employeeName: s.employeeName,
            status: s.status,
            output: s.outputContext ?? null,
          })),
        });
      } catch (error) {
        return errorResult('execute_orchestration', 'EXECUTION_FAILED', String(error));
      }
    },
  };

  return { createOrchestration, executeOrchestration };
}
