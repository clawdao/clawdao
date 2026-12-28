/**
 * features/feedback/components/FeedbackSidePanel.tsx —— 反馈工作台的左列（plan 099 / §22 W-C）
 *
 * 设计稿的「会话面板」在本客户端的映射：设备状态卡 + 当前任务卡 + 租约心跳 + 回报动作。
 *
 * ⚠️ **回报动作都要先持有租约**（服务端 `_requireRun`）⇒ 没有租约时按钮禁用并说明原因，
 *    不做「点了才知道不行」。
 *
 * @module features/feedback/components/FeedbackSidePanel
 */
import React, { useState } from 'react';

import { showAppToast } from '../../../services/toast';
import { toUserFacingError } from '../../../services/gatewayError';
import { heartbeat, postComment, releaseLease, reportProgress, requestClose, askUser } from '../agentApi';
import { ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS } from '../constants';
import { describeLocalExecution, type LocalExecutionView } from '../dispatchState';
import { formatDateTime, formatDuration, remainingSeconds } from '../format';
import type { FeedbackDeviceStatus, FeedbackIssue } from '../types';
import type { DeviceConnectionState } from '../useAutoPair';
import { DeviceStatusCard } from './DeviceStatusCard';
import { Alert, SecondaryButton, SectionTitle, Tag } from './parts';

export interface FeedbackSidePanelProps {
  status: FeedbackDeviceStatus | null;
  /** 修复终端连接状态（plan 113：登录即自动连接）。 */
  connection: DeviceConnectionState;
  connectionError: string | null;
  onRetryConnection: () => void;
  onReconnect: () => void;
  onLogin: () => void;
  onRefreshStatus: () => void;
  /** 当前绑定的任务卡（客户端本地状态）。 */
  bound: FeedbackIssue | null;
  onClearBound: () => void;
  onOpenSession: () => void;
  /**
   * ⭐ v1.0.35 / plan 123 —— **本机执行态**（与「服务端状态」严格分开）。
   *
   * ⚠️ 默认值 = 「未交给 ClawDao 执行」⇒ 裸渲染（无 Provider）时也不会说谎。
   */
  localExecution?: LocalExecutionView;
  /** 租约剩余毫秒（由上层每秒推进）。 */
  leaseRemainingMs: number;
  /** 租约是否已过期（心跳续期后由服务端返回的时间点重算）。 */
  leaseExpired: boolean;
}

export function FeedbackSidePanel({
  status,
  connection,
  connectionError,
  onRetryConnection,
  onReconnect,
  onLogin,
  onRefreshStatus,
  bound,
  onClearBound,
  onOpenSession,
  localExecution = describeLocalExecution(null),
  leaseRemainingMs,
  leaseExpired,
}: FeedbackSidePanelProps) {
  const [comment, setComment] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'internal'>('public');
  const [percent, setPercent] = useState(0);
  const [phase, setPhase] = useState('');
  const [summary, setSummary] = useState('');
  const [questions, setQuestions] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busy, setBusy] = useState(false);

  const lease = status?.leases?.[0] || null;
  const leasePublicNo = lease?.publicNo || null;
  const canAct = Boolean(leasePublicNo) && !leaseExpired;

  const run = async (label: string, action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      showAppToast(`${label}成功`, 'info');
      onRefreshStatus();
    } catch (error) {
      showAppToast(`${label}失败：${toUserFacingError(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="w-[320px] shrink-0 border-r border-claude-border bg-claude-surface flex flex-col overflow-y-auto">
      <div className="p-3 space-y-3">
        <DeviceStatusCard
          status={status}
          connection={connection}
          error={connectionError}
          onRetry={onRetryConnection}
          onReconnect={onReconnect}
          onLogin={onLogin}
        />

        {/* 当前任务卡（客户端本地状态） */}
        <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="bound-task-card">
          <SectionTitle>当前会话任务</SectionTitle>
          {!bound ? (
            <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
              当前会话未绑定任务 —— 在「反馈」列表点「处理」把某条 issue 写入本会话。
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11.5px] text-claude-accent">{bound.publicNo}</span>
                <Tag tone="purple">进行中的任务</Tag>
              </div>
              <div className="text-[12.5px] text-claude-text leading-snug">{bound.title}</div>
              <div className="flex items-center gap-2">
                <Tag tone={(ISSUE_TYPE_META[bound.type] || { tone: 'gray' }).tone}>
                  {(ISSUE_TYPE_META[bound.type] || { label: bound.type }).label}
                </Tag>
                <span className={PRIORITY_CLASS[bound.priority ?? 2]}>P{bound.priority ?? 2}</span>
              </div>
              {/* ⭐⭐ plan 123 —— **两行**，把「平台说在修」和「本机在跑」分开。
                  以前只渲染服务端 12 态（"修复中"）⇒ 用户以为本机在修，其实没有。 */}
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-claude-textTertiary shrink-0">服务端状态</span>
                <Tag tone={(ISSUE_STATUS_META[bound.status] || { tone: 'gray' }).tone}>
                  {(ISSUE_STATUS_META[bound.status] || { label: bound.status }).label}
                </Tag>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-claude-textTertiary shrink-0">本机</span>
                <span
                  data-testid="bound-local-execution"
                  className={`text-[11px] ${
                    localExecution.tone === 'gray'
                      ? 'text-claude-textTertiary'
                      : localExecution.tone === 'red'
                        ? 'text-claude-error'
                        : localExecution.tone === 'green'
                          ? 'text-claude-accent'
                          : 'text-claude-textSecondary'
                  }`}
                >
                  {localExecution.label}
                </span>
              </div>
              <div className="flex gap-1.5">
                <SecondaryButton onClick={onOpenSession} testId="bound-open-session">
                  在老板页打开
                </SecondaryButton>
                <SecondaryButton onClick={onClearBound}>清除</SecondaryButton>
              </div>
              <div className="text-[11px] text-claude-textTertiary leading-relaxed">
                任务卡只存在本机：写入会话不会改变服务端状态。
              </div>
            </div>
          )}
        </section>

        {/* 租约 */}
        <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="lease-panel">
          <SectionTitle>租约</SectionTitle>
          {!lease ? (
            /* ⭐⭐ plan 175 —— 说清「租约是什么」：
               租约 = 本机执行器**正在执行**某条 issue 时才持有；
               浏览 / 认领 / 托管**都不需要**它 ⇒ 不再让用户以为「没租约 = 什么都没法做」。 */
            <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
              当前设备没有持有租约 —— 本机执行器接下一条托管单并开始执行时才会出现。
              浏览反馈、认领、托管都不需要租约。
            </div>
          ) : (
            <div className="space-y-2 text-[11.5px]">
              <div className="flex justify-between">
                <span className="text-claude-textTertiary">条目</span>
                <span className="font-mono text-claude-text">{lease.publicNo}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-claude-textTertiary">租约令牌</span>
                <span className="font-mono text-claude-text">{lease.leaseTokenMasked}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-claude-textTertiary">到期</span>
                <span className="text-claude-text">{formatDateTime(lease.leaseExpiresAt)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-claude-textTertiary">剩余</span>
                <span className={leaseExpired ? 'text-claude-warning' : 'text-claude-accent'}>
                  {leaseExpired ? '已过期 · 请重新认领' : formatDuration(remainingSeconds(leaseRemainingMs))}
                </span>
              </div>
              <div className="h-1 rounded bg-claude-surfaceInset overflow-hidden">
                <div
                  className={`h-full ${leaseExpired ? 'bg-claude-warning' : 'bg-claude-accent'}`}
                  style={{ width: `${Math.min(100, Math.max(0, (leaseRemainingMs / 120_000) * 100))}%` }}
                />
              </div>
              <div className="flex gap-1.5 pt-1">
                <SecondaryButton
                  disabled={busy}
                  onClick={() => run('心跳', () => heartbeat(leasePublicNo as string))}
                  testId="lease-heartbeat"
                >
                  发送心跳
                </SecondaryButton>
                <SecondaryButton
                  disabled={busy}
                  onClick={() => run('释放租约', () => releaseLease(leasePublicNo as string, 'manual-release'))}
                  testId="lease-release"
                >
                  释放租约
                </SecondaryButton>
              </div>
              <div className="text-[11px] text-claude-textTertiary leading-relaxed">
                租约令牌只在认领响应里下发一次，服务端只存 sha256；本机令牌保存在 sidecar，界面只见掩码。
                TTL 120s，靠心跳续租。
              </div>
            </div>
          )}
        </section>

        {/* 回报动作 */}
        <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="report-actions">
          <SectionTitle>回报动作</SectionTitle>
          {!canAct ? (
            /* ⭐⭐ plan 175 —— 说清「为什么现在不能回报」+「什么不受影响」。 */
            <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
              回报动作需要**先持有租约**（服务端按租约鉴权）。本机执行器接下单并开始执行后就能回报；
              浏览反馈与认领不受影响。
            </div>
          ) : (
            <div className="space-y-3">
              {/* ⭐⭐ v1.0.35 / plan 126 W6 —— **不谎报执行主体**。
                  这些评论 / 结案申请是**本机 ClawDao 代发**的（服务端会标
                  `actorType='agent'`）⇒ 界面必须先说清楚，否则等于骗作者。 */}
              <div
                className="text-[11px] text-claude-textTertiary leading-relaxed"
                data-testid="report-actions-agent-badge"
              >
                以下内容由**本机 ClawDao 代发**（服务端会把发言主体记成本机 agent）。
              </div>
              {/* 评论 */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] text-claude-textTertiary">发评论（visibility）</label>
                <textarea
                  value={comment}
                  onChange={event => setComment(event.target.value)}
                  rows={2}
                  placeholder="已复现，正在修…"
                  className="w-full px-2 py-1.5 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent resize-y"
                />
                <div className="flex gap-1.5">
                  <SecondaryButton
                    disabled={busy || !comment.trim()}
                    onClick={() =>
                      run('评论', async () => {
                        await postComment(leasePublicNo as string, comment.trim(), visibility);
                        setComment('');
                      })
                    }
                    testId="report-comment"
                  >
                    发送评论
                  </SecondaryButton>
                  <SecondaryButton
                    onClick={() => setVisibility(visibility === 'public' ? 'internal' : 'public')}
                  >
                    {visibility === 'public' ? '公开' : '内部'}
                  </SecondaryButton>
                </div>
              </div>

              {/* 进展 */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] text-claude-textTertiary">回报进展（只更新 run.progress）</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={percent}
                    onChange={event => setPercent(Number(event.target.value))}
                    className="w-16 px-2 py-1 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                  />
                  <input
                    value={phase}
                    onChange={event => setPhase(event.target.value)}
                    placeholder="阶段，如 定位根因"
                    className="flex-1 px-2 py-1 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                  />
                </div>
                <input
                  value={summary}
                  onChange={event => setSummary(event.target.value)}
                  placeholder="进展摘要"
                  className="w-full px-2 py-1 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                />
                <SecondaryButton
                  disabled={busy || !summary.trim()}
                  onClick={() =>
                    run('进展回报', async () => {
                      await reportProgress(leasePublicNo as string, {
                        percent,
                        phase: phase.trim() || '处理中',
                        summary: summary.trim(),
                      });
                      setSummary('');
                    })
                  }
                  testId="report-progress"
                >
                  回报进展
                </SecondaryButton>
              </div>

              {/* 反问 */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] text-claude-textTertiary">需要补充信息（issue 转「待补充」）</label>
                <input
                  value={questions}
                  onChange={event => setQuestions(event.target.value)}
                  placeholder="请补充触发时的租户 ID"
                  className="w-full px-2 py-1 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                />
                <SecondaryButton
                  disabled={busy || !questions.trim()}
                  onClick={() =>
                    run('反问', async () => {
                      await askUser(leasePublicNo as string, [{ question: questions.trim() }]);
                      setQuestions('');
                    })
                  }
                  testId="report-ask"
                >
                  反问用户
                </SecondaryButton>
              </div>

              {/* 结案申请 */}
              <div className="space-y-1.5">
                <label className="text-[11.5px] text-claude-textTertiary">提交完成回报（证据）</label>
                <input
                  value={evidence}
                  onChange={event => setEvidence(event.target.value)}
                  placeholder="已修复租户切换空 Provider；PR #4821；回归：切换 3 个租户均正常"
                  className="w-full px-2 py-1 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
                />
                <SecondaryButton
                  disabled={busy || !evidence.trim()}
                  onClick={() =>
                    run('完成回报', async () => {
                      await requestClose(leasePublicNo as string, { summary: evidence.trim() });
                      setEvidence('');
                    })
                  }
                  testId="report-close"
                >
                  提交完成回报
                </SecondaryButton>
                <Alert tone="warn" title="结果不是立刻变成「已修复」">
                  该调用只创建一条 pending 的 closure request，issue 转为「待验证」，**仍需平台人工审批**；
                  P0 / P1 条目一律人批。客户端无权自行 resolve。
                </Alert>
              </div>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
