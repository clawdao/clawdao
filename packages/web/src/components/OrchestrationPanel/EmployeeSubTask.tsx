/**
 * v1.0.26 — 员工子任务卡片（plan 31 §8.1/§8.2 / Stage E E-3）。
 *
 * 展示单个子策略：状态符号、员工名、任务描述、耗时、错误信息。
 * 点击展开输入/输出上下文（对应 §8.2 员工详情浮窗的信息密度，
 * 用 inline 展开代替浮窗 —— 看板内不叠 modal）。
 *
 * @module components/OrchestrationPanel/EmployeeSubTask
 */

import React, { useState } from 'react';
import type { OrchestrationSubStrategy } from '@clawdao/shared-types';
import {
  formatDurationMs,
  subDurationMs,
  subStatusIcon,
  subStatusLabel,
  subStatusTextClass,
} from './format';

interface Props {
  sub: OrchestrationSubStrategy;
}

export const EmployeeSubTask: React.FC<Props> = ({ sub }) => {
  const [expanded, setExpanded] = useState(false);
  const duration = subDurationMs(sub);
  const hasContext = sub.inputContext != null || sub.outputContext != null;

  return (
    <div className="rounded border border-claude-border bg-claude-bg px-3 py-2">
      <button
        type="button"
        onClick={() => hasContext && setExpanded((v) => !v)}
        className={`w-full text-left ${hasContext ? 'cursor-pointer' : 'cursor-default'}`}
      >
        <div className="flex items-center gap-2">
          <span className={`text-xs ${subStatusTextClass(sub.status)}`}>
            {subStatusIcon(sub.status)}
          </span>
          <span className="text-xs font-medium text-claude-text">{sub.employeeName}</span>
          <span className={`text-[11px] ${subStatusTextClass(sub.status)}`}>
            {subStatusLabel(sub.status)}
          </span>
          {sub.retryPolicy !== 'none' && (
            <span className="text-[10px] text-claude-textTertiary">
              {sub.retryPolicy === 'retry_once'
                ? '失败重试一次'
                : sub.retryPolicy === 'skip_on_fail'
                  ? '失败可跳过'
                  : '失败上报 CEO'}
            </span>
          )}
          {duration != null && (
            <span className="ml-auto text-[10px] text-claude-textTertiary">
              {formatDurationMs(duration)}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-claude-textSecondary line-clamp-2">
          {sub.taskDescription}
        </p>
      </button>

      {sub.status === 'failed' && sub.errorMessage && (
        <p className="mt-1 text-[11px] text-red-600">错误: {sub.errorMessage}</p>
      )}

      {expanded && (
        <div className="mt-2 space-y-1 border-t border-claude-border pt-2">
          {sub.inputContext != null && (
            <div>
              <div className="text-[10px] text-claude-textTertiary">输入</div>
              <p className="text-[11px] text-claude-textSecondary whitespace-pre-wrap break-words">
                {sub.inputContext}
              </p>
            </div>
          )}
          {sub.outputContext != null && (
            <div>
              <div className="text-[10px] text-claude-textTertiary">输出</div>
              <p className="text-[11px] text-claude-textSecondary whitespace-pre-wrap break-words">
                {sub.outputContext}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
