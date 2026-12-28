/**
 * pipelineDependencies.test.ts — 依赖链 A→B→C / A+B→C
 *
 * v1.0.33 / plan 053 §0.2.2 / §3.9
 *
 * ⚠️ 背景：依赖链机制**早已存在**（serial mode 逐个传 ctx，
 * `resolveInputContext` 按 parentId 取前驱产出），但：
 *   1. `parentId` 是 `string` 单值 ⇒ 「C 同时拿 A 和 B 的结果」**不成立**
 *   2. CEO 提示词没教过怎么用 ⇒ 只会拆并行，不会串行喂结果
 *
 * 本测试钉住 (1) 的实现；(2) 由 ceoThreeTierFallback.test.ts 侧钉提示词。
 */

import { describe, it, expect } from 'vitest';
import {
  createPipelineContext,
  recordArtifact,
  resolveInputContexts,
  joinInputContexts,
  resolveInputContext,
} from '../pipeline-context';
import type {
  OrchestrationSubStrategy,
  PipelineContext,
} from '@clawdao/shared-types';

function sub(id: string, parentId?: string | string[] | null): OrchestrationSubStrategy {
  return {
    id,
    strategyId: 'st1',
    parentId: parentId ?? null,
    employeeId: `emp-${id}`,
    employeeName: id,
    mode: 'serial',
    taskDescription: `do ${id}`,
    status: 'pending',
    retryPolicy: { maxRetries: 0 },
    retryCount: 0,
    timeoutMs: 60000,
  } as OrchestrationSubStrategy;
}

/** 跑一遍 A → (B) → C，产出 artifacts。 */
function buildCtxAtoC(): PipelineContext {
  let ctx = createPipelineContext('run1', 'goal1', '装个环境');
  ctx = recordArtifact(ctx, sub('A'), 'A 的产出：环境已装好');
  ctx = recordArtifact(ctx, sub('B'), 'B 的产出：依赖已安装');
  return ctx;
}

describe('依赖链 · parentId 单值（向后兼容）', () => {
  it('① 单值 parentId 取到前驱产出', () => {
    const ctx = buildCtxAtoC();
    const c = sub('C', 'B');
    expect(resolveInputContexts(ctx, c)).toEqual(['B 的产出：依赖已安装']);
    expect(joinInputContexts(resolveInputContexts(ctx, c))).toBe('B 的产出：依赖已安装');
  });

  it('② 旧 API resolveInputContext 仍可用（不破坏既有调用方）', () => {
    const ctx = buildCtxAtoC();
    expect(resolveInputContext(ctx, sub('C', 'B'))).toBe('B 的产出：依赖已安装');
  });

  it('③ parentId 可用 sub id 或 outputKey 两种引用', () => {
    let ctx = createPipelineContext('run1', 'goal1', 'x');
    ctx = recordArtifact({ ...ctx }, sub('A', null), 'by subId');
    // A 的 artifact key = outputKey ?? sub.id ⇒ 这里两者都是 'A'
    expect(resolveInputContexts(ctx, sub('B', 'A'))).toEqual(['by subId']);
  });
});

describe('依赖链 · parentId 多前驱（plan 053 §3.9 新增）', () => {
  it('④ ⭐⭐ C 能同时拿到 A 和 B 的结果', () => {
    const ctx = buildCtxAtoC();
    const c = sub('C', ['A', 'B']);
    expect(resolveInputContexts(ctx, c)).toEqual([
      'A 的产出：环境已装好',
      'B 的产出：依赖已安装',
    ]);
  });

  it('⑤ ⭐⭐ 多个前驱按声明顺序拼接，且有分隔符（下游能看出是多份）', () => {
    const ctx = buildCtxAtoC();
    const joined = joinInputContexts(resolveInputContexts(ctx, sub('C', ['A', 'B'])));
    expect(joined).toBe(
      'A 的产出：环境已装好\n\n---\n\nB 的产出：依赖已安装',
    );
  });

  it('⑥ 顺序敏感：B 先声明则 B 在前（顺序即语义）', () => {
    const ctx = buildCtxAtoC();
    const joined = joinInputContexts(resolveInputContexts(ctx, sub('C', ['B', 'A'])));
    expect(joined!.indexOf('B 的产出')).toBeLessThan(joined!.indexOf('A 的产出'));
  });

  it('⑦ 单前驱时不加分隔符（保持单值场景的输出与改动前一致）', () => {
    const ctx = buildCtxAtoC();
    const joined = joinInputContexts(resolveInputContexts(ctx, sub('C', ['A'])));
    expect(joined).toBe('A 的产出：环境已装好');
    expect(joined).not.toContain('---');
  });

  it('⑧ 空 parentId / null / undefined 一律无上游', () => {
    const ctx = buildCtxAtoC();
    for (const p of [null, undefined, [], ''] as any[]) {
      expect(resolveInputContexts(ctx, sub('C', p))).toEqual([]);
      // ⚠️ 空数组必须 join 成 null 而不是 ''：语义是「没有上游」，
      // 不能与「上游产出了空字符串」混淆。
      expect(joinInputContexts(resolveInputContexts(ctx, sub('C', p)))).toBeNull();
    }
  });

  it('⑨ ⭐ 混合形态：数组里有不存在的引用时静默跳过已存在的', () => {
    const ctx = buildCtxAtoC();
    // 'Z' 不存在 ⇒ 只应拿到 A，不能因此整个失败
    expect(resolveInputContexts(ctx, sub('C', ['A', 'Z', 'B']))).toEqual([
      'A 的产出：环境已装好',
      'B 的产出：依赖已安装',
    ]);
  });

  it('⑩ 三段链 A→B→C：每一步只拿直接前驱', () => {
    let ctx = createPipelineContext('run1', 'goal1', 'x');
    ctx = recordArtifact(ctx, sub('A'), 'A');
    expect(joinInputContexts(resolveInputContexts(ctx, sub('B', 'A')))).toBe('A');
    ctx = recordArtifact(ctx, sub('B'), 'B');
    expect(joinInputContexts(resolveInputContexts(ctx, sub('C', 'B')))).toBe('B');
    // C 声明两个前驱时才会拿到两份
    expect(resolveInputContexts(ctx, sub('D', ['A', 'B']))).toEqual(['A', 'B']);
  });
});