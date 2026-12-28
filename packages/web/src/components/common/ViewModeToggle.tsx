/**
 * ViewModeToggle —— 能力中心三页共用的「卡片 / 列表」浏览方式切换
 *
 * ⭐ v1.0.37：员工 / 技能 / MCP 三页都提供两种浏览方式，默认卡片。
 *   抽到这里是为了「同一机制只写一份」，避免在三个页面各画一遍两个按钮。
 */

import React from 'react';
import { Squares2X2Icon, ListBulletIcon } from '@heroicons/react/24/outline';

export type ViewMode = 'card' | 'list';

export interface ViewModeToggleProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
}

export const ViewModeToggle: React.FC<ViewModeToggleProps> = ({ value, onChange }) => (
  <div
    data-testid="view-mode-toggle"
    role="group"
    aria-label="浏览方式"
    className="flex items-center gap-0.5 p-0.5 rounded-lg border border-claude-border bg-claude-surfaceInset shrink-0"
  >
    <button
      type="button"
      aria-label="卡片视图"
      aria-pressed={value === 'card'}
      title="卡片视图"
      onClick={() => onChange('card')}
      className={`p-1.5 rounded-md transition-colors ${
        value === 'card'
          ? 'bg-claude-accent text-white'
          : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surface'
      }`}
    >
      <Squares2X2Icon className="w-4 h-4" />
    </button>
    <button
      type="button"
      aria-label="列表视图"
      aria-pressed={value === 'list'}
      title="列表视图"
      onClick={() => onChange('list')}
      className={`p-1.5 rounded-md transition-colors ${
        value === 'list'
          ? 'bg-claude-accent text-white'
          : 'text-claude-textSecondary hover:text-claude-text hover:bg-claude-surface'
      }`}
    >
      <ListBulletIcon className="w-4 h-4" />
    </button>
  </div>
);

export default ViewModeToggle;
