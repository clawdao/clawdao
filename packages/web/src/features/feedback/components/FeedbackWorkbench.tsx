/**
 * `features/feedback/components/FeedbackWorkbench.tsx` —— **通用 Issue 工作台主区**（plan 122 W5）
 *
 * ## 形态（设计底稿 §10.15.7 + demo v9）
 *
 * ```
 * ┌─ Issue 工作台（通用）────────────────────────────────────────────┐
 * │ 作用域切换： [ 全部反馈 ] [ 我的反馈 ]                             │
 * │ ⭐ 统计卡（fbStats）—— 一行不换行 + 溢出指示《》                    │
 * │ ▸ 列表（三道门分别渲染；托管原因**行内**写明）                       │
 * └──────────────────────────────────────────────────────────────────┘
 * ```
 *
 * ## ⚠️ 本组件只管**一个作用域**的渲染；作用域的切换态由 `FeedbackSegment` 持有
 *
 * ⇒ 这样「全部」与「我的私有」可以**各自独立**取数 / 报错 / 空态，
 *   不会出现「切作用域时两边的数据混在一起」。
 *
 * ## ⚠️ 两个统计卡区**各自独立**判断溢出（任务中心 `statGrid` / 这里 `fbStats`）
 *
 * 用的是同一个 `StatCards` 组件，但**各自持 ref** ⇒ 独立结论。
 *
 * @module features/feedback/components/FeedbackWorkbench
 */
import { useCallback, useMemo, useState } from 'react';

import { StatCards, type StatCard } from '../../task-center/components/StatCards';
import { selectWorkbenchStats, isManagedIssue } from '../workbenchStats';
import type { DaemonFact } from '../../task-center/orchestration';
import type { LocalManagedState } from '../dispatchState';
import type { FeedbackIssue, WorkbenchScope } from '../types';
import { IssueTable } from './IssueTable';
import { Alert, EmptyState } from './parts';

export interface FeedbackWorkbenchProps {
  scope: WorkbenchScope;
  items: FeedbackIssue[];
  /** 服务端总数（作用域内的总数，不是命中数）。 */
  total: number;
  loading: boolean;
  error: string | null;
  /** 降级/口径说明（公开只读 / CID 回退 / 账号维度）。 */
  queueNotice: string | null;
  /** 设备链路不可用（服务端未就绪）。 */
  listReady: boolean;
  /** 游客（未登录）。 */
  guest: boolean;
  now: number;
  leasedPublicNo: string | null;
  daemon: DaemonFact | null;
  /** ⭐ v1.0.38 / plan 175 —— **本机执行态**（按编号；只有本机知道）。 */
  localStates?: Record<string, LocalManagedState>;
  onSelectIssue: (issue: FeedbackIssue) => void;
  onClaim: (issue: FeedbackIssue) => void;
  onHandle: (issue: FeedbackIssue) => void;
  onToggleManage: (issue: FeedbackIssue, next: boolean) => void;
  /** 新建 issue 入口（作用域 = 私有 时显示在说明条下方）。 */
  onNewIssue?: () => void;
}

/**
 * 从统计算卡片（**唯一定义点**）。
 *
 * ⚠️ v1.0.38 / plan 175 —— **口径必须写进 hint**：
 *   「我的反馈」用的是**服务端总数**（`total`），而「未托管 / 已托管」数的是**本页命中**
 *   ⇒ 两个口径混在一起就会算出一个负数 ⇒ 现在两者都标清楚，且不许负数。
 */
export function buildWorkbenchCards(
  scope: WorkbenchScope,
  stats: ReturnType<typeof selectWorkbenchStats>,
  guest: boolean,
  total: number,
): StatCard[] {
  const pageCount = stats.total;
  const scopeHint = `服务端共 ${total} 条 · 本页显示 ${pageCount} 条`;
  if (scope === 'mine') {
    return [
      {
        key: 'private-total',
        label: '我的反馈',
        value: guest ? '—' : total,
        tone: 'blue',
        hint: scopeHint,
      },
      {
        key: 'private-unmanaged',
        label: '未托管',
        // ⚠️ 不许负数（托管数可能大于本页总数 ⇒ 口径不同）。
        value: guest ? '—' : Math.max(0, pageCount - stats.managed),
        tone: 'amber',
        hint: '本页命中里还没交给 ClawDao 的',
      },
      {
        key: 'private-managed',
        label: '已托管给 ClawDao',
        value: guest ? '—' : stats.managed,
        tone: 'amber',
        hint: '本页命中里已交给 ClawDao 的',
      },
    ];
  }
  if (scope === 'managed') {
    return [
      {
        key: 'managed-pushed',
        label: '下发给本机',
        value: guest ? '—' : total,
        tone: 'blue',
        hint: '服务端定向推给这台电脑的托管单',
      },
      {
        key: 'managed-scheduled',
        label: '已排期',
        value: guest ? '—' : stats.scheduledCount,
        tone: 'amber',
        hint: '服务端排好了时间，等那台机器到点接',
      },
      {
        key: 'managed-running',
        label: '执行中',
        value: guest ? '—' : stats.dispatchedCount,
        tone: 'green',
        hint: '已下发给本机，还没结算',
      },
      {
        key: 'managed-terminal',
        label: '已结束',
        value: guest ? '—' : stats.terminalCount,
        tone: 'neutral',
        hint: '服务端已结算的托管单',
      },
    ];
  }
  return [
    { key: 'total', label: 'issue 总数', value: total, tone: 'blue', hint: scopeHint },
    {
      key: 'human',
      label: '可认领（人）',
      value: stats.humanClaimable,
      tone: 'green',
      hint: '按等级 · 与类型无关',
    },
    {
      key: 'agent',
      label: 'ClawDao 能接',
      value: stats.agentClaimable,
      tone: 'green',
      hint: '按类型白名单',
    },
    { key: 'managed', label: '已托管', value: stats.managed, tone: 'amber', hint: '本机 ClawDao 手上' },
    { key: 'triage', label: '待分诊', value: stats.pendingTriage, tone: 'neutral', hint: '还没开始处理' },
    {
      key: 'first-response',
      label: '平均首响',
      value:
        stats.avgFirstResponseMinutes === null ? '—' : `${Math.round(stats.avgFirstResponseMinutes)} 分`,
      tone: 'neutral',
      hint: '只计已经有首次回复的条目',
    },
  ];
}

export function FeedbackWorkbench({
  scope,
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
  onSelectIssue,
  onClaim,
  onHandle,
  onToggleManage,
  onNewIssue,
}: FeedbackWorkbenchProps) {
  // ⭐ 分钟粒度的 now（统计 memo 的稳定 key）
  const nowMs = useMemo(() => Math.floor(now / 60_000) * 60_000, [now]);
  const stats = selectWorkbenchStats(items, nowMs);
  const cards = useMemo(
    () => buildWorkbenchCards(scope, stats, guest, total),
    [scope, stats, guest, total],
  );

  return (
    <div className="space-y-2">
      {/* ⭐ v1.0.35 / plan 123 —— **作用域说明条已删除**（用户批注⑦：「这些都是设计说明，
          不应该放这里，删除」）⇒ 说明内容不再占界面，事实改由各列/各卡片如实标注。 */}

      {/* ⭐ 统计卡（`fbStats`）—— 与任务中心 `statGrid` **各自独立**判断溢出 */}
      <StatCards
        cards={cards}
        testId="fbStats"
        ariaLabel={scope === 'mine' ? '我的反馈统计' : '全部反馈统计'}
      />

      {scope === 'mine' && onNewIssue ? (
        <div className="flex items-center gap-2">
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
          <span className="text-[10.5px] text-claude-textTertiary">
            弹窗里只有「可见性」一个开关 —— 私有与公开走同一条提交流程
          </span>
        </div>
      ) : null}

      {!listReady ? (
        <Alert tone="warn" title="队列暂时取不到">
          服务端还没提供这一路数据时，这里如实显示为不可用 —— 不画假数据。
        </Alert>
      ) : null}

      {queueNotice ? (
        <Alert
          tone="info"
          title={scope === 'mine' ? '取数口径说明' : scope === 'managed' ? '本机托管说明' : '当前是只读浏览'}
        >
          {queueNotice}
        </Alert>
      ) : null}

      <div className="rounded-lg border border-claude-border bg-claude-surface overflow-hidden">
        <div className="flex items-center justify-end gap-2 border-b border-claude-border px-3 py-1.5 text-[11px] text-claude-textTertiary">
          <span className="tabular-nums">
            命中 <b className="text-claude-text">{items.length}</b> 条 / 共 <b className="text-claude-text">{total}</b> 条
          </span>
        </div>
        {loading ? (
          <div className="p-6 text-center text-[12px] text-claude-textSecondary" data-testid="feedback-loading">
            加载中…
          </div>
        ) : error ? (
          <div className="p-3">
            <Alert tone="error" title="列表加载失败">{error}</Alert>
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
            onSelectIssue={onSelectIssue}
            onClaim={issuePublicNo => {
              const issue = items.find(item => item.publicNo === issuePublicNo);
              if (issue) onClaim(issue);
            }}
            onHandle={onHandle}
            onToggleManage={onToggleManage}
            daemon={daemon}
            privateScope={scope === 'mine'}
          />
        )}
      </div>
    </div>
  );
}

export default FeedbackWorkbench;
