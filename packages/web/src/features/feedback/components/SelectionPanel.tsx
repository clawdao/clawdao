/**
 * features/feedback/components/SelectionPanel.tsx —— 右栏「内容」页签（v1.0.34 · plan 117）
 *
 * ⭐ 用户批注（2026-11-13）：「点击 在右侧栏的 内容浏览器 里打开吧」
 *   ⇒ 点列表里的**创意标题 / issue 标题**时，内容出现在**右栏**，
 *     而不是把抽屉糊在主区上。
 *
 * ⭐ 两类内容：
 *   - 创意（idea）⇒ 标题 / 摘要 / 分类 / 票数 / 推进状态 / 作者（**本地就有**，不额外请求）；
 *   - 反馈（issue）⇒ 正文 + 公开评论 + 相似 issue（**要请求** `issue_agent_detail`）。
 *
 * ⚠️ 只读：这里的按钮只有「刷新」（重取详情）。**认领 / 处理**仍在主区列表里
 *   —— 一个动作只留在一个地方（不在两处各留一份入口）。
 *
 * @module features/feedback/components/SelectionPanel
 */
import React, { useCallback, useEffect, useState } from 'react';

import { toUserFacingError } from '../../../services/gatewayError';
import { fetchIssueDetail } from '../agentApi';
import { IDEA_STATUS_META, ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS } from '../constants';
import { formatDateTime, formatRelativeTime } from '../format';
import type { DiscoverSelection, FeedbackIdea, FeedbackIssue, FeedbackIssueContext } from '../types';
import { Alert, SectionTitle, Tag } from './parts';

export interface SelectionPanelProps {
  selection: DiscoverSelection | null;
  /** 当前时间戳（相对时间用；由上层每秒推进，避免面板自己开定时器）。 */
  now?: number;
}

export function SelectionPanel({ selection, now = Date.now() }: SelectionPanelProps) {
  if (!selection) {
    return (
      <div className="h-full flex items-center justify-center px-4" data-testid="selection-panel-empty">
        <div className="text-center">
          <div className="text-2xl mb-2">📄</div>
          <div className="text-[12.5px] text-claude-textSecondary">点左侧列表里的标题，内容在这里打开。</div>
        </div>
      </div>
    );
  }

  return selection.kind === 'idea'
    ? <IdeaContent idea={selection.idea} />
    : <IssueContent issue={selection.issue} now={now} />;
}

/** 创意详情（**本地数据**，零请求）。 */
function IdeaContent({ idea }: { idea: FeedbackIdea }) {
  const meta = IDEA_STATUS_META[idea.status || 'voting'] || { label: idea.status || '—', tone: 'gray' };
  return (
    <div className="p-3 space-y-3" data-testid="selection-panel-idea">
      <div>
        <h2 className="text-[14px] font-semibold text-claude-text leading-snug">{idea.title}</h2>
        <div className="flex items-center gap-2 mt-2 flex-wrap">
          <Tag tone={meta.tone}>{meta.label}</Tag>
          {idea.category ? <Tag tone="gray">{idea.category}</Tag> : null}
          <span className="text-[11.5px] text-claude-textTertiary">
            {idea.votes ?? 0} 票 · {idea.author || '匿名'}
          </span>
        </div>
      </div>

      <section>
        <SectionTitle>想法</SectionTitle>
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[12px] text-claude-textSecondary leading-relaxed whitespace-pre-wrap">
          {idea.summary || '（这条创意没有摘要）'}
        </div>
      </section>

      <div className="text-[11px] text-claude-textTertiary leading-relaxed">
        想认领这条创意？回左侧列表点「认领」，填一句实现计划就会为你建一个项目。
      </div>
    </div>
  );
}

/** 反馈详情（要请求 `issue_agent_detail`）。 */
function IssueContent({
  issue,
  now,
}: {
  issue: FeedbackIssue;
  now: number;
}) {
  const [context, setContext] = useState<FeedbackIssueContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const detail = await fetchIssueDetail(issue.publicNo);
      setContext(detail.context || null);
    } catch (err) {
      setContext(null);
      setError(toUserFacingError(err));
    } finally {
      setLoading(false);
    }
  }, [issue.publicNo]);

  useEffect(() => {
    void load();
  }, [load]);

  const statusMeta = ISSUE_STATUS_META[issue.status] || { label: issue.status, tone: 'gray' };
  const typeMeta = ISSUE_TYPE_META[issue.type] || { label: issue.type, tone: 'gray' };

  return (
    <div className="p-3 space-y-3" data-testid="selection-panel-issue">
      <div>
        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
          <span className="font-mono text-[11.5px] text-claude-accent">{issue.publicNo}</span>
          <Tag tone={typeMeta.tone}>{typeMeta.label}</Tag>
          <span className={PRIORITY_CLASS[issue.priority ?? 2]}>{`P${issue.priority ?? 2}`}</span>
          <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
          <span className="text-[11px] text-claude-textTertiary">
            {issue.votes ?? 0} 票 · {issue.comments ?? 0} 评论
          </span>
        </div>
        <h2 className="text-[14px] font-semibold text-claude-text leading-snug">{issue.title}</h2>
        {issue.updatedAt || issue.createdAt ? (
          <div className="text-[11px] text-claude-textTertiary mt-1">
            最近更新 {formatRelativeTime(issue.updatedAt || issue.createdAt, now)}
          </div>
        ) : null}
      </div>

      {error ? <Alert tone="error" title="读取详情失败">{error}</Alert> : null}

      <section>
        <SectionTitle>问题描述</SectionTitle>
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[12px] text-claude-textSecondary leading-relaxed whitespace-pre-wrap">
          {issue.bodyMd || '（无正文）'}
        </div>
      </section>

      <section>
        <SectionTitle>公开评论</SectionTitle>
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1.5">
          {loading ? (
            <div className="text-[11.5px] text-claude-textTertiary">加载中…</div>
          ) : (context?.comments || []).length === 0 ? (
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
                {/* ⭐⭐ v1.0.35 / plan 126 W6 —— **不谎报执行主体**：
                    服务端把本机代发的评论标成 `actorType='agent'` ⇒ 界面必须说清楚
                    「这是本机 ClawDao 代发的」，否则等于骗作者。 */}
                {comment.actorType === 'agent' ? (
                  <Tag tone="purple" testId={`agent-comment-${comment.id ?? index}`}>
                    由本机 ClawDao 代发
                  </Tag>
                ) : null}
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
    </div>
  );
}
