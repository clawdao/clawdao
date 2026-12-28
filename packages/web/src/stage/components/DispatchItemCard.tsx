/**
 * DispatchItemCard —— 派工条目卡片（老板页会话列 / 任务 Tab 共用一份）。
 *
 * ⭐ 批注（2026-12-13 四次）——「派工任务的背景优化」：
 *   ① **进行中**（`running`）的背景改**鲜亮**一些 —— 蓝色淡底 + 蓝色描边，
 *      与 `CeoSessionRow` 的「运行中」同一套视觉语言（蓝 = 此刻在动）；
 *   ② **完成 / 失败**（`done` / `failed`）已结束 ⇒ **取消背景**（透明底、
 *      透明描边），让历史条目退到面板底色里，不再和进行中的抢注意力；
 *   ③ `queued`（排队）还没开始，保持原来的浅灰底，与「已完成」区分开。
 *
 * ⭐ 为什么抽成独立组件：`right-panel.tsx` 已 1600+ 行、依赖十来个 slice，
 *   「背景到底给没给」这种视觉判据在那边既渲染不起来也断言不了。
 *   抽成**纯展示**组件（不碰 store / dispatch / 请求）之后，
 *   `__tests__/DispatchItemCard.test.tsx` 能直接把三种状态的类名钉死。
 */
import React from 'react';
import type { DispatchItem } from '../../store/slices/dispatch.slice';

export type DispatchStatus = DispatchItem['status'];

/** 状态文案（派工条目 / 任务 Tab 共用口径）。 */
export function dispatchStatusLabel(status: DispatchStatus): string {
  switch (status) {
    case 'running':
      return '进行中';
    case 'queued':
      return '排队';
    case 'failed':
      return '失败';
    default:
      return '完成';
  }
}

/** 状态文字颜色（与原来的 `labelClass` 完全一致）。 */
export function dispatchStatusLabelClass(status: DispatchStatus): string {
  switch (status) {
    case 'running':
      return 'text-blue-500';
    case 'failed':
      return 'text-red-500';
    case 'queued':
      return 'text-claude-textSecondary';
    default:
      return 'text-green-500';
  }
}

/**
 * 卡片底色 / 描边 —— **视觉判据的唯一来源**。
 *
 * | 状态 | 底色 | 理由 |
 * |---|---|---|
 * | running | `bg-blue-500/[0.12]` + 蓝色描边 | 进行中要鲜亮、要抢眼 |
 * | queued  | `bg-claude-surfaceInset` | 还没开始，保持中性 |
 * | done / failed | `bg-transparent` + 透明描边 | 已结束 ⇒ 取消背景，退到面板底色 |
 */
export function dispatchCardClass(status: DispatchStatus): string {
  const base = 'w-full rounded-lg px-3 py-2 border text-left transition-colors';
  switch (status) {
    case 'running':
      return `${base} bg-blue-500/[0.12] border-blue-500/40 shadow-sm hover:border-blue-500/60`;
    case 'queued':
      return `${base} bg-claude-surfaceInset border-claude-border hover:border-claude-accent/30`;
    default:
      // done / failed —— 背景取消（透明），hover 时给一点回声便于辨认可点。
      return `${base} bg-transparent border-transparent hover:bg-claude-surfaceInset/60`;
  }
}

export interface DispatchItemCardProps {
  item: DispatchItem;
  /** 点卡片 → 打开该派工对应的员工任务会话。 */
  onOpen: (item: DispatchItem) => void;
}

export const DispatchItemCard: React.FC<DispatchItemCardProps> = ({ item, onOpen }) => {
  const { status } = item;
  const running = status === 'running';
  const queued = status === 'queued';
  const failed = status === 'failed';
  const timeLabel = item.startedAt
    ? new Date(item.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className={dispatchCardClass(status)}
      title={item.error ? `失败原因：${item.error}` : undefined}
      data-testid="dispatch-item-card"
      data-status={status}
    >
      <div className="flex items-start gap-2">
        <span className="mt-1.5 shrink-0">
          {running ? (
            <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
          ) : (
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                failed ? 'bg-red-500' : queued ? 'bg-gray-400' : 'bg-green-500'
              }`}
            />
          )}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-sm text-claude-text truncate">{item.taskTitle || '（任务）'}</div>
          <div className="flex items-center gap-2 mt-0.5 min-w-0">
            <span className="text-xs text-claude-textSecondary truncate">
              {item.employeeName || item.employeeId}
            </span>
            <span className={`text-[10px] shrink-0 ${dispatchStatusLabelClass(status)}`}>
              {dispatchStatusLabel(status)}
            </span>
            {timeLabel && (
              <span className="text-[10px] text-claude-textTertiary shrink-0">{timeLabel}</span>
            )}
          </div>
          {failed && item.error && (
            <div className="text-[10px] text-red-500 truncate mt-0.5">{item.error}</div>
          )}
        </div>
        <span className="text-[10px] text-claude-accent mt-1 shrink-0">查看执行 →</span>
      </div>
    </button>
  );
};

export default DispatchItemCard;
