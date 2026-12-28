/**
 * components/FileManager/PreviewPanelMenu.tsx —— 预览面板「⋯」下拉菜单的**条目**组件
 *
 * ## 为什么单独拆出来
 *
 * `PreviewPanel.tsx` 原本已经贴着**行数硬门槛**（800 行）⇒ 再塞缩放相关的接线
 * 就会越线 ⇒ 把两个纯展示组件拆到这里（行为一字未改）。
 *
 * @module components/FileManager/PreviewPanelMenu
 */
import React from 'react';

export interface MenuItemProps {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
}

export const MenuItem: React.FC<MenuItemProps> = ({ label, shortcut, active, disabled, danger, onClick }) => (
  <button
    type="button"
    role="menuitem"
    disabled={disabled}
    onClick={disabled ? undefined : onClick}
    className={[
      'w-full px-3 py-1.5 text-left text-sm flex items-center justify-between gap-3 transition-colors',
      disabled
        ? 'text-claude-textSecondary/40 cursor-not-allowed'
        : danger
        ? 'text-red-500 hover:bg-red-500/10'
        : active
        ? 'text-claude-accent bg-claude-accent/5 hover:bg-claude-surfaceInset'
        : 'text-claude-text hover:bg-claude-surfaceInset',
    ].join(' ')}
  >
    <span className="flex items-center gap-2">
      {active && <span aria-hidden>✓</span>}
      {label}
    </span>
    {shortcut && (
      <span className="text-[10px] text-claude-textSecondary/70 ml-auto">{shortcut}</span>
    )}
  </button>
);

export const MenuDivider: React.FC = () => (
  <div className="border-t border-claude-border my-1" role="separator" />
);
