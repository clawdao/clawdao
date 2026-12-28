/**
 * dispatch-state —— **派工状态**（跨扩展共享）。
 *
 * ⭐ v1.0.32 / plan 071 —— A7 的机制级解法。
 * ⭐ v1.0.33 / fix-42 —— **两个标志拆开**（真机死循环的根因之一）。
 *
 * ## ⭐⭐ fix-42：为什么必须是**两个**标志
 *
 * 真机取证（2026-10-29 10:00~10:22，CEO 会话 `ceo-1793238429015-5`）：
 *
 * ```
 * 10:01:17  CEO 调 dispatch_to_employee(Lisa)
 * 10:13:31  用户插话 → 回合被打断 → **那个工具调用的结果丢了**
 *            （Pi SDK 给「孤儿工具调用」合成 "No result provided"，isError:true）
 * 10:15:53  CEO 想 read 一下核实进度 → **又被「先派工闸」拦下**
 * 10:16:09  CEO 第三次派工 → 用户按停止 → 回合 abort
 * ```
 *
 * ⇒ 旧实现里**只有一个** `dispatched` 标志，而它**只在派工成功返回时**才置位
 * （`dispatch-to-employee.ts` 的成功分支）⇒
 * **派工一旦被打断 / 失败 ⇒ 标志永远是 false ⇒ 闸门下一回合继续拦 ⇒
 * CEO 被反复告知「请先用 dispatch_to_employee」⇒ 无限派工 ⇒ 死循环。**
 *
 * ⇒ 现在拆成两个：
 *
 * | 标志 | 含义 | 置位时机 | 生命周期 | 用途 |
 * |---|---|---|---|---|
 * | `attempted` | 本回合**尝试过**派工 | 工具**被调用**（哪怕失败/被拦/被中止） | **本回合** | 「先派工闸」放行判据 |
 * | `dispatched` | 本会话**成功**派过工 | 派工**成功返回** | **跨回合** | 「产出收权闸」（派了工就别自己再产一份） |
 *
 * ⭐ `attempted` 让「先派工闸」的语义回到本意：
 * **「先派工」是一个动作，不是「派工必须成功」** ——
 * CEO 试过了，就算尽到义务，闸门**不许再把它逼进死循环**。
 *
 * @module server/extensions/dispatch-state
 */

/** 一个会话的派工状态。 */
export interface TurnDispatchState {
  /**
   * 本回合是否**尝试过**派工（工具被调用过就算）。
   *
   * ⭐ fix-42：**判据是「试过了」，不是「成功了」** ——
   * 否则一次被打断的派工会把 CEO 永久关在闸门里（真机死循环的根因）。
   */
  attempted: boolean;
  /**
   * 本会话是否**成功**派过工。
   *
   * ⭐ **跨回合保留**（fix-42）：上一回合派成功了，这一回合 CEO 不该
   * 又被要求「先派工」——否则每个新回合都会被重新逼一次派工。
   */
  dispatched: boolean;
  /** 本回合被「先派工闸」拦下过几次。 */
  blocks: number;
  /** 本回合被「产出收权」拦下过几次。 */
  outputBlocks: number;
}

const states = new Map<string, TurnDispatchState>();

/**
 * 回合开始时重置。
 *
 * ⚠️⚠️ **只重置「本回合」的量**（fix-42）：
 * - `attempted` ⇒ 清零（每个回合都重新要求「先派工」一次，这是 A7 的本意）；
 * - `blocks` / `outputBlocks` ⇒ 清零（都是本回合的计数）；
 * - **`dispatched` ⇒ 保留**（会话级事实：这条会话里已经成功派过工了）。
 */
export function resetDispatchState(sessionKey: string): void {
  const prev = states.get(sessionKey);
  states.set(sessionKey, {
    attempted: false,
    dispatched: prev?.dispatched ?? false,
    blocks: 0,
    outputBlocks: 0,
  });
}

/**
 * ⭐ fix-42 —— **尝试过派工**（工具被调用时立刻置位）。
 *
 * ⭐ 为什么不等成功：一次被打断/失败的派工如果**不置位**，
 * 闸门就会在下一回合继续拦 ⇒ CEO 被逼着再派 ⇒ 死循环。
 */
export function markDispatchAttempted(sessionKey: string): void {
  const s = states.get(sessionKey);
  if (s) s.attempted = true;
  else states.set(sessionKey, { attempted: true, dispatched: false, blocks: 0, outputBlocks: 0 });
}

/** 派工**成功**时标记（同时也算「尝试过」）。 */
export function markDispatched(sessionKey: string): void {
  const s = states.get(sessionKey);
  if (s) {
    s.attempted = true;
    s.dispatched = true;
  } else {
    states.set(sessionKey, { attempted: true, dispatched: true, blocks: 0, outputBlocks: 0 });
  }
}

/**
 * ⭐⭐ CL-3 —— **交还交付权**（派工实际失败时调用）。
 *
 * ## 为什么必须有这个「降级路径」
 *
 * `dispatched` 是**跨回合**保留的（「这会话已经派过工」），而它在
 * `dispatch-to-employee.ts` 里是**派工受理时**就置位的 —— 那一刻员工会话
 * **还没真正建起来**。如果员工会话随后的创建/落盘失败（真机：Windows 上
 * `sessions\employee:<owner>:<sid>.jsonl` 文件名非法 ⇒ ENOENT），
 * `dispatched` 却仍然是 `true` ⇒ 「产出收权闸」继续生效
 * ⇒ **CEO 想写一份诊断文档都被拦**（每回合最多拦 3 次，且每回合重置后又是 3 次
 * ⇒ 用户看到的是「这台机器上 CEO 什么文件都写不出来」）。
 *
 * ⇒ 派工**实际**失败（不是「被取代」、不是「排队中」）时把它撤回：
 * 交付权回到 CEO 手上 —— 闸门的目的是「别重复劳动」，不是「派工失败后禁止动手」。
 *
 * ⚠️ 只撤 `dispatched`，**不动** `attempted`（本回合确实尝试过派工，
 *   不能因为失败就把 CEO 关回「先派工闸」里 —— 那正是 fix-42 修过的死循环）。
 */
export function revokeDispatched(sessionKey: string): void {
  const s = states.get(sessionKey);
  if (s) s.dispatched = false;
}

/** 读状态（没有 ⇒ 视为「未尝试、未派工、未拦过」）。 */
export function getDispatchState(sessionKey: string): TurnDispatchState {
  return states.get(sessionKey) ?? { attempted: false, dispatched: false, blocks: 0, outputBlocks: 0 };
}

/** 记一次拦截。 */
export function countDispatchBlock(sessionKey: string): number {
  const s = getDispatchState(sessionKey);
  s.blocks += 1;
  states.set(sessionKey, s);
  return s.blocks;
}

/** 记一次「产出收权」拦截。 */
export function countOutputBlock(sessionKey: string): number {
  const s = getDispatchState(sessionKey);
  s.outputBlocks += 1;
  states.set(sessionKey, s);
  return s.outputBlocks;
}

/** 测试 seam：清空全部状态。 */
export function __resetAllDispatchStates(): void {
  states.clear();
}
