/**
 * dispatch-supersede.ts —— v1.0.36 / plan 145：**重派 ⇒ 只取代「同一个会话」的那一单**。
 *
 * ## 用户诉求（2026-11-06，原话 · plan 093）
 *
 * > 「你在重新派工的时候，要检查前面的任务是否还在执行，如果还在执行，
 * > 是否要终止前面的任务，这里的情况是，前面的任务在执行且应该先终止，
 * > 但是你重新派工当做新任务（重新开启了一个新员工会话），导致浪费」
 *
 * ## 真机证据（plan 093 · 同一台机器上两单并行 51 分钟）
 *
 * ```
 * 6a1ecba6  started 04:01:33  →  done    04:58:09   （员工会话 f2367597）
 * d32e7d7c  started 04:01:33  →  failed  04:53:02   （员工会话 f5d5d37e）
 * ```
 *
 * ## ⭐⭐⭐ v1.0.36 / plan 145 —— 「上一单」必须是**同一个会话**的那一单
 *
 * ### 现场（用户 2026-11-23：「同时开启两个 CEO 会话…频繁导致另一个正在执行的派工任务停止」）
 *
 * `~/.clawdao/dispatches.jsonl`（同一员工 `Zuckerberg`）：
 *
 * ```
 * b3b1b35e  发起会话 A（…-1795428185964-8）  10:03:24.241 → 10:03:54.046 失败
 * 951f9569  发起会话 B（…-1795425882848-4）  10:03:54.050 ← 与上一条 endedAt 相差 4ms
 * 1c1a0958  发起会话 A                        10:04:23.653 ← 与 951f9569 的 endedAt 相差 1ms
 * ```
 *
 * ⇒ **A 会话的新派工，正好落在 B 会话那一单被杀的瞬间** ⇒ 凶手是**另一个会话的新派工**。
 *
 * ### 病根：判据里**没有「这一单是谁发起的」**
 *
 * 旧判据只有「**同一个员工** + running」⇒ 任何会话给同一员工派工，
 * 都会把**别人**正在跑的那一单停掉 ⇒ 两个会话**互相杀**，还能杀成环。
 *
 * ⚠️ 与**并发上限**自相矛盾：`dispatch-to-employee.ts` 的并发闸门
 *   明确允许 `member = 2` 并发 ⇒ 语义上**允许**同一员工同时跑两单
 *   ⇒ 而本模块强制「同一员工同时只能跑一单」⇒ **两套机制打架**
 *   （单一机制原则，coding-standards §10）。
 *
 * ### 修法
 *
 * 「取代」的作用域 = **同一个发起会话**（`originSessionKey`）：
 *
 * - 同一会话重派 ⇒ 仍然先停上一单（**plan 093 的原诉求不变**）；
 * - 别的会话的活 ⇒ **一律不动**（那是**另一件事**）。
 *
 * ⚠️ `originSessionKey` 为空 ⇒ **不取代任何单**
 *   （宁可两单并行，也**不误杀**别人的活 —— 真机已经证明误杀的代价）。
 *
 * ## ⭐⭐⭐ v1.0.37 / plan 147 —— 「快照说 done」**不等于**「员工不跑了」
 *
 * ### 现场（用户 2026-11-24：「相同的任务，重复派工，如果前面的派工还在运行，
 * 也不会被停止」）
 *
 * 会话 `clawdao:ceo:ceo-1795474022316-3`（「请帮我发布应用：ClawDao，版本：1.0.36」）：
 *
 * ```
 * 派工 #1  06:48:02 起   员工会话 ba5bb91f
 *          06:53:57  员工回了一份「卡住待拍板」的结论 ⇒ 派工快照标 done
 *          ⚠️ 06:56:06 该员工会话**又被驱动了一轮**（ask_user_question 的答案
 *             作为新一轮 user 消息投进同一个会话）⇒ 员工接着干
 *          06:58:58 员工才真正结束
 * 派工 #2  06:57:31 起   员工会话 d533108a   ← **与 #1 重叠 87 秒**
 * ```
 *
 * ⇒ 两个员工会话**同时**在发布同一个版本：都在改 `RELEASE-NOTES-1.0.36.md`、
 * 都在登记资产、都在写发布报告 ⇒ `version create` 返回 400、notes 被两个写入者
 * 互相覆盖 —— **员工自己都发现了**（「notes 有另一个写入者」）。
 *
 * ### 病根：取代判据**只认快照的 status**
 *
 * 旧判据是 `status === 'running'` ⇒ 派工 #1 在 06:53:57 快照变 `done`
 * ⇒ 06:57:31 的重派**看不到它** ⇒ **没停** ⇒ 两单并行。
 *
 * ⚠️ 快照的 `status` 绑定的是 `promptEmployee()` 的**那一个回合**，
 *   而**员工会话可以在回报之后被继续驱动**（答案回流 / 用户追问）⇒
 *   「快照 done」≠「员工不跑了」。
 *
 * ### 修法：判据加一维 —— **员工会话此刻有没有在跑的回合**
 *
 * `isSessionBusy(employeeSessionKey)`（`pi-runtime.hasActivePrompt`）是
 * **运行时事实**；快照 `status` 是**记录** ⇒ 两者取「或」。
 *
 * ⚠️ 派工任务会话是**一单一会话**（fix-53，每次派工新开一个 uuid 会话）
 *   ⇒ `employeeSessionKey` 精确对应「那一单」⇒ 不会误伤别的会话。
 *
 * ## 机制
 *
 * - 「一单一会话」（fix-53）⇒ 每次派工都**新开**一个员工会话 ⇒ 旧的
 *   那个**不会**自己结束 ⇒ 必须**显式**终止。
 * - 终止原语：`cancelActivePrompt(employeeSessionKey, reason?)`
 *   （`pi-runtime.ts` —— 先结算 → 再 abort → bash 子进程先杀）。
 * - ⚠️ 异步派工刻意**不透传**上游 signal ⇒ 不能靠 CEO 回合结束来顺带
 *   停掉它 ⇒ 只能显式调。
 * - ⭐ v1.0.36 / plan 145 —— 终止时**带上如实原因**
 *   （「被新的派工取代」而不是「用户点了停止」）⇒ CEO 与用户都不会误判。
 *
 * @module server/extensions/dispatch-supersede
 */

import { SUPERSEDED_DISPATCH_ERROR, SUPERSEDED_DISPATCH_REASON } from './dispatch-async';
// ⭐ plan 155 —— 路径比较的**唯一真值**在 `employee-roster.samePath`
//   （单一机制原则，coding-standards §10 ⇒ 不在这里另写一份）。
import { samePath } from './employee-roster';
// ⭐⭐⭐ v1.0.39 / plan 177 —— 「是不是同一件活」的唯一真值（见该文件头）。
import { isSameTaskFingerprint } from './dispatch-task-identity';

export interface DispatchSupersedeDeps {
  /** 终止某个会话上正在跑的回合（`pi-runtime.cancelActivePrompt`）。 */
  cancelActivePrompt?: (sessionKey: string, reason?: string) => Promise<boolean>;
  /** 该员工**当前仍在跑**的派工快照（`dispatch-async.listActiveDispatches`）。 */
  listActiveDispatches?: () => Array<{
    dispatchId: string;
    /** 发起派工的会话（CEO topic）—— ⭐ plan 145：跨会话隔离的判据。 */
    sessionKey?: string;
    employeeId: string;
    employeeSessionKey?: string;
    status: string;
    taskTitle?: string;
    /** ⭐ plan 147 —— 失败原因（用来排除「已经被取代过」的旧单）。 */
    error?: string;
    /** ⭐ plan 155 —— 这一单干的**应用**（跨会话「重复派工」判据用）。 */
    projectPath?: string;
    /** ⭐ plan 155 —— 这一单**实际的工作目录**（cwd）。 */
    cwd?: string;
    /** 起始时刻（ISO）。 */
    startedAt?: string;
    /**
     * ⭐⭐⭐ v1.0.39 / plan 177 —— 这一单**任务正文的指纹**。
     *
     * ⚠️ 老快照没有这个字段 ⇒ 判据不可得 ⇒ **不取代**（宁可并行也不误杀）。
     */
    taskFingerprint?: string;
  }>;
  /** 把一条派工标记为「被新派工取代」（落盘 + 内存）。 */
  supersedeDispatch?: (dispatchId: string, supersededBy: string) => void;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 147 —— 这个会话**此刻有没有在跑的回合**。
   *
   * 注入 `pi-runtime.hasActivePrompt` ⇒ 运行时事实（不是快照记录）。
   *
   * ⚠️ 为什么必须有它：快照的 `status` 绑定的是 `promptEmployee()` 的**那一回合**，
   *   而员工会话**可以在回报之后被继续驱动**（答案回流 / 用户追问）
   *   ⇒ 「快照 done」≠「员工不跑了」（真机 2026-11-24：两个员工会话
   *   同时在发布同一个版本，87 秒重叠 ⇒ notes 被两个写入者互相覆盖）。
   *
   * 不给 ⇒ 退回旧行为（只看 `status === 'running'`）⇒ 复现该 Bug。
   */
  isSessionBusy?: (sessionKey: string) => boolean;

  /**
   * ⭐⭐⭐ v1.0.37 / plan 147 —— **提前释放这一单的并发槽位**。
   *
   * 为什么需要：被取代的单**马上要退场**（正在被 abort）⇒ 它不该再占着
   * 并发额度 ⇒ 否则「重派」会被**自己刚停掉的那一单**卡在并发闸门上
   * （cap=1 的员工以前直接被 `CONCURRENCY_LIMIT_REACHED` 拒掉）。
   *
   * ⚠️ 必须**按 dispatchId 释放**（幂等）—— 它自己的 `onSettled` 之后还会
   *   再释放一次 ⇒ 纯计数会被释放两次 ⇒ 别的在途单被「白吃」一个槽位。
   */
  releaseSlot?: (employeeId: string, dispatchId: string) => void;

  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— 取消一个**还在排队**（没启动）的单。
   *
   * 排队中的单**没有活跃回合** ⇒ `cancelActivePrompt` 对它无能为力
   * ⇒ 必须从队列里摘掉（否则它会在有空位时被启动 ⇒ 「已取消」的单又活了）。
   */
  cancelQueued?: (dispatchId: string) => boolean;
}

export interface SupersededDispatch {
  dispatchId: string;
  taskTitle?: string;
  employeeSessionKey: string;
  /** ⭐ plan 147 —— 占槽的员工 id（= 快照里的 employeeId）。 */
  employeeId: string;
  /**
   * ⭐ plan 147 —— 这一单当时**是不是还占着并发槽位**。
   *
   * 快照 `status === 'running'` ⇒ 它还占着（还没结算）⇒ 提前释放才有意义；
   * 快照已经 `done` ⇒ 槽位早就释放了 ⇒ 再释放一次是**错的**（会吃别人的额度）。
   */
  heldSlot: boolean;
}

/** 取代一单时的**选项**（⭐ plan 145：作用域收窄到「同一个发起会话」）。 */
export interface SupersedeOptions {
  /** 新一单的 id（写进旧单的 `supersededBy`）。 */
  nextDispatchId?: string;
  /**
   * ⭐ 发起本次派工的会话 key（CEO topic）。
   *
   * ⚠️ **不给 ⇒ 不取代任何单**（见文件头「修法」）。
   */
  originSessionKey?: string;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 155 —— **新一单的工作目录集合**。
   *
   * = 发起会话的 `cwd` + 它绑定的应用路径。
   *
   * 为什么需要：跨会话的「重复派工」判据必须能回答
   * **「这两单是不是在同一片目录上干活」** ——
   * 只有「同员工」不够（plan 145 的真机互杀现场：同员工、不同项目），
   * 只有「同目录」也不够（那会误杀别的会话的活）。
   */
  originPaths?: readonly string[];
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— **新一单任务正文的指纹**（`taskFingerprint()`）。
   *
   * 只有它与旧单的指纹**相等**时，旧单才会被当作「同一件活」停掉。
   * 不给 / 为空 ⇒ **不取代任何单**（判据不可得 ⇒ 宁可并行也不误杀）。
   */
  taskFingerprint?: string;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— CEO **显式指定**要取代的旧单 id。
   *
   * 用户 2026-12-09 拍板：「文本完全相同才停 + CEO 可显式指定取代」。
   * ⇒ 语义上重复、但文本被改写过的活，由 CEO 用 `list_running_tasks` 查到 id
   *   再显式传进来（不必先 `cancel_running_task` 再派，避免中间态）。
   *
   * ⚠️ 仍然受「同员工 + 还在跑 + 没被取代过」约束 —— 显式指定**不是**万能钥匙。
   */
  supersedesDispatchIds?: readonly string[];
}

/** 被取代的派工快照（判据用的最小形状）。 */
export interface SupersedeCandidate {
  dispatchId: string;
  sessionKey?: string;
  employeeId: string;
  employeeSessionKey?: string;
  status: string;
  taskTitle?: string;
  /** 快照里的失败原因（用来排除「已经被取代过」的旧单）。 */
  error?: string;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单干的**应用**（路径）。
   *
   * ⭐ 为什么必须有：跨会话「重复派工」判据要比较**工作目录**
   *   （plan 145 的真机互杀现场：同员工、**不同项目** ⇒ 不该杀）。
   */
  projectPath?: string;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单**实际的工作目录**（cwd）。
   *
   * ⚠️ `projectPath` 是「cwd 反查到的应用」，cwd 不是已登记应用时它为空
   *   ⇒ 再补一个 cwd 本身 ⇒ 判据更准。
   */
  cwd?: string;
  /** 起始时刻（ISO）—— 「谁更早」用。 */
  startedAt?: string;
  /** ⭐⭐⭐ v1.0.39 / plan 177 —— 这一单任务正文的指纹（老数据为空）。 */
  taskFingerprint?: string;
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— **任务身份**（「这一单是不是同一件活」）。
 *
 * 两种来源（任一命中即可）：
 * ① CEO **显式指定**的 dispatchId；
 * ② 任务正文**指纹相等**（归一后逐字相同 ⇒ 确定性，零误杀）。
 *
 * ⚠️ 两者都不可得 ⇒ **不是同一件活** ⇒ 不取代。
 */
export interface TaskIdentity {
  /** 新一单任务正文的指纹。 */
  taskFingerprint?: string;
  /** CEO 显式指定要取代的旧单 id。 */
  supersedesDispatchIds?: readonly string[];
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— 旧单与新单是不是**同一件活**（纯函数）。
 *
 * ## 为什么必须是「相等」而不是「相似」
 *
 * plan 155 实测：同一件活的 Jaccard ∈ [0.060, 0.178]、不同的活 ∈ [0.050, 0.338]
 * ⇒ **区间完全重叠** ⇒ 任何相似度阈值都必然误杀或漏判。
 * 而真机 2026-12-09 的三连杀证明：**误杀的代价**（前面几单白干）远大于
 * 漏判的代价（多烧一次 token，且 CEO 手里有 `cancel_running_task`）。
 */
export function isSameTaskDispatch(
  dispatch: Pick<SupersedeCandidate, 'dispatchId' | 'taskFingerprint'>,
  identity: TaskIdentity = {},
): boolean {
  const explicit = (identity.supersedesDispatchIds ?? []).some(
    (id) => typeof id === 'string' && id.trim() !== '' && id === dispatch.dispatchId,
  );
  if (explicit) return true;
  return isSameTaskFingerprint(dispatch.taskFingerprint, identity.taskFingerprint);
}

/**
 * 这一单**此刻还算不算在跑**（快照 running / queued **或** 员工会话仍有活跃回合）。
 *
 * ⭐ plan 147：快照 `status` 绑定的是 `promptEmployee()` 的那一回合，
 *   员工会话可以在回报之后被继续驱动 ⇒ 「快照 done」≠「员工不跑了」。
 * ⭐ plan 177：`queued`（排队中、还没启动）也算「在跑」—— 它是**在途**的活，
 *   同一件活重派时该把它从队列里摘掉。
 */
function isStillActive(
  dispatch: SupersedeCandidate,
  isSessionBusy?: (sessionKey: string) => boolean,
): boolean {
  if (dispatch.status === 'running' || dispatch.status === 'queued') return true;
  return !!dispatch.employeeSessionKey && isSessionBusy?.(dispatch.employeeSessionKey) === true;
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 155 —— **跨会话「重复派工」的判据上下文**。
 */
export interface CrossSessionDuplicateContext {
  /** 新一单的工作目录集合（`SupersedeOptions.originPaths`）。 */
  originPaths?: readonly string[];
  /** 某个会话**此刻有没有在跑的回合**（`pi-runtime.hasActivePrompt`）。 */
  isSessionBusy?: (sessionKey: string) => boolean;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— **任务身份**。
   *
   * ⚠️ plan 155 的四条判据**全都不看任务内容** ⇒ 真机 2026-12-09 连续误杀 3 单
   *   （同员工 + 同目录 + 旧会话已闲 ⇒ 任何新活都会顶掉旧活）。
   *   ⇒ 现在**必须**同时命中「同一件活」才允许跨会话取代。
   */
  identity?: TaskIdentity;
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 155 —— **新一单的工作目录集合**（判据用的唯一入参形状）。
 *
 * = 发起会话的 `cwd`（用户选的应用）+ 它**绑定**的应用路径。
 *
 * ⚠️ 两个都取：CEO 会话可能「选了 A 应用但绑定了 B 应用」
 *   （`session-projects.json` 与当前 cwd 可以不一致）⇒ 少取一个就会漏判。
 */
export function originWorkingRoots(
  sessionCtx:
    | { cwd?: string | undefined; project?: { projectPath?: string } | null }
    | null
    | undefined,
): string[] {
  return [
    sessionCtx?.cwd,
    sessionCtx?.project?.projectPath,
  ].filter((p): p is string => typeof p === 'string' && p.trim() !== '');
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 155 —— **跨会话的「重复派工」**（纯函数，可行为级断言）。
 *
 * ## 现场（2026-11-27 真机取证，用户原话：「有两个是重复的，
 * ## 但是 CEO 并没有将它重复派工的任务去终止一个」）
 *
 * ```
 * 10:23:19  派工 8600f6b2  CEO 会话 …-1795742869000-20  Zuckerberg  limschain-agent
 * 10:23:53  ⭐ 用户**在另一个会话**把同一段诉求**又发了一遍**（逐字相同）
 * 10:24:37  派工 7e77bcbb   CEO 会话 …-1795746169849-25  Zuckerberg  limschain-agent
 *           ⇒ 第 1/2/3/4 批（同一件活，拆批执行）全部落在会话 -25
 * 10:59     ⚠️ 8600f6b2 **仍在跑** ⇒ 同一件活同时有**两个**员工会话在写
 *           同一片目录（真机：两个 `docker build` 同时跑在同一个仓库）
 * ```
 *
 * ## 病根
 *
 * plan 145（2026-11-23）把「取代」的作用域收窄到**同一个发起会话**，
 * 起因是「两个 CEO 会话互相把对方的在途派工杀掉」。
 * ⇒ **跨会话的重复派工，从来没有任何机制会停它** ⇒ 功能缺口。
 *
 * ## 判据（**五条全中**才跨会话取代）
 *
 * 1. **同一个员工** —— 别的员工的单不受影响；
 * 2. **同一个工作目录** —— ⭐ plan 145 的真机互杀现场是
 *    `limschain-agent` × `livewall-agent`（**目录不同**）⇒ 天然不命中；
 * 3. **旧单此刻还在跑** —— 快照 `running`/`queued` 或该员工会话仍有活跃回合
 *    （plan 147 的判据，沿用）；
 * 4. ⭐⭐⭐ **旧单的发起会话此刻「闲着」** ——
 *    **用户已经换会话重问了** ⇒ 旧会话那一单是**遗留** ⇒ 该停；
 *    而旧会话**还在跑** ⇒ 它是**并行的另一件活** ⇒ **不碰**
 *    （这正是 plan 145「别杀别的会话的活」那条教训）。
 * 5. ⭐⭐⭐ **同一件活**（plan 177 新增）—— 指纹相等 **或** CEO 显式指定。
 *    ⚠️ 缺这一条就是 2026-12-09 的三连杀：同员工 + 同目录 + 旧会话已闲，
 *    于是**任何**新活都会把旧活顶掉。
 *
 * ## 为什么不用「任务文本相似度」
 *
 * ⭐ 真机实测（2026-11-27，10 组真实配对，见 plan 155 的取证脚本）：
 * 同一件活的配对 Jaccard ∈ [0.060, 0.178]，
 * 不同活的配对 Jaccard ∈ [0.050, 0.338] ⇒ **两个区间完全重叠**
 * ⇒ 任何阈值都会误杀或漏判 ⇒ **不做启发式**（只做「归一后相等」）。
 *
 * @module server/extensions/dispatch-supersede
 */
export function isCrossSessionDuplicate(
  dispatch: SupersedeCandidate,
  targetEmployeeId: string,
  originSessionKey: string,
  ctx: CrossSessionDuplicateContext = {},
): boolean {
  // ① 同一个员工（别的员工的单不受影响）。
  if (dispatch.employeeId !== targetEmployeeId) return false;
  // ② 必须**跨会话**（同会话走 plan 093/145/147 的老路）。
  if (!dispatch.sessionKey) return false;
  if (dispatch.sessionKey === originSessionKey) return false;
  // ③ 必须有员工会话（否则无从终止）。
  if (!dispatch.employeeSessionKey) return false;
  // ④ 已经被取代过 ⇒ 不重复处理。
  if (dispatch.error === SUPERSEDED_DISPATCH_ERROR) return false;
  // ⑤ ⭐⭐⭐ plan 177 —— **必须是同一件活**（指纹相等 / CEO 显式指定）。
  //    ⚠️ 判据不可得（老快照没指纹、新单没算）⇒ **不取代**。
  if (!isSameTaskDispatch(dispatch, ctx.identity ?? {})) return false;
  // ⑥ ⭐⭐⭐ **同一个工作目录** —— plan 145 互杀现场的天然护栏。
  //
  // ⚠️ **任一侧不知道目录 ⇒ 不判为重复**（宁可并行也不误杀）。
  const originPaths = (ctx.originPaths ?? []).filter((p) => typeof p === 'string' && p.trim() !== '');
  if (originPaths.length === 0) return false;
  const candidatePaths = [dispatch.projectPath, dispatch.cwd].filter(
    (p): p is string => typeof p === 'string' && p.trim() !== '',
  );
  if (candidatePaths.length === 0) return false;
  const sameDir = originPaths.some((origin) =>
    candidatePaths.some((candidate) => samePath(origin, candidate)),
  );
  if (!sameDir) return false;
  // ⑦ 旧单此刻还在跑（快照 running/queued **或** 员工会话仍有活跃回合）。
  if (!isStillActive(dispatch, ctx.isSessionBusy)) return false;
  // ⑧ ⭐⭐⭐ **旧单的发起会话此刻闲着** ⇒ 它是「用户换会话重问」留下的遗留。
  //
  // ⚠️ 旧会话**还在跑** ⇒ 它是并行的另一件活 ⇒ **不碰**
  //   （plan 145 的教训：别的会话的活不要动）。
  // ⚠️ 判据**不可得**（没注入 isSessionBusy）⇒ 不判为重复（宁可并行也不误杀）。
  const isSessionBusy = ctx.isSessionBusy;
  if (!isSessionBusy) return false;
  if (isSessionBusy(dispatch.sessionKey) === true) return false;
  return true;
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 147 —— **这一单要不要被取代**（纯函数，可行为级断言）。
 *
 * ## 判据（四条全中）
 *
 * 1. **同一个员工**（`employeeId`）—— 别的员工的单不受影响；
 * 2. **同一个发起会话**（`sessionKey === originSessionKey`）—— plan 145 的收窄；
 * 3. **还在跑**：快照 `status` 是 `running`/`queued` **或** 该员工会话此刻仍有活跃回合；
 * 4. ⭐⭐⭐ **同一件活**（plan 177 新增）—— 指纹相等 **或** CEO 显式指定。
 *
 * ## 为什么第 3 条要「或」
 *
 * 快照的 `status` 绑定的是 `promptEmployee()` 的**那一回合**；
 * 员工会话**可以在回报之后被继续驱动**（答案回流 / 用户追问）
 * ⇒ 「快照 done」≠「员工不跑了」（真机 2026-11-24：两个员工会话同时发布
 * 同一个版本，87 秒重叠 ⇒ notes 被两个写入者互相覆盖）。
 *
 * ⇒ 用**运行时事实**（会话还有没有活跃回合）兜住「快照已经结算」的情况。
 *
 * ## ⭐⭐⭐ 为什么第 4 条是**硬性**的（plan 177，真机 2026-12-09）
 *
 * 旧判据**不看任务内容** ⇒ 同会话里连续派 4 单给同一个员工，
 * 每一单都会把前一单顶掉 ⇒ **只有最后一单跑完**（用户原话：「前面的工作都被终止」）。
 *
 * ⚠️ 第 4 条**不可得**（老快照没有指纹 / 新单没传）⇒ **不取代**。
 */
export function shouldSupersedeDispatch(
  dispatch: SupersedeCandidate,
  targetEmployeeId: string,
  originSessionKey: string,
  isSessionBusy?: (sessionKey: string) => boolean,
  identity: TaskIdentity = {},
): boolean {
  if (dispatch.employeeId !== targetEmployeeId) return false;
  if (dispatch.sessionKey !== originSessionKey) return false;
  if (!dispatch.employeeSessionKey) return false;
  // 已经被取代过 ⇒ 不重复处理。
  if (dispatch.error === SUPERSEDED_DISPATCH_ERROR) return false;
  // ⭐⭐⭐ plan 177 —— 不是同一件活 ⇒ **一律不动**。
  if (!isSameTaskDispatch(dispatch, identity)) return false;
  return isStillActive(dispatch, isSessionBusy);
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— CEO **显式指定**要取代的旧单（不看会话 / 目录）。
 *
 * ⚠️ 仍然受三条约束：**同员工** + **还在跑** + **没被取代过** ——
 * 显式指定不是万能钥匙（不许停别人的员工、不许改写已完成的单）。
 */
export function isExplicitlySuperseded(
  dispatch: SupersedeCandidate,
  targetEmployeeId: string,
  identity: TaskIdentity = {},
  isSessionBusy?: (sessionKey: string) => boolean,
): boolean {
  if (dispatch.employeeId !== targetEmployeeId) return false;
  if (!dispatch.employeeSessionKey) return false;
  if (dispatch.error === SUPERSEDED_DISPATCH_ERROR) return false;
  const explicit = (identity.supersedesDispatchIds ?? []).some(
    (id) => typeof id === 'string' && id.trim() !== '' && id === dispatch.dispatchId,
  );
  if (!explicit) return false;
  return isStillActive(dispatch, isSessionBusy);
}

/**
 * 给同一个员工重新派工之前，先把**同一件活**的上一单停下来。
 *
 * @param targetEmployeeId 目标员工 id（只停**它**的，别人不受影响）。
 * @param deps 原语（取消 / 查在途 / 标记被取代 / 查会话是否在跑 / 取消排队单）。
 * @param options 新一单 id + **发起会话** + ⭐ **任务身份**（决定取代的作用域）。
 * @returns 被终止的单（给模型如实报告用）；没有要停的单 ⇒ 空数组。
 */
export async function supersedeRunningDispatches(
  targetEmployeeId: string,
  deps: DispatchSupersedeDeps,
  options: SupersedeOptions = {},
): Promise<SupersededDispatch[]> {
  const { nextDispatchId, originSessionKey, originPaths } = options;
  const identity: TaskIdentity = {
    ...(options.taskFingerprint ? { taskFingerprint: options.taskFingerprint } : {}),
    ...(options.supersedesDispatchIds ? { supersedesDispatchIds: options.supersedesDispatchIds } : {}),
  };
  // ⭐⭐⭐ plan 145 —— **没有发起会话 ⇒ 不取代任何单**。
  //
  // 旧实现（只按「同一个员工」过滤）会让**另一个会话**的在途派工被误杀
  // （真机 2026-11-23：两个 CEO 会话互杀，且被杀的那单还归因成
  // 「用户点了停止」⇒ CEO 得出错误结论 ⇒ 更多派工 ⇒ 继续互杀）。
  if (!originSessionKey) {
    console.warn(
      '[dispatch] 取代跳过：没有发起会话 ⇒ 不动任何在途派工（宁可并行也不误杀）',
    );
    return [];
  }
  const list = deps.listActiveDispatches?.();
  if (!list || list.length === 0) return [];
  const running = list.filter(
    (d): d is typeof d & { employeeSessionKey: string } =>
      // ⭐⭐⭐ plan 177 —— CEO 显式指定（跨会话 / 跨目录也认，但只限同员工 + 还在跑）。
      isExplicitlySuperseded(d, targetEmployeeId, identity, deps.isSessionBusy) ||
      shouldSupersedeDispatch(d, targetEmployeeId, originSessionKey, deps.isSessionBusy, identity) ||
      // ⭐⭐⭐ plan 155 —— **跨会话的「重复派工」**：用户换会话重问，
      //   旧会话那一单成了遗留 ⇒ 停掉它（详见 `isCrossSessionDuplicate`）。
      //   ⚠️ plan 177 起还必须是**同一件活**（否则就是 2026-12-09 的三连杀）。
      isCrossSessionDuplicate(d, targetEmployeeId, originSessionKey, {
        originPaths,
        isSessionBusy: deps.isSessionBusy,
        identity,
      }),
  );
  const stopped: SupersededDispatch[] = [];
  for (const prev of running) {
    try {
      // ⭐⭐⭐ plan 145 —— **先登记「被取代」，再终止**。
      //
      // ⚠️ 顺序是**承重**的：终止原语内部会「结算」那个在途请求
      //   ⇒ 员工的回报会**立刻**开始生成 ⇒ 若此时还没登记「被取代」，
      //   回报就会说「用户点了停止」⇒ 归因又错了（真机 2026-11-23）。
      deps.supersedeDispatch?.(prev.dispatchId, nextDispatchId ?? '');
      // ⭐⭐⭐ plan 177 —— **排队中的单没有活跃回合** ⇒ 必须从队列里摘掉
      //   （否则它会在有空位时被启动 ⇒ 「已取消」的单又活了）。
      const wasQueued = prev.status === 'queued';
      // ⚠️ 原因必须**如实**：旧实现无条件写「用户点了停止」
      //   ⇒ CEO / 用户把「被接管」误判成「你按了停止」（真机 2026-11-23）。
      const ok = wasQueued
        ? (deps.cancelQueued?.(prev.dispatchId) ?? false)
        : ((await deps.cancelActivePrompt?.(prev.employeeSessionKey, SUPERSEDED_DISPATCH_REASON)) ?? false);
      // ⭐⭐⭐ plan 147 —— **提前释放并发槽位**。
      //
      // ⚠️ 只对「还占着槽位」的旧单释放（快照 status === 'running'）：
      //   已经 `done` 的单槽位早就释放了 ⇒ 再释放会**吃别人的额度**；
      //   `queued` 的单**还没占槽**（占槽发生在真正启动时）⇒ 也不释放。
      const heldSlot = prev.status === 'running';
      if (heldSlot) {
        deps.releaseSlot?.(prev.employeeId, prev.dispatchId);
      }
      stopped.push({
        dispatchId: prev.dispatchId,
        taskTitle: prev.taskTitle,
        employeeSessionKey: prev.employeeSessionKey,
        employeeId: prev.employeeId,
        heldSlot,
      });
      console.warn(
        `[dispatch] 重派取代：终止上一单 ${prev.dispatchId} ` +
          `(员工会话 ${prev.employeeSessionKey}) ⇒ ${ok ? '已终止' : '未找到在跑的回合'}`,
      );
    } catch (err) {
      console.warn(`[dispatch] 重派取代失败 ${prev.dispatchId}:`, err);
    }
  }
  return stopped;
}
