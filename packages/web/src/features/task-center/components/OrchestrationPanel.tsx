/**
 * `features/task-center/components/OrchestrationPanel.tsx` —— 编排面板（plan 122 W6 / 设计底稿 §10.9）
 *
 * 用户要在这一屏看到「**为什么在等**」，所以面板必须给出四件事：
 *
 * 1. ⭐ **容量条** —— 但**两个池分开标注**（前端 `taskQueue` 池 A / sidecar 编排器池 B）：
 *    前者关掉应用就停，后者关掉应用仍在跑。混成一个数就是口径漂移（§10.14.7）。
 * 2. ⭐ **每条等待中的托管单标明等待原因**（等容量 / 等排期窗口 / 等执行人空闲 / 等前置任务）。
 * 3. **紧急预留槽**独立成条（与常规容量闸门分开）。
 * 4. **托管漏斗**（已托管 → 排队中 → 执行中 → 待验收 → 已完成 → 已取消，六段合计 = 托管总数）。
 *
 * ⚠️ **不伪造**：sidecar 池的数据拿不到时显示「本机执行器未上报」，**不显示 0**。
 *
 * @module features/task-center/components/OrchestrationPanel
 */
import React from 'react';

import type { CapacityPool, ManagedFunnel, WaitingManagedTask } from '../orchestration';

export interface OrchestrationPanelProps {
  pools: CapacityPool[];
  waiting: WaitingManagedTask[];
  funnel: ManagedFunnel;
  /** 紧急预留槽：`null` ⇒ 编排器未上报（界面显示「未上报」，**不显示 0**）。 */
  urgentSlots: { used: number | null; total: number | null };
}

/** 容量条：`已占用 / 上限` + 进度条；不可得 ⇒ 「未上报」。 */
function CapacityBar({ pool, testId }: { pool: CapacityPool; testId: string }) {
  const ratio =
    pool.available && pool.maxParallel && pool.maxParallel > 0
      ? Math.min(1, (pool.running ?? 0) / pool.maxParallel)
      : null;
  return (
    <div
      data-testid={testId}
      data-pool={pool.key}
      data-available={pool.available ? 'true' : 'false'}
      className="rounded-lg border border-claude-border bg-claude-surface px-3 py-2.5 flex-1 min-w-[220px]"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[12px] font-medium text-claude-text">{pool.label}</span>
        <span className="text-[11px] text-claude-textSecondary tabular-nums">
          {pool.available ? (
            <>
              占用 <b className="text-claude-text">{pool.running ?? '—'}</b>
              {pool.maxParallel ? ` / ${pool.maxParallel}` : ''}
              {typeof pool.queued === 'number' ? ` · 排队 ${pool.queued}` : ''}
            </>
          ) : (
            <span className="text-claude-textTertiary">{pool.unavailableReason || '未上报'}</span>
          )}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-claude-surfaceInset overflow-hidden" aria-hidden="true">
        <div
          className={`h-full transition-all ${
            ratio !== null && ratio >= 1 ? 'bg-claude-warning' : 'bg-claude-blue'
          }`}
          style={{ width: `${ratio === null ? 0 : Math.round(ratio * 100)}%` }}
        />
      </div>
      <div className="mt-1 text-[10.5px] text-claude-textTertiary">{pool.host}</div>
      {pool.key === 'orchestrator' && pool.managedCount > 0 ? (
        <div className="mt-0.5 text-[10.5px] text-claude-textTertiary">
          托管承接单 {pool.managedCount} 条
        </div>
      ) : null}
    </div>
  );
}

/** 漏斗一段。 */
function FunnelSeg({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="flex flex-col items-center px-2 py-1 rounded-md bg-claude-surfaceInset min-w-[68px]">
      <b className={`text-[15px] font-semibold tabular-nums ${tone}`}>{value}</b>
      <span className="text-[10.5px] text-claude-textSecondary whitespace-nowrap">{label}</span>
    </div>
  );
}

export function OrchestrationPanel({ pools, waiting, funnel, urgentSlots }: OrchestrationPanelProps) {
  return (
    <div className="space-y-3" data-testid="orchestration-panel">
      {/* ① 容量条：两个池**分开标注** */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <h3 className="text-[13px] font-medium text-claude-text">容量</h3>
          {/* ⭐ 用户要知道「为什么两个数」—— 一句话说清两个池不是一个 */}
          <span className="text-[11px] text-claude-textTertiary" data-testid="orchestration-two-pools-note">
            两个池要分开看：本地定时任务在前端队列，托管承接单走本机常驻执行器
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {pools.map(pool => (
            <CapacityBar key={pool.key} pool={pool} testId={`orchestration-pool-${pool.key}`} />
          ))}
        </div>
      </section>

      {/* ② 紧急预留槽（与常规容量闸门分开） */}
      <section
        className="rounded-lg border border-claude-border bg-claude-surface px-3 py-2"
        data-testid="orchestration-urgent-slot"
      >
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[12px] font-medium text-claude-text">紧急预留槽</span>
          <span
            className="text-[11px] text-claude-textSecondary tabular-nums"
            data-testid="orchestration-urgent-slot-value"
          >
            {urgentSlots.used === null ? (
              <span className="text-claude-textTertiary">未上报</span>
            ) : (
              <>
                {urgentSlots.used}
                {urgentSlots.total === null ? '' : ` / ${urgentSlots.total}`}
              </>
            )}
          </span>
        </div>
        <p className="text-[10.5px] text-claude-textTertiary mt-0.5">
          紧急插队的承接单不占常规容量，走这个预留槽，排在队首
        </p>
      </section>

      {/* ③ 等待中的托管单 + 等待原因 */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <h3 className="text-[13px] font-medium text-claude-text">等待中的承接单</h3>
          <span className="text-[11px] text-claude-textTertiary tabular-nums" data-testid="orchestration-waiting-count">
            {waiting.length} 条
          </span>
        </div>
        {waiting.length === 0 ? (
          <div className="text-[11.5px] text-claude-textSecondary px-1 py-2" data-testid="orchestration-waiting-empty">
            没有等待中的承接单
          </div>
        ) : (
          <ul className="space-y-1" data-testid="orchestration-waiting-list">
            {waiting.map(item => (
              <li
                key={item.publicNo}
                data-testid={`orchestration-waiting-${item.publicNo}`}
                className="flex items-center gap-2 rounded-md bg-claude-surfaceInset px-2 py-1.5 text-[11.5px]"
              >
                <span className="font-mono text-[11px] text-claude-textSecondary whitespace-nowrap">
                  {item.publicNo}
                </span>
                <span className="flex-1 min-w-0 truncate text-claude-text" title={item.title}>
                  {item.title}
                </span>
                <span className="shrink-0 rounded-full border border-claude-border bg-claude-surface px-2 py-0.5 text-[10.5px] text-claude-textSecondary whitespace-nowrap">
                  等待：{item.reasonLabel}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ④ 托管漏斗 */}
      <section>
        <h3 className="text-[13px] font-medium text-claude-text mb-1.5">托管漏斗</h3>
        <div className="flex items-center gap-1 flex-wrap" data-testid="orchestration-funnel">
          <FunnelSeg label="排队中" value={funnel.queued} tone="text-claude-warning" />
          <span className="text-claude-textTertiary text-[11px]">→</span>
          <FunnelSeg label="执行中" value={funnel.running} tone="text-claude-blue" />
          <span className="text-claude-textTertiary text-[11px]">→</span>
          <FunnelSeg label="待验收" value={funnel.verifying} tone="text-claude-purple" />
          <span className="text-claude-textTertiary text-[11px]">→</span>
          <FunnelSeg label="已完成" value={funnel.done} tone="text-claude-accent" />
          <span className="text-claude-textTertiary text-[11px]">·</span>
          <FunnelSeg label="已取消/失败" value={funnel.cancelled} tone="text-claude-textSecondary" />
          <span className="ml-auto text-[11px] text-claude-textSecondary tabular-nums">
            合计 <b className="text-claude-text">{funnel.total}</b> 条
          </span>
        </div>
      </section>
    </div>
  );
}

export default OrchestrationPanel;
