/**
 * director-core —— CEO 意图分类的**类型**定义（v1.0.33 / fix-39 瘦身后的残身）。
 *
 * ## ⭐ 为什么这个文件现在只剩两个类型
 *
 * 2026-10-28 之前，这里还住着一整套「规则派工引擎」：
 *
 * - `INTENT_PATTERNS`（10 条**极宽**的关键词，如 `/bug|修|fix|修复|问题|error/i`、
 *   `/分配|安排|让.*做|请.*做|交给|指派|委托/i`）
 * - `ROUTING_PATTERNS`
 * - `DirectorCore` 类（`classify()` / `decomposeIntent()` / `assignTasks()`）
 * - `PRIORITY_KEYWORDS` / `TONE_KEYWORDS` / `generateTaskId()` / `findBestEmployee()` …
 *
 * ⚠️⚠️ **它们早就是死代码了**：`intent-classifier.ts` 的 `classifyIntent()`
 * 早已废弃规则匹配，**硬编码** `intentType: 'LLM_FALLBACK'` ⇒ 所有请求都走 LLM 调度。
 *
 * ⭐⭐ **但它们是一颗随时可被接活的「假派工」种子**（fix-39 §1.4）：
 *   `INTENT_PATTERNS` 里那 10 条宽关键词，实测**真机 9 条用户输入里有 7 条会命中**
 *   （「继续优化：删 2,5-9…」命中「图片」；「已经修改，请重试」命中「修」；
 *   「希望你做成 ppt 的方式」命中「网页」…）。
 *   一旦有人把 `DirectorCore.classify()` 接回 `classifyIntent()`，
 *   就会复活一条**按关键词套模板**的假派工 —— 命中时**连 LLM 都不调用**，
 *   CEO 会直接派 3 个「准备直播内容 / 配置直播场景 / 开始直播」这种与用户原话无关的模板任务。
 *
 * ⇒ fix-39 把它**整族删除**（含 `orgs/task-planner.ts`、`TaskHandler` 及其测试），
 *   只保留仍然被 4 个 handler 使用的类型。
 *
 * ⚠️ **本轮不做**的：删掉 `INTENT_PATTERNS` 是「移除假派工」，
 *   但**派工本身**归 sidecar 原生 `dispatch_to_employee` 一条（见 fix-39 plan §2）。
 *
 * @module orgs/director-core
 */

/**
 * CEO 意图类型。
 *
 * ⚠️ v1.0.33 / fix-39：**`'DECOMPOSE_TASK'` 已删除** ——
 *   它对应的是那条「按关键词套模板派工」的假链路 ⇒ 随 `DirectorCore` 一起退役。
 *   ⇒ 现在**不存在**「不调 LLM 就派工」的意图类型（守卫 G7 钉住这一点）。
 */
export type IntentType = 'SWITCH_EMPLOYEE' | 'QUERY_STATUS' | 'LLM_FALLBACK';

/**
 * 一次意图判定的结果。
 *
 * ⚠️ `matchedPattern` 是规则时代的遗留字段（现在 `classifyIntent()` 恒返回
 * `LLM_FALLBACK` ⇒ 不会有 pattern）⇒ 保留只是因为 `IntentResult` 是公共结构，
 * 删它会牵动 4 个 handler 的签名。**不影响行为。**
 */
export interface IntentResult {
  intentType: IntentType;
  matchedPattern?: string;
  confidence: number;
  params: Record<string, unknown>;
}
