/**
 * `components/chat/DispatchWaitingBar.tsx` —— 「**观察中**」状态条。
 *
 * ⭐⭐ v1.0.36 / plan 146。
 *
 * ## 为什么需要它（用户反馈 2026-11-23）
 *
 * 「派工之后主会话一直在观察，体验很好」—— 对照 MiniMax / DeepSeek 的形态：
 * 派工之后主会话显示「等待员工执行」，员工跑完直接读取结果继续往下执行。
 *
 * 但 ClawDao 的派工是**异步**的（fix-43）：派工工具立刻返回「已派工」，
 * 回合就结束了 ⇒ 等待期间界面**一动不动** ⇒ 用户以为系统死了。
 *
 * ⇒ 现在：会话底部（输入框上方）挂一条
 *   「⏳ 正在等待 Zuckerberg 完成派工 · 2:14」，
 *   回报到达（`dispatch.completed`）⇒ 状态收敛 ⇒ **自动消失**。
 *
 * ⚠️ 数据源**只有一处**：`dispatch.items`（sidecar 事件的只读投影）
 *   ⇒ 与任务 Tab 看到的是**同一份**真相（不另造第二份状态）。
 *
 * ⚠️ 计时用 `startedAt`（派工开始时刻）⇒ 与侧写的时间线一致。
 *
 * @module components/chat/DispatchWaitingBar
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useAppSelector } from '../../store/hooks';
import {
  selectWaitingDispatchesForSession,
  type DispatchItem,
  type DispatchState,
} from '../../store/slices/dispatch.slice';

/** 把毫秒差格式化成 `m:ss`（超过 1 小时用 `h:mm:ss`）。 */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** 这一单已经等了多久（毫秒）。 */
function elapsedMs(item: DispatchItem, now: number): number {
  const started = Date.parse(item.startedAt ?? '');
  if (Number.isNaN(started)) return 0;
  return Math.max(0, now - started);
}

export const DispatchWaitingBar: React.FC<{ sessionKey: string | null | undefined }> = ({
  sessionKey,
}) => {
  // ⚠️ `useAppSelector` 的返回值必须是**稳定引用** ⇒ 这里只取 slice 本身，
  //   过滤放进 `useMemo`（否则每次 store 变化都返回新数组 ⇒ 无限重渲染）。
  const dispatchState = useAppSelector((s) => s.dispatch);
  const waiting = useMemo(
    () => selectWaitingDispatchesForSession({ dispatch: dispatchState } as { dispatch?: DispatchState }, sessionKey),
    [dispatchState, sessionKey],
  );

  // ⏱ 每秒重算一次已等待时长（只为了那个计时数字）。
  const [, setTick] = useState(0);
  useEffect(() => {
    if (waiting.length === 0) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [waiting.length]);

  if (waiting.length === 0) return null;

  const now = Date.now();
  // ⚠️ 员工名**只出现一次**（标签里带名字 + 明细里再带一遍 ⇒ 「正在等待
  //   Zuckerberg 完成派工 Zuckerberg · 2:05」⇒ 很难看；实测截图才发现的）。
  const label = waiting.length === 1 ? '正在等待' : `正在等待 ${waiting.length} 个员工`;

  return (
    <div
      className="inline-flex max-w-[90%] items-center gap-1.5 rounded-full border border-claude-border bg-claude-surfaceInset px-2.5 py-1 text-[11px] leading-none text-claude-textTertiary"
      data-testid="dispatch-waiting-bar"
      title="CEO 在后台等这个员工干完；结果到了会自动接着往下做"
    >
      <span aria-hidden="true">⏳</span>
      <span>{label}</span>
      {waiting.map((it) => (
        <span key={it.dispatchId} className="text-claude-textSecondary">
          {it.employeeName || it.employeeId} · {formatElapsed(elapsedMs(it, now))}
        </span>
      ))}

    </div>
  );
};

export default DispatchWaitingBar;
