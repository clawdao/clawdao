/**
 * v1.0.26 — Strategy Planner（plan 31 §5.2 / Stage B）。
 *
 * 基于现有 taskDecomposer 的 LLM 调用模式升级（B-1）：
 *   - LLM 生成策略树 JSON → `parseStrategies()` 纯函数解析（可单测）
 *   - LLM 调用通过注入的 `complete` 函数完成（生产环境接 llm/chat，
 *     测试注入 mock），本模块不直接依赖 gateway。
 *   - CEO 审批：plan 返回的 strategies 初始 status=pending；
 *     `ceoConfirm` 时由调用方置 awaiting_ceo（见 ceo-tools）。
 *
 * @module services/orchestration/strategy-planner
 */

import type { OrchestrationMode, RetryPolicy } from '@clawdao/shared-types';

/** LLM 返回的单个策略（持久化前的中间结构） */
export interface PlannedStrategy {
  mode: OrchestrationMode;
  description: string;
  subStrategies: PlannedSubStrategy[];
}

export interface PlannedSubStrategy {
  employeeId: string;
  employeeName: string;
  mode: 'serial' | 'parallel';
  taskDescription: string;
  outputKey?: string;
  retryPolicy: RetryPolicy;
  timeoutMs: number;
}

export interface EmployeeBrief {
  id: string;
  name: string;
  roleTitle?: string;
  capabilities?: string[];
}

/** LLM 完成接口（注入） */
export type LlmCompleteFn = (prompt: string) => Promise<string>;

const VALID_MODES: readonly OrchestrationMode[] = ['serial', 'parallel', 'conditional'];
const VALID_RETRY: readonly RetryPolicy[] = [
  'none',
  'retry_once',
  'skip_on_fail',
  'escalate_to_ceo',
];

/** 构造策略规划提示词（plan 31 §5.2 buildStrategyPrompt）。 */
export function buildStrategyPrompt(objective: string, employees: EmployeeBrief[]): string {
  const roster = employees
    .map(
      (e) =>
        `- ${e.name} (id=${e.id}): ${e.roleTitle ?? '员工'}, 能力=[${(e.capabilities ?? []).join(', ')}]`,
    )
    .join('\n');
  return `用户目标: ${objective}

可用数字员工:
${roster}

请将这个目标拆解为多个"策略"（strategies）。每个策略可以:
- 串行(serial): 员工按顺序执行，前一个输出传给后一个
- 并行(parallel): 多个员工同时执行，互不依赖

每个员工只执行一个子任务。请生成 JSON 格式的策略树:

{
  "strategies": [
    {
      "mode": "serial|parallel",
      "description": "策略描述",
      "subStrategies": [
        {
          "employeeId": "...",
          "employeeName": "...",
          "mode": "serial",
          "taskDescription": "员工需要执行的具体任务（包含背景、方法、质量标准、预期输出）",
          "outputKey": "输出键名",
          "retryPolicy": "retry_once",
          "timeoutMs": 300000
        }
      ]
    }
  ]
}

注意:
- subStrategies 之间的关系由策略 mode 决定（serial: 按数组顺序执行；parallel: 同时执行）
- taskDescription 必须包含足够上下文让员工不需要再问用户
- outputKey 必须是英文小写字母命名，用于在上下文管道中引用
- 只输出 JSON，不要输出其他文字`;
}

/**
 * 解析 LLM 输出为策略树。宽松处理：剥离 ```json 围栏、截取首个 { 到末尾 }。
 * 校验：mode / retryPolicy 白名单、employeeId 与 taskDescription 非空。
 */
export function parseStrategies(llmResponse: string): PlannedStrategy[] {
  let text = llmResponse.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('strategy planner: LLM response contains no JSON object');
  }

  const parsed = JSON.parse(text.slice(start, end + 1)) as {
    strategies?: unknown;
  };
  if (!Array.isArray(parsed.strategies) || parsed.strategies.length === 0) {
    throw new Error('strategy planner: strategies must be a non-empty array');
  }

  return parsed.strategies.map((raw, i) => {
    const s = raw as Record<string, unknown>;
    const mode = s['mode'];
    if (typeof mode !== 'string' || !VALID_MODES.includes(mode as OrchestrationMode)) {
      throw new Error(`strategy planner: strategies[${i}].mode invalid`);
    }
    if (typeof s['description'] !== 'string' || s['description'].trim() === '') {
      throw new Error(`strategy planner: strategies[${i}].description must be non-empty`);
    }
    const rawSubs = s['subStrategies'];
    if (!Array.isArray(rawSubs) || rawSubs.length === 0) {
      throw new Error(`strategy planner: strategies[${i}].subStrategies must be non-empty`);
    }
    const subStrategies: PlannedSubStrategy[] = rawSubs.map((rawSub, j) => {
      const sub = rawSub as Record<string, unknown>;
      if (typeof sub['employeeId'] !== 'string' || sub['employeeId'].trim() === '') {
        throw new Error(`strategy planner: strategies[${i}].subStrategies[${j}].employeeId missing`);
      }
      if (typeof sub['taskDescription'] !== 'string' || sub['taskDescription'].trim() === '') {
        throw new Error(
          `strategy planner: strategies[${i}].subStrategies[${j}].taskDescription missing`,
        );
      }
      const retry = sub['retryPolicy'];
      const retryPolicy: RetryPolicy = VALID_RETRY.includes(retry as RetryPolicy)
        ? (retry as RetryPolicy)
        : 'retry_once';
      const timeoutMs =
        typeof sub['timeoutMs'] === 'number' && sub['timeoutMs'] > 0
          ? sub['timeoutMs']
          : 300_000;
      const subMode = sub['mode'] === 'parallel' ? 'parallel' : 'serial';
      return {
        employeeId: (sub['employeeId'] as string).trim(),
        employeeName:
          typeof sub['employeeName'] === 'string' && sub['employeeName'].trim() !== ''
            ? sub['employeeName'].trim()
            : (sub['employeeId'] as string).trim(),
        mode: subMode,
        taskDescription: (sub['taskDescription'] as string).trim(),
        outputKey: typeof sub['outputKey'] === 'string' ? sub['outputKey'] : undefined,
        retryPolicy,
        timeoutMs,
      };
    });
    return {
      mode: mode as OrchestrationMode,
      description: (s['description'] as string).trim(),
      subStrategies,
    };
  });
}

export class StrategyPlanner {
  constructor(
    private readonly listEmployees: () => Promise<EmployeeBrief[]>,
    private readonly complete: LlmCompleteFn,
  ) {}

  /** 生成策略树（不落库 —— 由调用方经 OrchestrationService 持久化）。 */
  async plan(goalObjective: string): Promise<PlannedStrategy[]> {
    const employees = await this.listEmployees();
    const prompt = buildStrategyPrompt(goalObjective, employees);
    const response = await this.complete(prompt);
    return parseStrategies(response);
  }
}
