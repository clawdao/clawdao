/**
 * `components/common/RunningSpinner.tsx` —— ⭐ v1.0.39 / plan 195：
 * 「运行中」动效 icon 的**唯一视觉实现**（外圈 ping + 内圈 spin）。
 *
 * 原实现住在 `SessionPanel/SessionStatusBadge.tsx` 的 `renderBadge('running')`
 * 里；用户批注（2026-12-13）要求「派工执行中」的会话行 / 应用分组头也显示
 * 同款动效 ⇒ 抽到 common 供三处共用（单一机制：同一视觉只有一份实现）。
 *  markup / 属性（title / aria-label / data-session-badge）原样保留，
 *  `SessionStatusBadge` 的既有测试锚点不变。
 */
import React from 'react';

export const RunningSpinner: React.FC = () => (
  <span
    title="运行中"
    aria-label="运行中"
    data-session-badge="running"
    className="relative inline-flex items-center justify-center shrink-0 w-4 h-4"
  >
    <span className="absolute inset-0 rounded-full bg-blue-500/30 animate-ping" />
    <span className="relative w-3 h-3 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
  </span>
);

export default RunningSpinner;