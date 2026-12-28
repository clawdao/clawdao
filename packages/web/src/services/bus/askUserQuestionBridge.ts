/**
 * askUserQuestionBridge.ts — Plan 047 W9
 *
 * Glue between the sidecar `ask:user-question` wsBus events and the
 * Redux slice. Mirrors `planBridge.ts` style (in-process pub-sub +
 * store.dispatch). Three responsibilities:
 *
 *   1. **Receive**: sidecar pushes `{ kind: 'ask:user-question', payload }`
 *      → bridge dispatches `pushQuestion(payload)`.
 *   2. **Subscribe**: `subscribeAskUserQuestionEvents()` returns an
 *      unsubscribe; the actual wsBus subscriber (in
 *      `services/im/ceoSessionEvents.ts` or similar) wires up the
 *      events. We expose a small listener-set so consumers can also
 *      piggyback (e.g. for analytics).
 *   3. **Answer**: `submitAskUserQuestionAnswer(callId, answer)` calls
 *      the sidecar route + dispatches `popQuestion` on success.
 *
 * Why a separate module: keeps sidecar-event plumbing out of the
 * slice (no reducer-side effects) and out of the Modal (no Tauri
 * commands leaking into React). Single file = single reason to change.
 *
 * The actual Tauri command wrapper (`tauriInvoke`) is small enough to
 * live here too — pulling in `services/tauri.ts` would make the bridge
 * harder to test in isolation. We use a thin `postSidecar` helper
 * that the test suite can stub.
 */

import { store } from '../../store';
import { postSidecarJson } from '../http/sidecarPost';
import { showAppToast } from '../toast';
import {
  clearQueueForSession,
  hydrateHandledCallIds,
  popQuestion,
  pushQuestion,
  selectQuestionByCallId,
  type AskUserQuestion,
  type AskUserQuestionAnswer,
} from '../../store/slices/askQuestion.slice';

export interface AskUserQuestionEvent {
  callId: string;
  sessionKey: string;
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect: boolean;
  /** v1.0.33 — decision window in ms (0 = wait forever). */
  timeoutMs?: number;
  /** v1.0.33 — epoch ms stamped by the sidecar at publish time. */
  publishedAt?: number;
}

export interface AskUserQuestionOption {
  label: string;
  description?: string;
  preview?: string;
  recommended?: boolean;
}

export type AskUserQuestionListener = (event: AskUserQuestionEvent) => void;

const listeners = new Set<AskUserQuestionListener>();

/** Other modules (analytics / telemetry / etc.) can observe ask
 *  events without going through Redux. */
export function subscribeAskUserQuestionEvents(
  listener: AskUserQuestionListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/* ── Inbound: sidecar → Redux ───────────────────────────────────────── */

/**
 * v1.0.33 — is this replayed frame for a question whose window has
 * already closed?
 *
 * The SSE channel re-delivers frames (`?since=` replay after a
 * reconnect or a page load), and `publishedAt` is stamped once in the
 * sidecar and travels with the event, so the age we compute here is
 * honest across a replay. Once it exceeds the decision window the
 * sidecar promise has resolved and the callId is dead: showing the
 * modal would only offer the user a 404.
 *
 * Deliberately conservative — a question with `timeoutMs: 0` (wait
 * forever) never goes stale, and an older sidecar that doesn't send
 * the fields keeps the previous behaviour. This filter is an
 * optimisation for the user's attention, not a correctness boundary;
 * `handledCallIds` in the slice is what makes the replay idempotent.
 */
export function isStaleReplay(
  timeoutMs: number | undefined,
  publishedAt: number | undefined,
  now = Date.now(),
): boolean {
  if (typeof timeoutMs !== 'number' || timeoutMs <= 0) return false;
  if (typeof publishedAt !== 'number') return false;
  return now - publishedAt > timeoutMs;
}

function dispatchToListeners(event: AskUserQuestionEvent): void {
  for (const l of listeners) {
    try {
      l(event);
    } catch (err) {
      console.error('[askUserQuestionBridge] listener threw:', err);
    }
  }
}

/** Called by the sidecar event subscriber when it sees
 *  `{ kind: 'ask:user-question', payload }`. Idempotent — duplicate
 *  callIds are de-duped by the slice. */
export function handleAskUserQuestionEvent(payload: unknown): boolean {
  armReplayGuard();
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Partial<AskUserQuestionEvent>;
  if (
    typeof p.callId !== 'string' ||
    typeof p.sessionKey !== 'string' ||
    typeof p.question !== 'string' ||
    !Array.isArray(p.options) ||
    p.options.length < 2
  ) {
    return false;
  }
  if (isStaleReplay(p.timeoutMs, p.publishedAt)) {
    // A replayed frame whose decision window closed while it sat in the
    // bus log. The sidecar promise that this callId referred to is gone
    // — showing the modal would only walk the user into a 404. See the
    // docblock on isStaleReplay.
    return false;
  }
  const event: AskUserQuestionEvent = {
    callId: p.callId,
    sessionKey: p.sessionKey,
    question: p.question,
    header: typeof p.header === 'string' ? p.header : undefined,
    options: p.options.map((o) => {
      const out: AskUserQuestionOption = {
        label: String((o as AskUserQuestionOption).label ?? ''),
      };
      if (typeof (o as AskUserQuestionOption).description === 'string') {
        out.description = (o as AskUserQuestionOption).description;
      }
      if (typeof (o as AskUserQuestionOption).preview === 'string') {
        out.preview = (o as AskUserQuestionOption).preview;
      }
      if ((o as AskUserQuestionOption).recommended === true) {
        out.recommended = true;
      }
      return out;
    }),
    multiSelect: p.multiSelect === true,
    timeoutMs: typeof p.timeoutMs === 'number' ? p.timeoutMs : undefined,
    publishedAt: typeof p.publishedAt === 'number' ? p.publishedAt : undefined,
  };
  const slicePayload: AskUserQuestion = {
    ...event,
    receivedAt: new Date().toISOString(),
  };
  // ⭐⭐ v1.0.34 / plan 084 #14 —— 队列满时**不再静默丢弃**。
  //
  // ⚠️ 以前：第 4 个问题被 reducer 直接丢掉 ⇒ 用户**不知道**有这么一问，
  //   而模型那边还**阻塞着等答案** ⇒ 白等 60s 才按推荐项走（084 §3 #14）。
  //
  // ⇒ 现在：队列满 ⇒ **立即**按 `{kind:'timeout'}` 作答
  //   （与「倒计时到零」**完全同一条语义** ⇒ sidecar 侧幂等，
  //   模型看到的仍是「User did not answer in time. Proceeding with the
  //   recommended option: X」）⇒ 模型立刻继续，用户也会看到一条提示。
  if (isAskQueueFull()) {
    void submitAskUserQuestionAnswer(event.callId, { kind: 'timeout' });
    showAppToast('模型又问了一个问题，但待答队列已满 ⇒ 已按推荐项自动继续', 'error');
    return true;
  }
  store.dispatch(pushQuestion(slicePayload));
  dispatchToListeners(event);
  return true;
}

/**
 * 待答队列是否已满。
 *
 * ⚠️ 读的是 **store 里的真实容量**（`maxQueueSize`），不是复制一份常量
 *   ⇒ 以后改容量，这里自动跟上。
 */
function isAskQueueFull(): boolean {
  const state = store.getState() as {
    askQuestion?: { queue?: unknown[]; maxQueueSize?: number };
  };
  const ask = state.askQuestion;
  if (!ask) return false;
  const max = typeof ask.maxQueueSize === 'number' ? ask.maxQueueSize : 3;
  return (ask.queue?.length ?? 0) >= max;
}

/* ── Outbound: Redux → sidecar ──────────────────────────────────────── */

/** Thin wrapper so tests can stub network calls. Default impl hits
 *  the sidecar HTTP route (Plan 047 §2.3.2). The Tauri webview proxies
 *  /api/agent-server/* into the Bun sidecar — see
 *  `apps/desktop/src/services/agentServer.ts` for the proxy. */
export type SidecarPoster = (
  path: string,
  body: unknown,
) => Promise<{ ok: boolean; status: number; error?: string }>;

const defaultPoster: SidecarPoster = async (path, body) => {
  // ponytail: 用 `postSidecarJson` 而不是裸 `fetch`。
  // Tauri webview 的 origin 是自定义协议（tauri:// / clawdao://），裸
  // `fetch('/api/...')` 会落到 webview 自己，到不了 sidecar 127.0.0.1:5291，
  // 跟 tokenUsageBridge 注释里的「HTTPClientError / 401 永远登不上」是同一根。
  // `postSidecarJson` 内部用 `fetchWithAuth` 拼 `getGatewayUrl()` 并带
  // Bearer token，是项目内其他 bridge 的统一约定。
  //
  // v1.0.33 — 而且它走的是 **IPC 通道**：sidecar 此刻正阻塞在这条
  // 请求上（等用户回答），直连 fetch 在 SSE 占满 WebKit 每主机连接池
  // 时会**无限排队**（不报错、不超时、Promise 永不 settle）—— 表现就是
  // 弹窗停在 0s、「提交」点了没反应，而模型那边早就超时走了。
  // Tests 仍走 `_setPosterForTest` 注入的 mock。
  try {
    const res = await postSidecarJson(path, body);
    return { ok: res.ok, status: res.status, error: res.error };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
};

let posterImpl: SidecarPoster = defaultPoster;

export function _setPosterForTest(p: SidecarPoster): void {
  posterImpl = p;
}

/**
 * Test-only: restore the default poster (the IPC path).
 *
 * `_setPosterForTest` replaces the module-level poster **permanently**
 * for that module instance — a later test in the same file would
 * otherwise keep talking to the previous test's mock. This puts the
 * real one back.
 */
export function _resetPosterForTest(): void {
  posterImpl = defaultPoster;
}

/** v1.0.32 (hotfix), narrowed in v1.0.33 — when the user explicitly
 *  cancels (Esc / veil click) drop every other pending question for
 *  the same session. The cancelled question is the user's "stop sign"
 *  for the current decision thread — if the LLM has been churning out
 *  3 ask_user_question calls in a row, dropping the whole batch is
 *  what they actually meant.
 *
 *  Only `cancelled` routes here now — see `settleLocally`.
 *
 *  Note: we read the sessionKey from the slice BEFORE clearing, so
 *  the sidecar timeouts for the others can fire on their own clocks.
 *  No need to POST cancel for them — their Promises resolve with
 *  `kind: 'timeout'` and the LLM sees them as "User did not answer in
 *  time" and proceeds along the recommended option. */
function dropSessionQueueForCallId(callId: string): void {
  const state = store.getState() as { askQuestion?: { queue: AskUserQuestion[] } };
  const q = state.askQuestion ? selectQuestionByCallId(state as Parameters<typeof selectQuestionByCallId>[0], callId) : null;
  if (q) {
    store.dispatch(clearQueueForSession({ sessionKey: q.sessionKey }));
  } else {
    // unknown callId (e.g. user clicked an already-popped question via
    // double-fire) — at least make sure the local queue advances.
    store.dispatch(popQuestion({ callId }));
  }
}

/** Retire a question locally once its exchange is over — whether the
 *  sidecar accepted it, 404'd it, or never heard it.
 *
 *  One rule (v1.0.33): `cancelled` means "stop asking this session",
 *  so it clears the siblings; everything else (options / custom /
 *  timeout, 200 / 404 / transport error) pops only its own callId.
 *
 *  Pop-only for 404 is the v1.0.33 change. v1.0.32 cascaded on 404,
 *  on the theory that a dead callId meant the LLM had moved on and the
 *  siblings were ghosts too. That stopped being safe once
 *  `timeoutMs: 0` existed: a "never decide this without me" question
 *  can sit legitimately behind a 60s one with the sidecar still
 *  blocked on it, and cascading would delete the only surface that can
 *  unblock the turn. The ghosts v1.0.32 chased are now filtered before
 *  they reach the queue — see `isStaleReplay`. */
function settleLocally(callId: string, answer: AskUserQuestionAnswer): void {
  if (answer.kind === 'cancelled') {
    dropSessionQueueForCallId(callId);
  } else {
    store.dispatch(popQuestion({ callId }));
  }
}

/** Submit a user answer. Resolves true when the sidecar accepted
 *  (200); false on 404 (callId timed out — Modal already moved on,
 *  bridge should still pop locally) or transport error.
 *
 *  Queue effects are all in `settleLocally`. */
export async function submitAskUserQuestionAnswer(
  callId: string,
  answer: AskUserQuestionAnswer,
): Promise<boolean> {
  const body = { callId, answer };
  let result: { ok: boolean; status: number; error?: string };
  try {
    result = await posterImpl('/api/ask-user-question/answer', body);
  } catch (err) {
    console.warn('[askUserQuestionBridge] submit threw:', err);
    // Close the modal locally anyway; the sidecar times out on its own
    // and the LLM keeps going.
    settleLocally(callId, answer);
    return false;
  }
  if (result.ok || result.status === 404) {
    // 200: sidecar consumed it. 404: the sidecar resolved the callId
    // first (its own timer, or a page reload that lost the pending
    // Promise) — the question is done either way.
    settleLocally(callId, answer);
    return result.ok;
  }
  // Non-200, non-404, non-throw: transport reached the server but
  // got something weird back (e.g. 5xx, body parse error). Still
  // clear locally — leaving the modal open against a question we
  // can't actually answer just makes the user click into a 404.
  console.warn('[askUserQuestionBridge] submit failed:', result);
  settleLocally(callId, answer);
  // v1.0.33 — status 0 = 请求根本没送到 sidecar（连接被占满 / 超时）。
  // 这时模型**没有**收到用户的答案，必须让用户知道，否则他以为
  // 选中了、模型却按超时分支走了。
  if (result.status === 0) {
    showAppToast('回答未能送达模型（本地服务无响应），已按超时处理', 'error');
  }
  return false;
}

/* ── Cross-reload replay guard (v1.0.33) ────────────────────────────── */

/** sessionStorage key for the slice's consumed-callId ring.
 *  sessionStorage, not localStorage: the memory only has to outlive a
 *  page load in this tab. A fresh tab is a fresh decision thread, and
 *  sharing ids across windows would let a stale id suppress a live
 *  question. */
const HANDLED_STORAGE_KEY = 'clawdao.askQuestion.handledCallIds';

type GuardState = { askQuestion?: { handledCallIds?: string[] } };

function readHandledFromStorage(): string[] {
  try {
    const raw = sessionStorage.getItem(HANDLED_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeHandledToStorage(callIds: string[]): void {
  try {
    sessionStorage.setItem(HANDLED_STORAGE_KEY, JSON.stringify(callIds));
  } catch {
    // Private mode / quota. Degrades to an in-memory-only guard, which
    // still covers reconnects — only the reload path is lost.
  }
}

/** Restore the guard after a page load.
 *
 *  A page load resets the SSE resume cursor (`lastSeq = -1` in
 *  agent-events.ts), so the next connect asks for `since=0` and the
 *  sidecar replays its whole ~30-minute window — every already-answered
 *  question included. Without this rehydrate the guard would be empty
 *  at exactly the moment the replay storm lands, which is the reload
 *  half of the "弹窗反复出现" bug.
 *
 *  Lazy (first inbound event) rather than at module load: this module
 *  can be evaluated while `store` is still initialising (circular import
 *  via `adapters/agent-server.ts`), which would leave us subscribing to
 *  undefined. Nothing can be consumed before the first event arrives, so
 *  arming here is both safe and early enough. */
let guardArmed = false;
function armReplayGuard(): void {
  if (guardArmed) return;
  guardArmed = true;
  const ids = readHandledFromStorage();
  if (ids.length > 0) store.dispatch(hydrateHandledCallIds({ callIds: ids }));
  // Mirror every ring change to storage. Subscribing once beats calling
  // a persist helper from each dispatch site: a future reducer that
  // consumes a question is covered without remembering to persist.
  let lastSeenIds: string[] | null = null;
  store.subscribe(() => {
    const ids2 = (store.getState() as GuardState).askQuestion?.handledCallIds;
    // Immer hands back a new array only when the ring actually changed,
    // so the reference check is enough to skip the JSON.stringify.
    if (!ids2 || ids2 === lastSeenIds) return;
    lastSeenIds = ids2;
    writeHandledToStorage(ids2);
  });
}