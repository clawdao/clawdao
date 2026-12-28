/**
 * SpaceTidyFilters —— 整理面板待处理页签的**来源 / 类型 chips**
 * （plan 166 §4.26，从 `SpaceTidyPanel.tsx` 拆出以满足文件长度硬阈值）。
 */

import React from 'react';
import type { TidySourceFilter } from '../../services/space/spaceTidyShared';

interface Props {
  srcFilter: TidySourceFilter;
  typeFilter: string;
  /** 类型键 → { 中文label, 待处理计数 }，按计数降序。 */
  typeCounts: [string, { label: string; n: number }][];
  onSrc: (s: TidySourceFilter) => void;
  onType: (t: string) => void;
}

const chipClass = (active: boolean) =>
  `px-1.5 py-0.5 rounded text-[11px] border ${
    active
      ? 'border-claude-accent text-claude-accent'
      : 'border-claude-border text-claude-textSecondary hover:text-claude-text'
  }`;

const SpaceTidyFilters: React.FC<Props> = ({ srcFilter, typeFilter, typeCounts, onSrc, onType }) => (
  <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-claude-border">
    {(
      [
        ['all', '全部来源'],
        ['rule', '规则清理'],
        ['ai', 'AI 提案'],
      ] as const
    ).map(([s, text]) => (
      <button key={s} data-testid={`tidy-src-${s}`} onClick={() => onSrc(s)} className={chipClass(srcFilter === s)}>
        {text}
      </button>
    ))}
    <span className="mx-1 text-claude-border">|</span>
    <button onClick={() => onType('all')} className={chipClass(typeFilter === 'all')}>
      全部类型
    </button>
    {typeCounts.map(([type, { label: text, n }]) => (
      <button key={type} data-testid={`tidy-type-${type}`} onClick={() => onType(type)} className={chipClass(typeFilter === type)}>
        {text} {n}
      </button>
    ))}
  </div>
);

export default SpaceTidyFilters;
