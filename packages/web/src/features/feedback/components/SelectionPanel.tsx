/**
 * features/feedback/components/SelectionPanel.tsx —— 右栏「内容」页签（v1.0.34 · plan 117）
 *
 * ⭐ 用户批注（2026-11-13）：「点击 在右侧栏的 内容浏览器 里打开吧」
 *   ⇒ 点列表里的**创意标题 / issue 标题**时，内容出现在**右栏**，
 *     而不是把抽屉糊在主区上。
 *
 * ⭐⭐ v1.0.41 / plan 199 —— **统一四段骨架**（创意与反馈共用，顺序固定）：
 *   1. 进度：创意消费服务端 `progress`（票数 / 阈值 / 步骤条 / 项目 / 应用）；
 *      反馈消费服务端 `progress` / `project`（缺失走旧字段兜底，不抛错）；
 *   2. 详情：创意标题 / 分类 / 作者 / 想法；反馈问题描述 / 公开评论 / 相似 issue；
 *   3. 时间线：创意消费 `progress.timeline`；反馈消费 `timeline`；
 *   4. 行动：按进度阶段给出动作（创意 → 由上层列表执行真实动作，单一机制）；
 *      反馈动作仍在左侧列表（认领 / 交给 ClawDao 执行 / 验证），这里只给引导。
 *
 * @module features/feedback/components/SelectionPanel
 */
import React, { useCallback, useEffect, useState } from 'react';

import { toUserFacingError } from '../../../services/gatewayError';
import { fetchIssueDetail } from '../agentApi';
import { IDEA_STATUS_META, ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS } from '../constants';
import { formatDateTime, formatRelativeTime } from '../format';
import { fetchIdeaProgress, ideaPublicUrl } from '../ideasApi';
import type {
  DiscoverSelection,
  FeedbackIdea,
  FeedbackIssue,
  FeedbackIssueContext,
  IdeaProgress,
} from '../types';
import { DetailSection } from './DetailSection';
import {
  IdeaProgressPanel,
  IdeaProgressTimeline,
  IssueProgressPanel,
  IssueTimeline,
} from './IdeaProgressPanel';
import { Alert, SecondaryButton, Tag } from './parts';

/** 创意详情「行动区」动作（由上层列表统一执行真实动作，详情不另写一套）。 */
export type IdeaDetailAction = 'claim' | 'view';

export interface SelectionPanelProps {
  selection: DiscoverSelection | null;
  /** 当前时间戳（相对时间用；由上层每秒推进，避免面板自己开定时器）。 */
  now?: number;
  /**
   * ⭐ plan 199 —— 创意行动区回调（打开列表里的「我来实现」认领抽屉 / 已认领后的执行入口）。
   * 不传时详情仍可读，行动区按钮禁用并提示在列表操作。
   */
  onIdeaAction?: (action: IdeaDetailAction, idea: FeedbackIdea) => void;
}

export function SelectionPanel({ selection, now = Date.now(), onIdeaAction }: SelectionPanelProps) {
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
    ? <IdeaContent idea={selection.idea} onAction={onIdeaAction} />
    : <IssueContent issue={selection.issue} now={now} />;
}

/** 创意详情（本地数据 + 按需补取服务端 `progress` 投影）。 */
function IdeaContent({
  idea,
  onAction,
}: {
  idea: FeedbackIdea;
  onAction?: (action: IdeaDetailAction, idea: FeedbackIdea) => void;
}) {
  const meta = IDEA_STATUS_META[idea.status || 'voting'] || { label: idea.status || '—', tone: 'gray' };
  const [progress, setProgress] = useState<IdeaProgress | null>(idea.progress ?? null);
  const [progressLoading, setProgressLoading] = useState(false);

  // 列表接口不带 `progress`（061 W3 只在公开详情附加）⇒ 选中详情时补取；失败不打断阅读。
  useEffect(() => {
    if (idea.progress) {
      setProgress(idea.progress);
      return;
    }
    let alive = true;
    setProgress(null);
    setProgressLoading(true);
    void fetchIdeaProgress({ postId: idea.id, slug: idea.slug, categorySlug: idea.categorySlug })
      .then(next => {
        if (alive) setProgress(next);
      })
      .catch(() => {
        if (alive) setProgress(null);
      })
      .finally(() => {
        if (alive) setProgressLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [idea.id, idea.progress, idea.slug, idea.categorySlug]);

  const stage = progress?.stage || null;
  const publicUrl = ideaPublicUrl({ postId: idea.id, slug: idea.slug, categorySlug: idea.categorySlug });
  const stageHint = progress?.stageLabel || meta.label;
  const votes = progress?.votes ?? idea.votes ?? 0;
  const threshold = progress?.threshold ?? idea.threshold;
  const delivered = Boolean(progress?.application?.online);

  return (
    <div className="p-4 space-y-3" data-testid="selection-panel-idea">
      <div>
        <div className="flex items-center gap-1.5 flex-wrap mb-1.5">
          <Tag tone={meta.tone}>{stageHint}</Tag>
          {idea.category ? <Tag tone="gray">{idea.category}</Tag> : null}
          {delivered ? <Tag tone="green">已交付</Tag> : null}
        </div>
        <h2 className="text-[15px] font-semibold text-claude-text leading-snug">{idea.title}</h2>
        <div className="text-[11px] text-claude-textTertiary mt-1 flex items-center gap-2 flex-wrap">
          <span>创意 #{idea.id}</span>
          <span>{idea.author || '匿名'}</span>
          <span>{votes} 票支持</span>
        </div>
      </div>

      <DetailSection
        id="progress"
        title="达标进度"
        hint={threshold && threshold > 0 ? `${votes} / ${threshold} 票` : `${votes} 票`}
      >
        {progressLoading && !progress ? (
          <div className="text-[11.5px] text-claude-textTertiary" data-testid="idea-progress-loading">
            正在读取进度…
          </div>
        ) : null}
        <IdeaProgressPanel
          progress={progress}
          fallback={{ votes: idea.votes, status: idea.status, threshold: idea.threshold }}
        />
      </DetailSection>

      <DetailSection id="content" title="创意详情">
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[12px] text-claude-textSecondary leading-relaxed whitespace-pre-wrap">
          {idea.summary || '（这条创意没有摘要）'}
        </div>
      </DetailSection>

      <DetailSection id="timeline" title="全流程时间线" hint={`${progress?.timeline?.length ?? 0} 条`}>
        <IdeaProgressTimeline events={progress?.timeline} />
      </DetailSection>

      <DetailSection id="action" title="行动">
        <IdeaActionArea
          idea={idea}
          stage={stage}
          publicUrl={publicUrl}
          progress={progress}
          onAction={onAction}
        />
      </DetailSection>
    </div>
  );
}

/**
 * 创意行动区：按**服务端阶段**给动作（不重算阶段）。
 * 真实动作统一交给列表（`onIdeaAction`）⇒ 不在详情里再写一套认领 / 执行逻辑。
 */
function IdeaActionArea({
  idea,
  stage,
  publicUrl,
  progress,
  onAction,
}: {
  idea: FeedbackIdea;
  stage: string | null;
  publicUrl: string | null;
  progress: IdeaProgress | null;
  onAction?: (action: IdeaDetailAction, idea: FeedbackIdea) => void;
}) {
  if (stage === 'reviewing') {
    return (
      <div data-testid="idea-action-reviewing" className="text-[12px] text-claude-textSecondary leading-relaxed">
        认领申请已提交，等待平台审批；通过后会自动创建应用并按你的执行方式开始。
      </div>
    );
  }

  if (stage === 'claimed' || stage === 'building') {
    return (
      <div data-testid="idea-action-executing" className="space-y-2">
        <div className="text-[12px] text-claude-textSecondary leading-relaxed">
          {stage === 'building' ? '已认领并在实现中' : '已认领'}，可在应用里查看任务与执行进度。
        </div>
        <SecondaryButton
          onClick={() => onAction?.('view', idea)}
          disabled={!onAction}
          testId="idea-detail-action-view"
        >
          查看执行 / 打开应用
        </SecondaryButton>
      </div>
    );
  }

  if (stage === 'online') {
    return (
      <div data-testid="idea-action-online" className="space-y-2">
        <div className="text-[12px] text-claude-textSecondary leading-relaxed">
          这条创意已实现并上线{progress?.application?.slug ? `（${progress.application.slug}）` : ''}。
        </div>
        <SecondaryButton
          onClick={() => onAction?.('view', idea)}
          disabled={!onAction}
          testId="idea-detail-action-view"
        >
          打开应用
        </SecondaryButton>
      </div>
    );
  }

  if (stage === 'offline') {
    return (
      <div data-testid="idea-action-offline" className="text-[12px] text-claude-textSecondary leading-relaxed">
        对应项目已下线，创意原文仍可查看。
      </div>
    );
  }

  // voting / ready / 进度缺失（旧字段兜底阶段）
  const ready = stage === 'ready';
  return (
    <div data-testid="idea-action-claim" className="space-y-2">
      <div className="text-[12px] text-claude-textSecondary leading-relaxed">
        {ready
          ? '票数已达标，可以直接认领：登记承诺并建一个项目。'
          : '还没达标也能先提交实现计划，由平台审批认领。'}
      </div>
      <div className="flex gap-1.5 flex-wrap">
        {publicUrl && !ready ? (
          <a
            href={publicUrl}
            target="_blank"
            rel="noreferrer"
            data-testid="idea-detail-vote-link"
            className="h-7 px-2.5 rounded-md text-[12px] inline-flex items-center border border-claude-border bg-claude-surface text-claude-textSecondary hover:border-claude-accent hover:text-claude-accent"
          >
            去公开页投票支持
          </a>
        ) : null}
        <SecondaryButton
          tone="primary"
          onClick={() => onAction?.('claim', idea)}
          disabled={!onAction}
          testId="idea-detail-action-claim"
        >
          {ready ? '认领并交给 ClawDao 执行' : '我来实现'}
        </SecondaryButton>
      </div>
      {!onAction ? (
        <div className="text-[11px] text-claude-textTertiary">在左侧创意列表点「我来实现」即可操作。</div>
      ) : null}
    </div>
  );
}

/** 反馈详情（要请求 `issue_agent_detail`）—— 同样按统一四段骨架渲染。 */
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
    <div className="p-4 space-y-3" data-testid="selection-panel-issue">
      <div>
        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
          <span className="font-mono text-[11.5px] text-claude-accent">{issue.publicNo}</span>
          <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
          <Tag tone={typeMeta.tone}>{typeMeta.label}</Tag>
          <span className={PRIORITY_CLASS[issue.priority ?? 2]}>{`P${issue.priority ?? 2}`}</span>
        </div>
        <h2 className="text-[15px] font-semibold text-claude-text leading-snug">{issue.title}</h2>
        <div className="text-[11px] text-claude-textTertiary mt-1 flex items-center gap-2 flex-wrap">
          {issue.updatedAt || issue.createdAt ? (
            <span>最近更新 {formatRelativeTime(issue.updatedAt || issue.createdAt, now)}</span>
          ) : null}
          <span>{issue.votes ?? 0} 票 · {issue.comments ?? 0} 评论</span>
        </div>
      </div>

      {error ? <Alert tone="error" title="读取详情失败">{error}</Alert> : null}

      <DetailSection id="progress" title="处理进度">
        <IssueProgressPanel
          progress={context?.progress}
          fallbackStatus={statusMeta.label}
          project={context?.project}
        />
      </DetailSection>

      <DetailSection id="content" title="问题描述">
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[12px] text-claude-textSecondary leading-relaxed whitespace-pre-wrap">
          {issue.bodyMd || '（无正文）'}
        </div>

        <div className="mt-3">
          <div className="text-[11.5px] text-claude-textTertiary mb-1.5">公开评论</div>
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
        </div>

        <div className="mt-3">
          <div className="text-[11.5px] text-claude-textTertiary mb-1.5">相似 issue Top3</div>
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
        </div>
      </DetailSection>

      <DetailSection id="timeline" title="全流程时间线" hint={`${context?.timeline?.length ?? 0} 条`}>
        <IssueTimeline events={context?.timeline} />
      </DetailSection>

      <DetailSection id="action" title="行动">
        <div className="text-[11.5px] text-claude-textTertiary leading-relaxed" data-testid="issue-action-hint">
          在左侧列表对这一条执行「认领」「交给 ClawDao 执行」或「验证」；执行细节收在右上角的「执行细节」里。
        </div>
      </DetailSection>
    </div>
  );
}
