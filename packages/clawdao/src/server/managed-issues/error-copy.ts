/**
 * `managed-issues/error-copy.ts` —— 托管承接单的**失败文案**（给人看的那一句）。
 *
 * ⭐ v1.0.39 / plan 181 —— 从 `orchestrator.ts` 拆出来的**独立职责**：
 * 编排器管的是「准入 / 定序 / 容量 / 执行 / 终态回传」，
 * 「失败长什么样」是另一件事 ⇒ 独立成模块（也把编排器从 800 行硬阈值下面拉回来）。
 *
 * ## 为什么要有这一层
 *
 * 用户截图实测：任务中心那条气泡直接显示
 * `LLM 请求失败: 404: {"message":"Not Found (request_id: …)","type":"not_found_error",…}` ——
 * 既没有中文，也没告诉用户该改哪儿，还把 provider 的 JSON 结构甩到了界面上
 * （违反 G16「不把原始异常 / 端点 / JSON 丢给前端」）。
 *
 * ⇒ 这里只做**文案**：分类与可行动文案本身在 `server/assistant-failure.ts`
 *   （provider 错误的分类只有一处，coding-standards §10）。
 *
 * @module server/managed-issues/error-copy
 */

import { buildModelUnavailableErrorMessage } from '../assistant-failure';

/**
 * 失败原因 → **人话**（G16：不把原始异常 / 端点 / JSON 丢给前端）。
 *
 * - 空 ⇒ 「执行失败（没有拿到具体原因）」；
 * - 中止/取消 ⇒ 「执行被中止」；
 * - 上游 404（模型 / 端点不存在）⇒ 可行动说明 + `request_id`（上游排查用）；
 * - 其余 ⇒ 原样透传（截到 300 字、去 HTML 尖括号）。
 *
 * ⚠️ **原文不进界面**：需要原文的一方（排障）去 sidecar 的结构化日志看
 *   （`managed-finished` 事件里带 `error` 字段）。
 *
 * @param error provider / runner 的原始错误文本（可空）。
 * @returns 给用户看的一句人话。
 */
export function humanizeManagedError(error?: string): string {
  const raw = String(error || '').trim();
  if (!raw) return '执行失败（没有拿到具体原因）';
  if (/abort|cancel/i.test(raw)) return '执行被中止';
  // ⭐ plan 181 —— 「模型 / 端点不存在」（上游 404）是人话化的重点。
  const actionable = buildModelUnavailableErrorMessage(raw);
  if (actionable) return actionable;
  // 截断 + 去 HTML/JSON 尖括号，宁可少说也不把内部结构漏出去。
  return raw.replace(/[<>]/g, '').slice(0, 300);
}
