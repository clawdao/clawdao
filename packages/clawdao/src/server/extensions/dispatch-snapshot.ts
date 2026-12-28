/**
 * `extensions/dispatch-snapshot.ts` — v1.0.39 / plan 190 ③a：
 * **派工快照的类型定义**（单一真值）。
 *
 * ## 为什么拆出来
 *
 * `dispatch-async.ts` 在 plan 190 之前已经 **875 行**（> 800 硬门禁），
 * 而 plan 190 需要往里加「派工墙钟上限」的接线 ⇒ 必须先拆（coding-standards §1.1：
 * 按**功能职责**拆，不是按行数拆）。
 *
 * 快照类型被**三个**模块共用（落盘存储 / 回报文案 / 异步派工本体）⇒
 * 放在独立模块里 ⇒ 依赖是**单向**的（这三者都依赖它，它不依赖任何一方）⇒ 无循环依赖。
 *
 * ⭐ 兼容性：`dispatch-async.ts` **继续 re-export** ⇒
 *   既有 import（`import type { DispatchSnapshot } from './dispatch-async'`）**不破**。
 *
 * @module server/extensions/dispatch-snapshot
 */

/** 一条「派工快照」（进行中 / 最近完成）。 */
export interface DispatchSnapshot {
  dispatchId: string;
  /** 发起派工的会话（CEO topic）。 */
  sessionKey: string;
  employeeId: string;
  employeeName: string;
  /**
   * 员工**任务会话** key —— 前端点条目时跳到这里。
   *
   * ⭐ v1.0.33 / fix-53 —— 派工不再是 `clawdao:employee:<id>`（员工唯一会话），
   * 而是 `clawdao:employee:<id>:<sessionId>`（**一单一会话**）。
   */
  employeeSessionKey?: string;
  /**
   * ⭐ v1.0.33 / fix-53 —— 这次任务会话继承的**应用**（侧栏分组用）。
   * 未绑定 ⇒ 不写（前端还有 cwd 兜底）。
   */
  projectId?: string;
  projectPath?: string;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单**实际的工作目录**（cwd）。
   *
   * ⚠️ 为什么 `projectPath` 不够：它是「cwd 反查到的应用」，
   *   cwd 不是已登记应用时它**为空** ⇒ 跨会话「重复派工」判据会瞎。
   *   ⇒ 补上 cwd 本身 ⇒ 判据永远拿得到「这一单在哪片目录上干活」。
   */
  cwd?: string;
  /** 任务首行（≤80 字，列表展示用）。 */
  taskTitle: string;
  /**
   * ⭐⭐⭐ v1.0.37 / plan 156 —— **任务正文的前若干字**（判断「是不是同一件事」用）。
   *
   * ## 为什么 `taskTitle` 不够
   *
   * `taskTitle` 只有**第一行**、且截到 80 字 ⇒ 真机现场：
   * `用户新原话（两条，都要办）：` vs `【第 4 批 · 打通「免 Node」】用户已拍板：…`
   * ⇒ CEO 光看首行**判不出**是不是同一件活。
   *
   * ⇒ 补一段**正文预览**（几百字）⇒ CEO 能拿它和自己的活对照
   * ⇒ 再决定「取消旧的」还是「问用户」。
   */
  taskPreview?: string;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— **任务正文指纹**（`taskFingerprint()`）。
   *
   * 取代判据靠它回答「这两单是不是同一件活」⇒ 缺它（老数据）⇒ 判据不可得
   * ⇒ **不取代**（宁可并行也不误杀）。
   */
  taskFingerprint?: string;
  /** 启动时刻（ISO）。 */
  startedAt: string;
  status: 'running' | 'queued' | 'done' | 'failed';
  /** 结束时刻（ISO）；进行中为空。 */
  endedAt?: string;
  /** 失败原因。 */
  error?: string;
  /**
   * ⭐ v1.0.34 / plan 093 —— **取代它的那一单的 dispatchId**。
   *
   * 只在「被新派工取代」时写 ⇒ 读侧据此区分「被取代」与「真失败」
   * （两者 `status` 都是 `failed`，但**下一步动作完全不同**）。
   */
  supersededBy?: string;
}
