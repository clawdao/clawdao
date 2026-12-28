/**
 * tokenUsageBridge.ts — Plan 048 W4
 *
 * Glue between the sidecar `session.compacted` wsBus event + the
 * `GET /api/sessions/:key/token-count` poll endpoint and the Redux
 * `tokenUsage` slice. Mirrors `askUserQuestionBridge.ts` style.
 *
 *   1. **Receive**: sidecar pushes `session.compacted` → dispatch
 *      `applySessionCompactedEvent`. The strip re-renders without
 *      waiting for the next poll.
 *   2. **Poll**: `fetchTokenUsage(sessionKey)` reads the JSONL char
 *      count via the sidecar route, dispatches `setUsage`.
 *   3. **Compact**: `manualCompactNow(sessionKey, contextWindow)` POSTs
 *      `/api/sessions/:key/compact-now`, dispatches the phase + result.
 */

import { store } from '../../store';
import { fetchWithAuth } from '../http/gatewayService';
import {
  applySessionCompactedEvent,
  applySessionTokenUsage,
  setCompactPhase,
  setCompactResult,
  setContextWindow,
  setUsage,
  clearUsage,
  type CompactResult,
} from '../../store/slices/tokenUsage.slice';

export interface SessionCompactedEvent {
  sessionKey: string;
  tokensBefore: number;
  tokensAfter: number;
  manual?: boolean;
  /** v1.0.33 — 'sdk' = LLM 摘要压缩；'fallback' = 降级折叠。 */
  via?: 'sdk' | 'fallback';
}

const sessionCompactedListeners = new Set<(e: SessionCompactedEvent) => void>();

export function subscribeSessionCompactedEvents(
  listener: (e: SessionCompactedEvent) => void,
): () => void {
  sessionCompactedListeners.add(listener);
  return () => {
    sessionCompactedListeners.delete(listener);
  };
}

/**
 * ⭐ v1.0.33 / fix-30 —— **「正在压缩」**的入口。
 *
 * 侧写现在会接住 SDK 的 `compaction_start` ⇒ 发 `session.compacting`
 * ⇒ 这里把它转成 `compactPhase = 'compacting'` ⇒ 药丸立刻显示「正在压缩…」。
 *
 * ⚠️ 「已压缩」走 `applySessionCompactedEvent`（既有通道）⇒ 药丸显示
 *   「已自动整理 114k→34k」（8 秒）。
 */
export function handleSessionCompactingEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as { sessionKey?: unknown };
  if (typeof p.sessionKey !== 'string') return false;
  store.dispatch(setCompactPhase({ sessionKey: p.sessionKey, phase: 'compacting' }));
  return true;
}

export function handleSessionCompactedEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Partial<SessionCompactedEvent>;
  if (
    typeof p.sessionKey !== 'string' ||
    typeof p.tokensBefore !== 'number' ||
    typeof p.tokensAfter !== 'number'
  ) {
    return false;
  }
  const evt: SessionCompactedEvent = {
    sessionKey: p.sessionKey,
    tokensBefore: p.tokensBefore,
    tokensAfter: p.tokensAfter,
    manual: p.manual === true,
    via: p.via,
  };
  store.dispatch(applySessionCompactedEvent(evt));
  for (const l of sessionCompactedListeners) {
    try {
      l(evt);
    } catch (err) {
      console.error('[tokenUsageBridge] listener threw:', err);
    }
  }
  return true;
}

/* ── v1.0.30 实时 token usage ─────────────────────────────────────── */

/** Sidecar publishes this on the per-session topic after every LLM response
 *  (`pi-runtime.ts:1011` 旁边那段 `busPublish`。结构是平铺的，sessionKey 在
 *  topic 名上但也复制到 payload 里方便消费者校验 + 转发)。
 *
 *  Pi SDK 给的是 `{input, output, totalTokens}`（见 pi-chat.ts:295），sidecar
 *  转成 `{promptTokens, completionTokens, totalTokens}` 再发，FE 直接
 *  dispatch setUsage，跳过 5s 轮询 + chars/4 估算。 */
export interface SessionTokenUsageEvent {
  sessionKey: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  at: string;
}

export function handleSessionTokenUsageEvent(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Partial<SessionTokenUsageEvent>;
  if (
    typeof p.sessionKey !== 'string' ||
    typeof p.totalTokens !== 'number' ||
    Number.isNaN(p.totalTokens)
  ) {
    return false;
  }
  // v1.0.33 — 事件写的是**权威口径**（provider 报的 totalTokens = 当前
  // 上下文占用），与 5 秒轮询写的是同一个字段 ⇒ 两个来源不再互相覆盖。
  //
  // 之前这里 `dispatch(setUsage({tokens, chars: tokens*4}))`，下一个轮询
  // 又用 `chars/4` 的文件估算把同一个字段覆盖掉 ⇒ 药丸长期显示低估值
  // （provider 报 124,026，界面显示 90,612）。
  store.dispatch(
    applySessionTokenUsage({
      sessionKey: p.sessionKey,
      contextTokens: p.totalTokens,
    }),
  );
  return true;
}

/* ── v1.0.32 — live model contextWindow for the pill ──────────────── */

/** Response from `GET /api/sessions/:key/model`. The sidecar resolves
 *  the in-memory session's bound model and returns its real
 *  `contextWindow`, mirroring what `maybeAutoCompact` reads at
 *  prompt time. 404 means the session has no bound model yet (cold
 *  start before first prompt); the FE keeps its 1M fallback then. */
export interface SessionModelResponse {
  sessionKey: string;
  provider: string;
  modelId: string;
  contextWindow: number;
}

/** Fetch the live model contextWindow for `sessionKey` and cache it in
 *  the `tokenUsage` slice (via `setContextWindow`). Idempotent and
 *  safe to call from a `useEffect` on mount; in-flight requests are
 *  not deduped (the sidecar is local + cheap), but multiple mounts of
 *  the same `sessionKey` in rapid succession are coalesced via an
 *  in-module promise cache.
 *
 *  Returns the resolved `contextWindow`, or `null` if the sidecar
 *  doesn't know yet (404 / network error). Callers can fall back to
 *  `DEFAULT_FALLBACK_CONTEXT_WINDOW` (1M) in that case. */
const _contextWindowInflight = new Map<string, Promise<number | null>>();
const _contextWindowCache = new Map<string, number>();

export async function fetchSessionContextWindow(
  sessionKey: string,
): Promise<number | null> {
  if (!sessionKey) return null;
  const cached = _contextWindowCache.get(sessionKey);
  if (typeof cached === 'number') return cached;
  const inFlight = _contextWindowInflight.get(sessionKey);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      const res = await fetcherImpl(
        `/api/sessions/${encodeURIComponent(sessionKey)}/model`,
      );
      if (res.status === 404) return null;
      if (!res.ok) return null;
      const body = (await res.json()) as SessionModelResponse;
      if (
        typeof body.contextWindow !== 'number' ||
        !Number.isFinite(body.contextWindow) ||
        body.contextWindow <= 0
      ) {
        return null;
      }
      _contextWindowCache.set(sessionKey, body.contextWindow);
      // Push to the slice so `selectContextWindow` / manual compact
      // modal / any other slice consumer agrees with the pill.
      store.dispatch(
        setContextWindow({ sessionKey, contextWindow: body.contextWindow }),
      );
      return body.contextWindow;
    } catch (err) {
      console.warn('[tokenUsageBridge] fetchSessionContextWindow failed:', err);
      return null;
    } finally {
      _contextWindowInflight.delete(sessionKey);
    }
  })();
  _contextWindowInflight.set(sessionKey, promise);
  return promise;
}

/** Test-only: clear the in-module contextWindow cache. */
export function _resetSessionContextWindowCacheForTest(): void {
  _contextWindowCache.clear();
  _contextWindowInflight.clear();
}

/* ── HTTP helpers ──────────────────────────────────────────────────── */

export type SidecarFetcher = (
  path: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

// ponytail: 默认走 `fetchWithAuth` 而不是裸 `fetch`。
// Tauri webview 的 origin 是自定义协议（tauri:// / clawdao://），裸
// `fetch('/api/...')` 会落到 webview 自己，根本到不了 sidecar 的 127.0.0.1:5291，
// 表现就是 token 计数永远停在 0/0%（用户 2026-09-07 反馈）。
// `fetchWithAuth` 内部拼 `getGatewayUrl()` 并带 Bearer token，是项目内其他
// bridge 的统一约定（providerSync / active-session-sync / tool-approval-handler
// …）。Tests 仍然走 `_setFetcherForTest` 注入的 mock，接口契约不变。
let fetcherImpl: SidecarFetcher = async (path, init) => {
  try {
    const res = await fetchWithAuth(path, init);
    return { ok: res.ok, status: res.status, json: () => res.json() };
  } catch (err) {
    return { ok: false, status: 0, json: async () => ({ error: String(err) }) };
  }
};

export function _setFetcherForTest(f: SidecarFetcher): void {
  fetcherImpl = f;
}

/* ── Polling ───────────────────────────────────────────────────────── */

export interface TokenCountResponse {
  sessionKey: string;
  chars: number;
  /** 当前上下文占用（权威口径优先，缺失时为估算值）。 */
  tokens: number;
  /** provider 权威口径的当前上下文占用；冷启动时为 null。 */
  contextTokens: number | null;
  /** 文件估算值。 */
  estimatedTokens: number;
  /** 模型真实上下文窗口（v1.0.33：侧写直接给出，前端不再用 1M 兜底）。 */
  contextWindow: number | null;
  /** 会话累计消耗。 */
  cumulativeTotalTokens: number;
  /** ⭐ v1.0.33 / plan 075 —— 累计缓存命中（占累计的 90%+，provider 侧按折扣价计费） */
  cumulativeCacheReadTokens?: number;
  cumulativeInputTokens: number;
  cumulativeOutputTokens: number;
  lastEntryId: string | null;
}

export async function fetchTokenUsage(sessionKey: string): Promise<TokenCountResponse | null> {
  try {
    const res = await fetcherImpl(`/api/sessions/${encodeURIComponent(sessionKey)}/token-count`);
    if (res.status === 404) {
      // Session file missing — strip shows "no usage" instead of stale.
      store.dispatch(clearUsage({ sessionKey }));
      return null;
    }
    if (!res.ok) return null;
    const body = (await res.json()) as TokenCountResponse;
    store.dispatch(
      setUsage({
        sessionKey: body.sessionKey,
        tokens: body.contextTokens ?? body.tokens ?? body.estimatedTokens ?? 0,
        contextTokens: body.contextTokens ?? null,
        estimatedTokens: body.estimatedTokens ?? body.tokens ?? 0,
        chars: body.chars ?? 0,
        cumulativeTotalTokens: body.cumulativeTotalTokens ?? 0,
        cumulativeCacheReadTokens: body.cumulativeCacheReadTokens ?? 0,
        cumulativeInputTokens: body.cumulativeInputTokens ?? 0,
        cumulativeOutputTokens: body.cumulativeOutputTokens ?? 0,
        updatedAt: new Date().toISOString(),
      }),
    );
    // v1.0.33 — 侧写把真实窗口一起带回来了 ⇒ 药丸的分母不用再靠
    // 1,000,000 兜底（那正是「显示 9% 而引擎已经 97%」的来源）。
    if (typeof body.contextWindow === 'number' && body.contextWindow > 0) {
      store.dispatch(setContextWindow({ sessionKey, contextWindow: body.contextWindow }));
    }
    return body;
  } catch (err) {
    console.warn('[tokenUsageBridge] fetchTokenUsage failed:', err);
    return null;
  }
}

/* ── Manual compact ────────────────────────────────────────────────── */

export interface CompactNowResponse {
  success: boolean;
  sessionKey: string;
  tokensBefore: number;
  tokensAfter: number;
  percentBefore: number;
  percentAfter: number;
}

export async function manualCompactNow(
  sessionKey: string,
  contextWindow: number,
): Promise<CompactNowResponse | null> {
  store.dispatch(setCompactPhase({ sessionKey, phase: 'compacting' }));
  try {
    const res = await fetcherImpl(`/api/sessions/${encodeURIComponent(sessionKey)}/compact-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contextWindow }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      store.dispatch(
        setCompactPhase({ sessionKey, phase: 'error' }),
      );
      store.dispatch(
        setCompactResult({
          sessionKey,
          result: {
            error: errBody.error ?? `HTTP ${res.status}`,
            at: new Date().toISOString(),
          },
        }),
      );
      return null;
    }
    const body = (await res.json()) as CompactNowResponse;
    const result: CompactResult = {
      sessionKey,
      tokensBefore: body.tokensBefore,
      tokensAfter: body.tokensAfter,
      percentBefore: body.percentBefore,
      percentAfter: body.percentAfter,
      at: new Date().toISOString(),
    };
    store.dispatch(setCompactPhase({ sessionKey, phase: 'success' }));
    store.dispatch(setCompactResult({ sessionKey, result }));
    // Refresh cached usage so the pill jumps to the post-compact value
    fetchTokenUsage(sessionKey);
    return body;
  } catch (err) {
    store.dispatch(setCompactPhase({ sessionKey, phase: 'error' }));
    store.dispatch(
      setCompactResult({
        sessionKey,
        result: {
          error: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        },
      }),
    );
    return null;
  }
}