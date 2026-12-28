/**
 * planEcho — Plan 044: 纯函数解析 sidecar `update_plan` 工具回执。
 *
 * 与 Redux/store 解耦：PlanBlock / ChatBubble / ceo-chat 等 UI 层可直接
 * import，不把整个 store 图拖进纯展示组件；planBridge 从本模块 import 并
 * re-export，保持 W1 对外 API（`extractPlanArgsFromToolResult`）不变。
 *
 * ⭐⭐ v1.0.34 / plan 110 —— **真机形状的三个原语**（纯函数，无 store 依赖）：
 *
 * | 函数 | 干什么 | 为什么需要 |
 * |---|---|---|
 * | `extractPlanArgsFromToolResult` | 从**任意形状**的载荷里挖出原始 args | 已有（Plan 044） |
 * | `stringifyToolPayload` | 工具载荷 → **可读字符串** | `String(obj)` = `"[object Object]"` ⇒ 计划解析失败 |
 * | `extractPlanSnapshot` | 挖出 args **并严格归一化** | 重载路径要「能用的快照」，不要「原始 args」 |
 *
 * @module services/plan/planEcho
 */

import type { UpdatePlanArgs } from '@clawdao/shared-types';
// ⭐ 归一化规则本体在**共享包**里（sidecar 同源引用）⇒ 两侧不可能漂移。
import { normalizePlanArgs } from '@clawdao/clawdao/shared/plan-normalize';

/**
 * ⭐⭐ v1.0.34 / plan 110 —— 工具载荷 → 可读字符串。
 *
 * ## 为什么不能用 `String()`
 *
 * 真机（`~/.clawdao/agent-server.db` 的 `bus_events`）里**所有**工具的结果都是
 * **对象**：`{ content: [{ type: 'text', text: '…' }], details: {…} }`
 * ⇒ `String(obj)` = `"[object Object]"`
 * ⇒ ① 计划回执解析不出来 ⇒ 胶囊永远是空的（用户 2026-11-12 报的那个 bug）；
 *    ② 执行步骤的「原始输出」折叠里也只剩 `[object Object]`。
 *
 * ## 为什么是 JSON 而不是「抽 content 文本」
 *
 * `ExecBlock.flattenContentBlocks(output)` **期望**收到的是「内容块结构的 JSON 字符串」
 * （它自己 `JSON.parse` 再按块展开）⇒ 这里给 JSON 才与那个契约对齐。
 *
 * @returns `undefined` = 载荷不存在（调用方据此判断「没有这一项」）。
 */
export function stringifyToolPayload(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw);
  } catch {
    // 循环引用等极端情况 ⇒ 退回可读但不结构的字符串（**不抛**）。
    return String(raw);
  }
}

/**
 * Tolerant extraction of the raw `update_plan` argument object from a
 * tool_result payload. Accepts:
 *   - the sidecar echo `{ ok: true, args: {...} }` (stringified or object)
 *   - a raw arguments object `{ explanation?, plan[] }`
 *   - a content-block wrapper whose text block holds the JSON echo
 * Returns the first parseable candidate; the caller re-validates.
 */
export function extractPlanArgsFromToolResult(
  payload: unknown,
): Record<string, unknown> | null {
  const candidates: unknown[] = [];

  /**
   * ⭐⭐ v1.0.34 / plan 110 —— 候选收集**递归一层**内容块。
   *
   * 旧实现只在「payload 本身是对象」时展开 `payload.content`，
   * 而**字符串**形态（`JSON.stringify({content:[…]})`）解析出来是对象
   * 却**没被展开** ⇒ 内容块里的回执文本永远看不到
   * ⇒ 「把载荷 JSON 化再解析」这条路是死的。
   */
  const push = (value: unknown): void => {
    candidates.push(value);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const obj = value as Record<string, unknown>;
      if (Array.isArray(obj.content)) {
        for (const block of obj.content) candidates.push(block);
      }
    }
  };

  if (typeof payload === 'string') {
    try {
      push(JSON.parse(payload));
    } catch {
      // Not JSON — nothing further to unwrap.
    }
  } else if (Array.isArray(payload)) {
    for (const item of payload) push(item);
  } else if (payload && typeof payload === 'object') {
    push(payload);
  }

  for (const cand of candidates) {
    const args = unwrapArgsCandidate(cand);
    if (args && Array.isArray(args.plan)) return args;
  }
  return null;
}

function unwrapArgsCandidate(cand: unknown): Record<string, unknown> | null {
  if (!cand || typeof cand !== 'object' || Array.isArray(cand)) return null;
  const obj = cand as Record<string, unknown>;
  if (typeof obj.args === 'object' && obj.args !== null && !Array.isArray(obj.args)) {
    return obj.args as Record<string, unknown>;
  }
  if (typeof obj.text === 'string') {
    try {
      const parsed = JSON.parse(obj.text) as unknown;
      return unwrapArgsCandidate(parsed);
    } catch {
      return null;
    }
  }
  return obj;
}

/**
 * ⭐⭐ v1.0.34 / plan 110 —— 从**任意形状**的 `update_plan` 载荷里取
 * **可直接使用的计划快照**（已归一化）。
 *
 * ## 与 `extractPlanArgsFromToolResult` 的区别
 *
 * - 后者只「挖出原始 args」（宽松，交给调用方再校验）；
 * - 本函数**顺手完成严格校验 + 归一化**（`normalizePlanArgs`，与 sidecar
 *   的 `update_plan` 扩展**同源**）⇒ 返回的快照与侧写 echo 的那份**逐字一致**。
 *
 * ## 接受的载荷形状（全部真机验证过）
 *
 * | 形状 | 来源 |
 * |---|---|
 * | `{content:[{type:'text',text:'{"ok":true,"args":{…}}'}],details:{ok:true}}` | 总线 `tool_result` 帧 |
 * | `{plan:[…]}`（对象） | 总线 `tool_call` 帧的 `args` / 执行步骤的 `argsPreview` |
 * | `'{"ok":true,"args":{…}}'`（字符串） | 侧写 echo 的文本形式 |
 *
 * @returns `null` = **认不出来**（调用方**不编造**任何计划）。
 */
export function extractPlanSnapshot(payload: unknown): UpdatePlanArgs | null {
  const args = extractPlanArgsFromToolResult(payload);
  if (!args) return null;
  const normalized = normalizePlanArgs(args);
  if (normalized.kind !== 'ok') return null;
  const out: UpdatePlanArgs = { plan: normalized.args.plan };
  if (normalized.args.explanation !== undefined) out.explanation = normalized.args.explanation;
  return out;
}
