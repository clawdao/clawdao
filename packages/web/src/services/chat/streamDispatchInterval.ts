/**
 * `services/chat/streamDispatchInterval.ts` —— v1.0.34 / plan 120
 *
 * ⭐⭐⭐ 「流式写 store 的节流窗口」——**全仓只有这一份**。
 *
 * ## 为什么要有这个文件
 *
 * 节流器本身有两处消费方，而它们**必须**用同一个窗口：
 *
 * | 消费方 | 模块 | 场景 |
 * |---|---|---|
 * | 员工会话面板 | `components/SessionPanel/streamDispatchThrottle.ts` | 员工 SSE 正文 / `onChunk` |
 * | 老板页 CEO | `services/chat/liveEffectThrottle.ts` | CEO 实时正文 / 思考增量 |
 *
 * 以前窗口常量写在 `streamDispatchThrottle.ts` 里 ⇒ CEO 侧要么
 * 「复制一份 50」（= 两份口径，迟早漂移），要么「从 components/ 里 import」
 * （= services 反向依赖 components，层次倒挂）。
 *
 * ⇒ 现在把**口径**单独提到 `services/chat/`（与两个节流器同层），
 *   旧的 import 路径保留 re-export ⇒ **既有调用点一字不用改**。
 *
 * ## 口径本身
 *
 * 20fps（50ms）：肉眼仍是「逐字」，但 store 写次数从 **token 速率**
 * （几十~几百次/秒）降到 **≤ 20 次/秒**。
 *
 * ⭐ 这条上界是 React #185（"Maximum update depth exceeded"）的直接防线：
 *   真机 2026-11-14 08:08:52 的崩溃（审计 `E3-19yvc1v`）就是 CEO 路径
 *   **逐 token 写 store** 导致的 —— 详见 `docs/plans/v1/v1.0.34/120-*.md`。
 */
export const STREAM_DISPATCH_INTERVAL_MS = 50;
