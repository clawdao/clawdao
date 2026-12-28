/**
 * services/async/inFlightOnce.ts — v1.0.36 / plan 139
 *
 * 「**同一时刻只允许一个在飞的执行**」的最小机制（**唯一实现位置** ⇒ coding-standards §10）。
 *
 * ── 为什么要有它 ─────────────────────────────────────────────────────
 *
 * plan 139 取证：桌面端一次启动会把**每个会话的正文**都拉一遍
 * （274 个 CEO 会话 × 6 遍 ⇒ ≈ 2.3 GB）。多跑的那几遍来自**并发派发**：
 * `restoreCeoChatFromDisk` 的 once-guard **在 `await` 之后**才置位
 * ⇒ 检查与置位之间隔着一次 await ⇒ **不是原子的** ⇒ 并发派发全部穿过。
 *
 * ⇒ 「拿执行权」必须与「释放执行权」配对，且**拿执行权这一步不许有 await**。
 * 本模块就是这件事的**唯一**实现（两个切片共用 ⇒ 不是两份实现）。
 *
 * ── 语义（三条，缺一不可）───────────────────────────────────────────
 *
 *   ① `tryAcquire()`：**同步**判断 + 置位（中间没有 await ⇒ 不会漏判）。
 *      已有在飞 ⇒ 返回 `false`（调用方应当**跳过**，不要排队、不要抢占）。
 *   ② `release()`：释放（成功结束或失败收尾都要调用 ⇒ 否则永远卡住）。
 *   ③ 「永久只跑一次」是**另一个**语义（成功即完成），由调用方自己记
 *      （例如 `restoreRan`）⇒ 本模块**不**管「成功之后还要不要再跑」。
 *
 * ⭐ 为什么单独抽一个模块（而不是各写各的标志位）：
 *   ① 单元测试**不需要任何 mock** ⇒ 量具不会被「动态 import 拿到真模块」
 *      这类坑污染（plan 139 写守卫时连踩三轮，见该 plan 的测试文件注释）；
 *   ② 两个调用点共用一份 ⇒ 将来加第三个调用点不会再写第二遍。
 */
export interface InFlightOnce {
  /** 拿到执行权 ⇒ `true`；已有在飞 ⇒ `false`（调用方跳过）。 */
  tryAcquire(): boolean;
  /** 释放执行权（幂等）。 */
  release(): void;
  /** 当前是否被占着（测试 / 观测用）。 */
  isHeld(): boolean;
}

/** 创建一个「在飞只允许一个」的闸。 */
export function createInFlightOnce(): InFlightOnce {
  let held = false;
  return {
    tryAcquire(): boolean {
      if (held) return false;
      held = true;
      return true;
    },
    release(): void {
      held = false;
    },
    isHeld(): boolean {
      return held;
    },
  };
}
