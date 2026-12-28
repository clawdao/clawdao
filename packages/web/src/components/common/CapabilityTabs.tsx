/**
 * CapabilityTabs —— 能力中心的一级 / 二级 Tab 条（共用一套）
 *
 * ⭐ v1.0.37 / plan 162：demo v2 起，技能 / MCP / 员工三页都是
 *   「一级 Tab（全部 / 我的）+ 二级 Tab（我创建的 / 已安装的）」的骨架。
 *   三处各写一遍 Tab 条 = 同一机制三份 ⇒ 抽到这里。
 *
 * 语义约定（plan 162 §1.2 D1）：
 *   一级 Tab 切**内容集合**；二级 Tab 切**集合内的子集**。
 *   「动作」（创建 / 新建 / 发布）不占 Tab 位 —— 那是按钮的活。
 */

import React from 'react';

export interface CapabilityTabItem {
  /** Tab 的取值（`data-v` / onChange 的实参） */
  value: string;
  label: string;
  /** 右侧计数徽标（可选） */
  count?: number;
}

export interface CapabilityTabsProps {
  items: CapabilityTabItem[];
  /** 当前选中的 value */
  value: string;
  onChange: (value: string) => void;
  /**
   * 视觉尺寸：
   *  - `primary` —— 一级 Tab（较大、带下划线）
   *  - `secondary` —— 二级 Tab（胶囊，小）
   */
  size?: 'primary' | 'secondary';
  /** 供测试定位 */
  testId?: string;
}

export const CapabilityTabs: React.FC<CapabilityTabsProps> = ({
  items,
  value,
  onChange,
  size = 'primary',
  testId,
}) => {
  const isPrimary = size === 'primary';
  return (
    <div
      data-testid={testId}
      role="tablist"
      className={
        isPrimary
          ? 'flex items-center gap-1 border-b border-claude-border'
          : 'inline-flex items-center gap-1 p-0.5 rounded-lg bg-claude-surfaceInset'
      }
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-v={item.value}
            onClick={() => onChange(item.value)}
            className={
              isPrimary
                ? `flex items-center gap-1.5 px-3 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                    active
                      ? 'border-claude-accent text-claude-accent'
                      : 'border-transparent text-claude-textSecondary hover:text-claude-text'
                  }`
                : `px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? 'bg-claude-surface text-claude-text shadow-sm'
                      : 'text-claude-textSecondary hover:text-claude-text'
                  }`
            }
          >
            {item.label}
            {typeof item.count === 'number' && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                  active
                    ? 'bg-claude-accent/15 text-claude-accent'
                    : 'bg-claude-surface text-claude-textSecondary'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

export default CapabilityTabs;
