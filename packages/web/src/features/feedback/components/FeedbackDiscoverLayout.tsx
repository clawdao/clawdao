/**
 * features/feedback/components/FeedbackDiscoverLayout.tsx —— 发现 › 反馈 双栏版式（plan 202 对齐 demo）
 *
 * 版式（对齐 `project-hub-redesign-demo.html` 的 `issueSplit()`）：
 *   顶栏：作用域切换（全部反馈 / 我的反馈 / 本机托管）+ 让 ClawDao 自动领一条 + 刷新 + 执行细节
 *   左栏：反馈列表卡片行（`IssueTable layout="cards"`，保留认领 / 交给 ClawDao / 处理）
 *   右栏：常驻详情（`SelectionPanel` 反馈四段：处理进度 → 问题描述 → 全流程时间线 → 行动）
 *
 * ⚠️ 旧左栏 `FeedbackSidePanel` 移入「执行细节」抽屉（默认收起，能力一个不少）。
 * ⚠️ 数据与动作仍由 `FeedbackSegment` 持有（单一机制）——本组件只负责版式与列表态展示。
 *
 * @module features/feedback/components/FeedbackDiscoverLayout
 */
import React from 'react';

import type { DaemonFact } from '../../task-center/orchestration';
import type { LocalManagedState } from '../dispatchState';
import type { FeedbackIssue, WorkbenchScope } from '../types';
import { IssueTable } from './IssueTable';
import { SelectionPanel } from './SelectionPanel';
import { Alert, EmptyState, SecondaryButton, Segmented } from './parts';

export interface FeedbackDiscoverLayoutProps {
  scope: WorkbenchScope;
  onScopeChange: (scope: WorkbenchScope) => void;
  items: FeedbackIssue[];
  total: number;
  loading: boolean;
  error: string | null;
  queueNotice: string | null;
  listReady: boolean;
  guest: boolean;
  now: number;
  leasedPublicNo: string | null;
  daemon: DaemonFact | null;
  localStates: Record<string, LocalManagedState>;
  selectedIssue: FeedbackIssue | null;
  onSelectIssue: (issue: FeedbackIssue) => void;
  onClaim: (issue: FeedbackIssue) => void;
  onHandle: (issue: FeedbackIssue) => void;
  onToggleManage: (issue: FeedbackIssue, next: boolean) => void;
  onNewIssue: () => void;
  onPollClaim: () => void;
  onRefresh: () => void;
  pollClaimTitle: string;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** 顶部提示区（daemon 状态条 + 注册问题）。 */
  runtimeNotices?: React.ReactNode;
  /** 作用域为「全部反馈」时的筛选条。 */
  filterBar?: React.ReactNode;
  /** 「立即执行」按钮条（有托管中条目时由上层给出）。 */
  executeNow?: React.ReactNode;
  /** 抽屉内容（`FeedbackSidePanel`）。 */
  sidePanel?: React.ReactNode;
}

export function FeedbackDiscoverLayout({
  scope,
  onScopeChange,
  items,
  total,
  loading,
  error,
  queueNotice,
  listReady,
  guest,
  now,
  leasedPublicNo,
  daemon,
  localStates,
  selectedIssue,
  onSelectIssue,
  onClaim,
  onHandle,
  onToggleManage,
  onNewIssue,
  onPollClaim,
  onRefresh,
  pollClaimTitle,
  detailsOpen,
  onToggleDetails,
  runtimeNotices,
  filterBar,
  executeNow,
  sidePanel,
}: FeedbackDiscoverLayoutProps) {
  return (
    <div className="h-full w-full flex flex-col bg-claude-bg" data-testid="feedback-segment" data-layout="discover">
      {/* 顶栏：作用域 + 动作 + 执行细节 */}
      <div className="px-4 pt-3 pb-2 space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented
              testId="feedback-scope-switch"
              value={scope}
              onChange={next => onScopeChange(next === 'mine' ? 'mine' : next === 'managed' ? 'managed' : 'all')}
              options={[
                { value: 'all', label: '全部反馈' },
                { value: 'mine', label: '我的反馈' },
                // ⭐ plan 175 —— 「本机托管」：服务端**定向推给这台电脑**的托管单
                { value: 'managed', label: '本机托管' },
              ]}
            />
            {scope === 'all' ? (
              <SecondaryButton onClick={onPollClaim} testId="feedback-poll-claim" title={pollClaimTitle}>
                让 ClawDao 自动领一条
              </SecondaryButton>
            ) : null}
            <SecondaryButton onClick={onRefresh} testId="feedback-refresh">
              刷新
            </SecondaryButton>
          </div>
          <SecondaryButton
            onClick={onToggleDetails}
            testId="feedback-details-toggle"
            title="ClawDao 连接 / 当前进度 / 租约与回报（执行细节）"
          >
            {detailsOpen ? '收起执行细节' : '执行细节'}
          </SecondaryButton>
        </div>
        {runtimeNotices}
        {scope === 'all' ? filterBar : null}
      </div>

      {/* 双栏：左列表卡 + 右常驻详情（窄窗口改为上下堆叠，详情不会被 CSS 隐藏掉） */}
      <div className="flex-1 min-h-0 overflow-y-auto xl:overflow-hidden px-4 pb-4">
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.06fr)_minmax(380px,0.94fr)] gap-3.5 items-start xl:h-full xl:min-h-0">
        <section
          data-testid="feedback-list-pane"
          className="min-w-0 xl:h-full xl:overflow-y-auto rounded-xl border border-claude-border bg-claude-surface"
        >
          <div className="flex items-center justify-between gap-2 border-b border-claude-border px-3.5 py-2 text-[11px] text-claude-textTertiary">
            <span className="text-[11.5px] font-medium text-claude-textSecondary">反馈列表</span>
            <span className="tabular-nums">
              状态 · 是否可承接 ｜ 命中 <b className="text-claude-text">{items.length}</b> 条 / 共{' '}
              <b className="text-claude-text">{total}</b> 条
            </span>
          </div>

          {scope === 'mine' && onNewIssue ? (
            <div className="flex items-center gap-2 px-3.5 py-2 border-b border-claude-border/60">
              <button
                type="button"
                onClick={onNewIssue}
                disabled={guest}
                data-testid="feedback-new-issue"
                title={guest ? '请先登录' : '新建一条 issue（可选仅我可见）'}
                className="rounded-lg bg-claude-accent px-3 py-1.5 text-[12px] font-medium text-white hover:bg-claude-accentHover disabled:cursor-not-allowed disabled:opacity-50"
              >
                + 新建 issue
              </button>
            </div>
          ) : null}

          {queueNotice ? (
            <div className="px-3.5 pt-2.5">
              <Alert
                tone="info"
                title={scope === 'mine' ? '取数口径说明' : scope === 'managed' ? '本机托管说明' : '当前是只读浏览'}
              >
                {queueNotice}
              </Alert>
            </div>
          ) : null}

          {!listReady ? (
            <div className="px-3.5 pt-2.5">
              <Alert tone="warn" title="服务端未就绪">
                服务端还没有这一路数据时，这里如实显示为不可用 —— 不画假数据。
              </Alert>
            </div>
          ) : null}

          {loading ? (
            <div className="p-6 text-center text-[12px] text-claude-textSecondary" data-testid="feedback-loading">
              加载中…
            </div>
          ) : error ? (
            <div className="p-3">
              <Alert tone="error" title="列表加载失败">
                {error}
              </Alert>
            </div>
          ) : scope === 'mine' && guest ? (
            <EmptyState
              title="请先登录后查看你的反馈"
              hint="仅你可见的那几条，登录后这里就显示；网站端与手机端同样可见。"
            />
          ) : items.length === 0 ? (
            <EmptyState
              title={
                scope === 'mine'
                  ? '还没有我的反馈'
                  : scope === 'managed'
                    ? '服务端没有把托管单推给这台电脑'
                    : '当前条件下没有条目'
              }
              hint={
                scope === 'mine'
                  ? '点上方「新建 issue」建一条，可见性选「仅我可见」即可。'
                  : scope === 'managed'
                    ? '网页端点「修改托管 / 排期」后，服务端会把单推给这台电脑；没推过来通常是本机还没在服务端注册，或托管的目标机器不是这台。'
                    : '可以放宽类型 / 状态条件再试。'
              }
            />
          ) : (
            <IssueTable
              items={items}
              now={now}
              leasedPublicNo={leasedPublicNo}
              localStates={localStates}
              daemon={daemon}
              layout="cards"
              privateScope={scope === 'mine'}
              selectedPublicNo={selectedIssue?.publicNo ?? null}
              onSelectIssue={onSelectIssue}
              onClaim={publicNo => {
                const issue = items.find(item => item.publicNo === publicNo);
                if (issue) onClaim(issue);
              }}
              onHandle={onHandle}
              onToggleManage={onToggleManage}
            />
          )}

          {executeNow ? <div className="px-3.5 py-3 border-t border-claude-border/60">{executeNow}</div> : null}
        </section>

        <aside
          data-testid="feedback-detail-pane"
          className="min-w-0 xl:max-h-full xl:overflow-y-auto rounded-xl border border-claude-border bg-claude-surface"
        >
          {selectedIssue ? (
            <SelectionPanel selection={{ kind: 'issue', issue: selectedIssue }} now={now} />
          ) : (
            <div className="p-6 text-center text-[12px] text-claude-textTertiary">选中左侧一条反馈查看详情。</div>
          )}
        </aside>
        </div>
      </div>

      {/* 执行细节抽屉（默认收起；原左栏能力一个不少） */}
      {detailsOpen ? (
        <div className="fixed inset-0 z-40 flex justify-end" data-testid="feedback-details-drawer">
          <div className="absolute inset-0 bg-black/20" onClick={onToggleDetails} aria-hidden="true" />
          <div className="relative h-full flex shadow-xl bg-claude-surface">
            <button
              type="button"
              onClick={onToggleDetails}
              data-testid="feedback-details-close"
              title="收起执行细节"
              aria-label="收起执行细节"
              className="absolute -left-8 top-2 w-7 h-7 inline-flex items-center justify-center rounded-md bg-claude-surface border border-claude-border text-claude-textSecondary hover:text-claude-text"
            >
              ✕
            </button>
            {sidePanel}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default FeedbackDiscoverLayout;
