/**
 * SpaceTidyStats —— 整理面板的 **统计卡片行**（plan 166 §4.27，demo v2 落地补齐）。
 *
 * 四个状态数字一眼可见：待处理 / 已保留 / 已删除（垃圾箱 · 30 天可还原）/
 * 成稿未触碰（只读锚点）。纯展示，无行为。
 */

import React from 'react';

interface Props {
  pending: number;
  kept: number;
  trashed: number;
  /** 成稿只读锚点（规则层永不触碰）。 */
  skippedFinal: number;
}

const SpaceTidyStats: React.FC<Props> = ({ pending, kept, trashed, skippedFinal }) => (
  <div className="grid grid-cols-4 gap-2 mb-2" data-testid="tidy-stats">
    {(
      [
        [pending, '待处理'],
        [kept, '已保留'],
        [trashed, '已删除（垃圾箱 · 30 天可还原）'],
        [skippedFinal, '成稿未触碰（只读锚点）'],
      ] as const
    ).map(([n, text]) => (
      <div
        key={text}
        className="rounded border border-claude-border px-2 py-1.5 bg-claude-surfaceInset/40"
        data-testid="tidy-stat"
      >
        <b className="block text-base text-claude-text">{n}</b>
        <span className="text-[11px] text-claude-textSecondary">{text}</span>
      </div>
    ))}
  </div>
);

export default SpaceTidyStats;
