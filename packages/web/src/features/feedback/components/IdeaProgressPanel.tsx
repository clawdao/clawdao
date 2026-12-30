/**
 * features/feedback/components/IdeaProgressPanel.tsx —— 创意进度 / 时间线展示（plan 199 W2/W4）
 *
 * 数据一律消费服务端投影（ddn-hub v1.8.19 plan 061）：
 *   `progress = { stage, stageLabel, votes, threshold, project, application, timeline, steps }`
 * 客户端**只做展示映射**，不重算阶段、不自造时间线（G-199-2 / G-199-5）。
 *
 * 兜底：`progress` 缺失 / 形状不完整 ⇒ 用旧字段（票数 / 推进状态）渲染并如实标注
 *   「服务端暂未提供进度投影」，绝不抛错（灰度期接口没上线也不崩）。
 *
 * @module features/feedback/components/IdeaProgressPanel
 */
import React from 'react';

import { IDEA_STATUS_META } from '../constants';
import { formatDateTime } from '../format';
import type {
  FeedbackIssueProgress,
  FeedbackProjectBrief,
  FeedbackTimelineItem,
  IdeaProgress,
  IdeaProgressTimelineEvent,
} from '../types';
import { Tag } from './parts';

/** 阶段 → 徽章色（纯展示映射；阶段值来自服务端 `stage`）。 */
const STAGE_TONE: Record<string, string> = {
  voting: 'blue',
  ready: 'gold',
  reviewing: 'purple',
  claimed: 'blue',
  building: 'gold',
  online: 'green',
  offline: 'gray',
};

export interface IdeaProgressPanelProps {
  progress?: IdeaProgress | null;
  /** 旧字段兜底（progress 缺失时展示）。 */
  fallback?: {
    votes?: number;
    status?: string;
    threshold?: number;
  };
}

/** 创意进度块：票数 / 阈值 / 阶段 / 步骤条 / 项目与任务 / 应用。 */
export function IdeaProgressPanel({ progress, fallback }: IdeaProgressPanelProps) {
  if (!progress || typeof progress !== 'object' || !progress.stage) {
    const statusMeta = IDEA_STATUS_META[fallback?.status || 'voting'] || {
      label: fallback?.status || '—',
      tone: 'gray',
    };
    return (
      <div
        data-testid="idea-progress-fallback"
        className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 space-y-1.5"
      >
        <div className="flex items-center gap-2 flex-wrap">
          <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
          <span className="text-[11.5px] text-claude-textSecondary">
            {fallback?.votes ?? 0} 票
            {typeof fallback?.threshold === 'number' && fallback.threshold > 0
              ? ` / 达标线 ${fallback.threshold} 票`
              : ''}
          </span>
        </div>
        <div className="text-[11px] text-claude-textTertiary leading-relaxed">
          服务端暂未提供进度投影，这里先按票数与推进状态展示。
        </div>
      </div>
    );
  }

  const votes = Number.isFinite(Number(progress.votes)) ? Number(progress.votes) : 0;
  const threshold = Number.isFinite(Number(progress.threshold)) ? Number(progress.threshold) : 0;
  const steps = Array.isArray(progress.steps) ? progress.steps : [];
  const ratio = threshold > 0 ? Math.min(100, Math.max(0, Math.round((votes / threshold) * 100))) : 100;
  const stageLabel = progress.stageLabel || progress.stage;

  return (
    <div data-testid="idea-progress" data-stage={progress.stage} className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <Tag tone={STAGE_TONE[progress.stage] || 'gray'} testId="idea-progress-stage">
          {stageLabel}
        </Tag>
        <span data-testid="idea-progress-votes" className="text-[11.5px] text-claude-textSecondary">
          {votes} 票{threshold > 0 ? ` / 达标线 ${threshold} 票` : ' · 不设门槛'}
        </span>
      </div>

      {threshold > 0 ? (
        <div className="h-1 rounded bg-claude-surfaceInset overflow-hidden">
          <div className="h-full bg-claude-accent" style={{ width: `${ratio}%` }} />
        </div>
      ) : null}

      {steps.length > 0 ? (
        <ol className="flex items-center gap-1 flex-wrap" data-testid="idea-progress-steps">
          {steps.map(step => {
            const state = step.state === 'done' ? 'done' : step.state === 'current' ? 'current' : 'todo';
            return (
              <li
                key={step.id}
                data-testid={`idea-progress-step-${step.id}`}
                data-state={state}
                className={`rounded px-1.5 py-0.5 text-[11px] border ${
                  state === 'done'
                    ? 'border-claude-accent/40 bg-claude-accent/10 text-claude-accent'
                    : state === 'current'
                      ? 'border-claude-accent text-claude-accent font-medium'
                      : 'border-claude-border text-claude-textTertiary'
                }`}
              >
                {step.label || step.id}
              </li>
            );
          })}
        </ol>
      ) : null}

      {progress.project ? (
        <div
          data-testid="idea-progress-project"
          className="text-[11.5px] text-claude-textSecondary flex items-center gap-2 flex-wrap"
        >
          <span>项目状态：{progress.project.stage || '—'}</span>
          <span>
            任务 {Number(progress.project.tasksDone ?? 0)}/{Number(progress.project.tasksTotal ?? 0)}
          </span>
        </div>
      ) : null}

      {progress.application ? (
        <div
          data-testid="idea-progress-application"
          className="text-[11.5px] text-claude-textSecondary flex items-center gap-2 flex-wrap"
        >
          <span>应用：{progress.application.slug || '—'}</span>
          <Tag tone={progress.application.online ? 'green' : 'gray'}>
            {progress.application.online ? '已上线' : '未上线'}
          </Tag>
          {progress.application.url ? (
            <a
              href={progress.application.url}
              target="_blank"
              rel="noreferrer"
              className="text-claude-accent underline underline-offset-2"
              data-testid="idea-progress-application-url"
            >
              打开应用
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 创意全流程时间线（消费服务端 `progress.timeline`，客户端不重算）。 */
export function IdeaProgressTimeline({ events }: { events?: IdeaProgressTimelineEvent[] | null }) {
  const list = Array.isArray(events) ? events : [];
  if (list.length === 0) {
    return (
      <div
        data-testid="idea-progress-timeline-empty"
        className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[11.5px] text-claude-textTertiary"
      >
        暂无进展记录。
      </div>
    );
  }
  return (
    <ol data-testid="idea-progress-timeline" className="space-y-1.5">
      {list.map((event, index) => (
        <li
          key={`${event.at}-${index}`}
          data-testid="idea-progress-timeline-item"
          className="flex gap-2 items-baseline text-[12px]"
        >
          <span className="text-claude-textTertiary text-[11px] w-[112px] shrink-0">
            {formatDateTime(event.at)}
          </span>
          <span className="text-claude-textSecondary flex-1 min-w-0 break-words">{event.text}</span>
        </li>
      ))}
    </ol>
  );
}

/** 反馈 issue 5 步进度（消费服务端 `progress`；缺失时用状态徽章兜底，不抛错）。 */
export function IssueProgressPanel({
  progress,
  fallbackStatus,
  project,
}: {
  progress?: FeedbackIssueProgress | null;
  fallbackStatus?: string;
  project?: FeedbackProjectBrief | null;
}) {
  const steps = progress && Array.isArray(progress.steps) ? progress.steps : [];
  return (
    <div data-testid="issue-progress" className="space-y-2">
      {steps.length > 0 ? (
        <ol className="flex items-center gap-1 flex-wrap">
          {steps.map(step => {
            const state = step.state === 'done' ? 'done' : step.state === 'current' ? 'current' : 'todo';
            return (
              <li
                key={step.id}
                data-testid={`issue-progress-step-${step.id}`}
                data-state={state}
                className={`rounded px-1.5 py-0.5 text-[11px] border ${
                  state === 'done'
                    ? 'border-claude-accent/40 bg-claude-accent/10 text-claude-accent'
                    : state === 'current'
                      ? 'border-claude-accent text-claude-accent font-medium'
                      : 'border-claude-border text-claude-textTertiary'
                }`}
              >
                {step.label || step.id}
              </li>
            );
          })}
        </ol>
      ) : (
        <div data-testid="issue-progress-fallback" className="text-[11.5px] text-claude-textTertiary">
          服务端暂未提供进度投影，当前状态：{fallbackStatus || '—'}
        </div>
      )}
      {project ? (
        <div data-testid="issue-progress-project" className="text-[11.5px] text-claude-textSecondary">
          关联项目：{project.name || project.uuid || '—'} · {project.stage || '—'} · 任务{' '}
          {Number(project.tasksDone ?? 0)}/{Number(project.tasksTotal ?? 0)}
        </div>
      ) : null}
    </div>
  );
}

/** 反馈处理时间线（服务端 `timeline` 合并评论 / 事件；缺失时如实显示暂无）。 */
export function IssueTimeline({ events }: { events?: FeedbackTimelineItem[] | null }) {
  const list = Array.isArray(events) ? events : [];
  if (list.length === 0) {
    return (
      <div
        data-testid="issue-timeline-empty"
        className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-2.5 text-[11.5px] text-claude-textTertiary"
      >
        暂无处理时间线。
      </div>
    );
  }
  return (
    <ol data-testid="issue-timeline" className="space-y-1.5">
      {list.map((event, index) => {
        const at = String(event.at ?? event.createdAt ?? '');
        const text = String(event.text ?? event.content ?? '');
        const author = String(event.author ?? event.actorType ?? '');
        return (
          <li
            key={`${at}-${index}`}
            data-testid="issue-timeline-item"
            className="flex gap-2 items-baseline text-[12px]"
          >
            <span className="text-claude-textTertiary text-[11px] w-[112px] shrink-0">
              {at ? formatDateTime(at) : '—'}
            </span>
            {author ? <span className="text-claude-textTertiary shrink-0">{author}</span> : null}
            <span className="text-claude-textSecondary flex-1 min-w-0 break-words">{text}</span>
          </li>
        );
      })}
    </ol>
  );
}
