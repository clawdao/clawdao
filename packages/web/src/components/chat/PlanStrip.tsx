/**
 * PlanStrip — Plan 044 (W3): 会话输入框上方常驻「计划进度」小条。
 *
 * 数据源 = planSlice.current[sessionId]（update_plan 快照，UI 只读）；
 * 无 plan / 无 sessionId → 不渲染。
 *
 * v1.0.32（用户图1）两次视觉改版：
 *   - 第一次：整行宽长条 → 浅灰 pop 家族；
 *   - 第二次：太长了，改成与 token 药丸同款的**紧凑小条**（用户原话
 *     「plan 小方条，长度与 token 药丸对齐」）。两个 host（CEO / SessionPanel）
 *     把 PlanStrip 与 TokenUsageStrip 放进同一行容器并排居中。
 *   - 点击小条 → 以 pill 自身为锚点向上浮出计划清单小卡
 *     （InputAnchorPopover，宽度 320 固定、高度随内容、≤45vh 才滚动），
 *     不再是铺满消息列的展开区。
 *
 * ⭐⭐ v1.0.34 / plan 107 —— **空状态必须可见**。
 *
 * 用户 2026-11-10 截图：「员工会话窗口里，怎么没有了计划胶囊呢？」——
 * 代码里一直挂着（`SessionPanel` 输入框上方），但旧实现**无计划时整条
 * `return null`** ⇒ 「没有计划」与「这里没有这个功能」在界面上**无法区分**
 * ⇒ 用户只能理解成「被删了」。
 *
 * ⇒ 现在无计划时渲染一颗**虚线描边**的空状态胶囊 `计划 -`，点开说明
 *   「为什么是空的 + 怎么才会有」。⚠️ **不许**编造成 `计划 0/0`
 *   （那是在说「有一个空计划」= 假信息）。
 *
 * 面板合规：输入区内嵌工具条（与 TokenUsageStrip / ChatInputActions 同级），
 * 不是新面板。CEO 老板页与 SessionPanel 共用同一组件，禁止复制实现。
 *
 * @module components/chat/PlanStrip
 */

import React, { useRef, useState } from 'react';
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardDocumentListIcon,
} from '@heroicons/react/24/outline';
import { useSelector } from 'react-redux';
import { selectCurrentPlan, selectPlanHistory } from '../../store/slices/planSlice';
import type { RootState } from '../../store';
import { PlanBlock } from './PlanBlock';
import { InputAnchorPopover } from '../common/InputAnchorPopover';

interface PlanStripProps {
  /** 会话 id（与 planSlice / 消息流同 key）；无则整条不渲染。 */
  sessionId?: string | null;
}

/**
 * 紧凑 plan 小条：`[列表icon] 计划 2/5 · 当前步(截断) [箭头]`。
 * 点击 → 以 pill 为锚向上浮出完整清单（内容高度自适应）。
 *
 * v1.0.29.3 hotfix — fallback 查询：CEO / SessionPanel 的 sessionId 写入路径可能
 * 用 `clawdao:employee:<id>` 或裸 `<id>`，读取侧用 activeSessionId 也不一定对齐。
 * 先查 `sessionId`，再 history 里反查（仅取最近一条有 plan 的）。
 */
export const PlanStrip: React.FC<PlanStripProps> = ({ sessionId }) => {
  const directPlan = useSelector((state: RootState) =>
    sessionId ? selectCurrentPlan(state, sessionId) : null,
  );
  // ponytail: 当 directPlan 是 null 时，从 plan.history 里反查最近一条有内容的。
  // 这是一层薄薄的兜底——CEO 路径写 `clawdao:employee:ceo`，UI 读裸 `ceo` 时 history
  // 仍能找到最新一条。YAGNI：等具体 case 出现再加更复杂的 key 归一化。
  const fallbackPlan = useSelector((state: RootState) => {
    if (directPlan || !sessionId) return null;
    const hist = selectPlanHistory(state, sessionId);
    return hist.length > 0 ? hist[hist.length - 1] : null;
  });

  const plan = directPlan ?? fallbackPlan;
  const [expanded, setExpanded] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);

  // 无会话 ⇒ 真的什么都不该有（没有「会话」这个上下文）。
  if (!sessionId) return null;

  const hasPlan = !!plan && plan.plan.length > 0;

  // ⭐⭐ plan 107 —— 空状态：**可见**，但**不编造进度**。
  if (!hasPlan) {
    return (
      <>
        <div className="flex justify-center select-none">
          <button
            ref={btnRef}
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className={
              'inline-flex items-center gap-1.5 rounded-full border border-dashed border-claude-border bg-transparent px-2.5 py-1 text-xs text-claude-textTertiary transition-all hover:text-claude-textSecondary ' +
              (expanded ? 'border-claude-textTertiary/60' : '')
            }
            aria-expanded={expanded}
            title="尚未建立计划（模型还没有调用 update_plan）"
            data-plan-strip="empty"
          >
            <ClipboardDocumentListIcon className="w-3.5 h-3.5 shrink-0" />
            <span className="whitespace-nowrap">计划 -</span>
            {expanded ? (
              <ChevronUpIcon className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <ChevronDownIcon className="w-3.5 h-3.5 shrink-0" />
            )}
          </button>
        </div>
        <InputAnchorPopover
          open={expanded}
          onDismiss={() => setExpanded(false)}
          ariaLabel="计划清单"
          anchor={btnRef.current}
          width={320}
          layer="inline"
          heightCap={typeof window !== 'undefined' ? Math.floor(window.innerHeight * 0.45) : 320}
        >
          <div className="px-3 py-2.5" data-plan-strip-empty-card="1">
            <div className="flex items-baseline justify-between gap-3 pb-1.5 pop-rule" style={{ borderBottomWidth: 1, borderBottomStyle: 'solid' }}>
              <span className="pop-text text-xs font-semibold">计划清单</span>
              <span className="pop-faint text-[10px]">尚未建立</span>
            </div>
            <p className="pop-text text-xs leading-relaxed pt-2">
              本会话还没有计划 —— 模型遇到多步骤任务时会先调用{' '}
              <code className="font-mono text-[11px]">update_plan</code> 建立任务清单，
              之后每完成一步都会重新同步一次，这颗胶囊就会变成「计划 N/M」。
            </p>
          </div>
        </InputAnchorPopover>
      </>
    );
  }

  const total = plan.plan.length;
  const completed = plan.plan.filter((p) => p.status === 'completed').length;
  const current = plan.plan.find((p) => p.status === 'in_progress');
  const isDone = completed === total;

  const toneClass = isDone
    ? 'text-emerald-600'
    : current
      ? 'text-claude-accent'
      : 'text-claude-textTertiary';

  return (
    <>
      <div className="flex justify-center select-none">
        <button
          ref={btnRef}
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={
            'inline-flex items-center gap-1.5 rounded-full border bg-claude-surfaceInset/80 shadow-sm px-2.5 py-1 text-xs text-claude-text transition-all hover:shadow ' +
            (expanded ? 'border-claude-accent/50' : 'border-claude-border')
          }
          aria-expanded={expanded}
          title={expanded ? '收起计划清单' : '展开计划清单'}
          data-plan-strip="active"
        >
          {isDone ? (
            <CheckCircleIcon className={`w-3.5 h-3.5 shrink-0 ${toneClass}`} />
          ) : (
            <ClipboardDocumentListIcon className={`w-3.5 h-3.5 shrink-0 ${toneClass}`} />
          )}
          <span className="font-medium tabular-nums whitespace-nowrap">
            计划 {completed}/{total}
          </span>
          {current && (
            <span className="text-claude-textSecondary truncate max-w-[150px]">
              {current.step}
            </span>
          )}
          {expanded ? (
            <ChevronUpIcon className="w-3.5 h-3.5 shrink-0 text-claude-textTertiary" />
          ) : (
            <ChevronDownIcon className="w-3.5 h-3.5 shrink-0 text-claude-textTertiary" />
          )}
        </button>
      </div>

      {/* v1.0.32 — 以 pill 为锚向上浮出小卡：宽 320、高度随内容，
          超 45vh 才滚动。Esc / 点遮罩收起。 */}
      <InputAnchorPopover
        open={expanded}
        onDismiss={() => setExpanded(false)}
        ariaLabel="计划清单"
        anchor={btnRef.current}
        width={320}
        layer="inline"
        heightCap={typeof window !== 'undefined' ? Math.floor(window.innerHeight * 0.45) : 320}
      >
        <div className="px-3 py-2.5">
          <div className="flex items-baseline justify-between gap-3 pb-1.5 pop-rule" style={{ borderBottomWidth: 1, borderBottomStyle: 'solid' }}>
            <span className="pop-text text-xs font-semibold">计划清单</span>
            <span className="pop-faint text-[10px] tabular-nums">
              已完成 {completed}/{total}
              {isDone ? ' ✓' : ''}
            </span>
          </div>
          <PlanBlock bare explanation={plan.explanation} plan={plan.plan} />
        </div>
      </InputAnchorPopover>
    </>
  );
};
