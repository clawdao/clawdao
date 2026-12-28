/**
 * cli/exec-summary.ts — v1.0.33 / plan 077
 *
 * CLI 侧的「人话层」接线：把 gateway 的 `tool_event` 变成**人能读的一行**。
 *
 * ⭐ **实现不在这里** —— 真正的翻译逻辑住在
 *   `packages/clawdao/src/shared/exec-summary.ts`（唯一真相源），
 *   web 侧也引同一份 ⇒ **桌面端与 CLI 的措辞逐字一致**。
 *   本模块只做两件事：
 *     ① 把 `tool_event` 的载荷形状翻译成共享层的 `ToolCallDescriptor`；
 *     ② 维护本回合的步骤清单（供回合末摘要）。
 *
 * ── 事件形状（sidecar `pi-runtime.ts` 的 mapEvent）────────────────────
 *   kind: 'tool_call'    → data: { toolName, args, toolCallId, turnId }
 *   kind: 'tool_result'  → data: { toolName, result, isError, toolCallId, turnId }
 *   kind: 'tool_progress'→ data: { toolName, toolCallId, partialResult, isError }
 *   kind: 'dsml'         → data: { dsml, invoke, parameter, toolName }
 *
 * @module cli/exec-summary
 */
import {
  buildStepSummaryLine,
  describeToolCall,
  formatSummaryLine,
  formatToolLine,
  type ExecStepKind,
  type ExecStepStatus,
  type ToolDescription,
} from '../shared/exec-summary';

/** CLI 追踪中的一次工具调用。 */
export interface CliStep {
  /** wire 级配对键（并行调用时靠它对回结果）。 */
  callId?: string;
  kind: ExecStepKind;
  status: ExecStepStatus;
  /** 本地测的耗时（毫秒）。 */
  durationMs?: number;
  /** 开始时刻（epoch ms）。 */
  startedAt: number;
}

/** 事件载荷的宽松形状。 */
export type ToolEventData = Record<string, unknown> | undefined;

/**
 * 从 `tool_event` 载荷里抽出「这一次调用是谁、参数是什么」。
 *
 * ⭐ 认不出来的载荷返回 undefined（**不猜**）—— 调用方就不打印这行，
 *   而不是打印一句可能错的描述。
 */
export function readToolCall(data: ToolEventData): {
  name: string;
  args: unknown;
  callId?: string;
} | undefined {
  if (!data) return undefined;
  const name = String(data.toolName ?? data.name ?? '');
  if (!name) return undefined;
  const args = data.args ?? data.input ?? data.parameters;
  const callId = data.toolCallId === undefined ? undefined : String(data.toolCallId);
  return { name, args, callId };
}

/**
 * 一次工具调用的**人话**描述（CLI 用）。
 *
 * @param data    `tool_event` 的 `data` 载荷
 * @param output  已知的结果文本（可选，用于「读取 120 行」这类副信息）
 */
export function describeToolEvent(data: ToolEventData, output?: string): ToolDescription | undefined {
  const call = readToolCall(data);
  if (!call) return undefined;
  return describeToolCall({
    name: call.name,
    args: call.args,
    output: output ?? (typeof data?.output === 'string' ? data.output : undefined),
    isError: data?.isError === true,
  });
}

/**
 * 一行文本（CLI 打印用）。
 * 例：`查看文件 package.json`
 */
export function toolEventLine(data: ToolEventData, output?: string): string | undefined {
  const desc = describeToolEvent(data, output);
  return desc ? formatToolLine(desc) : undefined;
}

/**
 * 记录一次工具调用的开始。
 *
 * @returns 新步骤的引用（放进清单里原地更新）
 */
export function beginStep(
  steps: CliStep[],
  data: ToolEventData,
  now: number = Date.now(),
): CliStep | undefined {
  const call = readToolCall(data);
  if (!call) return undefined;
  // ⭐ 去重：同一个 callId 只记一次。
  //   （web 侧 `pushExecStep` 同样按 callId 去重 —— SSE 重放 / 事件重复
  //     会把同一次调用数两遍 ⇒ 摘要行的「执行了 N 步」就虚高了。）
  if (call.callId) {
    const existing = steps.find((s) => s.callId === call.callId);
    if (existing) return existing;
  }
  const desc = describeToolCall({ name: call.name, args: call.args });
  const step: CliStep = {
    callId: call.callId,
    kind: desc?.kind ?? 'other',
    status: 'running',
    startedAt: now,
  };
  steps.push(step);
  return step;
}

/**
 * 结束一次工具调用（按 `toolCallId` 对回它的步骤）。
 *
 * ⭐ 找不到对应步骤时**不新建**（结果可能是迟到的孤儿事件），
 *   但会返回描述，让调用方照样能打印失败行。
 */
export function endStep(
  steps: CliStep[],
  data: ToolEventData,
  now: number = Date.now(),
): { step?: CliStep; desc?: ToolDescription } {
  const call = readToolCall(data);
  const isError = data?.isError === true;
  const resultText = typeof data?.result === 'string' ? data.result : undefined;
  const desc = describeToolEvent(data, resultText);
  if (!call?.callId) return { desc };
  const step = steps.find((s) => s.callId === call.callId);
  if (!step) return { desc };
  step.status = isError ? 'failed' : 'completed';
  step.durationMs = Math.max(0, now - step.startedAt);
  return { step, desc };
}

/**
 * 回合末的步骤摘要（一行）。
 *
 * 例：`执行了 6 步 · 全部成功 · 读取 3 个文件 · 运行 1 条命令 · 12.4s`
 *
 * ⭐ 与 web 的折叠摘要**同源同措辞**（共享层的 `buildStepSummaryLine`）。
 */
export function summaryLine(steps: CliStep[]): string | undefined {
  if (steps.length === 0) return undefined;
  return formatSummaryLine(buildStepSummaryLine(steps));
}
