/**
 * services/chat/execStepPairing.ts — v1.0.34 / plan 107
 *
 * **工具事件 ↔ 执行步骤的配对规则（唯一实现）**。
 *
 * ## 为什么需要它（真机取证）
 *
 * 员工会话的**实时**路径（`SessionPanel` 的 `tool_execution_end` 分支）旧实现是
 * 「从 `steps` 数组**尾往头**扫，找第一个 `running` 的步骤」——
 * **完全不看 `toolCallId`**（虽然 sidecar 从 plan 039 起就在事件里透传它）。
 *
 * 而真机 JSONL 里同一条 assistant 消息会带**多个** `toolCall`：
 *
 * ```
 * { type:'toolCall', id:'call_01a1c3…', name:'update_plan', arguments:{plan:[…]} }
 * { type:'toolCall', id:'call_9x2…',  name:'bash',        arguments:{command:'ls -la …'} }
 * ```
 *
 * ⇒ SDK 并发执行 ⇒ `bash`（毫秒级）**先结束** ⇒ 旧规则把 `bash` 的回执
 * 配给了 `update_plan` 那一步 ⇒ `consumeUpdatePlanToolResult` 收到的是
 * `total 3096\ndrwxr…` ⇒ 解析失败 ⇒ **计划胶囊永远不出现**
 * （同时 `bash` 那步拿到一段 `{"ok":true,"args":…}` 当命令输出显示）。
 *
 * 用户 2026-11-10 截图问的「计划胶囊呢？」就是这条链的终点。
 *
 * ## 与重载路径同源
 *
 * plan 077 已经给**重载**路径修了这个病（`hydrateFromSidecar.bucketEntries`
 * 按 `message.toolCallId` 配对）⇒ 本模块把**同一条规则**抽成纯函数，
 * 让实时路径与重载路径**按构造**不可能再分叉。
 *
 * ⭐ 降级是**可见**的：拿不到 `toolCallId`（老事件形状）才退回「最后一条 running」，
 *   并在 `degraded` 里如实标出来 —— 调用方必须打 warn，不许静默。
 *
 * @module services/chat/execStepPairing
 */

/** 配对所需的最小步骤形状（`ExecStep` 的结构子集）。 */
export interface PairableStep {
  callId?: string;
  status: string;
  startedAt?: string;
}

/** 配对所需的最小事件形状（sidecar `tool_event` 的 `data`）。 */
export interface PairableToolEvent {
  toolCallId?: string | null;
}

export interface StepPairingResult<S> {
  /** 命中的步骤；`null` = 没有任何候选（调用方按「丢弃」处理）。 */
  step: S | null;
  /**
   * 是否走了**降级**配对（按「最后一条 running」猜的）。
   * ⚠️ `true` ⇒ 调用方**必须**留痕（warn），否则并行调用下的错配是静默的。
   */
  degraded: boolean;
}

/**
 * 在 `steps` 里找 `event` 对应的那一步。
 *
 * 规则（按优先级）：
 * 1. `event.toolCallId` 非空 ⇒ **精确命中** `callId` 相同的那一步（可能已 completed，用来更新）；
 *    精确命中 ⇒ 立刻返回，**绝不**再退回猜测（猜错 = 计划执行错位）。
 * 2. 没有 `toolCallId`，或 `toolCallId` 一个都匹配不上 ⇒ 降级：取**最后一条**
 *    `running` 的步骤（`degraded: true`）。
 * 3. 没有 running 的步骤 ⇒ 取最后一条（用于把「跑完了但没 start 事件」的步骤收尾），
 *    仍标 `degraded: true`；空数组 ⇒ `null`。
 */
export function pairToolEventToStep<S extends PairableStep>(
  steps: readonly S[],
  event: PairableToolEvent,
): StepPairingResult<S> {
  const wantId = typeof event.toolCallId === 'string' ? event.toolCallId.trim() : '';
  if (wantId) {
    // 尾 → 头：同 callId 重复登记时，最新的一条才是本次事件的对象。
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if ((steps[i].callId ?? '') === wantId) return { step: steps[i], degraded: false };
    }
  }
  if (steps.length === 0) return { step: null, degraded: false };
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (steps[i].status === 'running') return { step: steps[i], degraded: true };
  }
  return { step: steps[steps.length - 1], degraded: true };
}
