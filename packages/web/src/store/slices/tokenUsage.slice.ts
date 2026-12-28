/**
 * tokenUsage.slice.ts — Plan 048 W4 (live token pill + manual compact)
 *
 * Per-session token count cache + manual-compact UI state. The strip
 * polls `GET /api/sessions/:key/token-count` every 5s; the slice keeps
 * the last value so the pill re-renders without re-fetching.
 *
 * Manual-compact state (loading / error / last result) is colocated
 * so the modal can subscribe without prop-drilling.
 */

import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

export interface SessionTokenUsage {
  sessionKey: string;
  /**
   * 当前上下文占用（tokens）。
   *
   * v1.0.33 — 口径统一：优先用**侧写返回的 provider 权威值**
   * （`contextTokens` = 最后一次响应的 `usage.totalTokens`）；provider 还没
   * 回过话时退回文件估算（`estimatedTokens`）。
   *
   * 之前这里只有 `chars/4` 的文件估算，实测低估 ~27%（provider 报
   * 124,026，我们估 90,612），而且没算 system prompt ⇒ 药丸显示
   * 「9%」而引擎那边其实已经 97% 打满 ⇒ 既不预警也不压缩。
   */
  tokens: number;
  /** provider 权威口径；`null` = 还没有任何响应（冷启动）。 */
  contextTokens: number | null;
  /** 文件估算值（provider 还没回话时的兜底）。 */
  estimatedTokens: number;
  /** bytes on disk (chars). */
  chars: number;
  /** v1.0.33 — 会话**累计消耗**（prompt 侧 + completion 侧）。 */
  cumulativeTotalTokens: number;
  cumulativeInputTokens: number;
  cumulativeOutputTokens: number;
  /**
   * ⭐ v1.0.33 / plan 075 —— 累计**缓存命中**的 token 数。
   *
   * agentic 循环里每次调用都重发整个上下文，而 provider 的前缀缓存命中后
   * 只按**折扣价**计费 ⇒ 「累计消耗」里 90%+ 是缓存命中。
   * ⇒ 单列出来，UI 才能如实写「累计 203k（含缓存命中 189k）」，
   * 而不是给一个看起来像账单、实际高估约一个数量级的数字。
   */
  cumulativeCacheReadTokens: number;
  /** Wall-clock time of the last successful poll. */
  updatedAt: string;
}

export interface CompactResult {
  sessionKey: string;
  tokensBefore: number;
  tokensAfter: number;
  percentBefore: number;
  percentAfter: number;
  at: string;
}

export type CompactPhase =
  | 'idle'
  | 'opening' // user clicked the pill → modal opens
  | 'confirming' // modal open, awaiting click
  | 'compacting' // POST in flight
  | 'success'
  | 'error';

export interface TokenUsageSliceState {
  bySession: Record<string, SessionTokenUsage>;
  /** contextWindow per session — provided by the FE when the strip mounts
   *  (taken from modelRegistry). */
  contextWindowBySession: Record<string, number>;
  /** Per-session compact UI state. */
  compactPhaseBySession: Record<string, CompactPhase>;
  /** Last compact result per session (success / error toast). */
  compactResultBySession: Record<string, CompactResult | { error: string; at: string }>;
  /**
   * v1.0.33 — 最近一次**自动**压缩的提示（手动压缩走 modal，不进这里）。
   *
   * 用户反馈「token 达到 100% 也没看到自动启动会话压缩」—— 压缩其实发生
   * 了（而且是偷偷发生的），但界面上一个信号都没有。这里记下来，让药丸
   * 短暂显示「已自动整理 X→Y」。
   */
  autoCompactNoticeBySession: Record<string, AutoCompactNotice>;
}

export interface AutoCompactNotice {
  at: string;
  tokensBefore: number;
  tokensAfter: number;
  /** 'sdk' = LLM 摘要压缩；'fallback' = 降级折叠。 */
  via?: 'sdk' | 'fallback';
}

const initialState: TokenUsageSliceState = {
  bySession: {},
  contextWindowBySession: {},
  compactPhaseBySession: {},
  compactResultBySession: {},
  autoCompactNoticeBySession: {},
};

const tokenUsageSlice = createSlice({
  name: 'tokenUsage',
  initialState,
  reducers: {
    setContextWindow(
      state,
      action: PayloadAction<{ sessionKey: string; contextWindow: number }>,
    ) {
      state.contextWindowBySession[action.payload.sessionKey] = action.payload.contextWindow;
    },
    setUsage(state, action: PayloadAction<SessionTokenUsage>) {
      const prev = state.bySession[action.payload.sessionKey];
      state.bySession[action.payload.sessionKey] = {
        ...action.payload,
        // v1.0.33 — 轮询结果**不得**把权威口径降级回文件估算。
        // 侧写返回的 `contextTokens` 缺失时（provider 还没回过话）才用估算。
        contextTokens:
          action.payload.contextTokens !== null && action.payload.contextTokens !== undefined
            ? action.payload.contextTokens
            : (prev?.contextTokens ?? null),
        cumulativeTotalTokens: action.payload.cumulativeTotalTokens ?? prev?.cumulativeTotalTokens ?? 0,
        cumulativeInputTokens: action.payload.cumulativeInputTokens ?? prev?.cumulativeInputTokens ?? 0,
        cumulativeOutputTokens: action.payload.cumulativeOutputTokens ?? prev?.cumulativeOutputTokens ?? 0,
        cumulativeCacheReadTokens:
          action.payload.cumulativeCacheReadTokens ?? prev?.cumulativeCacheReadTokens ?? 0,
      };
    },
    /** Poll cleared the session (file deleted on disk). */
    clearUsage(state, action: PayloadAction<{ sessionKey: string }>) {
      delete state.bySession[action.payload.sessionKey];
    },
    /**
     * v1.0.33 — 侧写推来的**实时** usage 事件（provider 权威口径）。
     *
     * 之前这个事件只写 `tokens`（= totalTokens，即当前上下文占用），
     * 下一个 5 秒轮询又用文件估算把它覆盖 ⇒ 药丸长期显示低估值。
     * 现在事件与轮询写的是**同一个字段**（contextTokens），两个来源不再打架。
     */
    applySessionTokenUsage(
      state,
      action: PayloadAction<{
        sessionKey: string;
        contextTokens: number | null;
        cumulativeTotalTokens?: number;
        cumulativeInputTokens?: number;
        cumulativeOutputTokens?: number;
        cumulativeCacheReadTokens?: number;
      }>,
    ) {
      const key = action.payload.sessionKey;
      const prev = state.bySession[key];
      const contextTokens = action.payload.contextTokens;
      if (contextTokens === null || contextTokens === undefined) return;
      state.bySession[key] = {
        sessionKey: key,
        tokens: contextTokens,
        contextTokens,
        estimatedTokens: prev?.estimatedTokens ?? 0,
        chars: prev?.chars ?? 0,
        cumulativeTotalTokens: action.payload.cumulativeTotalTokens ?? prev?.cumulativeTotalTokens ?? 0,
        cumulativeInputTokens: action.payload.cumulativeInputTokens ?? prev?.cumulativeInputTokens ?? 0,
        cumulativeOutputTokens: action.payload.cumulativeOutputTokens ?? prev?.cumulativeOutputTokens ?? 0,
        cumulativeCacheReadTokens:
          action.payload.cumulativeCacheReadTokens ?? prev?.cumulativeCacheReadTokens ?? 0,
        updatedAt: new Date().toISOString(),
      };
    },
    setCompactPhase(
      state,
      action: PayloadAction<{ sessionKey: string; phase: CompactPhase }>,
    ) {
      state.compactPhaseBySession[action.payload.sessionKey] = action.payload.phase;
    },
    setCompactResult(
      state,
      action: PayloadAction<{
        sessionKey: string;
        result: CompactResult | { error: string; at: string };
      }>,
    ) {
      state.compactResultBySession[action.payload.sessionKey] = action.payload.result;
    },
    /** Bus event landed; refresh pill state from event payload
     *  instead of waiting for next poll. */
    applySessionCompactedEvent(
      state,
      action: PayloadAction<{
        sessionKey: string;
        tokensBefore: number;
        tokensAfter: number;
        manual?: boolean;
        via?: 'sdk' | 'fallback';
      }>,
    ) {
      // Update the cached tokens count so the pill jumps instantly.
      const cur = state.bySession[action.payload.sessionKey];
      state.bySession[action.payload.sessionKey] = {
        sessionKey: action.payload.sessionKey,
        tokens: action.payload.tokensAfter,
        // v1.0.33 — 压缩后的占用是**权威口径**（侧写量出来的），别退回估算。
        contextTokens: action.payload.tokensAfter,
        estimatedTokens: cur?.estimatedTokens ?? 0,
        chars: (cur?.chars ?? 0) - (action.payload.tokensBefore - action.payload.tokensAfter) * 4,
        // 累计消耗**不因压缩而清零** —— 那是这个会话已经烧掉的 token。
        cumulativeTotalTokens: cur?.cumulativeTotalTokens ?? 0,
        cumulativeInputTokens: cur?.cumulativeInputTokens ?? 0,
        cumulativeOutputTokens: cur?.cumulativeOutputTokens ?? 0,
        cumulativeCacheReadTokens: cur?.cumulativeCacheReadTokens ?? 0,
        updatedAt: new Date().toISOString(),
      };
      if (action.payload.manual === true) {
        state.compactPhaseBySession[action.payload.sessionKey] = 'success';
      } else {
        // ⭐ v1.0.33 / fix-30 —— 自动压缩结束 ⇒ 复位 phase（否则「正在压缩」会一直挂着）。
        state.compactPhaseBySession[action.payload.sessionKey] = 'idle';
        // v1.0.33 — 自动压缩：留一个可见提示（用户反馈「没看到自动压缩」）。
        state.autoCompactNoticeBySession[action.payload.sessionKey] = {
          at: new Date().toISOString(),
          tokensBefore: action.payload.tokensBefore,
          tokensAfter: action.payload.tokensAfter,
          via: action.payload.via,
        };
      }
    },
  },
  // ponytail: v1.0.30+ CEO 每个 session 走独立 .jsonl（`sessions/ceo/<id>.jsonl`），
  // sessionKey = `clawdao:ceo:<activeSessionId>`。切 session 时 key 自然变化 → 缓存
  // 自动 miss → pill 立刻显示 0/0%。无需 extraReducers 兜底，跟 SessionPanel 行为一致。
});

export const {
  setContextWindow,
  setUsage,
  clearUsage,
  applySessionTokenUsage,
  setCompactPhase,
  setCompactResult,
  applySessionCompactedEvent,
} = tokenUsageSlice.actions;

export const TOKEN_USAGE_SLICE_NAME = tokenUsageSlice.name;
export default tokenUsageSlice.reducer;

/* ── Selectors ─────────────────────────────────────────────────────── */

// ponytail: `RootState` is declared as `{ [key: string]: any }` in
// `store/index.ts` (typed loosely to keep the slice module from having
// to import the whole store). Selectors accept `unknown` and narrow
// at runtime so the strip / modal don't have to cast.
export function selectTokenUsage(
  state: unknown,
  sessionKey: string,
): SessionTokenUsage | null {
  const s = state as { tokenUsage?: TokenUsageSliceState };
  return s.tokenUsage?.bySession[sessionKey] ?? null;
}

// v1.0.32 — Plan 049 user report (2026-09-08): the 128k fallback was a
// pre-MiniMax-M3 era default. MiniMax-M3 / Claude 3.5+ / GPT-4-class
// modern models all carry 200k–1M context windows; the FE pill rendering
// 128k makes every modern session look "100% used" once it crosses 128k
// tokens. Bump the no-info fallback to 1M (matches MiniMax-M3's actual
// catalog value: 1_000_000 tokens). When the bound model's real
// contextWindow is available, it always wins via `setContextWindow` from
// the parent (W6 follow-up) or the `contextWindow` prop on
// `TokenUsageStrip`. 1M is the safest "we don't know, so don't lie"
// default — slightly over-reporting capacity on smaller models is much
// less harmful than under-reporting and triggering a 100% false alarm.
export const DEFAULT_FALLBACK_CONTEXT_WINDOW = 1_000_000;

export function selectContextWindow(state: unknown, sessionKey: string): number {
  const s = state as { tokenUsage?: TokenUsageSliceState };
  return s.tokenUsage?.contextWindowBySession[sessionKey] ?? DEFAULT_FALLBACK_CONTEXT_WINDOW;
}

export function selectTokenPercent(
  state: unknown,
  sessionKey: string,
): { used: number; total: number; percent: number } {
  const u = selectTokenUsage(state, sessionKey);
  const total = selectContextWindow(state, sessionKey);
  // v1.0.33 — 权威口径优先：provider 报的真实上下文占用。
  // 没有权威值时才用文件估算（冷启动）。
  const used =
    u?.contextTokens !== null && u?.contextTokens !== undefined
      ? u.contextTokens
      : (u?.tokens ?? 0);
  return {
    used,
    total,
    percent: total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0,
  };
}

/**
 * v1.0.33 — 会话**累计消耗**（tokens）。
 *
 * 用户反馈「总消耗的 token 也没有记录」—— 之前药丸只显示「当前上下文
 * 占用」，压缩一次就归零，从来没有「这个会话一共烧了多少」的账。
 */
export function selectCumulativeTokens(
  state: unknown,
  sessionKey: string,
): { total: number; input: number; output: number; cacheRead: number } {
  const u = selectTokenUsage(state, sessionKey);
  return {
    total: u?.cumulativeTotalTokens ?? 0,
    input: u?.cumulativeInputTokens ?? 0,
    output: u?.cumulativeOutputTokens ?? 0,
    // ⭐ v1.0.33 / plan 075 —— 缓存命中（占累计的 90%+，provider 侧按折扣价计费）
    cacheRead: u?.cumulativeCacheReadTokens ?? 0,
  };
}

/**
 * v1.0.33 — 最近一次自动压缩的提示（没有则 `null`）。
 */
export function selectAutoCompactNotice(
  state: unknown,
  sessionKey: string,
): { at: string; tokensBefore: number; tokensAfter: number; via?: 'sdk' | 'fallback' } | null {
  const s = state as { tokenUsage?: TokenUsageSliceState };
  return s.tokenUsage?.autoCompactNoticeBySession?.[sessionKey] ?? null;
}

export function selectCompactPhase(state: unknown, sessionKey: string): CompactPhase {
  const s = state as { tokenUsage?: TokenUsageSliceState };
  return s.tokenUsage?.compactPhaseBySession[sessionKey] ?? 'idle';
}

export function selectCompactResult(
  state: unknown,
  sessionKey: string,
): CompactResult | { error: string; at: string } | null {
  const s = state as { tokenUsage?: TokenUsageSliceState };
  return s.tokenUsage?.compactResultBySession[sessionKey] ?? null;
}