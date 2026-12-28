/**
 * src/server/event-noise.ts —— v1.0.34 / plan 080（+ plan 081 增补）
 *
 * 「事件噪声」的**判据集**（纯函数，无 IO 无副作用）。
 *
 * ⭐ 两条判据**各管一件事**，不是同一件事的两种写法：
 *   ① `isNoiseEvent`（080）—— 「**说假话**」的帧：正文长度严格为 0 的 `text`。
 *      080 的职责是**止血**（在发布口整帧丢掉）。
 *   ② `isNoValueLifecycleFrame`（081）—— 「**高频且无值**」的帧：
 *      `toolcall_delta`。081 的职责是**正名**（源头不再说假话），
 *      但正名**不会**让行数变少 ⇒ 发布口要再挡一层，否则 18 万行/回合
 *      照样撞 `BUS_LOG_MAX_ROWS`。
 *
 * ── 事故来龙去脉（2026-11-01 真机卡死）────────────────────────────────
 *
 * 用户跑了一整天，晚上一次会话里「促单话术」那条输入之后界面卡住：
 *
 *   20:23:19  用户发消息
 *   20:28:48  后端收尾（侧写日志 `promptEmployee returned`，**活干完了**）
 *   21:06:29  用户强杀 ClawDao 重启（界面从头到尾没恢复）
 *
 * 取证结论（不是模型卡住，是**前端被自己淹死**）：
 *   Pi SDK 在工具调用密集的回合里，会为 `toolcall_delta` 与各种生命周期
 *   标记**兜底产出一帧 `text` 事件，正文为空串**。真实会话里这类空帧
 *   峰值达到 **300~420 帧/秒**，它们：
 *     ① 走 `entry.subscribers` ⇒ 前端 SSE 收到；
 *     ② 走 `wsBus.busPublish` ⇒ 写 `bus_events` + 进 SSE backlog；
 *     ③ 前端每帧一次 store 更新 ⇒ React 渲染嵌套超限（#185）
 *        ⇒ 弹窗画不出来、按钮点不动 ⇒ 1 次问答 + 2 次审批连续超时
 *        ⇒ 前端状态永不收敛（后端其实早就结束了）。
 *
 * ⇒ 这里把「**正文长度严格为 0** 的 `text` 事件」定义为噪声，在这一层
 *   就整帧丢掉：不通知订阅者、不进 bus、不写 `bus_events`、不进 SSE。
 *   卡死的**输入端**就此消失（不是在前端限流，那只是把洪水改小）。
 *
 * ── 判据为什么只有一条（刻意收窄）────────────────────────────────────
 *
 *   ⚠️ **不把纯空白算噪声**：markdown 流式渲染里空白是内容
 *      （列表项之间的换行、代码块缩进都会被拆成独立增量帧）。
 *      把空白丢掉会让「实时视图 ≠ 重载视图」（fix-44 的立身之本）。
 *
 *   ⚠️ **不碰 `type === 'unknown'`**：那是 plan 039 给 `message_end`
 *      做的**静默桩**（SDK 发了、我们没有对应契约类型的事件）。
 *      它的存在本身就是语义 —— 动它会改变「一条 message_end 一条事件」
 *      的配对关系（fix-44 的 `thinking_finish` 边界依赖这个配对）。
 *
 * @module server/event-noise
 */

/**
 * 事件的最小可判定形状。
 *
 * ⚠️ 刻意用结构化类型（不 import `AgentEvent`）：
 *   - 判据要能在**原始 SDK 事件**与**我们映射后的事件**两种形状上复用；
 *   - 守卫测试可以喂**任意字面量**，不必构造完整事件。
 */
export interface NoiseCheckableEvent {
  type?: string;
  payload?: {
    text?: unknown;
    event?: unknown;
    __plan039_silent_drop?: unknown;
    /** plan 081 —— `tool_event` 的 kind（`tool_lifecycle` 是新增的）。 */
    kind?: unknown;
    /** plan 081 —— `tool_event` 的数据（`phase` 标出是哪一段）。 */
    data?: { phase?: unknown; [k: string]: unknown };
  };
}

/**
 * 是不是「必须整帧丢掉」的噪声事件。
 *
 * 判据**只有一条**：`type === 'text'` 且 `payload.text` 是**长度严格为 0 的字符串**。
 *
 * @param e 原始 SDK 事件或映射后的事件（形状见 {@link NoiseCheckableEvent}）
 */
export function isNoiseEvent(e: NoiseCheckableEvent): boolean {
  return e.type === 'text' && typeof e.payload?.text === 'string' && e.payload.text.length === 0;
}

/**
 * ⭐ v1.0.34 / plan 081 —— 「**高频且无值**」的生命周期帧。
 *
 * ── 为什么需要它（081 的 W1 只解决了「不说假话」）──────────────────────
 *
 * 081 把 `mapEvent` 的兜底从「一帧空正文 text」改成了「显式的生命周期帧」
 *   ⇒ 磁盘上不再有 `payload.text === ''` 的**假信息**（081 的正名目标达成）。
 *   ⚠️ **但行数不会自己变少**：真机上 `toolcall_delta` 的峰值是 **300~420 帧/秒**
 *   ⇒ 一个 10 分钟的工具密集回合能写 **18 万行** `bus_events`
 *   ⇒ 几分钟就撞上 `BUS_LOG_MAX_ROWS = 60_000` 的全局回收线
 *   ⇒ 别的话题被整段挤掉（fix-43 修的是「削胖」，这里治的是「别产生胖的」）。
 *
 * ⇒ 所以发布口要**再挡一层**：把「**高频**且**对任何消费者都没值**」的帧丢掉。
 *
 * ── 判据（刻意只有一条）────────────────────────────────────────────────
 *
 *   `type === 'tool_event'` 且 `payload.kind === 'tool_lifecycle'`
 *   且 `payload.data.phase === 'toolcall_delta'`
 *
 * ⚠️ **只丢 `toolcall_delta`，不丢 `toolcall_start` / `toolcall_end`**：
 *   后两者是**低频**的（每次工具调用各一条）且是**有意义的边界**
 *   （将来做「流式 tool chip」要靠它们）⇒ 丢了就再也拼不回来。
 *
 * ⚠️ **`toolcall_delta` 的正文（工具参数的 JSON 碎片）刻意不带走**：
 *   真正的参数走 `tool_execution_start` ⇒ 碎片对渲染毫无意义。
 *
 * @param e 映射后的事件（形状见 {@link NoiseCheckableEvent}）
 */
export function isNoValueLifecycleFrame(e: NoiseCheckableEvent): boolean {
  return (
    e.type === 'tool_event' &&
    e.payload?.kind === 'tool_lifecycle' &&
    e.payload?.data?.phase === 'toolcall_delta'
  );
}
