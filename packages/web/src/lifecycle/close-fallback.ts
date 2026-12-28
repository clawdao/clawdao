/**
 * lifecycle/close-fallback.ts —— 关闭确认的**兜底时长**（v1.0.34 / plan 085 W2）。
 *
 * ## 为什么要它
 *
 * Rust `on_window_event` 对 main 窗口**无条件** `prevent_close()`，然后
 * `emit("app://close-requested")` 等前端回答。旧实现里**没有任何兜底**
 * （`lib.rs` 与 `window-close.ts` 都没有定时器）⇒ 只要前端没画出来
 * （React 崩溃 / 弹窗被更高层级遮罩吃掉 / 首启向导分支漏挂），
 * **窗口就永远关不掉**，只能强杀 —— 080 事故的现场正是如此。
 *
 * ⇒ 两端各起一个 **10s** 兜底（前端 + Rust），到点按**最安全默认**走：
 *   「后台继续并退出」（不丢正在跑的工作；084 §5 P-3 / 085 §5 P-3 的建议）。
 *
 * ⚠️ Rust 侧有一份**同值**的常量
 *   `apps/desktop/src-tauri/src/lifecycle.rs` 的 `CLOSE_FALLBACK_TIMEOUT_MS`
 *   ⇒ 两者必须相等；守卫 `plan085-dialog-layers.test.ts` 会把两个源的数字
 *   **抠出来比对**（手抄的东西没有编译器兜底）。
 *
 * @module lifecycle/close-fallback
 */

/** 关闭确认的兜底时长（毫秒）。到点自动按「后台继续并退出」。 */
export const CLOSE_CONFIRM_FALLBACK_MS = 10_000;
