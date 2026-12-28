/**
 * services/chat/summarizeStep.ts — v1.0.33 / plan 077
 *
 * web 侧对**人话层**的薄适配层。
 *
 * ⭐ 真正的实现住在**唯一发布出去的包**里：
 *   `packages/clawdao/src/shared/exec-summary.ts`
 *   （web 通过 `@clawdao/clawdao/shared/exec-summary` 引，CLI 直接同包 import）
 *   ⇒ **一份实现、两个消费者** ⇒ 桌面端与 CLI 不可能漂移。
 *
 * 本文件只做两件事：
 *   ① 把 web 的 `ExecStep` 形状翻译成共享层的 `ToolCallDescriptor`；
 *   ② 保留 web 侧的分组 / 汇总口径（`summarizeGroup` / `buildSummaryLine`）。
 *
 * @module services/chat/summarizeStep
 */
import type { ExecStep, ExecStepKind } from './types';
import {
  basename,
  buildStepSummaryLine,
  countLines,
  deriveExecStepKind,
  describeToolCall,
  firstMeaningfulLine,
  formatBytes,
  humanizeToolName,
  inferBashAction,
  parseToolArgs as parseSharedArgs,
  summarizePlan,
  type ExecStepStatus,
  type StepSummaryLine,
  type ToolDescription,
} from '@clawdao/clawdao/shared/exec-summary';

/** 一步的「人话」摘要（web 形状）。 */
export interface StepSummary {
  /** 动作短语，例：「读取文件」「列出目录」「更新计划」。 */
  title: string;
  /** 动作对象，例：`schema.md`、`clawdao-image-factory`。 */
  target?: string;
  /** 副信息，例：`120 行 · 4.2 KB`。 */
  note?: string;
  /** 归类（决定圆点颜色 / 图标）。 */
  kind: ExecStepKind;
  /** 该步的成败。 */
  status: ExecStep['status'];
}

/** 一组同类步骤（连续 read/list/search 合并后）的摘要。 */
export interface GroupSummary {
  title: string;
  /** 涉及的对象列表（文件名 / 目录名 / 关键词）。 */
  items: string[];
  note?: string;
  kind: ExecStepKind;
  status: ExecStep['status'];
}

// ── 共享层能力的再导出（web 侧沿用旧 import 路径） ──────────────────

export { basename, countLines, deriveExecStepKind, firstMeaningfulLine, formatBytes, humanizeToolName, inferBashAction, summarizePlan };
export type { StepSummaryLine };

/**
 * 解析 `ExecStep.argsPreview`（共享层的 `parseToolArgs` 的 web 包装）。
 *
 * `argsPreview` 在两条路径上的形态不同：
 *   • 实时路径（processUserInput / SessionPanel）= `JSON.stringify(args)`
 *   • 重载路径（hydrateFromSidecar）= `JSON.stringify(block.arguments)`
 * 正常都是完整 JSON；旧数据可能已被截断 ⇒ 共享层会退化成正则抠已知键。
 */
export function parseToolArgs(argsPreview?: string): Record<string, unknown> | undefined {
  return parseSharedArgs(argsPreview);
}

/**
 * 一步 → 人话摘要。
 *
 * ⭐ `step.kind` 是**权威**的（可能来自模型自己的 ```exec``` 块，
 *   不能按工具名重新猜）⇒ 作为 `kind` 显式传给共享层。
 */
export function summarizeStep(step: ExecStep): StepSummary {
  const desc: ToolDescription = describeToolCall({
    name: step.command,
    kind: step.kind,
    args: step.argsPreview,
    output: step.output,
    isError: step.status === 'failed',
  });
  return {
    title: desc.title,
    target: desc.target,
    note: desc.note,
    kind: desc.kind,
    status: desc.status,
  };
}

/** 连续同类步骤（read/list/search）合并成一条。 */
export function summarizeGroup(steps: ExecStep[]): GroupSummary {
  const kind = steps[0]?.kind ?? 'other';
  const items: string[] = [];
  for (const s of steps) {
    const sum = summarizeStep(s);
    if (sum.target) items.push(sum.target);
  }
  const status: ExecStepStatus = steps.every((s) => s.status === 'completed')
    ? 'completed'
    : steps.some((s) => s.status === 'failed')
      ? 'failed'
      : 'running';
  const noun = kind === 'read' ? '个文件' : kind === 'list' ? '个目录' : '处匹配';
  const verb = kind === 'read' ? '查看' : kind === 'list' ? '浏览' : '搜索';
  return {
    title: `${verb} ${steps.length} ${noun}`,
    items,
    kind,
    status,
  };
}

/** 摘要行（折叠态的一行摘要）。 */
export type SummaryLine = StepSummaryLine;

/**
 * 把一组步骤压成一行摘要（折叠态）。
 * ⭐ 实现住在共享层 ⇒ CLI 的回合末摘要与 web 的折叠摘要**逐字一致**。
 */
export function buildSummaryLine(
  steps: ExecStep[],
  opts?: { thinkingCount?: number },
): SummaryLine {
  return buildStepSummaryLine(
    steps.map((s) => ({ kind: s.kind, status: s.status, durationMs: s.durationMs })),
    opts,
  );
}
