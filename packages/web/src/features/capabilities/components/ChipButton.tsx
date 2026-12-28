/**
 * ChipButton —— 分类筛选芯片（「能力」弹窗的分类行）。
 *
 * ⭐ 从 `CapabilityDropdown.tsx` 拆出来：那个文件顶到 800 行硬门槛
 *   （CI `file-length` 闸门）⇒ 新增功能必须拆，不能加豁免。
 */

import React from 'react';

export interface ChipButtonProps {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
  /** 纵向排列（溢出弹层里用）。 */
  block?: boolean;
}

export const ChipButton: React.FC<ChipButtonProps> = ({
  active,
  onClick,
  label,
  count,
  block,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`${block ? 'w-full justify-between' : 'shrink-0'} px-2 py-0.5 rounded text-xs flex items-center gap-1 ${
      active
        ? 'bg-claude-accent text-white'
        : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
    }`}
  >
    <span className="truncate">{label}</span>
    <span className={`text-[10px] ${active ? 'opacity-80' : 'opacity-60'}`}>{count}</span>
  </button>
);

export default ChipButton;
