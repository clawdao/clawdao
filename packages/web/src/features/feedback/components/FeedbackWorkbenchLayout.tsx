/**
 * features/feedback/components/FeedbackWorkbenchLayout.tsx —— 反馈工作台默认版式（plan 202 从 FeedbackSegment 抽出）
 *
 * 默认版式（`FeedbackSegment` 未指定 `layout='discover'` 时使用）：
 *   左栏 `FeedbackSidePanel` + 主区页头 / 作用域切换 / 通知 / 筛选 / 工作台列表。
 * 发现页改用 `FeedbackDiscoverLayout`（双栏 + 执行细节抽屉）。
 *
 * @module features/feedback/components/FeedbackWorkbenchLayout
 */
import React from 'react';

import type { WorkbenchScope } from '../types';
import { Alert, SecondaryButton, Segmented } from './parts';

export interface FeedbackWorkbenchLayoutProps {
  scope: WorkbenchScope;
  onScopeChange: (scope: WorkbenchScope) => void;
  onPollClaim: () => void;
  onRefresh: () => void;
  pollClaimTitle: string;
  listReady: boolean;
  sidePanel: React.ReactNode;
  runtimeNotices: React.ReactNode;
  filterBar: React.ReactNode;
  workbench: React.ReactNode;
  executeNow: React.ReactNode;
  overlays: React.ReactNode;
}

export function FeedbackWorkbenchLayout({
  scope,
  onScopeChange,
  onPollClaim,
  onRefresh,
  pollClaimTitle,
  listReady,
  sidePanel,
  runtimeNotices,
  filterBar,
  workbench,
  executeNow,
  overlays,
}: FeedbackWorkbenchLayoutProps) {
  return (
    <div className="h-full w-full flex bg-claude-bg" data-testid="feedback-segment" data-layout="workbench">
      {sidePanel}

      <div className="flex-1 min-w-0 flex flex-col overflow-y-auto">
        <div className="px-4 py-3 space-y-2">
          {/* 页头（默认工作台布局；发现页版式见 FeedbackDiscoverLayout） */}
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h1 className="text-[17px] font-semibold text-claude-text flex items-center gap-2">
                Issue 工作台
              </h1>
              {/* ⭐ v1.0.35 / plan 123 —— 作用域切换（用户口径：**全部反馈 / 我的反馈**） */}
              <div className="mt-2">
                <Segmented
                  testId="feedback-scope-switch"
                  value={scope}
                  onChange={next => onScopeChange(next === 'mine' ? 'mine' : next === 'managed' ? 'managed' : 'all')}
                  options={[
                    { value: 'all', label: '全部反馈' },
                    { value: 'mine', label: '我的反馈' },
                    // ⭐⭐ plan 175 —— 「本机托管」：服务端**定向推给这台电脑**的托管单
                    { value: 'managed', label: '本机托管' },
                  ]}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* ⭐ 两个动作**主体不同**，措辞必须分开（Lead 裁决 1）：
                  「认领」= **人**认领（人侧端点）；这里 = **本机 ClawDao** 从公共池抢单。 */}
              {scope === 'all' ? (
                <SecondaryButton onClick={onPollClaim} testId="feedback-poll-claim" title={pollClaimTitle}>
                  让 ClawDao 自动领一条
                </SecondaryButton>
              ) : null}
              <SecondaryButton onClick={onRefresh} testId="feedback-refresh">
                刷新
              </SecondaryButton>
            </div>
          </div>

          {runtimeNotices}
          {filterBar}
          {workbench}
          {executeNow}

          {!listReady ? (
            <Alert tone="warn" title="服务端未就绪">
              服务端还没有这一路数据时，这里如实显示为不可用 —— 不画假数据。
            </Alert>
          ) : null}
        </div>
      </div>

      {overlays}
    </div>
  );
}

export default FeedbackWorkbenchLayout;
