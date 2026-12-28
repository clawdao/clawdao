/**
 * Plan 053 §3.7 — v2 CEO 编排工具 + 员工自评。
 *
 * 三个 ToolDefinition：
 *   - `create_orchestration_v2({ goalId, tasks, mode, aggregation })`
 *     跳过 StrategyPlanner 自动拆解；LLM 在调用前已经完成规划。
 *     与 v1 的 `create_orchestration` 复用同一 `OrchestrationService`
 *     落库逻辑（持久化字段零变化 — aggregation 进入 summary 返回
 *     给调用方，落到 Rust schema 留到 v1.0.31）。
 *   - `execute_orchestration_v2({ strategyId })` — v1 execute 的薄别名，
 *     参数/语义一致；保留独立工具名以便 LLM 选择语义版本。
 *   - `report_task_completion({ taskId, score, learnings, blockers })`
 *     员工自评出口。v1.0.30 仅 echo + console.info（orchestrator
 *     接收 + 落审计日志在 v1.0.31 接通，见 plan 051 audit log）。
 *
 * 依赖注入：
 *   - `store`：OrchestrationService 的子集（与 v1 同一面）
 *   - `orchestrator`：executeStrategy 同 v1
 *   - `now`：wall-clock（测试可固定）
 *
 * @module services/orchestration/extensions/v2Tools
 */

import { Type, type TSchema } from 'typebox';
import type { ToolDefinition } from '@clawdao/shared-types';
import type { RetryPolicy } from '@clawdao/shared-types';
import type { OrchestrationService } from '../orchestrationService';

/** 并行分支的合并策略（v1.0.30 仅记录，v1.0.31 orchestrator 消费） */
export type AggregationMode = 'merge' | 'summarize' | 'bestOf';

export interface V2TaskInput {
  employeeId: string;
  employeeName: string;
  taskDescription: string;
  outputKey?: string;
  retryPolicy?: RetryPolicy;
  timeoutMs?: number;
}

/** v2 工具依赖面（测试注入 mock） */
export interface V2ToolDeps {
  store: Pick<
    OrchestrationService,
    | 'createStrategy'
    | 'createSubStrategy'
    | 'getStrategy'
    | 'updateStrategyStatus'
  >;
  orchestrator: {
    executeStrategy(strategyId: string, originalUserRequest: string): Promise<unknown>;
  };
  now?: () => number;
}

export interface V2Tools {
  createOrchestrationV2: ToolDefinition;
  executeOrchestrationV2: ToolDefinition;
  reportTaskCompletion: ToolDefinition;
}

function textResult(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function errorResult(tool: string, code: string, message: string) {
  return textResult({ ok: false, tool, code, error: message });
}

const VALID_AGGREGATION: readonly AggregationMode[] = ['merge', 'summarize', 'bestOf'];

export function createV2Tools(deps: V2ToolDeps): V2Tools {
  const createOrchestrationV2: ToolDefinition = {
    name: 'create_orchestration_v2',
    label: 'Create Orchestration v2',
    description:
      '把已经规划好的任务数组直接落库为编排策略（v2 跳过自动 LLM 拆解）。' +
      '返回的 strategies[].aggregation 字段供 v1.0.31 orchestrator 并行分支合并使用。',
    parameters: Type.Object({
      goalId: Type.String({ description: '关联的 Goal ID' }),
      tasks: Type.Array(
          Type.Object({
            employeeId: Type.String(),
            employeeName: Type.String(),
            taskDescription: Type.String(),
            outputKey: Type.Optional(Type.String()),
            retryPolicy: Type.Optional(
              Type.Union([
                Type.Literal('none'),
                Type.Literal('retry_once'),
                Type.Literal('skip_on_fail'),
                Type.Literal('escalate_to_ceo'),
              ]),
            ),
            timeoutMs: Type.Optional(Type.Number()),
          }),
          { description: '预先规划好的子任务数组（顺序 = 串行链）' },
        ),
      mode: Type.Union([Type.Literal('serial'), Type.Literal('parallel')]),
      aggregation: Type.Optional(
        Type.Union([
          Type.Literal('merge'),
          Type.Literal('summarize'),
          Type.Literal('bestOf'),
        ]),
      ),
      objective: Type.Optional(Type.String({ description: '原始目标，execute 时透传' })),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = params as {
        goalId?: unknown;
        tasks?: unknown;
        mode?: unknown;
        aggregation?: unknown;
        objective?: unknown;
      };
      if (typeof p.goalId !== 'string' || p.goalId.trim() === '') {
        return errorResult('create_orchestration_v2', 'INVALID_GOAL_ID', 'goalId 必须是非空字符串');
      }
      if (!Array.isArray(p.tasks) || p.tasks.length === 0) {
        return errorResult('create_orchestration_v2', 'INVALID_TASKS', 'tasks 必须是非空数组');
      }
      if (p.mode !== 'serial' && p.mode !== 'parallel') {
        return errorResult('create_orchestration_v2', 'INVALID_MODE', `mode 必须是 serial 或 parallel`);
      }
      const aggregation: AggregationMode | undefined =
        typeof p.aggregation === 'string' &&
        (VALID_AGGREGATION as readonly string[]).includes(p.aggregation)
          ? (p.aggregation as AggregationMode)
          : undefined;
      const objective = typeof p.objective === 'string' && p.objective.trim()
        ? p.objective.trim()
        : '';

      try {
        const strategy = await deps.store.createStrategy(
          p.goalId.trim(),
          p.mode,
          `v2 plan (${aggregation ?? 'merge'})`,
        );
        let parentId: string | null = null;
        const taskList = p.tasks as V2TaskInput[];
        for (const [i, sub] of taskList.entries()) {
          const created = await deps.store.createSubStrategy({
            strategyId: strategy.id,
            parentId: p.mode === 'serial' ? parentId : null,
            employeeId: sub.employeeId,
            employeeName: sub.employeeName,
            mode: 'serial',
            taskDescription: sub.taskDescription,
            outputKey: sub.outputKey ?? null,
            retryPolicy: sub.retryPolicy ?? 'none',
            timeoutMs: sub.timeoutMs ?? 30000,
            sortOrder: i,
          });
          if (p.mode === 'serial') parentId = created.id;
        }
        await deps.store.updateStrategyStatus(strategy.id, 'awaiting_ceo');
        // ponytail: aggregation stays in the response until v1.0.31
        // orchestrator learns to read it; persisting now means a Rust
        // schema migration for a value no one reads yet.
        return textResult({
          ok: true,
          status: 'awaiting_ceo',
          message: 'v2 策略方案已落库。审批通过后调用 execute_orchestration_v2 执行。',
          strategies: [
            {
              strategyId: strategy.id,
              mode: strategy.mode,
              description: strategy.description,
              status: 'awaiting_ceo',
              aggregation: aggregation ?? 'merge',
              subTasks: taskList.map((t) => ({
                employeeName: t.employeeName,
                taskDescription: t.taskDescription,
                retryPolicy: t.retryPolicy ?? 'none',
              })),
            },
          ],
          objective: objective || null,
        });
      } catch (error) {
        return errorResult('create_orchestration_v2', 'EXECUTION_FAILED', String(error));
      }
    },
  };

  const executeOrchestrationV2: ToolDefinition = {
    name: 'execute_orchestration_v2',
    label: 'Execute Orchestration v2',
    description:
      '审批通过后执行一个 v2 编排策略。语义与 execute_orchestration 一致；' +
      '保留独立名称便于 LLM 选择语义版本。',
    parameters: Type.Object({
      strategyId: Type.String(),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = params as { strategyId?: unknown };
      if (typeof p.strategyId !== 'string' || p.strategyId.trim() === '') {
        return errorResult('execute_orchestration_v2', 'INVALID_STRATEGY_ID', 'strategyId 必须是非空字符串');
      }
      const strategyId = p.strategyId.trim();
      try {
        const withSubs = await deps.store.getStrategy(strategyId);
        if (!withSubs) {
          return errorResult('execute_orchestration_v2', 'NOT_FOUND', `策略不存在: ${strategyId}`);
        }
        const { strategy } = withSubs;
        if (strategy.status !== 'pending' && strategy.status !== 'awaiting_ceo') {
          return errorResult(
            'execute_orchestration_v2',
            'INVALID_STATE',
            `策略当前状态为 ${strategy.status}`,
          );
        }
        await deps.orchestrator.executeStrategy(strategyId, strategy.description);
        const fresh = await deps.store.getStrategy(strategyId);
        return textResult({
          ok: true,
          strategyId,
          status: fresh?.strategy.status ?? 'unknown',
        });
      } catch (error) {
        return errorResult('execute_orchestration_v2', 'EXECUTION_FAILED', String(error));
      }
    },
  };

  const reportTaskCompletion: ToolDefinition = {
    name: 'report_task_completion',
    label: 'Report Task Completion',
    description:
      '员工自评出口。任务完成后调用，附带评分（0-1）、learnings、blockers。' +
      'v1.0.30 仅 echo + console.info；v1.0.31 orchestrator 接入并落审计日志。',
    parameters: Type.Object({
      taskId: Type.String(),
      score: Type.Number({ minimum: 0, maximum: 1 }),
      learnings: Type.Optional(Type.String()),
      blockers: Type.Optional(Type.Array(Type.String())),
    }) as TSchema,
    execute: async (_toolCallId: string, params: unknown) => {
      const p = params as {
        taskId?: unknown;
        score?: unknown;
        learnings?: unknown;
        blockers?: unknown;
      };
      if (typeof p.taskId !== 'string' || p.taskId.trim() === '') {
        return errorResult('report_task_completion', 'INVALID_TASK_ID', 'taskId 必须是非空字符串');
      }
      if (typeof p.score !== 'number' || p.score < 0 || p.score > 1) {
        return errorResult('report_task_completion', 'INVALID_SCORE', 'score 必须是 0-1 之间的数字');
      }
      const ts = (deps.now?.() ?? Date.now());
      // ponytail: until v1.0.31 wires the orchestrator audit sink, the
      // report is a structured echo — enough for the LLM to confirm
      // the call landed and for humans reading the dev console to spot
      // wrong/missing reports.
      // eslint-disable-next-line no-console
      console.info('[v2.report_task_completion]', {
        taskId: p.taskId,
        score: p.score,
        learnings: p.learnings ?? null,
        blockers: p.blockers ?? [],
        ts,
      });
      return textResult({
        ok: true,
        received: {
          taskId: p.taskId,
          score: p.score,
          learnings: p.learnings ?? null,
          blockers: (p.blockers as string[] | undefined) ?? [],
          ts,
        },
        note: 'v1.0.30 echo only; orchestrator wiring lands in v1.0.31.',
      });
    },
  };

  return { createOrchestrationV2, executeOrchestrationV2, reportTaskCompletion };
}

export default createV2Tools;