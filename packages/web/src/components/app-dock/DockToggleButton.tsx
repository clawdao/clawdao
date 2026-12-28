/**
 * components/app-dock/DockToggleButton.tsx — Plan fix-01 (v1.0.29)
 *
 * Single header icon button that toggles the App Right Dock open
 * or closed. Replaces the legacy "浏览器 / 文件夹" two-button bar
 * on the boss stage (R2) and adds the same affordance to the
 * session panel header (R13). Reads `open` from the appDock slice
 * so both pages stay in sync even if the user opens / closes the
 * dock from either side.
 *
 * 2026-09-10 (hotfix) — switch from chevron + text label to a
 * macOS-style split sidebar icon, matching the visual language
 * users expect for a "right side panel" toggle. The label is
 * retained as `title` + `aria-label` for accessibility and
 * tooltip, but no longer takes horizontal space in the chrome.
 *
 * 2026-12-18 — 员工页与老板页统一用**同一个**侧栏 icon（`SidebarIcon`，
 * 圆角矩形 + 偏右单竖线）⇒ 删掉并存的 `classic` 变体与 `iconVariant`
 * 开关（§10 单一机制）。竖线偏右对应「应用右栏」语义。
 */
import React, { useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  selectDockOpen,
  toggleOpen,
} from '../../store/slices/appDock.slice';

/**
 * 侧栏 icon（员工页 / 老板页共用）：圆角矩形 outline + 偏右的一条竖线（描边、无填充）。
 * 竖线偏右 ⇒ 对应「应用右栏」语义，与 SF Symbols 的 `sidebar.right` 一致。
 */
function SidebarIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="4" y="4" width="16" height="16" rx="3.5" />
      <line x1="15" y1="4" x2="15" y2="20" />
    </svg>
  );
}

export interface DockToggleButtonProps {
  className?: string;
}

export function DockToggleButton({ className }: DockToggleButtonProps): React.ReactElement {
  const dispatch = useAppDispatch();
  const open = useAppSelector(selectDockOpen);
  const onClick = useCallback(() => dispatch(toggleOpen()), [dispatch]);
  const ariaLabel = open ? '收起应用右栏' : '展开应用右栏';
  return (
    <button
      onClick={onClick}
      className={
        className ??
        'w-7 h-7 inline-flex items-center justify-center rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors'
      }
      title={ariaLabel}
      aria-label={ariaLabel}
      data-testid="dock-toggle"
      data-dock-open={open ? 'true' : 'false'}
    >
      <SidebarIcon className="w-4 h-4" />
    </button>
  );
}
