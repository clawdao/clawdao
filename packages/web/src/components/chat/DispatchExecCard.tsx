/**
 * components/chat/DispatchExecCard.tsx — v1.0.34 / plan 089
 *
 * 「派工执行中」卡片 —— **带执行步骤**的那一版。
 *
 * ## 为什么要有这个组件（用户 2026-11-04 截图批注）
 *
 * > 「这里也应该有详细的「执行步骤」才对啊」+「还要有可以关闭的地方」
 *
 * 旧卡片只有「员工名 + 派工执行中 + 任务首行」三行 ⇒ 用户盯着一个**正在跑**
 * 的派工时，**看不到它到底在干什么**（唯一的线索是员工会话本身，而那要切过去）。
 *
 * ## ⭐ 复用的是**同一个** `ExecSummary`（不是第二套渲染）
 *
 * 老板页（图2）的气泡下方的执行摘要 = `components/chat/ExecSummary.tsx`
 * ⇒ 这里内嵌**同一个组件** ⇒
 *   ① 视觉**逐字一致**（图标 + 人话短语 + 「N 步」）；
 *   ② **默认收成一行、点开才展开** ⇒ 用户要的「可以关闭的地方」天然具备
 *      （`ExecSummary` 自带折叠开关，不需要另造一个）。
 *
 * ## 数据源只有一处
 *
 * 步骤来自 `chatSession.sessions[employeeSessionKey].meta.execSteps`
 * （见 `store/slices/dispatch.slice.ts` 的 `selectDispatchExecSteps`）⇒
 * 与被派工会话的气泡读的是**同一份** ⇒ 卡片与气泡不会各说各话。
 *
 * @module components/chat/DispatchExecCard
 */
import React from 'react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import type { ExecStep } from '../../services/chat/types';
import type { DispatchItem } from '../../store/slices/dispatch.slice';
import { ExecSummary } from './ExecSummary';

export interface DispatchExecCardProps {
  /** 这一次派工（sidecar 的只读投影）。 */
  dispatch: DispatchItem;
  /** 被派工会话的**全部**执行步骤（会话级，不按 messageId 过滤）。 */
  steps: ExecStep[];
}

export const DispatchExecCard: React.FC<DispatchExecCardProps> = ({ dispatch, steps }) => {
  const who = dispatch.employeeName || dispatch.employeeId;
  return (
    <div className="flex justify-start">
      <div
        className="max-w-[80%] px-4 py-2.5 rounded-xl bg-white border border-claude-border shadow-sm"
        data-testid="dispatch-exec-card"
      >
        <div className="text-xs font-semibold text-claude-accent mb-1 flex items-center gap-2">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
          {who}
          <span className="text-[10px] font-normal text-claude-textSecondary">派工执行中</span>
        </div>
        <div className="flex items-center gap-2 text-sm text-claude-textSecondary min-w-0">
          <ArrowPathIcon className="w-4 h-4 animate-spin text-claude-accent shrink-0" />
          <span className="truncate">{dispatch.taskTitle || '正在执行…'}</span>
        </div>
        {/* ⭐ 详细的「执行步骤」—— 与老板页同一个组件、同一套人话层。 */}
        {steps.length > 0 && (
          <div className="mt-2 pt-1 border-t border-claude-borderLight">
            <ExecSummary steps={steps} />
          </div>
        )}
      </div>
    </div>
  );
};

export default DispatchExecCard;
