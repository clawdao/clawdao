/**
 * v1.0.26 — Pipeline Context（plan 31 §5.4 / Stage C C-2）。
 *
 * 运行期上下文管道（不落库）：携带原始用户请求 + 各员工产出（artifacts），
 * 在子策略之间路由前驱输出。
 *
 * @module services/orchestration/pipeline-context
 */

import type {
  OrchestrationSubStrategy,
  PipelineArtifact,
  PipelineContext,
  PipelineError,
} from '@clawdao/shared-types';

export function createPipelineContext(
  runId: string,
  goalId: string,
  originalUserRequest: string,
): PipelineContext {
  return {
    runId,
    goalId,
    originalUserRequest,
    artifacts: {},
    currentStep: '',
    errors: [],
  };
}

/** 记录某子策略的产出到 artifacts（key 用 outputKey，缺省用 sub id；
 *  artifact 上始终携带 subId 供 serial 链 parentId 查找）。 */
export function recordArtifact(
  ctx: PipelineContext,
  sub: OrchestrationSubStrategy,
  output: string,
): PipelineContext {
  const key = sub.outputKey ?? sub.id;
  const artifact: PipelineArtifact = {
    employeeId: sub.employeeId,
    subId: sub.id,
    output,
    timestamp: Date.now(),
  };
  return {
    ...ctx,
    artifacts: { ...ctx.artifacts, [key]: artifact },
    currentStep: sub.id,
  };
}

/** 取前驱子策略的产出（serial 链）。
 *
 *  v1.0.33 / plan 053 §3.9：`parentId` 扩成 `string | string[]` 后，
 *  这里统一归一成**数组**再求值 —— 单值走 `[single]` 分支，
 *  老数据零迁移。
 *
 *  拼接顺序 = 数组**声明顺序**（本轮不做拓扑排序，见类型注释）。
 *  用 `\n\n---\n\n` 分隔，让被合并的下游能看出这是多份上游产出。 */
export function resolveInputContexts(
  ctx: PipelineContext,
  sub: OrchestrationSubStrategy,
): string[] {
  const parents: string[] = Array.isArray(sub.parentId)
    ? sub.parentId
    : sub.parentId
      ? [sub.parentId]
      : [];
  if (parents.length === 0) return [];
  const outputs = parents
    .map((p) => lookupArtifactOutput(ctx, p))
    .filter((v): v is string => !!v);
  return outputs;
}

/**
 * 把多个前驱产出拼成一段上下文。
 *
 * ⚠️ 空数组返回 `null`（而不是 `''`）—— 语义是「没有上游」，
 * 不能与「上游产出了空字符串」混为一谈。
 */
export function joinInputContexts(outputs: string[]): string | null {
  if (outputs.length === 0) return null;
  if (outputs.length === 1) return outputs[0];
  return outputs.join('\n\n---\n\n');
}

/** 单个前驱查表（sub id 或 outputKey 两种都认）。 */
function lookupArtifactOutput(
  ctx: PipelineContext,
  ref: string,
): string | null {
  const byKey = ctx.artifacts[ref];
  if (byKey) return byKey.output;
  for (const artifact of Object.values(ctx.artifacts)) {
    if (artifact.subId === ref) return artifact.output;
  }
  return null;
}

/**
 * 取单个前驱产出（serial 链）—— **保留旧 API**。
 *
 * ⚠️ 多个前驱时只返回第一个，且**刻意不抛错**：
 * 新代码一律用 `resolveInputContexts()`；这里只是不让既有调用点编译失败。
 * @deprecated 用 resolveInputContexts + joinInputContexts
 */
export function resolveInputContext(
  ctx: PipelineContext,
  sub: OrchestrationSubStrategy,
): string | null {
  const [first] = resolveInputContexts(ctx, sub);
  return first ?? null;
}

/** 追加一条错误记录（retry / skip / escalated）。 */
export function recordError(
  ctx: PipelineContext,
  stepId: string,
  error: string,
  action: PipelineError['action'],
): PipelineContext {
  return {
    ...ctx,
    errors: [...ctx.errors, { stepId, error, action }],
  };
}

/** 渲染 pipeline 进度摘要（注入子任务上下文用）。 */
export function renderProgress(ctx: PipelineContext): string {
  const keys = Object.keys(ctx.artifacts);
  if (keys.length === 0) return '(尚无产出)';
  return keys
    .map((k) => {
      const a = ctx.artifacts[k];
      const preview = a.output.length > 200 ? `${a.output.slice(0, 200)}…` : a.output;
      return `- ${k} (by ${a.employeeId}): ${preview}`;
    })
    .join('\n');
}
