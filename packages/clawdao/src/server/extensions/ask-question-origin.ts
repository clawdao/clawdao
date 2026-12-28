/**
 * ask-question-origin.ts —— v1.0.37 / plan 147：**「员工任务会话」的归属登记**。
 *
 * ## 为什么需要这张表
 *
 * `ask_user_question` 弹窗发到**它自己所在会话**的 bus topic（plan 093 的
 * per-session 工厂形态）。⇒ 员工在自己的**任务会话**里提问时，弹窗发到
 * **员工任务会话**的 topic。
 *
 * ⚠️ 但桌面端**只为「当前打开的会话」**持有 SSE 订阅
 *   （`agent-server.ts:294` 每回合建一条）⇒ 用户不在那个员工会话时
 *   ⇒ **订阅数 = 0** ⇒ 用户**看不到**（真机 2026-11-24：员工自己都察觉到
 *   「弹窗没送到你那边」，只好把选项手写进正文）。
 *
 * ⇒ 需要知道「这个员工任务会话**是谁派出来的**」⇒ 弹窗可以**多投一个
 *   发起会话**（用户多半正开着它）⇒ 也能在前端做**逐级定位**
 *   （员工 → 应用 → 会话标题）。
 *
 * ## 为什么是「登记」而不是「反查」
 *
 * 反查需要「员工会话 → 派工」的映射，而派工快照的 `employeeSessionKey`
 * 是**写进去的字段**（`publishStarted`）⇒ 反查可行，但那是**另一套**
 * 生命周期（派工快照会被结算、落盘、轮转）⇒ 用它当「当前归属」会读到
 * **过期**数据（派工早就 done 了，弹窗却还挂着）。
 *
 * ⇒ 这里独立登记：**派工那一刻**写下归属，**不随派工结算而变**
 *   （弹窗的生命周期与派工的生命周期**不同**）。
 *
 * ## 生命周期
 *
 * - **写**：派工创建任务会话之后立刻登记（`dispatch-to-employee.ts`）。
 * - **读**：每次有弹窗要发 / 前端要拉清单时查。
 * - **清**：进程重启即清空（与 `ask-user-question.ts` 的 `pending` Map 同寿）——
 *   弹窗本来就短暂，重启后重建会话即可。
 *
 * @module server/extensions/ask-question-origin
 */

/** 一个员工任务会话的归属。 */
export interface AskQuestionOrigin {
  /** 发起这次派工的 CEO 会话（弹窗的**第二投递目标**）。 */
  originSessionKey: string;
  /** 目标员工 id。 */
  employeeId: string;
  /** 任务会话所属的应用（前端「项目分类」那一级用它归类）。 */
  projectId?: string;
  /** 任务会话所属应用的路径。 */
  projectPath?: string;
}

/** 员工任务会话 key → 归属。 */
const origins = new Map<string, AskQuestionOrigin>();

/**
 * 登记一个员工任务会话的归属。
 *
 * ⚠️ 幂等：同一员工会话重复登记 ⇒ **后者覆盖前者**（后一次派工才是当前归属）。
 */
export function registerAskQuestionOrigin(
  employeeSessionKey: string,
  origin: AskQuestionOrigin,
): void {
  if (!employeeSessionKey) return;
  origins.set(employeeSessionKey, origin);
}

/** 查某个会话的归属；查不到 ⇒ `null`（= 不是派工产生的员工会话）。 */
export function lookupAskQuestionOrigin(sessionKey: string): AskQuestionOrigin | null {
  return origins.get(sessionKey) ?? null;
}

/** 测试用：清空登记表。 */
export function _resetAskQuestionOriginsForTests(): void {
  origins.clear();
}
