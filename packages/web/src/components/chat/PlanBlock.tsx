/**
 * v1.0.26 — PlanBlock（plan 30 §6.1 / Stage B B-1）。
 *
 * checkbox todo list 风格渲染 update_plan 的快照：
 * 可选 explanation（斜体灰）+ 步骤列表 + 完成进度计数。
 * 空 plan（空数组）优雅降级为占位提示（B-4 验收项）。
 *
 * 样式用 Tailwind（与 ExecBlock / GoalPanel 一致），plan §6.3 的 CSS
 * 变量语义映射到 claude-* token。
 *
 * ⭐⭐ v1.0.34 / plan 110 —— **删掉了「工具消息渲染器」一族**
 * （`PlanToolMessage` / `parsePlanFromToolCall` / `isUpdatePlanToolMessage`）。
 *
 * ## 为什么删
 *
 * 旧实现在**两处**渲染同一份计划：
 * 1. 执行步骤（`ExecSummary` → `PlanBlock`）—— 实时 / 重载**都在**；
 * 2. 一条**合成的** `role:'tool'` 消息（`planBridge.emitPlanUpdated` 追加的）
 *    → `PlanToolMessage` —— 只在**内存**里，**从不落盘**。
 *
 * ⇒ 实时时同一份事实画两遍；重载后合成消息消失 ⇒ 只剩一张
 * ⇒ **两个面在同一时刻给出不同答案**（用户 2026-11-12 报的那个现象的同款病）。
 *
 * ⇒ 保留**唯一**渲染器：执行步骤（它同时覆盖实时与重载）。
 *
 * @module components/chat/PlanBlock
 */

import React from 'react';
import type { PlanItem as PlanItemType, UpdatePlanArgs } from '@clawdao/shared-types';
import { PlanItem } from './PlanItem';
import { extractPlanArgsFromToolResult } from '../../services/plan/planEcho';
import { coercePlanItems } from '@clawdao/clawdao/shared/plan-normalize';

/** update_plan 工具消息的 toolCall.name 标记 */
export const UPDATE_PLAN_TOOL_NAME = 'update_plan';

/**
 * ⭐ fix-32 W1 —— **渲染前统一归一化**。
 *
 * 为什么消息流也要过一遍：消息流拿到的可能是**原始 args**（侧写 echo 之前的
 * 形态），而「计划清单」弹窗拿的是**侧写归一化后的快照** ⇒ 两边会显示不同的
 * 计划（2026-10-25 用户实测：弹窗 0/7、消息流里 P2-T4 已完成）。
 *
 * ⭐ 归一化规则本体与 sidecar 的 `update_plan` 扩展**同源**
 * （`packages/clawdao/src/shared/plan-normalize.ts`）⇒ 同一份原始输入
 * ⇒ 两面渲染出**同一个**计划。
 */
function normalizePlanArgs(raw: unknown): UpdatePlanArgs | null {
  const rawPlan = (raw as { plan?: unknown } | null)?.plan;
  const { items } = coercePlanItems(rawPlan);
  if (items.length === 0) return null;
  const explanation = (raw as { explanation?: unknown }).explanation;
  return {
    explanation: typeof explanation === 'string' ? explanation : undefined,
    plan: items as PlanItemType[],
  };
}

/**
 * Plan 044 (W3) — 从 chat 消息（CEO / ChatBubble 形状：toolCalls/toolResults
 * 数组）还原最近一次 update_plan 快照。工具回执是 sidecar 的
 * `{ ok: true, args }` echo（或纯 args 对象），解析实现在纯模块 planEcho。
 */
export function parsePlanFromChatMessage(msg: {
  toolCalls?: Array<{ name?: string }>;
  toolResults?: Array<{ name?: string; content?: unknown }>;
}): UpdatePlanArgs | null {
  const results = msg?.toolResults ?? [];
  for (let i = results.length - 1; i >= 0; i -= 1) {
    const entry = results[i];
    if (!entry || entry.name !== UPDATE_PLAN_TOOL_NAME) continue;
    const raw = extractPlanArgsFromToolResult(entry.content);
    if (!raw || !Array.isArray(raw.plan) || raw.plan.length === 0) continue;
    // ⭐ fix-32 W1 —— 归一化后再返回（与弹窗同一份快照）。
    const normalized = normalizePlanArgs(raw);
    if (!normalized) continue;
    return normalized;
  }
  return null;
}

interface Props {
  explanation?: string;
  plan: PlanItemType[];
  /** v1.0.32 — 内嵌模式（PlanStrip 展开区）：不带卡片边框/背景，
   *  只渲染内容，外层滚动容器负责框。消息流里保持完整卡。 */
  bare?: boolean;
}

export const PlanBlock: React.FC<Props> = ({ explanation, plan, bare }) => {
  const completed = plan.filter((p) => p.status === 'completed').length;

  if (bare) {
    return (
      <>
        {explanation && (
          <p className="text-xs italic text-claude-textSecondary mb-2 px-1 pt-1">{explanation}</p>
        )}
        <div className="px-1 pb-1">
          {plan.length === 0 ? (
            <p className="text-xs text-claude-textTertiary">（空计划）</p>
          ) : (
            <>
              <ul className="list-none m-0 p-0">
                {plan.map((item, index) => (
                  <PlanItem key={index} step={item.step} status={item.status} />
                ))}
              </ul>
              <div className="mt-1.5 text-[11px] text-claude-textTertiary">
                已完成 {completed}/{plan.length}
              </div>
            </>
          )}
        </div>
      </>
    );
  }

  return (
    // v1.0.32 — 弹窗家族（图1）：半透明浅灰卡，保留左侧 accent 条标识计划
    <div
      className="pop-card my-2 px-4 py-3"
      style={{ borderLeft: '3px solid var(--claude-accent, #6366f1)' }}
    >
      {explanation && (
        <p className="text-xs italic text-claude-textSecondary mb-2">{explanation}</p>
      )}
      {plan.length === 0 ? (
        <p className="text-xs text-claude-textTertiary">（空计划）</p>
      ) : (
        <>
          <ul className="list-none m-0 p-0">
            {plan.map((item, index) => (
              <PlanItem key={index} step={item.step} status={item.status} />
            ))}
          </ul>
          <div className="mt-1.5 text-[11px] text-claude-textTertiary">
            已完成 {completed}/{plan.length}
          </div>
        </>
      )}
    </div>
  );
};
