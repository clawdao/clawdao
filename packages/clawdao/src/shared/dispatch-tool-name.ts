/**
 * dispatch-tool-name —— **派工工具名的唯一真相源**（跨包共享）。
 *
 * ⭐ v1.0.33 / fix-39 —— 「CEO 派工只留一条链路」时抽出的常量。
 *
 * ## 为什么住在 `shared/`
 *
 * `dispatch_to_employee` 这个名字**两侧都要用**：
 *
 * | 消费方 | 用途 |
 * |---|---|
 * | sidecar `server/extensions/dispatch-to-employee.ts` | `pi.registerTool({ name: … })` —— **注册**它 |
 * | web `stage/services/ceo-chat-service.ts` | `[ceo-turn]` 日志里数「这轮真派工了几次」—— **观测**它 |
 *
 * ⇒ 两边各写一份字面量，就是一次「同一份真相源被抄成两份」的经典病
 * （fix-38 的根因就是同款：闸门拿 `ownerId` 比、忘了用 `source.id`）。
 *
 * ⭐ **做法与 plan 077 的 exec-summary 完全同款**：
 *   「人话层的唯一真相源移到 `packages/clawdao/src/shared/exec-summary.ts`
 *   （纯 TS / 零 DOM / 零 Bun API）⇒ web 通过 `@clawdao/clawdao/shared/exec-summary` 引，
 *   CLI 同包 import ⇒ **一份实现、两个消费者，不可能漂移**。」
 *
 * ⚠️ 本文件必须保持**纯 TS / 零依赖 / 零 Bun API** ——
 *   它会被 web（浏览器/Vite）import ⇒ 不能引入任何 node/Bun 专有 API。
 */

/**
 * CEO → 员工派工工具名（sidecar 注册的**唯一**派工入口）。
 *
 * ⚠️ 改名 = 前端观测口径与 sidecar 注册口径同时失配 ⇒
 *   改这里必须**同时**改 sidecar 的注册处（本文件已被那边 re-export，保证同步）。
 */
export const DISPATCH_TO_EMPLOYEE_TOOL_NAME = 'dispatch_to_employee';
