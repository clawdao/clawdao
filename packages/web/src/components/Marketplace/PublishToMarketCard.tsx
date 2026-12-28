/**
 * PublishToMarketCard —— 「去发布」常驻卡片
 *
 * ⭐ v1.0.37 / plan 162 D1：「去发布」**不做成第三个 Tab**。
 *   一级 Tab 的语义是「切分内容集合」（全部 / 我的）；「去发布」是一个**动作**，
 *   塞进 Tab 会让一级 Tab 语义分裂。⇒ 它是「我的」页底部的一张常驻卡片。
 *
 * 技能页与 MCP 页各用一张，但**结构与文案骨架共用本组件** ⇒ 只有一份实现。
 */

import React from 'react';
import { CheckIcon, ArrowUpRightIcon } from '@heroicons/react/24/outline';

export interface PublishToMarketCardProps {
  /** 卡片标题（默认「去发布」） */
  title?: string;
  /** 一句话说明 */
  description: string;
  /** 主按钮文案 */
  actionLabel: string;
  /** 点主按钮 ⇒ 打开发布表单 */
  onPublish: () => void;
  /** 「发布要带上什么」清单 */
  checklist: string[];
  /** 右侧的补充说明（如「发布后的收益」） */
  aside?: { title: string; text: string };
  testId?: string;
}

export const PublishToMarketCard: React.FC<PublishToMarketCardProps> = ({
  title = '去发布',
  description,
  actionLabel,
  onPublish,
  checklist,
  aside,
  testId,
}) => {
  return (
    <div
      data-testid={testId ?? 'publish-card'}
      className="mt-4 p-4 rounded-lg border border-claude-border bg-claude-surface"
    >
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <ArrowUpRightIcon className="w-4 h-4 text-claude-accent" />
          <h3 className="text-sm font-medium text-claude-text">{title}</h3>
        </div>
        <button
          type="button"
          onClick={onPublish}
          className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-xs font-medium hover:bg-claude-accent/90 transition-colors"
        >
          {actionLabel}
        </button>
      </div>
      <p className="text-xs text-claude-textSecondary mt-1.5">{description}</p>

      <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
        <ul className="list-none m-0 p-0 space-y-1.5">
          {checklist.map((item) => (
            <li key={item} className="flex items-start gap-2 text-xs text-claude-textSecondary">
              <CheckIcon className="w-3.5 h-3.5 mt-0.5 text-green-500 shrink-0" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
        {aside && (
          <div className="bg-claude-surfaceInset rounded-lg px-3 py-2.5 text-xs text-claude-textSecondary">
            <div className="font-semibold text-claude-text mb-1">{aside.title}</div>
            {aside.text}
          </div>
        )}
      </div>
    </div>
  );
};

export default PublishToMarketCard;
