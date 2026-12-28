/**
 * services/chat/stopGate.ts — v1.0.33 / fix-32 W4
 *
 * 「用户能不能停当前这一轮」的**唯一判据**（纯函数，可单测）。
 *
 * ## 为什么需要它（2026-10-25 用户实测：「关闭按钮无响应」）
 *
 * 旧判据（`useCeoChat.abort`）：
 * ```ts
 * if (!processingRef.current) return;   // ← 只看本地 ref
 * ```
 *
 * ⭐ `processingRef` 会被挂载 effect（依赖只有 `[activeSessionId]`）用注册表
 * **写死成 false**；若那个 effect 早于 `onAbort` 注册跑过，此后它不再重跑
 * ⇒ **整个回合 `abort()` 都直接 return** ⇒ 点停止完全空转。
 *
 * ⭐ 而「有没有在跑的回合」的真值在**注册表**里（`chatTaskRegistry` 持有
 * 活着的 aborter）⇒ 判据必须是「**两边任一**说有，才停」。
 *
 * ## 语义
 *
 * | localProcessing | hasRegistryEntry | 能停吗 | 场景 |
 * |---|---|---|---|
 * | true  | true  | ✅ | 正常在跑 |
 * | true  | false | ✅ | 本地 cycle 在跑、注册表还没登记（注册发生在建会话之后） |
 * | false | true  | ✅ | ⭐ **本地 ref 掉链子、但确实有在跑的回合**（旧判据在这里误杀） |
 * | false | false | ❌ | 真的没在跑（乱点不该停别人的东西） |
 *
 * @module services/chat/stopGate
 */

export interface StopGateInput {
  /** hook 本地的「本 cycle 是否在跑」标志。 */
  localProcessing: boolean;
  /** 注册表里**是否有**活着的 task entry。 */
  hasRegistryEntry: boolean;
}

/**
 * 能不能停当前这一轮。
 *
 * ⭐ 判据 = **或**，不是「与」：任何一边说「有在跑」就该允许停。
 * （旧判据是「只看本地 ref 且必须为真」⇒ 误杀上表第三行。）
 */
export function canAbortTask(input: StopGateInput): boolean {
  return input.localProcessing || input.hasRegistryEntry;
}
