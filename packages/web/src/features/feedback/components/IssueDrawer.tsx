/**
 * features/feedback/components/IssueDrawer.tsx —— 反馈详情抽屉（两态）（plan 099 / §22 W-C）
 *
 * 设计稿三态里的前两态：
 * - **详情态**：问题描述 / 公开评论 / 相似 issue Top3；
 * - **认领态**：在抽屉内**切换**（不再叠第二层弹窗），展示认领响应里的 context
 *   —— 含**私有崩溃摘要**与关联任务。
 *
 * ⭐ 崩溃摘要只在认领态出现（服务端只在 claim 响应里下发它，详情响应根本没有）。
 *
 * @module features/feedback/components/IssueDrawer
 */
import React from 'react';

import { ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS } from '../constants';
import { formatDateTime } from '../format';
import type { FeedbackIssue, FeedbackIssueContext } from '../types';
import { DrawerShell } from './DrawerShell';
import { Alert, KeyValue, SecondaryButton, SectionTitle, Tag } from './parts';

export interface IssueDrawerProps {
  open: boolean;
  onClose: () => void;
  issue: FeedbackIssue | null;
  /** 详情态的上下文（公开评论 + 相似 issue）。 */
  detailContext?: FeedbackIssueContext | null;
  /** 认领态的上下文（公开评论 + 崩溃摘要 + 相似 + 关联任务）。 */
  claimContext?: FeedbackIssueContext | null;
  mode: 'detail' | 'claim';
  claimPending?: boolean;
  claimError?: string | null;
  onBackToDetail?: () => void;
  onConfirmClaim?: () => void;
  onHandle?: () => void;
}

export function IssueDrawer({
  open,
  onClose,
  issue,
  detailContext,
  claimContext,
  mode,
  claimPending,
  claimError,
  onBackToDetail,
  onConfirmClaim,
  onHandle,
}: IssueDrawerProps) {
  if (!issue) return null;

  const statusMeta = ISSUE_STATUS_META[issue.status] || { label: issue.status, tone: 'gray' };
  const typeMeta = ISSUE_TYPE_META[issue.type] || { label: issue.type, tone: 'gray' };
  const context = mode === 'claim' ? claimContext : detailContext;

  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      testId="issue-drawer"
      crumb={
        <>
          发现 / 反馈 / <b className="text-claude-textSecondary">{issue.publicNo}</b>
          {mode === 'claim' ? ' / 认领' : ''}
        </>
      }
      title={issue.title}
      meta={
        <span className="flex items-center gap-2 flex-wrap">
          <Tag tone={typeMeta.tone}>{typeMeta.label}</Tag>
          <span className={PRIORITY_CLASS[issue.priority ?? 2]}>P{issue.priority ?? 2}</span>
          <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
          <span className="text-claude-textTertiary">
            {issue.votes ?? 0} 票 · {issue.comments ?? 0} 评论
          </span>
        </span>
      }
      footer={
        mode === 'claim' ? (
          <>
            <SecondaryButton onClick={onBackToDetail} testId="drawer-claim-back">
              返回详情
            </SecondaryButton>
            <span className="flex-1" />
            <SecondaryButton onClick={onClose}>取消</SecondaryButton>
            <SecondaryButton
              tone="primary"
              disabled={claimPending}
              onClick={onConfirmClaim}
              testId="drawer-claim-confirm"
            >
              {claimPending ? '认领中…' : '确认认领'}
            </SecondaryButton>
          </>
        ) : (
          <>
            <SecondaryButton onClick={onClose}>关闭</SecondaryButton>
            <span className="flex-1" />
            <SecondaryButton onClick={onHandle} testId="drawer-handle">
              处理（写入会话）
            </SecondaryButton>
            <SecondaryButton
              tone="primary"
              disabled={issue.claimable !== true}
              title={issue.claimable === true ? '认领并进入租约' : issue.claimBlockedReason || '当前不可认领'}
              onClick={onConfirmClaim}
              testId="drawer-claim"
            >
              认领
            </SecondaryButton>
          </>
        )
      }
    >
      {mode === 'claim' ? (
        <div className="space-y-3">
          <Alert tone="warn" title="按编号认领">
            认领成功后服务端下发**租约令牌**（只在 sidecar 保存，界面只见掩码），
            并把 issue 推进到「修复中」。P0 / P1 条目的结案一律要平台人工审批。
          </Alert>
          {claimError ? <Alert tone="error" title="认领失败">{claimError}</Alert> : null}
        </div>
      ) : null}

      <div className="space-y-4">
        <section>
          <SectionTitle>问题描述</SectionTitle>
          <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[12px] text-claude-textSecondary leading-relaxed whitespace-pre-wrap">
            {issue.bodyMd || '（无正文）'}
          </div>
        </section>

        <section>
          <SectionTitle>公开评论</SectionTitle>
          <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1.5">
            {(context?.comments || []).length === 0 ? (
              <div className="text-[11.5px] text-claude-textTertiary">暂无公开评论。</div>
            ) : (
              (context?.comments || []).map((comment, index) => (
                <div
                  key={comment.id ?? index}
                  className="flex gap-2 items-baseline text-[12px] border-b border-claude-border/50 last:border-0 pb-1 last:pb-0"
                >
                  <span className="text-claude-textTertiary w-[84px] shrink-0 truncate">
                    {comment.author || comment.actorType || '匿名'}
                  </span>
                  <span className="text-claude-textSecondary flex-1 min-w-0 break-words">{comment.content}</span>
                  <span className="text-claude-textTertiary text-[11px] shrink-0">
                    {formatDateTime(comment.createdAt)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        <section>
          <SectionTitle>相似 issue Top3</SectionTitle>
          <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1.5">
            {(context?.similar || []).length === 0 ? (
              <div className="text-[11.5px] text-claude-textTertiary">无相似 issue。</div>
            ) : (
              (context?.similar || []).map((item, index) => (
                <div key={item.publicNo ?? index} className="flex gap-2 items-center text-[12px]">
                  <span className="font-mono text-[11.5px] text-claude-textSecondary w-[70px] shrink-0">
                    {item.publicNo}
                  </span>
                  <span className="flex-1 min-w-0 truncate text-claude-textSecondary">{item.title}</span>
                  <Tag tone={(ISSUE_TYPE_META[item.type || ''] || { tone: 'gray' }).tone}>
                    {(ISSUE_TYPE_META[item.type || ''] || { label: item.type }).label}
                  </Tag>
                  <span className="font-mono text-[11px] text-claude-accent w-[40px] text-right shrink-0">
                    {item.score ?? 0}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        {mode === 'claim' ? (
          <>
            <section>
              <SectionTitle>
                崩溃摘要 <Tag tone="red">私有</Tag>
              </SectionTitle>
              <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1">
                {context?.crash ? (
                  Object.entries(context.crash).map(([ key, value ]) => (
                    <KeyValue key={key} label={key}>
                      {String(value ?? '—')}
                    </KeyValue>
                  ))
                ) : (
                  <div className="text-[11.5px] text-claude-textTertiary">该条非崩溃类型，无崩溃摘要。</div>
                )}
                <div className="text-[11px] text-claude-textTertiary pt-1">
                  崩溃摘要是**私有**数据：只在 claim 响应的 context 里下发给认领方，公开 API 拿不到。
                </div>
              </div>
            </section>

            <section>
              <SectionTitle>关联任务</SectionTitle>
              <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1">
                {context?.task ? (
                  Object.entries(context.task).map(([ key, value ]) => (
                    <KeyValue key={key} label={key}>
                      {String(value ?? '—')}
                    </KeyValue>
                  ))
                ) : (
                  <div className="text-[11.5px] text-claude-textTertiary">无关联项目任务。</div>
                )}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </DrawerShell>
  );
}
