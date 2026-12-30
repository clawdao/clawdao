/**
 * PublishSourceList —— 统一发布页左栏：类别页签（员工 / 技能 / MCP / 应用）+ 来源列表
 */

import React from 'react';
import {
  PUBLISH_KINDS,
  PUBLISH_KIND_LABELS,
  type PublishKind,
  type PublishStatus,
} from '../../../services/marketplace/publishParse';
import type { PublishSourceItem } from '../../../services/marketplace/publishSources';

export interface PublishSourceListProps {
  collections: Record<PublishKind, PublishSourceItem[]>;
  loading: boolean;
  activeKind: PublishKind;
  selectedKey: string | null;
  onKindChange: (kind: PublishKind) => void;
  onSelect: (key: string) => void;
}

const STATUS_TEXT: Record<PublishStatus, string> = {
  ready: '可发布',
  'needs-config': '需补全',
  blocked: '不可发布',
};

const STATUS_CLASS: Record<PublishStatus, string> = {
  ready: 'bg-green-100 text-green-700',
  'needs-config': 'bg-amber-100 text-amber-700',
  blocked: 'bg-red-100 text-red-700',
};

export const PublishSourceList: React.FC<PublishSourceListProps> = ({
  collections,
  loading,
  activeKind,
  selectedKey,
  onKindChange,
  onSelect,
}) => {
  const items = collections[activeKind] ?? [];
  return (
    <aside
      data-testid="publish-source-list"
      className="w-72 shrink-0 border-r border-claude-border bg-claude-surface flex flex-col min-h-0"
    >
      <div
        role="tablist"
        data-testid="publish-kind-tabs"
        className="grid grid-cols-4 border-b border-claude-border"
      >
        {PUBLISH_KINDS.map((kind) => {
          const isActive = kind === activeKind;
          return (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-testid={`publish-kind-tab-${kind}`}
              onClick={() => onKindChange(kind)}
              className={`px-2 py-2.5 text-xs font-medium transition-colors ${
                isActive
                  ? 'text-claude-accent border-b-2 border-claude-accent bg-claude-accent/5'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
              }`}
            >
              {PUBLISH_KIND_LABELS[kind]}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {loading && items.length === 0 && (
          <p className="text-xs text-claude-textSecondary px-2 py-4">正在读取本机内容…</p>
        )}
        {!loading && items.length === 0 && (
          <p data-testid="publish-source-empty" className="text-xs text-claude-textSecondary px-2 py-4">
            当前没有可发布的「{PUBLISH_KIND_LABELS[activeKind]}」内容
          </p>
        )}
        {items.map((item) => {
          const isSelected = item.key === selectedKey;
          return (
            <button
              key={item.key}
              type="button"
              data-testid="publish-source-item"
              data-key={item.key}
              data-status={item.status}
              aria-pressed={isSelected}
              onClick={() => onSelect(item.key)}
              className={`w-full text-left px-3 py-2 rounded-lg border transition-colors ${
                isSelected
                  ? 'border-claude-accent bg-claude-accent/5'
                  : 'border-transparent hover:bg-claude-surfaceInset'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-claude-text truncate">{item.title}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${STATUS_CLASS[item.status]}`}
                >
                  {STATUS_TEXT[item.status]}
                  {item.status !== 'ready' ? ` ${item.parsed.issues.length} 项` : ''}
                </span>
              </div>
              <div className="text-[11px] text-claude-textSecondary truncate mt-0.5">
                {item.subtitle}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
};

export default PublishSourceList;
