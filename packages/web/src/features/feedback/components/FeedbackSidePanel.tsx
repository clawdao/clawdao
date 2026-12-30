/**
 * features/feedback/components/FeedbackSidePanel.tsx —— 反馈页左栏（plan 099 / §22 W-C · **plan 199 简化**）
 *
 * ## plan 199 改版（用户 2026-12-30 批注：反馈页过重，与创意页两套骨架）
 *
 * 旧版左栏并列四块重型运维面板（设备状态卡 / 当前会话任务 / 租约 / 回报动作）⇒ 信息密度高。
 * 现在收敛为**两层**，与创意详情同一套「进度 / 时间线 / 行动」语汇：
 *   1. **ClawDao 连接**：一行紧凑 chip（原设备状态卡收进这里，保留 `device-status-card` 锚点）；
 *   2. **当前进度**：当前会话任务 + 「服务端状态 / 本机」两行 + 「在老板页打开」；
 *      本机代发说明保留（`report-actions-agent-badge` —— 不谎报执行主体）；
 *   3. **执行细节**（默认收起）：租约心跳 / 释放 + 回报动作（评论 / 进展 / 反问 / 完成回报）。
 *      能力一个不少，只是不再默认铺满左栏。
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

/** 连接态 → 页头 chip 的人话（不展示内部连接枚举）。 */
function connectionLabel(connection: DeviceConnectionState): string {
  switch (connection) {
    case 'connected':
      return '已连接';
    case 'connecting':
      return '连接中…';
    default:
      return '未连接';
  }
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
  /** 执行细节默认收起（租约 / 回报表单不再默认铺满左栏）。 */
  const [detailsOpen, setDetailsOpen] = useState(false);

  const lease = status?.leases?.[0] || null;
  const leasePublicNo = lease?.publicNo || null;
  const canAct = Boolean(leasePublicNo) && !leaseExpired;
  const connected = connection === 'connected' && Boolean(status?.paired);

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
    <aside
      className="w-[300px] shrink-0 border-r border-claude-border bg-claude-surface flex flex-col overflow-y-auto"
      data-testid="feedback-side-panel"
    >
      <div className="p-3 space-y-3">
        {/* ① ClawDao 连接 chip（原「设备状态卡」整块收进这一行；保留 device-status-card 锚点） */}
        <section
          className="rounded-lg border border-claude-border bg-claude-surface px-3 py-2"
          data-testid="device-status-card"
        >
          <div className="flex items-center gap-2">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                connected ? 'bg-claude-accent' : 'bg-claude-textTertiary'
              }`}
            />
            <span className="text-[12px] font-medium text-claude-text">ClawDao {connectionLabel(connection)}</span>
            {status?.deviceName ? (
              <span className="text-[11px] text-claude-textTertiary truncate">{status.deviceName}</span>
            ) : null}
            <div className="flex-1" />
            {!connected ? (
              <SecondaryButton onClick={onLogin} testId="side-panel-login">
                登录
              </SecondaryButton>
            ) : null}
            {connection === 'error' || connectionError ? (
              <SecondaryButton onClick={onRetryConnection} testId="side-panel-retry">
                重试
              </SecondaryButton>
            ) : null}
            {connected ? (
              <SecondaryButton onClick={onReconnect} testId="side-panel-reconnect">
                重新连接
              </SecondaryButton>
            ) : null}
          </div>
          {connectionError ? (
            <div className="text-[11px] text-claude-textTertiary mt-1 leading-relaxed">{connectionError}</div>
          ) : null}
        </section>

        {/* ② 当前进度：会话任务 + 服务端/本机两行 + 在老板页打开 */}
        <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="feedback-side-progress">
          <SectionTitle>当前进度</SectionTitle>
          {!bound ? (
            <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
              当前会话未绑定任务 —— 在「反馈」列表点「处理」把某条 issue 写进本会话。
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11.5px] text-claude-accent">{bound.publicNo}</span>
                <Tag tone={(ISSUE_TYPE_META[bound.type] || { tone: 'gray' }).tone}>
                  {(ISSUE_TYPE_META[bound.type] || { label: bound.type }).label}
                </Tag>
                <span className={PRIORITY_CLASS[bound.priority ?? 2]}>P{bound.priority ?? 2}</span>
              </div>
              <div className="text-[12.5px] text-claude-text leading-snug">{bound.title}</div>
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

          {/* 本机代发标注：不谎报执行主体（plan 126 W6 / S4）；说明保留在进度区，不另开面板 */}
          {canAct ? (
            <div
              className="text-[11px] text-claude-textTertiary leading-relaxed mt-3 pt-2 border-t border-claude-border"
              data-testid="report-actions-agent-badge"
            >
              以下内容由**本机 ClawDao 代发**（服务端会把发言主体记成本机 agent）。
            </div>
          ) : null}
        </section>

        {/* ③ 执行细节（默认收起）：租约 + 回报动作，能力一个不少 */}
        <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="execution-details">
          <button
            type="button"
            onClick={() => setDetailsOpen(open => !open)}
            aria-expanded={detailsOpen}
            data-testid="execution-details-toggle"
            className="w-full flex items-center justify-between text-[12.5px] font-semibold text-claude-textSecondary"
          >
            <span className="flex items-center gap-1.5">
              <span className="w-[3px] h-3 bg-claude-accent rounded-sm" />
              执行细节（租约 / 回报）
            </span>
            <span className="text-[11px] text-claude-textTertiary">{detailsOpen ? '收起' : '展开'}</span>
          </button>

          {detailsOpen ? (
            <div className="mt-3 space-y-3" data-testid="execution-details-body">
              {/* 租约 */}
              <div data-testid="lease-panel">
                <div className="text-[11.5px] text-claude-textSecondary font-medium mb-1.5">租约</div>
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
              </div>

              {/* 回报动作 */}
              <div className="pt-2 border-t border-claude-border" data-testid="report-actions">
                <div className="text-[11.5px] text-claude-textSecondary font-medium mb-1.5">回报动作</div>
                {!canAct ? (
                  /* ⭐⭐ plan 175 —— 说清「为什么现在不能回报」+「什么不受影响」。 */
                  <div className="text-[11.5px] text-claude-textTertiary leading-relaxed">
                    回报动作需要**先持有租约**（服务端按租约鉴权）。本机执行器接下单并开始执行后就能回报；
                    浏览反馈与认领不受影响。
                  </div>
                ) : (
                  <div className="space-y-3">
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
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
