/**
 * `extensions/dispatch-model-pin.ts` —— 派工「用哪个模型」的**唯一解析**。
 *
 * ⭐ v1.0.33 / fix-52（真机：员工设置 DeepSeek，派工却仍请求 kimi）
 *
 * ## 三级顺序（每一步都回答一个具体问题）
 *
 * ```
 * ① 目标员工显式配了引擎+模型   → 用它（他明确选过，最高优先）
 * ② 没配 = UI 的「跟随 CEO」    → 用 CEO 那条员工记录（role='director'）
 *                              ⭐ 旧实现这里**什么都不传** ⇒ sidecar 沿用会话
 *                                历史模型 ⇒「跟随 CEO」从来没有真的跟过
 * ③ CEO 记录也没有             → 用**发起派工的会话**当前实际模型
 *                              （员工转派员工时仍有确定值）
 * ④ 都没有                     → null（不 pin；调用方会记可见告警）
 * ```
 *
 * ⚠️ 这里只做**选择**，不解析条目 id / 显示名 —— 归一由
 *   `pi-runtime` 的 `resolveProviderRef` 统一做（别名表与目录同源）。
 *
 * 纯函数、零依赖 ⇒ 可直接单测（不需要起 sidecar）。
 *
 * @module extensions/dispatch-model-pin
 */

export interface ModelBindingRef {
  modelProvider?: string | null;
  modelName?: string | null;
}

export type DispatchModelPinSource = 'employee' | 'ceo' | 'source-session';

export interface DispatchModelPin {
  provider: string;
  model: string;
  source: DispatchModelPinSource;
}

function bindingOf(ref: ModelBindingRef | null | undefined): { provider: string; model: string } | null {
  if (!ref?.modelProvider || !ref?.modelName) return null;
  return { provider: ref.modelProvider, model: ref.modelName };
}

/**
 * 解析一次派工要用的模型。
 *
 * @param input.target      目标员工的 roster 行（`model_provider` / `model_name`）
 * @param input.ceo         CEO 那条记录（`role === 'director'`）
 * @param input.sourceModel 发起派工会话**当前实际**模型（wire id）
 */
export function resolveDispatchModelPin(input: {
  target: ModelBindingRef | null | undefined;
  ceo: ModelBindingRef | null | undefined;
  sourceModel?: { provider: string; id: string } | null;
}): DispatchModelPin | null {
  const employee = bindingOf(input.target);
  if (employee) return { ...employee, source: 'employee' };

  const ceo = bindingOf(input.ceo);
  if (ceo) return { ...ceo, source: 'ceo' };

  if (input.sourceModel?.provider && input.sourceModel.id) {
    return {
      provider: input.sourceModel.provider,
      model: input.sourceModel.id,
      source: 'source-session',
    };
  }

  return null;
}
