/**
 * `services/chat/dispatchWake.ts` —— **派工回报 ⇒ 唤醒老板会话**的判据（纯逻辑）。
 *
 * ⭐ v1.0.34 / plan 112。
 *
 * ## 为什么要这个模块（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派了两次工，
 * 两次员工会话都「执行了很长时间也没有结果」。取证
 * `~/ClawDao/sessions/ceo/ceo-1794450275323-10.jsonl`：
 *
 * | 时刻(CST) | 事件 |
 * |---|---|
 * | 11:23:20 | CEO 派工给 Jobs ⇒ 派工工具**立刻返回**（异步派工，fix-43） |
 * | 11:24:01 | **CEO 回合结束**（最后一句「已派工…他正在执行」） |
 * | 11:24–12:22 | Jobs 干活（ASR + EDL + 脚本，59 分钟） |
 * | 12:22:24 | 派工回报**写进 CEO 会话**（红色气泡「【员工回报·Jobs·失败】」） |
 * | **12:22→17:28** | ⛔ **老板页静止 5 小时 4 分钟** |
 * | 17:28:18 | 用户手动发消息 ⇒ CEO 才醒过来（读到 12:22 的**陈旧**回报） |
 *
 * ## ⭐ 根因：派工回报**只写气泡，从不唤醒回合**
 *
 * `startAsyncDispatch()`（fix-43）的回报只走两条通道：
 *
 * 1. `publish()` → bus `dispatch.completed` → 前端 `handleDispatchCompletedEvent`
 *    → `deliverSessionNotice` → `addCeoMessageToSession`（**只加一个气泡**）；
 * 2. `persist()` → `appendSessionCustomMessage`（**只追加一行 JSONL**）。
 *
 * ⇒ **两条通道都不发起新的 CEO 回合** ⇒ CEO 回合在派工那一刻就结束了
 * ⇒ 回报到了也没人接 ⇒ 用户只能靠手动戳。
 *
 * ⛔ 注意：plan 109 解决的是「回报**回对会话**」（不再串到别的会话），
 * **没有**解决「回报**唤醒会话**」—— 本模块补的就是这一层。
 *
 * ## 为什么不做成「侧写自己续跑」
 *
 * 侧写起回合 ⇒ 前端的 Redux 拿不到这一轮的消息（前端的消息是它自己
 * `dispatch(addUserMessage)` / `addCeoMessage` 写的）⇒ 用户看不到 CEO 的回复
 * ⇒ 除非再加一条「侧写回合 ⇒ 前端补渲染」的通道 ⇒ 改动面更大、风险更高。
 *
 * ⇒ **由前端发起续跑**：复用现成的 `useCeoChat` 回合机制
 * （占位气泡 / 实时步骤 / 注册表 / 停止按钮 / 失败渲染全都现成）。
 *
 * @module services/chat/dispatchWake
 */

/** 一条「待唤醒」的派工回报。 */
export interface DispatchReportNotice {
  /** 派工 id（幂等键：同一单只唤醒一次）。 */
  dispatchId: string;
  /** 回报该落到哪个会话（= 发起派工的那个会话）。 */
  sessionId: string;
  /** 员工是否成功完成。 */
  ok: boolean;
  /** 员工名字。 */
  employeeName: string;
  /** 回报正文（sidecar 渲染好的「【员工回报 · X】…」）。 */
  text: string;
  /**
   * ⭐ v1.0.35 / plan 128 —— 过程明细的**落盘路径**（指针）。
   *
   * ⚠️ `text` 现在是**交接稿（结论层）**，不是员工的整份过程日志 ⇒
   * CEO 需要细节时读这个文件 ⇒ 细节**不进 LLM 上下文**。
   */
  fullTextPath?: string;
  /**
   * ⭐ v1.0.36 / plan 145 —— 这一单是不是「**被新的派工取代**」。
   *
   * ⚠️ 「被取代」**不唤醒** CEO：那是 CEO 自己刚派了新单的**预期结果**
   *   ⇒ 唤醒它 = CEO 被自己的旧单叫醒 → 再派一轮 → 再取代 ⇒ 自激循环。
   *   ⇒ 但这条回报**照常显示**（用户要看见「这单被接管了」）。
   */
  superseded?: boolean;
  /** 回报时刻（毫秒）。 */
  at: number;
}

/**
 * ⭐ **自动续跑链**的最大长度。
 *
 * ## 为什么要有上限（不自激）
 *
 * 唤醒后 CEO 可能**再派工** ⇒ 新回报 ⇒ 又唤醒 ⇒ ……
 * ⇒ 没有上限时，一条坏任务能让 CEO **无限循环派工**，
 * 而每一次派工都烧一次账户额度（真机：Jobs 一个回合 332 次调用 /
 * **2.34M tokens**）。
 *
 * ⇒ 连续自动续跑超过上限 ⇒ **停下来**，把决定权交回用户
 * （会话里已经有回报气泡 + 一句「已连续自动续跑 N 次，暂停自动唤醒」）。
 *
 * ⭐ 用户**手动发言**会把链深重置（人的介入 = 新的一轮授权）。
 */
export const MAX_AUTO_WAKE_CHAIN = 3;

/**
 * ⭐⭐ v1.0.36 / plan 146 —— 唤醒消息的**稳定标记**（写与读必须是同一份格式）。
 *
 * ## 为什么需要它
 *
 * 唤醒消息是**用户角色**的消息（CEO 的回合只认「用户消息」这一种输入通道）⇒
 * 以前它就长成一条**右对齐、用用户身份渲染**的气泡 ⇒ 用户看着像「有人给 CEO
 * 下了一道指令」（真机反馈 2026-11-23：「感觉员工重新发了一条指令让 CEO 执行」）。
 *
 * ⇒ 现在：它带这个**前缀** ⇒ ① 前端渲染成一条**居中的系统细条**（不冒充用户）；
 *   ② **重载后**从 JSONL 重建消息时也能认出来（否则刷新一次就又变回用户气泡）。
 *
 * ⚠️ 格式只有这一份（`buildWakePrompt` 写、`parseWakeNotice` 读）⇒ 别在别处再写一遍。
 */
export const WAKE_NOTICE_PREFIX = '【派工结果回流 · 自动续跑】';

/** 「你派给 X 的任务已完成」那一行（`parseWakeNotice` 靠它取回员工名与结果）。 */
const WAKE_TASK_LINE = /^你派给\s+(.+?)\s*的任务(已完成|失败)/m;

/** 一条唤醒消息携带的**系统提示**信息（渲染细条用）。 */
export interface WakeNoticeInfo {
  kind: 'dispatch-wake';
  /** 员工名。 */
  employeeName: string;
  /** 结果（已完成 / 失败）。 */
  verdict: '已完成' | '失败';
}

/**
 * ⭐ v1.0.36 / plan 146 —— 认出「这条消息是唤醒回流」并取回它的元信息。
 *
 * ⚠️ **不是**唤醒消息 ⇒ 返回 `null`（普通用户消息绝不能被误判成系统提示）。
 *
 * @param text 消息正文。
 */
export function parseWakeNotice(text: string | null | undefined): WakeNoticeInfo | null {
  if (!text) return null;
  if (!text.startsWith(WAKE_NOTICE_PREFIX)) return null;
  const m = WAKE_TASK_LINE.exec(text);
  if (!m) return null;
  return {
    kind: 'dispatch-wake',
    employeeName: m[1].trim(),
    verdict: m[2] as '已完成' | '失败',
  };
}

/**
 * ⭐ 唤醒正文 —— 作为**用户消息**投进 CEO 会话。
 *
 * ⚠️ 为什么用「用户消息」而不是「系统注入」：
 * CEO 的回合只认「用户消息」这一种输入通道（`session.prompt(text)`），
 * 任何其它注入方式都会被当成旁路信息而被忽略。
 *
 * ⭐⭐ v1.0.35 / plan 128 —— **必须带的是「结论」，不是「过程」**：
 * 旧口径是「必须把回报原文带上」（原文 = 员工的整份过程日志）⇒
 * 真机实测：单条 16.5 KB，且在 CEO 上下文里存**两份**（落盘气泡 + 本条唤醒消息）
 * ⇒ 占 CEO 会话上下文的 23.4%，且**每一轮都要重读**。
 *
 * ⇒ 现在带的是 sidecar 渲染好的**交接稿（结论层）**（几百字）⇒
 * CEO 照样能判断「做了什么 / 验没验过 / 产物在哪」，
 * 细节留在**全文文件**里（不在上下文里）。
 *
 * ⭐⭐⭐ v1.0.36 / plan 146 —— **口吻**从「系统把你叫醒」改成「这是你派出去的那个
 * 任务的回执」：
 * 旧口吻（「这是系统在你等待期间收到的派工回报，自动把你叫醒。请据此继续推进：」）
 * 在 LLM 侧读起来就是**一条新指令** ⇒ CEO 会当成用户的新请求重新起一段，
 * 而不是「接着自己刚才那件事往下做」。
 */
export function buildWakePrompt(notice: DispatchReportNotice): string {
  const who = notice.employeeName?.trim() || '员工';
  const verdict = notice.ok ? '已完成' : '失败';
  return [
    WAKE_NOTICE_PREFIX,
    `你派给 ${who} 的任务${verdict}。`,
    '',
    notice.text,
    '',
    '（这是你派出去的那个任务的**回执**，不是新指令 ⇒ 顺着它继续推进：',
    ' 失败 ⇒ 判断是重派、换人还是自己接手；成功 ⇒ 收尾并把结论汇报给用户。',
    ' 不要再重复已经完成的步骤。）',
    ...(notice.fullTextPath ? [`（过程明细全文：${notice.fullTextPath}）`] : []),
    '⭐ 上面是员工的**交接稿**（结论层），不是过程日志：',
    '  · **不要**复述过程日志（那是给用户看的原始记录，不该再抄一遍）；',
    '  · 汇报给用户时**控制在几句话**（做了什么 + 验没验过 + 产物在哪）；',
    '  · 确实需要细节时再去读上面给的全文路径（读到的内容别再整段抄进上下文）。',
  ].join('\n');
}

/** 唤醒判据的结果。 */
export interface AutoWakeDecision {
  /** 是否唤醒。 */
  wake: boolean;
  /** 不唤醒的原因（用于日志与守卫断言）。 */
  reason:
    | 'ok'
    | 'no-pending-report'
    | 'session-busy'
    | 'chain-exhausted'
    | 'no-session';
}

/**
 * ⭐ **该不该唤醒**（纯函数 ⇒ 可单测、可做 ABAB 变异）。
 *
 * @param opts.hasPendingReport 有没有待处理的派工回报。
 * @param opts.sessionBusy       该会话当前是否在跑。
 * @param opts.chainDepth        该会话已经连续自动续跑了几次。
 * @param opts.sessionId         目标会话 id（空 ⇒ 不唤醒）。
 * @param opts.maxChain          链深上限（默认 {@link MAX_AUTO_WAKE_CHAIN}）。
 */
export function decideAutoWake(opts: {
  hasPendingReport: boolean;
  sessionBusy: boolean;
  chainDepth: number;
  sessionId?: string | null;
  maxChain?: number;
}): AutoWakeDecision {
  if (!opts.sessionId) return { wake: false, reason: 'no-session' };
  if (!opts.hasPendingReport) return { wake: false, reason: 'no-pending-report' };
  // ⭐ 会话在跑 ⇒ **不打断**（打断会杀掉用户正在看的那一轮）⇒
  //   回报留在 pending 里，等这一轮结束再唤醒（effect 依赖 isProcessing ⇒ 会重跑）。
  if (opts.sessionBusy) return { wake: false, reason: 'session-busy' };
  const maxChain = opts.maxChain ?? MAX_AUTO_WAKE_CHAIN;
  if (opts.chainDepth >= maxChain) return { wake: false, reason: 'chain-exhausted' };
  return { wake: true, reason: 'ok' };
}

/* ──────────────────────────────────────────────────────────────────────
 * ⭐ v1.0.36 / plan 145 —— 「该唤醒哪些会话」的**批量**判据（纯函数）
 * ──────────────────────────────────────────────────────────────────── */

/** 一次唤醒的「目标」：一条待唤醒回报 + 它的判定结果。 */
export interface AutoWakeTarget {
  /** 目标会话 id（= 发起派工的那个会话；空 ⇒ 该条判为 `no-session`）。 */
  sessionId: string;
  /** 那条待唤醒的回报。 */
  notice: DispatchReportNotice;
  /** 判定结果（`wake:false` ⇒ 跳过，理由在 `decision.reason`）。 */
  decision: AutoWakeDecision;
}

/**
 * ⭐⭐ **把「一堆待唤醒回报」判成「该唤醒哪些会话」**（纯函数 ⇒ 可单测、可变异）。
 *
 * ## 为什么需要它（2026-11-23 真机取证）
 *
 * 旧唤醒逻辑长在 hook 里：
 *
 * ```ts
 * const pending = selectPendingDispatchReport(state, activeSessionId); // ← 只看当前会话
 * if (!pending) return;
 * const busy = isTurnProcessing(turnStateRef.current, activeSessionId); // ← 也只看当前会话
 * ```
 *
 * ⇒ 派工回报落在**别的会话**时，这条路径**永远读不到它**
 * ⇒ 用户只能**手动点一下那个会话**才醒（真机：回报到达后 10~36 秒才动
 *   —— 那段延迟正是人点会话的时间；真·自动唤醒是毫秒级）。
 *
 * ## 现在的口径
 *
 * - **遍历全部会话**的待唤醒回报（不是只当前会话）；
 * - 每条按**它自己的会话**判「在跑吗」「链深几层」；
 * - 判据**只有一份**（{@link decideAutoWake}）—— 本函数不新增第二套判据。
 *
 * @param notices 待唤醒的回报（**任意顺序、任意会话**）。
 * @param ctx.isSessionBusy 该会话当前是否在跑（**按会话**判）。
 * @param ctx.chainDepthOf  该会话已连续自动续跑了几次（**按会话**取）。
 */
export function planAutoWakeTargets(
  notices: readonly DispatchReportNotice[],
  ctx: {
    isSessionBusy(sessionId: string): boolean;
    chainDepthOf(sessionId: string): number;
    maxChain?: number;
  },
): AutoWakeTarget[] {
  const out: AutoWakeTarget[] = [];
  for (const notice of notices ?? []) {
    const sid = notice?.sessionId ?? '';
    const decision = decideAutoWake({
      hasPendingReport: true,
      // ⭐ 「这个会话在跑吗」必须按**它自己**判 —— 用别的会话的状态去判，
      //   会把「别的会话正在跑」误当成「这个会话在跑」⇒ 永远跳过。
      sessionBusy: sid ? ctx.isSessionBusy(sid) : false,
      // ⭐ 链深同理：按**它自己**的会话取，否则 A 会话超限会把 B 会话也压住。
      chainDepth: sid ? ctx.chainDepthOf(sid) : 0,
      sessionId: sid,
      maxChain: ctx.maxChain,
    });
    out.push({ sessionId: sid, notice, decision });
  }
  return out;
}
