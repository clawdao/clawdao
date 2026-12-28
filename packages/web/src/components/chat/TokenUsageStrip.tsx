/**
 * TokenUsageStrip — Plan 048 W4 + v1.0.30 redo: compact single-line pill
 * above the chat input box.
 *
 * v1.0.30 redesign (user request 2026-09-07): the previous verbose
 * two-line layout ("当前使用 X tokens / Y · Z" + "点击触发压缩")
 * burned too much vertical space and was hard to scan. User asked for
 * a compact icon-based format:
 *
 *   [icon] 消耗 xx tokens / yy%   点击压缩
 *
 * Empty sessions render "消耗 0 / 0%" instead of hiding the pill, so
 * the user always knows where to find the manual compact trigger.
 *
 * Data flow (unchanged):
 *   sidecar `/api/sessions/:key/token-count` (GET, every 5s)
 *   → bridge `fetchTokenUsage` → `tokenUsage.bySession[key]`
 *   → strip reads via `selectTokenPercent`.
 *
 * Compact flow (unchanged):
 *   click → `setCompactPhase({phase:'opening'})`
 *   → `CompactConfirmModal` mounts → user confirms
 *   → `manualCompactNow(key, ctx)` → POST /compact-now
 *   → bus event `session.compacted` → strip jumps to new %.
 */

import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import {
  CpuChipIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/outline';
import type { RootState } from '../../store';
import { store } from '../../store';
import {
  DEFAULT_FALLBACK_CONTEXT_WINDOW,
  selectAutoCompactNotice,
  selectCompactPhase,
  selectCompactResult,
  selectContextWindow,
  selectCumulativeTokens,
  selectTokenPercent,
} from '../../store/slices/tokenUsage.slice';
import {
  fetchTokenUsage,
  manualCompactNow,
} from '../../services/bus/tokenUsageBridge';
import { useSessionContextWindow } from '../../hooks/useSessionContextWindow';
import { CompactConfirmModal } from './CompactConfirmModal';

interface TokenUsageStripProps {
  sessionKey?: string | null;
  /** Model context window for percent display. Default 128000 (the
   *  Plan 047 D-1 fallback the sidecar uses internally). The parent
   *  should pass the current model's contextWindow if known; when 0
   *  or omitted the pill shows "—" for the percent. */
  contextWindow?: number;
  /** Polling interval in ms. Default 5000. Pass 0 to disable. */
  pollMs?: number;
}

const DEFAULT_POLL_MS = 5000;

function severityFor(percent: number): 'ok' | 'warn' | 'danger' {
  if (percent >= 70) return 'danger';
  if (percent >= 50) return 'warn';
  return 'ok';
}

// v1.0.32（用户图2）— 底色统一浅灰、文字深色；warn/danger 的 tint 底 +
// 浅色字在浅色主题上混成一团看不清。状态色只通过图标 + 百分比文字传达。
const SEVERITY_CLASSES: Record<ReturnType<typeof severityFor>, string> = {
  ok: 'border-claude-border bg-claude-surfaceInset text-claude-text hover:border-claude-accent/50',
  warn: 'border-claude-border bg-claude-surfaceInset text-claude-text hover:border-amber-500/50',
  danger: 'border-claude-border bg-claude-surfaceInset text-claude-text hover:border-orange-500/60',
};

const SEVERITY_ICON_CLASSES: Record<ReturnType<typeof severityFor>, string> = {
  ok: 'text-claude-accent',
  warn: 'text-amber-600',
  danger: 'text-orange-600',
};

function formatTokens(n: number): string {
  if (n >= 10000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export const TokenUsageStrip: React.FC<TokenUsageStripProps> = ({
  sessionKey,
  contextWindow: contextWindowProp,
  pollMs = DEFAULT_POLL_MS,
}) => {
  const storedWindow = useSelector((state: RootState) =>
    sessionKey ? selectContextWindow(state, sessionKey) : DEFAULT_FALLBACK_CONTEXT_WINDOW,
  );
  // v1.0.32 (Plan 049 follow-up) — when the parent doesn't pass
  // `contextWindow` directly, ask the sidecar for the live model
  // contextWindow and use that as the source of truth. The bridge
  // also dispatches `setContextWindow`, so this `fetchedWindow` and
  // `storedWindow` converge once the fetch lands.
  const fetchedWindow = useSessionContextWindow(sessionKey);
  // Resolution order:
  //   1. prop — parent knows the current model and passes it explicitly
  //   2. stored — slice cache, set by the bridge after a successful fetch
  //   3. fetched — in-flight result from the same fetch (avoids one render
  //      with the 1M fallback before the slice catches up)
  //   4. 1M fallback — when the sidecar has no model yet (cold start)
  const contextWindow =
    contextWindowProp ??
    (storedWindow !== DEFAULT_FALLBACK_CONTEXT_WINDOW ? storedWindow : undefined) ??
    fetchedWindow ??
    DEFAULT_FALLBACK_CONTEXT_WINDOW;
  const { used, total, percent } = useSelector((state: RootState) =>
    sessionKey ? selectTokenPercent(state, sessionKey) : { used: 0, total: 0, percent: 0 },
  );
  // v1.0.33 — 会话**累计消耗**。之前药丸只显示「当前上下文占用」，压缩一次
  // 就归零，用户问的「总消耗的 token 一直没有记录」没有任何地方能看到。
  const cumulative = useSelector((state: RootState) =>
    sessionKey ? selectCumulativeTokens(state, sessionKey) : { total: 0, input: 0, output: 0, cacheRead: 0 },
  );
  // v1.0.33 — 自动压缩的**可见提示**。用户反馈「token 达到 100% 也没看到
  // 自动启动会话压缩」：压缩确实发生了（而且之前是偷偷发生的），但界面
  // 上一个信号都没有。
  const autoCompactNotice = useSelector((state: RootState) =>
    sessionKey ? selectAutoCompactNotice(state, sessionKey) : null,
  );
  // ⭐ v1.0.33 / fix-30 —— 「正在压缩」阶段（SDK 的 compaction_start ⇒ 侧写转发）。
  const compactPhase = useSelector((state: RootState) =>
    sessionKey ? selectCompactPhase(state, sessionKey) : 'idle',
  );
  const [noticeVisible, setNoticeVisible] = useState(false);
  useEffect(() => {
    if (!autoCompactNotice) return;
    setNoticeVisible(true);
    const id = setTimeout(() => setNoticeVisible(false), 8_000);
    return () => clearTimeout(id);
  }, [autoCompactNotice?.at]);

  const [modalOpen, setModalOpen] = useState(false);

  // Poll token count while session is mounted. Skips when sessionKey is
  // missing (idle screen) or pollMs === 0 (test mode).
  useEffect(() => {
    if (!sessionKey || pollMs <= 0) return;
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      fetchTokenUsage(sessionKey);
    };
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [sessionKey, pollMs]);

  if (!sessionKey) return null;

  const severity = severityFor(percent);
  // ponytail: 空会话也渲染（显示 0 / 0%），用户始终能看到手动压缩入口。
  // 不再有"showEmpty"分支——`used === 0` 时 percent 必然是 0，文案照常。
  const percentText = contextWindow > 0 ? `${percent}%` : '—';
  const usedText = formatTokens(used);
  const totalText = formatTokens(total);
  const cumulativeText = formatTokens(cumulative.total);

  return (
    <>
      {/* ponytail: 不再撑满宽度——chip 自适应内容宽度，水平居中（用户 2026-09-07 反馈）。
       *  浅灰背景 + 细微 shadow 模拟「凸起的小卡片」效果。mb-0 让 chip 紧贴输入框上沿。 */}
      <div className="mb-0 flex justify-center select-none">
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className={
            "inline-flex items-center gap-1.5 rounded-full border bg-claude-surfaceInset/80 shadow-sm px-2.5 py-1 text-left transition-all hover:shadow " +
            SEVERITY_CLASSES[severity]
          }
          aria-label={`已使用 ${used} tokens，占 ${percent}%，本会话累计经过 ${cumulative.total} tokens（含缓存命中 ${cumulative.cacheRead} tokens），点击压缩会话`}
          title={
            cumulative.total > 0
              ? `当前上下文 ${used} / ${total} tokens（${percent}%）· 本会话累计经过 ${cumulative.total} tokens`
                + (cumulative.cacheRead > 0
                  ? `（其中缓存命中 ${cumulative.cacheRead} tokens，provider 侧按折扣价计费）`
                  : '')
                + ' · 这是上下文窗口占用，与算力额度无关'
              : '点击压缩会话（这里是上下文窗口占用，与算力额度无关）'
          }
          data-token-strip="active"
        >
          <CpuChipIcon
            className={`w-3.5 h-3.5 shrink-0 ${SEVERITY_ICON_CLASSES[severity]}`}
          />
          <span className="text-xs font-medium tabular-nums whitespace-nowrap">
            消耗 {usedText} token / {percentText}
          </span>
          {contextWindow > 0 && total > 0 && (
            /* ⭐ v1.0.40 / plan 196 P1-5 —— 括号里那个数是**上下文窗口大小**，
               不是算力额度。2026-12-18 用户截图批注：「0% (1000k)」紧挨着算力
               药丸，被读成「还有 1000k 算力」。⇒ 直接把口径写在可见文案里。 */
            <span
              className="text-[10px] opacity-60 tabular-nums whitespace-nowrap"
              title="上下文窗口大小（与算力额度无关）"
            >
              （上下文窗口 {totalText}）
            </span>
          )}
          {/* v1.0.33 — 累计消耗（不随压缩清零）。
              ⭐ v1.0.33 / plan 075：**把缓存命中单列出来**。
              agentic 循环里每次调用都重发整个上下文，provider 的前缀缓存
              命中后只按**折扣价**计费 ⇒ 累计里 90%+ 是 cacheRead。
              直接写「累计 203k」会让人以为是账单 ⇒ 实际高估约一个数量级。 */}
          {cumulative.total > 0 && (
            <span
              className="text-[10px] opacity-60 tabular-nums whitespace-nowrap"
              data-token-strip="cumulative"
              title={
                cumulative.cacheRead > 0
                  ? `本会话累计经过 ${cumulative.total} tokens` +
                    `（其中缓存命中 ${cumulative.cacheRead} tokens，provider 侧按折扣价计费）`
                  : `本会话累计经过 ${cumulative.total} tokens`
              }
            >
              · 累计 {cumulativeText}
              {cumulative.cacheRead > 0 && `（含缓存 ${formatTokens(cumulative.cacheRead)}）`}
            </span>
          )}
          {/* ⭐ v1.0.33 / fix-30 —— 「正在压缩」提示（压缩期间常驻）。 */}
          {compactPhase === 'compacting' && (
            <span
              className="text-[10px] text-amber-600 dark:text-amber-400 tabular-nums whitespace-nowrap"
              data-token-strip="compacting-notice"
            >
              · 正在压缩会话…
            </span>
          )}
          {/* v1.0.33 — 自动压缩的可见提示（8 秒）。 */}
          {noticeVisible && autoCompactNotice && (
            <span
              className="text-[10px] text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap"
              data-token-strip="auto-compact-notice"
            >
              · 已自动整理 {formatTokens(autoCompactNotice.tokensBefore)}→{formatTokens(autoCompactNotice.tokensAfter)}
            </span>
          )}
          <ArrowPathIcon className="w-3 h-3 ml-1 opacity-60 shrink-0" />
          <span className="text-[10px] opacity-70 whitespace-nowrap">点击压缩</span>
        </button>
      </div>

      <CompactConfirmModal
        open={modalOpen}
        sessionKey={sessionKey}
        contextWindow={contextWindow}
        tokensBefore={used}
        percentBefore={percent}
        onClose={() => setModalOpen(false)}
        onConfirm={async () => {
          const res = await manualCompactNow(sessionKey, contextWindow);
          if (res) {
            setModalOpen(false);
            return { ok: true };
          }
          // v1.0.32 — 失败时把 slice 里 phase=error 的详情带回弹窗红字展示
          const st = store.getState();
          const stored = selectCompactResult(st, sessionKey);
          const err =
            stored && 'error' in stored
              ? (stored as { error: string }).error
              : undefined;
          return { ok: false, error: err ?? '压缩失败，请稍后重试' };
        }}
      />
    </>
  );
};