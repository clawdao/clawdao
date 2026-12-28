/**
 * components/SessionPanel/SessionStatusBadge.tsx — Plan 045 (v1.0.29) §3.2.2
 *
 * 5-state status dot for the session list row. Renders next to the
 * session title (alongside `<GoalIndicator />`) so the user can see
 * whether a session is in-flight without expanding it.
 *
 * State derivation:
 *   - running   ← `chatTaskRegistry.isProcessing(sessionId)`
 *   - thinking  ← `agentEvents.lastByTopic[topic]?.type === 'thinking'`
 *                  AND the event was received within the last 3s
 *                  (so a stale thinking chunk that never gets a
 *                  follow-up stops blinking).
 *   - completed / failed ← most recent `assistant` message with
 *                            `status: 'stopped' | 'error'`. (CEO
 *                            chat uses 'stopped' for the user
 *                            stop button; 'error' is the sidecar
 *                            5xx path. We treat either as "failed".)
 *   - idle      ← none of the above
 *
 * Auto-fade:
 *   plan 045 §3.2.2 规定 completed 状态 1.5s 后渐隐消失。Use a
 *   setTimeout that resets the badge to idle; the next turn's
 *   `running` state will flip it back on.
 *
 * Why a 5-state machine? Day 4 P1 (v1.0.29) lands the
 * `agentEvents` slice that records every dispatched event per
 * topic. The badge reads that slice for the `thinking` branch.
 */
import React, { useEffect, useState, useRef } from 'react';
import { RunningSpinner } from '../common/RunningSpinner';
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';
import { useAppSelector } from '../../store/hooks';
import type { RootState } from '../../store';

export type SessionBadgeState = 'idle' | 'running' | 'thinking' | 'completed' | 'failed';

export interface SessionStatusBadgeProps {
  sessionId: string;
  /**
   * The agent-server bus topic (e.g. `clawdao:employee:alice`).
   * Required for the `thinking` 5th state — that's keyed by
   * topic, not sessionId. For CEO chat pass `clawdao:employee:ceo`.
   */
  topic?: string;
  /**
   * Override state for unit tests. In production we read from the
   * live registry + Redux; tests pass a static state to avoid
   * having to mock both stores.
   */
  forceState?: SessionBadgeState;
}

const COMPLETED_FADE_MS = 1500;
const THINKING_FADE_MS = 3000;

export function SessionStatusBadge({ sessionId, topic, forceState }: SessionStatusBadgeProps): React.ReactElement | null {
  // Running state: chatTaskRegistry is a singleton with a
  // subscribe() — we mirror the registry's flag into React state
  // so the badge re-renders on every register/finish.
  const [registryTick, setRegistryTick] = useState(0);
  useEffect(() => {
    if (forceState) return; // tests bypass the live registry
    return chatTaskRegistry.subscribe(sessionId, () => {
      setRegistryTick((n) => n + 1);
    });
  }, [sessionId, forceState]);

  // Last assistant message status. Used to detect the "just
  // finished" transition (running → completed / failed). The
  // selector reads from the unified session slice so it covers
  // both `session.messages` (legacy) and `chatSession.sessions`
  // (CLAWDAO_CHAT_UNIFIED=1) — but we currently only consult the
  // legacy path because `chatSession.sessions` is a feature flag
  // surface that may be empty in default mode.
  //
  // The selector is intentionally a function so it doesn't
  // subscribe to the whole slice (would over-render every list
  // item when any other session's messages change). We pass the
  // sessionId in via closure; React-Redux re-runs the selector on
  // any state change, but the result is referentially stable as
  // long as the last message for THIS sessionId is unchanged.
  //
  // Skipped in `forceState` mode: tests pass `forceState` to
  // bypass the live registry/Redux, so the selector call (which
  // would throw without a Provider wrapper) is short-circuited.
  //
  // ⚠️⚠️ 2026-11-03 —— 上面这句「short-circuited」已经**不再成立**，改掉了。
  //   React 要求**同一个组件实例**在**所有**渲染里 hook 数量一致，否则抛
  //   #300「Rendered more/fewer hooks than during the previous render」。
  //   ① 原来第 2 个 selector 写在 `if (isRunning)` 分支里 —— `isRunning`
  //      每个回合开始/结束都翻转 ⇒ hook 数量 3↔4 变 ⇒ **会话列表整个崩**。
  //   ② 原来第 1 个 selector 靠 `forceState ? null : useAppSelector(...)`
  //      短路 —— `forceState` 一旦在两次渲染之间变化同样会炸。
  //   ⇒ 现在：**两个 selector 都无条件调用**，`forceState` 只在**取值**时短路。
  const lastAssistantLive = useAppSelector((s: RootState) => {
    // Defer to the most recent message that has an explicit
    // status. CEO chat's slices surface `status: 'stopped' |
    // 'error' | undefined`; we map undefined → null to keep
    // "still typing" messages out of the completed/failed path.
    const sessionSlice = (s as { session?: { sessions?: Record<string, { messages?: Array<{ role: string; status?: string }> }> } }).session;
    const list = sessionSlice?.sessions?.[sessionId]?.messages ?? [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      if (m?.role === 'assistant' || m?.role === 'ceo') {
        return m.status ?? null;
      }
    }
    return null;
  });
  const lastEvent = useAppSelector((s: RootState) =>
    topic
      ? (s as { agentEvents?: { lastByTopic?: Record<string, { type: string; receivedAt: number }> } }).agentEvents?.lastByTopic?.[topic]
      : undefined,
  );
  // `forceState` 现在只短路**取值**，不再短路 hook 调用。
  const lastAssistant = forceState ? null : lastAssistantLive;

  // Auto-fade: when lastAssistant flips to 'stopped' / 'error',
  // show the badge for COMPLETED_FADE_MS then clear it.
  const [fadingCompleted, setFadingCompleted] = useState(false);
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (forceState) return;
    if (lastAssistant === 'stopped' || lastAssistant === 'error') {
      if (fadeTimer.current) clearTimeout(fadeTimer.current);
      setFadingCompleted(true);
      fadeTimer.current = setTimeout(() => {
        setFadingCompleted(false);
        fadeTimer.current = null;
      }, COMPLETED_FADE_MS);
    }
    return () => {
      if (fadeTimer.current) clearTimeout(fadeTimer.current);
    };
  }, [lastAssistant, forceState]);

  if (forceState === 'idle') return null;
  if (forceState) {
    return renderBadge(forceState);
  }

  // Live: registry is the source of truth for running; agentEvents
  // slice covers the "thinking" state; lastAssistant covers the
  // "just finished" window via the auto-fade timer.
  const isRunning = chatTaskRegistry.isProcessing(sessionId);
  // Note: registryTick is read so React registers the dependency.
  void registryTick;
  if (isRunning) {
    // `thinking` only renders while running AND the most recent
    // event for this topic was a thinking chunk. Outside of
    // running (post-finish) we drop the thinking state — a
    // task that's already idle shouldn't pulse.
    // ⚠️ `lastEvent` 现在是**无条件**取到的（hook 不能写在分支里，见上）。
    if (lastEvent && lastEvent.type === 'thinking' && Date.now() - lastEvent.receivedAt < THINKING_FADE_MS) {
      return renderBadge('thinking');
    }
    return renderBadge('running');
  }
  if (fadingCompleted) {
    return renderBadge(lastAssistant === 'error' ? 'failed' : 'completed');
  }
  return null;
}

function renderBadge(state: SessionBadgeState): React.ReactElement {
  if (state === 'running') {
    // ponytail: v1.0.32 round 2 — two-layer animation: outer
    // `animate-ping` ring + inner `animate-spin` spinner. Replaces
    // the previous 8px single-dot `animate-pulse`, which was too
    // faint against the white surface and read as a static dot.
    // Sized 16x16 to fit alongside the session title without
    // squeezing the truncating title text. Mirrors the CEO session
    // row badge in right-panel.tsx so both surfaces have the same
    // "alive" affordance.
    // ⭐ v1.0.39 / plan 195 —— markup 抽到 `common/RunningSpinner`
    //   （派工徽标 / 应用分组头共用同款动效）；属性与视觉原样保留。
    return <RunningSpinner />;
  }
  if (state === 'thinking') {
    // Plan 045 §3.2.2: 紫色 ● ● ● 呼吸点。三圆点 + 错峰 opacity
    // animation 让"thinking" 与简单的 running 脉冲视觉上区分。
    return (
      <span
        title="思考中"
        aria-label="思考中"
        data-session-badge="thinking"
        className="inline-flex items-center gap-0.5 shrink-0"
      >
        <span className="w-1 h-1 rounded-full bg-purple-500 animate-pulse" style={{ animationDelay: '0ms' }} />
        <span className="w-1 h-1 rounded-full bg-purple-500 animate-pulse" style={{ animationDelay: '200ms' }} />
        <span className="w-1 h-1 rounded-full bg-purple-500 animate-pulse" style={{ animationDelay: '400ms' }} />
      </span>
    );
  }
  if (state === 'completed') {
    return (
      <span
        title="已完成"
        aria-label="已完成"
        data-session-badge="completed"
        className="inline-flex items-center justify-center shrink-0 w-3.5 h-3.5 rounded-full bg-emerald-500/15 text-emerald-500"
      >
        <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.5 6.2L4.8 8.5L9.5 3.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (state === 'failed') {
    return (
      <span
        title="失败"
        aria-label="失败"
        data-session-badge="failed"
        className="inline-flex items-center justify-center shrink-0 w-3.5 h-3.5 rounded-full bg-red-500/15 text-red-500"
      >
        <svg width="9" height="9" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  return null;
}
