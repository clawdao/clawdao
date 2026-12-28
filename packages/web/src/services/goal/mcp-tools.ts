/**
 * v1.0.26 — Goal MCP 工具定义（plan 29 §5.2 / Stage 1 S1-5）。
 *
 * 与 plan 设计的差异说明：
 *   * plan 假设「注册到 module bus 的 MCP 工具」；当前代码库的 MCP 层
 *     （services/mcp/）面向外部 MCP server 配置，没有进程内工具注册表。
 *   * 因此本模块导出符合 MCP `tools/list` 语义的「定义 + handler」列表，
 *     由 Agent 工具执行层（agentRouter / 后续接线模块）按需注入 GoalService
 *     并挂到工具的可用列表中。
 *
 * 权限约束（plan §「关键约束」）在 handler 里强制：
 *   * update_goal 只允许 status complete/blocked，且带 expectedGoalId 乐观锁。
 *
 * @module services/goal/mcp-tools
 */

import type { GoalService } from './GoalService';
import type { SessionGoalStatus } from './types';
import type { PlanItem } from '@clawdao/shared-types';
import { validatePlanArgs } from '../plan/mcp-tool';

/** MCP 工具 JSON Schema 参数定义（与 §5.2 对齐） */
export interface GoalToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
}

export interface GoalToolCall {
  name: string;
  /** 工具参数（agent 侧提供） */
  arguments: Record<string, unknown>;
  /** 调用发生所在的 session（由执行层注入，agent 不可伪造） */
  sessionId: string;
}

export interface GoalToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

type ToolHandler = (call: GoalToolCall) => Promise<GoalToolResult>;

export interface GoalTool {
  definition: GoalToolDefinition;
  handler: ToolHandler;
}

const AGENT_SETTABLE: readonly SessionGoalStatus[] = ['complete', 'blocked'];

/** 构造 goal 工具集。`service` 由执行层注入（生产环境用 goalService 单例）。 */
export function createGoalTools(service: GoalService): GoalTool[] {
  return [
    {
      definition: {
        name: 'create_goal',
        description: `创建新目标。只能由用户或系统指令触发。
设置 token_budget 仅当显式请求。如果已有未完成的目标则失败。`,
        parameters: {
          type: 'object',
          properties: {
            objective: { type: 'string', description: '具体的目标描述' },
            token_budget: { type: 'integer', description: '可选的 token 预算' },
            plan_steps: {
              type: 'array',
              description: '可选的初始任务清单（与 update_plan 的 plan 同构）',
              items: {
                type: 'object',
                properties: {
                  step: { type: 'string', description: 'Task step text.' },
                  status: {
                    type: 'string',
                    enum: ['pending', 'in_progress', 'completed'],
                    description: 'Step status.',
                  },
                },
                required: ['step', 'status'],
              },
            },
          },
          required: ['objective'],
        },
      },
      handler: async (call) => {
        try {
          const objective = call.arguments['objective'];
          if (typeof objective !== 'string') {
            return { ok: false, error: 'objective must be a string' };
          }
          const tokenBudget = call.arguments['token_budget'];
          // plan 30 §7.3 — 可选 plan_steps：复用 update_plan 的校验规则（§10）
          let planSteps: PlanItem[] | undefined;
          if (call.arguments['plan_steps'] !== undefined) {
            const validated = validatePlanArgs({ plan: call.arguments['plan_steps'] });
            if (validated.ok === false) return { ok: false, error: validated.error };
            planSteps = validated.args.plan;
          }
          const goal = await service.createGoal(
            call.sessionId,
            objective,
            typeof tokenBudget === 'number' ? tokenBudget : undefined,
            planSteps,
          );
          return { ok: true, data: goal };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      },
    },
    {
      definition: {
        name: 'get_goal',
        description: '读取当前 session 的目标状态。任何调用方都可使用。',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      handler: async (call) => {
        try {
          const goal = await service.getGoal(call.sessionId);
          return { ok: true, data: goal };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      },
    },
    {
      definition: {
        name: 'update_goal',
        description: `Agent 更新目标状态。仅允许 complete（目标达成）或
blocked（连续受阻）。必须携带 expected_goal_id 做乐观并发校验。`,
        parameters: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['complete', 'blocked'],
              description: 'complete=目标达成；blocked=连续受阻',
            },
            expected_goal_id: {
              type: 'string',
              description: '调用方持有的 goalId，防止误更新已被替换的 goal',
            },
          },
          required: ['status', 'expected_goal_id'],
        },
      },
      handler: async (call) => {
        try {
          const status = call.arguments['status'] as SessionGoalStatus;
          const expectedGoalId = call.arguments['expected_goal_id'];
          if (!AGENT_SETTABLE.includes(status)) {
            return { ok: false, error: `agent can only set: ${AGENT_SETTABLE.join(', ')}` };
          }
          if (typeof expectedGoalId !== 'string' || expectedGoalId.length === 0) {
            return { ok: false, error: 'expected_goal_id must be a non-empty string' };
          }
          const goal = await service.updateGoal(call.sessionId, status, expectedGoalId);
          return { ok: true, data: goal };
        } catch (error) {
          return { ok: false, error: String(error) };
        }
      },
    },
  ];
}
