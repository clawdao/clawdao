/**
 * features/feedback/components/IssueTable.tsx —— 反馈列表（plan 099 / §22 W-C · plan 122 W5 重做）
 *
 * ## ⭐⭐ 三道门**分别渲染**，绝不合并成一个「不可认领」
 *
 * 诊断（设计底稿 §10.12.5）：旧表把 **agent 判据**当**人**的判据渲染 ⇒
 * 对 `type='feedback'` 的 issue 显示「不可认领 · 类型不在 agent 可认领范围内」，
 * 而服务端人侧 `canClaim` **其实放行**（它全程不看 type）。
 *
 * ⇒ 现在每一行显示**两个独立标记**（门③ 由托管开关位承担）：
 *
 * | 标记 | 判据 | 缺判据时 |
 * |---|---|---|
 * | **可认领（人）** | 服务端 `humanClaimable`（**只看等级**） | 显示「以服务端为准」 |
 * | **ClawDao 能接** | 服务端 `claimable`（type 白名单） | 显示「以服务端为准」 |
 *
 * ⭐ 关键：`claimable === undefined` **不等于** `false`。旧实现把它当 `false` 渲染，
 *   这就是「未连接修复终端」被写成「不可认领」的来源。
 *
 * ## ⚠️ 默认值（硬约束 · `feedbackGuard.test.tsx` 裸渲染）
 *
 * 本组件被**裸渲染**（无 Provider、无新 prop）⇒ **所有新增 prop 都必须有默认值**。
 *
 * @module features/feedback/components/IssueTable
 */
import React from 'react';

import { ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS } from '../constants';
import { formatRelativeTime } from '../format';
import { resolveIssueGates, type GateVerdict } from '../issueGates';
import { DISPATCH_PHASE_BADGE, describeTerminalOutcomeDetail, resolveDispatchPhase, resolveManagedView, type LocalManagedState } from '../dispatchState';
import type { DaemonFact } from '../../task-center/orchestration';
import type { FeedbackIssue } from '../types';
import { SecondaryButton, Tag } from './parts';

export interface IssueTableProps {
  items: FeedbackIssue[];
  now: number;
  /** 当前设备持有的租约所属编号（有租约的行高亮）。 */
  leasedPublicNo?: string | null;
  /**
   * ⭐ v1.0.34 / plan 117 —— 点标题 / 点「详情」都**在右栏「内容」页签**打开这条 issue。
   */
  onSelectIssue: (issue: FeedbackIssue) => void;
  onClaim: (publicNo: string) => void;
  onHandle: (issue: FeedbackIssue) => void;

  // ── ⭐ plan 122 W5 新增（**全部有默认值** —— 本组件会被裸渲染）──────────
  /** 托管的行内开关：切到「开」⇒ 弹排期弹窗（由调用方处理），不直接托管。 */
  onToggleManage?: (issue: FeedbackIssue, next: boolean) => void;
  /** 本机 daemon 事实（算「已下发 · xxx」三态标记）。 */
  daemon?: DaemonFact | null;
  /**
   * ⭐⭐ v1.0.38 / plan 175 —— **本机执行态**（按编号；**只有本机知道**）。
   *
   * ⚠️ 用于把托管单说成人话：「已排期：明天 09:00 执行」/「已下发 · 等本机启动」/
   *   「执行中」/「本机已完成」/「本机已阻塞」。
   */
  localStates?: Record<string, LocalManagedState>;
  /** 作用域是「我的私有 issue」⇒ 隐藏认领相关列（私有单不需要认领）。 */
  privateScope?: boolean;
  /**
   * ⭐ plan 202 —— 布局：`table`（默认，既有宽表）或 `cards`（发现 › 反馈 双栏左列表的卡片行）。
   * 两者共用同一套判据与测试锚点（单一机制）。
   */
  layout?: 'table' | 'cards';
  /** 卡片布局下的当前选中行（高亮）。 */
  selectedPublicNo?: string | null;
}

/** 门状态的短标签（**人话**，不出现字段名 / 端点 —— G8）。 */
const GATE_TEXT: Record<GateVerdict, string> = {
  yes: '可以',
  no: '不可以',
  unknown: '以服务端为准',
};

/** 一个门标记。 */
function GatePill({
  label,
  verdict,
  reason,
  testId,
  tone,
}: {
  label: string;
  verdict: GateVerdict;
  reason?: string;
  testId: string;
  tone: 'green' | 'gray' | 'amber' | 'red';
}) {
  const toneClass =
    tone === 'green'
      ? 'border-claude-accent/40 bg-claude-accent/10 text-claude-accent'
      : tone === 'red'
        ? 'border-claude-error/40 bg-claude-error/10 text-claude-error'
        : tone === 'amber'
          ? 'border-claude-warning/40 bg-claude-warning/10 text-claude-warning'
          : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary';
  return (
    <span
      data-testid={testId}
      data-verdict={verdict}
      title={reason || label}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] whitespace-nowrap ${toneClass}`}
    >
      {label}
      {verdict === 'no' && reason ? <span className="opacity-80">· {reason}</span> : null}
      {verdict === 'unknown' ? <span className="opacity-70">· {GATE_TEXT.unknown}</span> : null}
    </span>
  );
}

/** 单行 issue 的派生展示事实（table / cards 两种布局共用，判据只有这一份）。 */
function deriveIssueRowModel(
  issue: FeedbackIssue,
  ctx: {
    leasedPublicNo?: string | null;
    now: number;
    daemon: DaemonFact | null;
    localStates: Record<string, LocalManagedState>;
  },
) {
  const statusMeta = ISSUE_STATUS_META[issue.status] || { label: issue.status, tone: 'gray' };
  const typeMeta = ISSUE_TYPE_META[issue.type] || { label: issue.type, tone: 'gray' };
  const leased = ctx.leasedPublicNo === issue.publicNo;
  const gates = resolveIssueGates(issue);
  const isPrivate = issue.visibility === 'private';
  const mgEnabled = issue.autoManage?.mgEnabled === true || issue.srv === true;
  const phase = resolveDispatchPhase({ autoManage: issue.autoManage, daemon: ctx.daemon });
  const managedView = resolveManagedView({
    autoManage: issue.autoManage,
    daemon: ctx.daemon,
    local: ctx.localStates[issue.publicNo] ?? null,
    now: ctx.now,
    outcome: issue.managedOutcome,
  });
  const managedTerminal = Boolean(issue.autoManage?.terminalAt || issue.managedHistory);
  const canRehost =
    managedTerminal
    && (issue.managedOutcome?.state === 'failed' || issue.managedOutcome?.state === 'cancelled');
  const hasManagedFact = mgEnabled || Boolean(ctx.localStates[issue.publicNo]);
  const localRunning = ctx.localStates[issue.publicNo]?.status === 'running';
  const hostClosed = issue.canHost === false;
  const reasonText = hostClosed
    ? '服务端判定：这条不能再托管'
    : managedTerminal
      ? canRehost
        ? `${describeTerminalOutcomeDetail(issue.managedOutcome)}（可点「重新托管」开新一轮）`
        : describeTerminalOutcomeDetail(issue.managedOutcome)
      : mgEnabled
        ? localRunning
          ? '执行中 · 停止请中止对应员工会话'
          : managedView.label
        : gates.manage.verdict === 'no'
          ? gates.manage.reason
          : '作者或已认领者可托管';
  return {
    statusMeta,
    typeMeta,
    leased,
    gates,
    isPrivate,
    mgEnabled,
    phase,
    managedView,
    managedTerminal,
    canRehost,
    hasManagedFact,
    localRunning,
    hostClosed,
    reasonText,
  };
}

export function IssueTable({
  items,
  now,
  leasedPublicNo,
  onSelectIssue,
  onClaim,
  onHandle,
  onToggleManage,
  daemon = null,
  localStates = {},
  privateScope = false,
  layout = 'table',
  selectedPublicNo = null,
}: IssueTableProps) {
  if (layout === 'cards') {
    return (
      <div className="divide-y divide-claude-border/60" data-testid="issue-table">
        {items.map(issue => {
          const m = deriveIssueRowModel(issue, { leasedPublicNo, now, daemon, localStates });
          const { statusMeta, typeMeta, leased, gates, isPrivate, mgEnabled, phase, managedView, managedTerminal, canRehost, hasManagedFact, localRunning, hostClosed, reasonText } = m;
          const selected = selectedPublicNo === issue.publicNo;
          return (
            <div
              key={issue.publicNo}
              data-testid={`issue-row-${issue.publicNo}`}
              data-selected={selected ? 'true' : 'false'}
              onClick={() => onSelectIssue(issue)}
              className={`flex items-start gap-3 px-3.5 py-2.5 cursor-pointer transition-colors ${
                selected
                  ? 'bg-claude-accent/5 shadow-[inset_2px_0_0_0_var(--claude-accent)]'
                  : leased
                    ? 'bg-claude-accent/5'
                    : 'hover:bg-claude-surfaceHover'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-mono text-[11px] text-claude-accent shrink-0">{issue.publicNo}</span>
                  <button
                    type="button"
                    onClick={event => {
                      event.stopPropagation();
                      onSelectIssue(issue);
                    }}
                    title={issue.title}
                    data-testid={`issue-open-${issue.publicNo}`}
                    className="min-w-0 text-left truncate text-[13px] font-medium text-claude-text hover:text-claude-accent"
                  >
                    {issue.title}
                  </button>
                  {isPrivate ? (
                    <span
                      data-testid={`issue-private-badge-${issue.publicNo}`}
                      className="shrink-0 rounded bg-claude-purple/10 px-1 py-0.5 text-[10px] text-claude-purple whitespace-nowrap"
                      title="同一条 issue，只是可见域是「只有你」"
                    >
                      私有
                    </span>
                  ) : null}
                </div>
                <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px] text-claude-textTertiary">
                  <Tag tone={typeMeta.tone}>{typeMeta.label}</Tag>
                  <span className={PRIORITY_CLASS[issue.priority ?? 2] || PRIORITY_CLASS[2]}>
                    P{issue.priority ?? 2}
                  </span>
                  <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
                  <span>{issue.votes ?? 0} 票 · {issue.comments ?? 0} 评论</span>
                  <span>{formatRelativeTime(issue.updatedAt || issue.createdAt, now)}</span>
                </div>
                <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[11px]">
                  <GatePill
                    testId={`gate-human-${issue.publicNo}`}
                    label={isPrivate ? '不需认领' : '可认领'}
                    verdict={gates.human.verdict}
                    reason={isPrivate ? '私有 issue 天生是你的' : gates.human.reason}
                    tone={gates.human.verdict === 'yes' ? 'green' : gates.human.verdict === 'no' ? 'amber' : 'gray'}
                  />
                  <GatePill
                    testId={`gate-agent-${issue.publicNo}`}
                    label="ClawDao 能接"
                    verdict={gates.agent.verdict}
                    reason={gates.agent.reason}
                    tone={gates.agent.verdict === 'yes' ? 'green' : gates.agent.verdict === 'no' ? 'red' : 'gray'}
                  />
                  {hostClosed ? (
                    <span data-testid={`manage-done-${issue.publicNo}`} className="text-[11px] text-claude-textSecondary">
                      已完成
                    </span>
                  ) : managedTerminal ? (
                    <span className="text-[11px] text-claude-textTertiary">只读回执</span>
                  ) : onToggleManage ? (
                    <label
                      className="inline-flex items-center gap-1 cursor-pointer"
                      onClick={event => {
                        event.stopPropagation();
                        if (gates.manage.verdict === 'no') event.preventDefault();
                      }}
                      title={
                        gates.manage.verdict === 'no'
                          ? gates.manage.reason
                          : '托管 = 把这条交给这台电脑上的 ClawDao（服务端判据：作者或已认领者）'
                      }
                    >
                      <input
                        type="checkbox"
                        checked={mgEnabled}
                        disabled={gates.manage.verdict === 'no' || localRunning}
                        onChange={event => onToggleManage(issue, event.target.checked)}
                        data-testid={`manage-toggle-${issue.publicNo}`}
                        className="shrink-0"
                      />
                      <span className="text-[11px] text-claude-textSecondary">
                        {mgEnabled ? '已托管' : '交给 ClawDao'}
                      </span>
                    </label>
                  ) : (
                    <span className="text-[11px] text-claude-textTertiary">
                      {mgEnabled ? '已托管' : '未托管'}
                    </span>
                  )}
                  {phase !== 'idle' && !managedTerminal ? (
                    <span
                      data-testid={`dispatch-badge-${issue.publicNo}`}
                      data-phase={phase}
                      className="rounded bg-claude-blue/10 px-1.5 py-0.5 text-[10px] text-claude-blue whitespace-nowrap"
                    >
                      {DISPATCH_PHASE_BADGE[phase]}
                    </span>
                  ) : null}
                  {hasManagedFact ? (
                    <span
                      data-testid={`managed-view-${issue.publicNo}`}
                      data-managed-tone={managedView.tone}
                      className="rounded bg-claude-surfaceInset px-1.5 py-0.5 text-[10px] text-claude-textSecondary whitespace-nowrap"
                    >
                      {managedView.badge}
                    </span>
                  ) : null}
                </div>
                <div
                  data-testid={`manage-reason-${issue.publicNo}`}
                  className={`mt-0.5 text-[10px] leading-tight ${
                    gates.manage.verdict === 'no' ? 'text-claude-warning' : 'text-claude-textTertiary'
                  }`}
                >
                  {reasonText}
                </div>
              </div>
              <div
                className="flex flex-col items-end gap-1 shrink-0"
                onClick={event => event.stopPropagation()}
              >
                <SecondaryButton onClick={() => onSelectIssue(issue)} testId={`detail-${issue.publicNo}`}>
                  详情
                </SecondaryButton>
                {privateScope || managedTerminal ? null : (
                  <SecondaryButton
                    disabled={gates.human.verdict !== 'yes'}
                    title={
                      gates.human.verdict === 'yes'
                        ? '认领这条 issue'
                        : gates.human.reason || '以服务端为准'
                    }
                    onClick={() => onClaim(issue.publicNo)}
                    testId={`claim-${issue.publicNo}`}
                  >
                    认领
                  </SecondaryButton>
                )}
                {managedTerminal ? null : (
                  <SecondaryButton onClick={() => onHandle(issue)} testId={`handle-${issue.publicNo}`}>
                    处理
                  </SecondaryButton>
                )}
                {canRehost ? (
                  <SecondaryButton
                    onClick={() => onHandle(issue)}
                    testId={`rehost-${issue.publicNo}`}
                    title="上一轮以失败 / 取消结束 —— 重新写入托管池开新一轮：服务端会清掉旧终态，本机失败的行会重新排队执行"
                  >
                    重新托管
                  </SecondaryButton>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] border-collapse" data-testid="issue-table">
        <thead>
          <tr className="bg-claude-surfaceInset/60 text-claude-textTertiary text-[11.5px]">
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">编号</th>
            <th className="text-left font-medium px-3 py-2 min-w-[240px]">标题</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">类型</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">优先级</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">状态</th>
            {/* ⭐ 三道门：① 人可认领 / ② ClawDao 能接 —— **两列分开** */}
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">可认领（人）</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">ClawDao 能接</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">托管</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">关注（票·评论）</th>
            <th className="text-left font-medium px-3 py-2 whitespace-nowrap">最近更新</th>
            <th className="text-right font-medium px-3 py-2 whitespace-nowrap">操作</th>
          </tr>
        </thead>
        <tbody>
          {items.map(issue => {
            const m = deriveIssueRowModel(issue, { leasedPublicNo, now, daemon, localStates });
            const { statusMeta, typeMeta, leased, gates, isPrivate, mgEnabled, phase, managedView, managedTerminal, canRehost, hasManagedFact, localRunning, hostClosed, reasonText } = m;

            return (
              <tr
                key={issue.publicNo}
                data-testid={`issue-row-${issue.publicNo}`}
                className={`border-t border-claude-border/60 ${leased ? 'bg-claude-accent/5' : 'hover:bg-claude-surfaceHover'}`}
              >
                <td className="px-3 py-2 font-mono text-[11.5px] text-claude-textSecondary whitespace-nowrap">
                  {issue.publicNo}
                </td>
                <td className="px-3 py-2">
                  <button
                    type="button"
                    onClick={() => onSelectIssue(issue)}
                    title={issue.title}
                    className="block text-left max-w-[340px] truncate font-medium text-claude-text hover:text-claude-accent"
                  >
                    {issue.title}
                  </button>
                  <div className="flex items-center gap-1.5 max-w-[340px]">
                    {isPrivate ? (
                      <span
                        data-testid={`issue-private-badge-${issue.publicNo}`}
                        className="shrink-0 rounded bg-claude-purple/10 px-1 py-0.5 text-[10px] text-claude-purple whitespace-nowrap"
                        title="同一条 issue，只是可见域是「只有你」"
                      >
                        私有
                      </span>
                    ) : null}
                    {issue.bodyMd ? (
                      <div className="truncate text-[11.5px] text-claude-textTertiary">{issue.bodyMd}</div>
                    ) : null}
                  </div>
                </td>
                <td className="px-3 py-2">
                  <Tag tone={typeMeta.tone}>{typeMeta.label}</Tag>
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <span className={PRIORITY_CLASS[issue.priority ?? 2] || PRIORITY_CLASS[2]}>
                    P{issue.priority ?? 2}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <Tag tone={statusMeta.tone}>{statusMeta.label}</Tag>
                </td>

                {/* ⭐ 门①：可认领（人）—— 只看等级，**与 type 无关** */}
                <td className="px-3 py-2">
                  <GatePill
                    testId={`gate-human-${issue.publicNo}`}
                    label={isPrivate ? '不需认领' : '可认领'}
                    verdict={gates.human.verdict}
                    reason={isPrivate ? '私有 issue 天生是你的' : gates.human.reason}
                    tone={gates.human.verdict === 'yes' ? 'green' : gates.human.verdict === 'no' ? 'amber' : 'gray'}
                  />
                </td>

                {/* ⭐ 门②：ClawDao 能接 —— type 白名单 */}
                <td className="px-3 py-2">
                  <GatePill
                    testId={`gate-agent-${issue.publicNo}`}
                    label="ClawDao 能接"
                    verdict={gates.agent.verdict}
                    reason={gates.agent.reason}
                    tone={gates.agent.verdict === 'yes' ? 'green' : gates.agent.verdict === 'no' ? 'red' : 'gray'}
                  />
                </td>

                {/* ⭐ 门③：可托管（开关位）+ 已下发三态标记（绝不显示「已执行」） */}
                <td className="px-3 py-2">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      {hostClosed ? (
                        // ⭐⭐ 服务端说本机不能再托管（典型：已被别的客户端执行完成）⇒
                        //   **不渲染**复选框（也不再显示已勾选的托管框），只给一个「已完成」标记。
                        <span
                          data-testid={`manage-done-${issue.publicNo}`}
                          className="text-[11px] text-claude-textSecondary"
                        >
                          已完成
                        </span>
                      ) : managedTerminal ? (
                        <span className="text-[11px] text-claude-textTertiary">只读回执</span>
                      ) : onToggleManage ? (
                        <label
                          className="inline-flex items-center gap-1 cursor-pointer"
                          title={
                            gates.manage.verdict === 'no'
                              ? gates.manage.reason
                              : '托管 = 把这条交给这台电脑上的 ClawDao（服务端判据：作者或已认领者）'
                          }
                          onClick={event => {
                            // 不可托管 ⇒ 拦截点击（原因同时**行内**可见，不只靠 hover）
                            if (gates.manage.verdict === 'no') event.preventDefault();
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={mgEnabled}
                            disabled={gates.manage.verdict === 'no' || localRunning}
                            onChange={event => onToggleManage(issue, event.target.checked)}
                            data-testid={`manage-toggle-${issue.publicNo}`}
                            className="shrink-0"
                          />
                          <span className="text-[11px] text-claude-textSecondary">
                            {mgEnabled ? '已托管' : '交给 ClawDao'}
                          </span>
                        </label>
                      ) : (
                        <span className="text-[11px] text-claude-textTertiary">
                          {mgEnabled ? '已托管' : '未托管'}
                        </span>
                      )}
                      {/* ⭐ plan 183（用户批注①：「已结束」出现 2 次）—— 终态行
                          **不再渲染三态标记**：`resolveDispatchPhase` 看到
                          `terminalAt` 就给「已结束」，而下面的托管一句话 badge
                          已经说了更具体的「已结束 · 失败 / 完成 / 取消」⇒
                          两个叠在一起就是同义词重复。终态语义只由托管 badge 说。 */}
                      {phase !== 'idle' && !managedTerminal ? (
                        <span
                          data-testid={`dispatch-badge-${issue.publicNo}`}
                          data-phase={phase}
                          className="rounded bg-claude-blue/10 px-1.5 py-0.5 text-[10px] text-claude-blue whitespace-nowrap"
                        >
                          {DISPATCH_PHASE_BADGE[phase]}
                        </span>
                      ) : null}
                      {/* ⭐⭐ plan 175 —— 托管单的**人话状态**（排期 / 等本机启动 / …）。
                          ⭐ 与上面的「三态标记」不冲突：三态只讲「下没下发」，
                          这里讲「现在到底什么情况」。 */}
                      {hasManagedFact ? (
                        <span
                          data-testid={`managed-view-${issue.publicNo}`}
                          data-managed-tone={managedView.tone}
                          className="rounded bg-claude-surfaceInset px-1.5 py-0.5 text-[10px] text-claude-textSecondary whitespace-nowrap"
                        >
                          {managedView.badge}
                        </span>
                      ) : null}
                    </div>
                    {/* ⭐⭐ plan 123 —— **行内**写明原因（用户批注：「点了没反应」）。
                        以前禁用原因只在原生 tooltip 里 ⇒ 看起来像坏了。
                        ⭐ plan 175 —— 托管中时改说**当前状态**（含排期时刻）。 */}
                    <span
                      data-testid={`manage-reason-${issue.publicNo}`}
                      className={`text-[10px] leading-tight ${
                        gates.manage.verdict === 'no' ? 'text-claude-warning' : 'text-claude-textTertiary'
                      }`}
                    >
                      {reasonText}
                    </span>
                  </div>
                </td>

                <td className="px-3 py-2 font-mono text-[11.5px] text-claude-textSecondary whitespace-nowrap">
                  {issue.votes ?? 0} 票 · {issue.comments ?? 0} 评论
                </td>
                <td className="px-3 py-2 text-[11.5px] text-claude-textSecondary whitespace-nowrap">
                  {formatRelativeTime(issue.updatedAt || issue.createdAt, now)}
                </td>
                <td className="px-3 py-2">
                  <div className="flex gap-1.5 justify-end">
                    <SecondaryButton onClick={() => onSelectIssue(issue)} testId={`detail-${issue.publicNo}`}>
                      详情
                    </SecondaryButton>
                    {privateScope || managedTerminal ? null : (
                      <SecondaryButton
                        // ⭐ 认领按钮的可用性只由**门①（人）**决定 —— 不看 type、不看 agent 判据
                        disabled={gates.human.verdict !== 'yes'}
                        title={
                          gates.human.verdict === 'yes'
                            ? '认领这条 issue'
                            : gates.human.reason || '以服务端为准'
                        }
                        onClick={() => onClaim(issue.publicNo)}
                        testId={`claim-${issue.publicNo}`}
                      >
                        认领
                      </SecondaryButton>
                    )}
                    {managedTerminal ? null : (
                      <SecondaryButton onClick={() => onHandle(issue)} testId={`handle-${issue.publicNo}`}>
                        处理
                      </SecondaryButton>
                    )}
                    {canRehost ? (
                      <SecondaryButton
                        onClick={() => onHandle(issue)}
                        testId={`rehost-${issue.publicNo}`}
                        title="上一轮以失败 / 取消结束 —— 重新写入托管池开新一轮：服务端会清掉旧终态，本机失败的行会重新排队执行"
                      >
                        重新托管
                      </SecondaryButton>
                    ) : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
