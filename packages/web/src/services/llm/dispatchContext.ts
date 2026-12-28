/**
 * services/llm/dispatchContext.ts — Plan 037-A v3（LlmDispatchContext 唯一装配点）
 *
 * `dispatch.ts` 本身保持纯函数、不 import store（037-A v3 §7 参数注入决策）。
 * 各调用点统一从这里取 store 快照组装好的 context：
 *
 *   const result = await llmComplete({ useCase: 'cron-trigger', prompt }, buildLlmDispatchContext());
 *
 * ceo 的取法与 metadataGenerator 原实现一致：员工列表中 role === 'director'。
 *
 * 注意：本模块故意 **不** 从 barrel（./index.ts）导出 —— barrel 的消费者
 * 不应被迫拉入整个 Redux store 模块图（循环依赖风险）。调用点直接
 * `import { buildLlmDispatchContext } from '../llm/dispatchContext'`。
 */

import { store } from '../../store';
import type { ModelState } from '../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';
import type { LlmDispatchContext } from './dispatch';

/** 从 store.getState() 快照组装 LlmDispatchContext。 */
export function buildLlmDispatchContext(): LlmDispatchContext {
  const state = store.getState() as {
    employee: { items: Employee[] };
    model: ModelState;
  };
  const employees = state.employee?.items ?? [];
  return {
    ceo: employees.find((e) => e.role === 'director') ?? null,
    employees,
    modelState: state.model,
  };
}
