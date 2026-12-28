/**
 * `extensions/dispatch-report-text.ts` — v1.0.39 / plan 190 ③a：
 * **派工回报的类型 + 正文渲染**（唯一真值）。
 *
 * ## 为什么拆出来
 *
 * `dispatch-async.ts` 在 plan 190 之前已经 **875 行**（> 800 硬门禁），
 * 而 plan 190 要往里加「派工墙钟上限」的接线 ⇒ 必须先拆。
 *
 * 「回报长什么样」与「派工怎么跑」是**两件不同的事**（coding-standards §1.1）。
 *
 * ⭐ 兼容性：`dispatch-async.ts` **继续 re-export** ⇒ 既有 import 不破
 *   （`fix-43-async-dispatch-and-settlement.test.ts` / `plan145-dispatch-cross-session.test.ts` /
 *   `dispatch-report-digest.test.ts` 都从这里 import）。
 *
 * @module server/extensions/dispatch-report-text
 */

import { buildDispatchDigest, type DigestSource } from './dispatch-report-summary';
// ⭐⭐ v1.0.39 / plan 190 ④ —— 耗时归因的**人话渲染**（唯一实现）。
import { formatToolTimingSummary, type ToolTimingSummary } from './tool-timing';

/* ── 派工状态文案（唯一真值；dispatch-async / dispatch-supersede / dispatch-control 共用）── */

/**
 * ⭐⭐⭐ v1.0.36 / plan 145 —— 「这一单**被新的派工取代**」的**唯一文案源**。
 *
 * ⚠️ 为什么必须有一份：同一件事要出现在**两个地方**——
 * ① 任务列表快照的 `error`（短句，列表展示）；
 * ② 派工回报的**中止原因**（长句，CEO 与用户都要读懂「不是你按了停止」）。
 * ⇒ 两处**都从这里派生** ⇒ 不会各写一份、也不会漂移。
 */
export const SUPERSEDED_DISPATCH_ERROR = '被新派工取代（旧指令作废）';

/**
 * ⭐⭐⭐ v1.0.36 / plan 145 —— 取代时给中止原语的**如实原因**。
 *
 * ⚠️ 旧实现无条件写「用户点了停止」⇒ 真机 2026-11-23：跨会话互杀时，
 * CEO 把别人的活被停**归因成「用户按了停止」** ⇒ 得出错误结论（「连续两次
 * 都被你手动停掉了」）⇒ 又去问用户要不要重派 ⇒ 更多派工 ⇒ 继续互杀。
 */
export const SUPERSEDED_DISPATCH_REASON = '回合已被中止（被新的派工取代：旧指令作废）';

/**
 * ⭐⭐⭐ v1.0.37 / plan 156 —— 「这一单被 **CEO 主动取消**」的**唯一文案源**。
 *
 * ## 为什么必须与「被新派工取代」分开
 *
 * 两者对用户的含义完全不同：
 *
 * | 情形 | 真相 | 用户的正确动作 |
 * |---|---|---|
 * | 被新派工取代 | 旧指令**作废**，新指令接手 | 不用管 |
 * | 被 CEO 取消 | CEO 判断这是**重复**（或用户要求）⇒ 主动停掉 | 知道一下即可 |
 *
 * ⚠️ 但**归因必须同样「不唤醒 CEO」** —— 否则 CEO 会被自己的取消叫醒
 *   ⇒ 又重派一轮 ⇒ **自激循环**（真机 2026-11-23 出现过连派三次）。
 * ⇒ 取消**复用** `superseded` 标记（前端据此不唤醒），只是**文案**不同。
 */
export const CANCELLED_BY_CEO_ERROR = '已被 CEO 取消（旧指令作废）';

/** 取消时给中止原语的**如实原因**（不是「用户点了停止」）。 */
export const CANCELLED_BY_CEO_REASON = '回合已被中止（被 CEO 取消：旧指令作废）';


/** 一次派工的回报。 */
export interface DispatchReport {
  /** 本次派工的 id（可追踪）。 */
  dispatchId: string;
  /** 发起派工的 CEO 会话 key（= bus topic）。 */
  sessionKey: string;
  /** 目标员工 id。 */
  employeeId: string;
  /** 目标员工名字（展示用）。 */
  employeeName: string;
  /**
   * ⭐ v1.0.34 / plan 053 —— 员工的**任务会话** key（一单一会话）。
   *
   * ⭐ v1.0.35 / plan 128 —— 也是「全过程去哪看」的指针。
   */
  employeeSessionKey?: string;
  /** 是否成功。 */
  ok: boolean;
  /** 员工的回话（**全文**；可能为空）。 */
  reply: string;
  /**
   * ⭐⭐⭐ v1.0.35 / plan 128 —— **交给 CEO 的交接稿（结论层）**。
   *
   * ⚠️ **为什么必须有它**：`reply` 是员工的**整份过程日志**（真机实测
   * 单条可达 16.5 KB）⇒ 直接进 CEO 上下文 ⇒ ① 每轮都重读、② 同一份
   * 信息在「落盘气泡」与「唤醒 prompt」里各存一份（实测 2 份全文，
   * 占 CEO 会话上下文的 23.4%）。
   *
   * ⇒ CEO 只拿这个**几百字的结论层**；全过程落在 `fullTextPath`。
   */
  digest?: string;
  /** 摘要来源（诚实性标记：`handoff` / `head` / `truncated` / `empty`）。 */
  digestSource?: DigestSource;
  /** 过程明细的落盘路径（指针；没有则 `undefined`）。 */
  fullTextPath?: string;
  /** 失败原因。 */
  error?: string;
  /**
   * ⭐ v1.0.36 / plan 145 —— 这一单是不是「**被新的派工取代**」。
   *
   * ⚠️ 为什么要有**机器可读**的标记（而不是只靠文案）：
   *   前端拿到这条回报时**不能**唤醒 CEO ——
   *   「被取代」意味着 CEO 自己刚派了新的单，旧单的失败是**预期内**的
   *   ⇒ 若把它当成「员工失败」唤醒，CEO 会被自己的旧单叫醒 → 再派一轮
   *   → 再取代一次 ⇒ 自激循环（真机 2026-11-23 出现过连派三次）。
   */
  superseded?: boolean;
  /** 员工当时正忙 ⇒ 这一单是**排队**执行的（不是立刻跑的）。 */
  queued?: boolean;
  /** 从派工到回报的耗时（毫秒）。 */
  durationMs: number;
  /**
   * ⭐⭐ v1.0.39 / plan 190 ④ —— **耗时归因**（时间花在哪个工具上）。
   *
   * ⚠️ 为什么必须进回报：真机派工 `b66a95b4` 跑了 83 分钟、powershell 占 4290 秒
   *   ⇒ 只给「用了 83 分钟」⇒ CEO 不知道该「缩小范围」还是「换做法」。
   */
  timing?: ToolTimingSummary;
  /** 回报时刻（ISO）。 */
  at: string;
}

/**
 * ⭐ 回报正文的**唯一渲染**（实时事件与落库文本共用这一份 ⇒ 不会漂移）。
 *
 * ⭐⭐⭐ v1.0.35 / plan 128 —— **这里只给「交接稿」，绝不给过程日志全文**。
 *
 * ## 为什么这一行是整个问题的**总闸**
 *
 * 回报正文有**三条通道**，但它们全部经过这个函数：
 *
 * | 通道 | 落点 | 进 LLM 上下文？ |
 * |---|---|---|
 * | ① bus 事件 `dispatch.completed` | 前端气泡 | 否（UI 渲染） |
 * | ② `appendSessionCustomMessage('dispatch-report')` | CEO 会话 JSONL | **是**（SDK 映射成 `role='user'`） |
 * | ③ `buildWakePrompt` 的 `notice.text` | 唤醒 prompt（user 消息） | **是** |
 *
 * ⇒ **在这里瘦身 = 一次性把三条通道全瘦身**（单一机制原则）。
 *
 * ## 兜底：没有 `digest` 时**现场算**
 *
 * ⚠️ 为什么不能直接用 `report.reply`：那等于把全文放回去（= 原 bug）。
 * ⇒ 这里现场调 `buildDispatchDigest()` ⇒ **任何调用方都拿不到全文**。
 */
export function renderDispatchReportText(report: DispatchReport): string {
  const who = report.employeeName?.trim() || report.employeeId;
  // ⭐⭐ v1.0.39 / plan 190 ④ —— **耗时归因小节**（时间花在哪个工具上）。
  //
  // ⚠️ 为什么加在**正文之后**而不是塞进摘要：归因是**附录**（结论层不必带），
  //   但 CEO 与用户都要能当场看到「为什么这么久」⇒ 追加，不替换。
  const timing = formatToolTimingSummary(report.timing);
  const withTiming = (text: string): string => (timing ? `${text}\n${timing}` : text);
  if (!report.ok) {
    // ⭐ v1.0.36 / plan 145 —— 「被取代」**不是失败** ⇒ 状态词单列。
    //   （旧文案一律写「失败」⇒ CEO 分不出「员工没干成」与「这单被接管了」
    //     ⇒ 真机上把它归因成「用户按了停止」⇒ 错误决策。）
    if (report.superseded) {
      return withTiming(
        `【员工回报 · ${who} · 已被取代】${report.error?.trim() || SUPERSEDED_DISPATCH_ERROR}`,
      );
    }
    return withTiming(`【员工回报 · ${who} · 失败】${report.error?.trim() || '未知错误'}`);
  }
  const body = (
    report.digest ??
    buildDispatchDigest({
      reply: report.reply ?? '',
      ...(report.employeeSessionKey ? { employeeSessionKey: report.employeeSessionKey } : {}),
      ...(report.fullTextPath ? { fullTextPath: report.fullTextPath } : {}),
    }).digest
  ).trim();
  if (!body) {
    return withTiming(`【员工回报 · ${who}】任务已完成，但对方没有回话内容。`);
  }
  return withTiming(`【员工回报 · ${who}】${body}`);
}
