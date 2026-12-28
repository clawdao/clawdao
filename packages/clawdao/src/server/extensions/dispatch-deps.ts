/**
 * dispatch-deps.ts —— v1.0.34 / plan 093：**派工扩展的依赖契约**（独立成文件）。
 *
 * ## 为什么拆出来
 *
 * `dispatch-to-employee.ts` 撞了仓内的 **800 行硬门槛**（948 行）⇒
 * 仓内先例是**拆分**而不是加豁免（`ChatBubble.tsx` 809 行、`agent-server.ts`
 * 811 行那次都是这么处理的）⇒ 依赖契约（纯类型 + 注入点）单独成文件。
 *
 * ## ⭐ 为什么要把 `sessionKey` 放进契约（而不是运行时反查）
 *
 * ⛔ 旧写法：`getApprovalContext()`（**无参**）⇒ 那是「**最近活跃会话**」
 *   ⇒ 并发时指向**别的**会话 ⇒ 派工把自己算成了那个会话的 owner
 *   ⇒ `CANNOT_DELEGATE: 调度源「Jobs」未开启 canDelegate`
 *   （真机 2026-11-06，会话 `ceo-1793933004962-14`，03:55:31）。
 *
 * ⇒ 现在：pi-runtime **建会话时**把 sessionKey 传进来（与
 *   `createApprovalGateExtension(sessionKey)` 同一形态）⇒ 闭包捕获
 *   ⇒ **物理上**不会认错。
 *
 * @module server/extensions/dispatch-deps
 */

import type { AskUserQuestionArgs, AnswerPayload } from './ask-user-question';
import type {
  DispatchPromptRequest,
  DispatchPromptResponse,
  DispatchSessionContext,
} from './dispatch-types';

export interface DispatchDeps {
  /** 取当前会话上下文（按 sessionKey）。 */
  getSessionContext: (sessionKey: string) => DispatchSessionContext | null;
  /** 执行目标员工的回合（进程内，不走 HTTP）。 */
  promptEmployee: (employeeId: string, req: DispatchPromptRequest) => Promise<DispatchPromptResponse>;
  /** 问用户（复用 ask_user_question 的同一套实现）。 */
  askUser?: (
    args: AskUserQuestionArgs,
    opts: { toolCallId: string; sessionKey: string; signal?: AbortSignal },
  ) => Promise<AnswerPayload>;
  /**
   * ⭐ v1.0.33 / fix-53 —— 给**新建的任务会话**写应用绑定
   * （`session-projects.json`）⇒ 侧栏按应用分组。
   *
   * 注入而不是直接 import：extensions ↔ pi-runtime 不能有加载期依赖
   * （与本文件其它 deps 同一条纪律）。
   */
  bindSessionProject?: (
    sessionKey: string,
    project: { projectId?: string; projectPath?: string },
  ) => Promise<boolean>;
  /**
   * ⭐ v1.0.33 / fix-53 —— 按**目录**反查应用（绑定表的逆查）。
   * 派工据此把新任务会话归到「任务真正执行的那个应用」。
   */
  resolveProjectByPath?: (
    path: string,
  ) => { projectId?: string; projectPath?: string } | null;

  /**
   * ⭐⭐ v1.0.34 / plan 093 —— **本扩展实例所属会话**的 bus topic。
   *
   * ⛔ 旧写法是运行时反查 `getApprovalContext()`（**无参**）⇒ 拿到的是
   * 「**最近活跃会话**」⇒ 并发时**认错**（真机 2026-11-06：CEO 派工给
   * Jobs 后，Jobs 的 prompt 把「最近活跃会话」改成了 Jobs 的任务会话
   * ⇒ CEO 紧接着的派工把自己算成了 Jobs ⇒ `CANNOT_DELEGATE:
   * 调度源「Jobs」未开启 canDelegate` ⇒ 那次派工直接失败）。
   *
   * ⇒ 现在由 pi-runtime **建会话时**把 sessionKey 传进来（与
   *   `createApprovalGateExtension(sessionKey)` 同一形态）⇒ 闭包捕获
   *   ⇒ 物理上不会认错。
   */
  sessionKey: string;

  /**
   * ⭐⭐ v1.0.34 / plan 093 —— **终止一个正在跑的派工**。
   *
   * 用途：给同一个员工**重新派工**时，先把上一单停下来
   * （用户 2026-11-06：「前面的任务在执行且应该先终止，但是你重新派工
   * 当做新任务（重新开启了一个新员工会话），导致浪费」）。
   *
   * ⚠️ 必须**显式**调用：异步派工刻意不透传上游 signal
   *   （`dispatch-to-employee.ts` 的「不再透传上游 signal」注释）——
   *   CEO 回合结束**不该**杀死员工的活 ⇒ 终止只能是显式动作。
   *
   * ⭐ v1.0.36 / plan 145 —— `reason` 是**如实的中止原因**：
   *   不给 ⇒ 「用户点了停止」（用户点停止的真实路径）；
   *   给了 ⇒ 用调用方给的原因（如「被新的派工取代」）
   *   ⇒ 回报正文不会把「被接管」误报成「你按了停止」（真机 2026-11-23）。
   *
   * 注入而不是直接 import：extensions ↔ pi-runtime 不能有加载期依赖。
   */
  cancelActivePrompt?: (sessionKey: string, reason?: string) => Promise<boolean>;

  /**
   * ⭐⭐ v1.0.34 / plan 093 —— 该员工**当前仍在跑**的派工快照。
   *
   * 快照里带 `employeeSessionKey` ⇒ 可以直接喂给 `cancelActivePrompt`。
   * ⚠️ `dispatch-async.ts` 的 `listActiveDispatches()` 已经提供这个能力，
   *   只是**从来没有被任何派工路径调用过** ⇒ 这里是它的第一个消费者。
   *
   * ⭐ v1.0.36 / plan 145 —— 快照带 `sessionKey`（**发起派工的那个会话**）
   *   ⇒ 「取代」的作用域可以收窄到**同一个会话**
   *   （否则两个 CEO 会话会互相把对方的在途派工杀掉 —— 真机 2026-11-23）。
   */
  listActiveDispatches?: () => Array<{
    dispatchId: string;
    /** 发起派工的会话（CEO topic）。 */
    sessionKey?: string;
    employeeId: string;
    employeeSessionKey?: string;
    status: string;
    taskTitle?: string;
    /** ⭐ v1.0.37 / plan 147 —— 失败原因（用来排除「已被取代过」的旧单）。 */
    error?: string;
    /**
     * ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单干的**应用**（路径）。
     *
     * 跨会话「重复派工」判据要比较**工作目录**
     * （plan 145 的真机互杀现场：同员工、**不同项目** ⇒ 不该杀）。
     */
    projectPath?: string;
    /** ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单**实际的工作目录**（cwd）。 */
    cwd?: string;
    /** 起始时刻（ISO）。 */
    startedAt?: string;
    /**
     * ⭐⭐⭐ v1.0.39 / plan 177 —— 任务正文指纹（「是不是同一件活」的唯一判据）。
     *
     * ⚠️ 老数据没有 ⇒ 判据不可得 ⇒ **不取代**（宁可并行也不误杀）。
     */
    taskFingerprint?: string;
  }>;

  /**
   * ⭐ v1.0.34 / plan 093 —— 把一条派工标记为「**被新派工取代**」。
   *
   * 为什么要单独一个动作：落盘状态机只有 `running → done | failed`，
   * 「**主动终止**」和「**跑失败了**」目前不可区分 ⇒ 用户在任务列表里
   * 看到的是一片「失败」，而真相是「被新任务接管了」。
   *
   * ⚠️ 刻意**不新增** status 枚举值：web 侧有 8 处
   *   `status === 'running' || status === 'queued'` 的判据，加枚举会
   *   波及正在被另一条会话改动的 `right-panel.tsx` ⇒ 用
   *   `status:'failed' + error:'被新派工取代'` + `supersededBy` 表达。
   */
  supersedeDispatch?: (dispatchId: string, supersededBy: string) => void;

  /**
   * ⭐⭐⭐ v1.0.37 / plan 147 —— 这个会话**此刻有没有在跑的回合**。
   *
   * 注入 `pi-runtime.hasActivePrompt` ⇒ **运行时事实**。
   *
   * ⚠️ 为什么必须有它（真机 2026-11-24）：
   *   派工快照的 `status` 绑定的是 `promptEmployee()` 的**那一回合**，
   *   而员工会话**可以在回报之后被继续驱动**（答案回流 / 用户追问）
   *   ⇒ 「快照 done」≠「员工不跑了」。
   *   ⇒ 只看 `status === 'running'` 的取代判据**看不到**那种单
   *   ⇒ 重派**没停掉**上一单 ⇒ 两个员工会话并行干同一件事
   *   （真机：同时发布 1.0.36 ⇒ notes 被两个写入者互相覆盖）。
   *
   * 不给 ⇒ 退回旧行为（只看快照 status）⇒ 复现该 Bug。
   */
  isSessionBusy?: (sessionKey: string) => boolean;

  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— 取消一个**还在排队**（没启动）的单。
   *
   * 排队中的单没有活跃回合 ⇒ `cancelActivePrompt` 对它无能为力
   * ⇒ 必须从队列里摘掉（否则它会在有空位时被启动）。
   */
  cancelQueued?: (dispatchId: string) => boolean;
}
