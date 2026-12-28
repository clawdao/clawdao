/**
 * askUserQuestionBridge.test.ts — queue-settlement rules.
 *
 * v1.0.32 (hotfix): the cascade bug ("弹窗反复出现") is killed at the
 * bridge layer by routing `kind: 'cancelled'` through
 * `clearQueueForSession` — the user's "stop" intent drops every
 * pending question for the same session, not just the active one.
 *
 * v1.0.33 narrowed that to *only* `cancelled`. A 404 (or countdown
 * expiry, or transport error) pops just its own callId: a question
 * with `timeoutMs: 0` can sit legitimately behind a 60s one with the
 * sidecar still blocked on it, and cascading would delete the only
 * surface that can unblock the turn.
 *
 * Plain `kind: 'options'` / `kind: 'custom'` answers never clear
 * siblings either (the user might be working through the queue
 * deliberately).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { clearQueue, pushQuestion, type AskUserQuestion } from '../../../store/slices/askQuestion.slice';

vi.mock('../../../services/http/gatewayService', () => ({
  fetchWithAuth: vi.fn(),
}));
// v1.0.33 — 默认 poster 走 IPC 通道（`postSidecarJson`）。直连 fetch
// 在 SSE 占满 WebKit 每主机连接池时会无限排队（不报错、不超时、
// Promise 永不 settle），用户看到的就是「提交点了没反应」。
vi.mock('../../../services/http/sidecarPost', () => ({
  postSidecarJson: vi.fn(),
  SIDECAR_POST_TIMEOUT_MS: 20_000,
}));

describe('askUserQuestionBridge cascade fix (v1.0.32 hotfix)', () => {
  beforeEach(async () => {
    // Dynamic import so each test gets the latest mock + a clean
    // queue seeded via the singleton store. The bridge imports
    // `store` from '../../../store' at module load time, so we have
    // to interact with that exact instance.
    const { store } = await import('../../../store');
    store.dispatch(clearQueue());
  });

  const seed = async (questions: AskUserQuestion[]): Promise<void> => {
    const { store } = await import('../../../store');
    for (const q of questions) store.dispatch(pushQuestion(q));
  };

  const baseQ = (overrides: Partial<AskUserQuestion> = {}): AskUserQuestion => ({
    callId: 'c1',
    sessionKey: 'clawdao:ceo:s1',
    question: 'Q?',
    options: [{ label: 'A' }, { label: 'B' }],
    multiSelect: false,
    receivedAt: '2026-09-12T10:00:00.000Z',
    ...overrides,
  });

  it('cancelled answer clears all pending questions for the same session', async () => {
    await seed([
      baseQ({ callId: 'c1' }),
      baseQ({ callId: 'c2' }),
      baseQ({ callId: 'c3' }),
    ]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: true, status: 200 }));

    await submitAskUserQuestionAnswer('c1', {
      kind: 'cancelled',
      at: '2026-09-12T10:00:01.000Z',
    });

    const { store } = await import('../../../store');
    expect(store.getState().askQuestion.queue).toEqual([]);
  });

  it('cancelled only affects the matching session, not others', async () => {
    await seed([
      baseQ({ callId: 'c1', sessionKey: 'clawdao:ceo:s1' }),
      baseQ({ callId: 'c2', sessionKey: 'clawdao:employee:alex' }),
    ]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: true, status: 200 }));

    await submitAskUserQuestionAnswer('c1', {
      kind: 'cancelled',
      at: '2026-09-12T10:00:01.000Z',
    });

    const { store } = await import('../../../store');
    const remaining = store.getState().askQuestion.queue;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].callId).toBe('c2');
  });

  it('options answer pops only the matched callId (siblings survive)', async () => {
    await seed([baseQ({ callId: 'c1' }), baseQ({ callId: 'c2' })]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: true, status: 200 }));

    await submitAskUserQuestionAnswer('c1', { kind: 'options', labels: ['A'] });

    const { store } = await import('../../../store');
    const remaining = store.getState().askQuestion.queue;
    expect(remaining.map((q) => q.callId)).toEqual(['c2']);
  });

  it('404 pops only the answered callId (siblings survive)', async () => {
    await seed([baseQ({ callId: 'c1' }), baseQ({ callId: 'c2' })]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: false, status: 404 }));

    const ok = await submitAskUserQuestionAnswer('c1', {
      kind: 'options',
      labels: ['A'],
    });
    expect(ok).toBe(false);

    const { store } = await import('../../../store');
    // v1.0.33 — 404 no longer cascades. A question with `timeoutMs: 0`
    // can sit legitimately behind a 60s one, and the sidecar is still
    // blocked on it; dropping the queue would delete the only surface
    // that can unblock the turn.
    expect(store.getState().askQuestion.queue.map((q) => q.callId)).toEqual(['c2']);
  });

  it('timeout answer pops only itself, leaving siblings alone', async () => {
    // The user walked away and the countdown expired on c1. c2 may be a
    // "wait forever" question the model refused to decide alone — the
    // sidecar is still blocked on it.
    await seed([
      baseQ({ callId: 'c1', timeoutMs: 60_000 }),
      baseQ({ callId: 'c2', timeoutMs: 0 }),
    ]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: false, status: 404 }));

    await submitAskUserQuestionAnswer('c1', { kind: 'timeout' });

    const { store } = await import('../../../store');
    expect(store.getState().askQuestion.queue.map((q) => q.callId)).toEqual(['c2']);
  });

  it('transport error closes the modal (fail open)', async () => {
    await seed([baseQ({ callId: 'c1' })]);
    const { _setPosterForTest, submitAskUserQuestionAnswer } = await import(
      '../askUserQuestionBridge'
    );
    _setPosterForTest(async () => ({ ok: false, status: 0, error: 'network' }));

    const ok = await submitAskUserQuestionAnswer('c1', { kind: 'options', labels: ['A'] });
    expect(ok).toBe(false);
    const { store } = await import('../../../store');
    expect(store.getState().askQuestion.queue).toEqual([]);
  });
});

/**
 * v1.0.33 — 默认 poster 走 IPC 通道。
 *
 * 线上故障：直连 fetch 在 SSE 长连接占满 WebKit 每主机连接池（6 条）
 * 时不会失败，只是**排队等一个永远不来的 socket** —— Promise 永不
 * settle，弹窗停在 0s、「提交」点了没反应，而 sidecar 那边早就超时
 * 走掉了。Rust 侧的 `gateway_post` 有独立连接池，挤不到。
 */
describe('askUserQuestionBridge 默认 poster（v1.0.33 IPC 通道）', () => {
  beforeEach(async () => {
    // 前面那些用例用 `_setPosterForTest` 换掉了模块级 poster（同一模块
    // 实例内永久生效），这里换回默认的 IPC 通道。
    const { _resetPosterForTest } = await import('../askUserQuestionBridge');
    _resetPosterForTest();
    const { store } = await import('../../../store');
    store.dispatch(clearQueue());
  });

  it('答案经 postSidecarJson 送出（而不是裸 fetch）', async () => {
    const { postSidecarJson } = await import('../../../services/http/sidecarPost');
    (postSidecarJson as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
    });

    const { store } = await import('../../../store');
    store.dispatch(pushQuestion({
      callId: 'c1',
      sessionKey: 'clawdao:ceo:s1',
      question: 'Q?',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: false,
      receivedAt: '2026-09-12T10:00:00.000Z',
    }));

    const { submitAskUserQuestionAnswer } = await import('../askUserQuestionBridge');
    const ok = await submitAskUserQuestionAnswer('c1', { kind: 'options', labels: ['A'] });

    expect(ok).toBe(true);
    expect(postSidecarJson).toHaveBeenCalledWith('/api/ask-user-question/answer', {
      callId: 'c1',
      answer: { kind: 'options', labels: ['A'] },
    });
    expect(store.getState().askQuestion.queue).toEqual([]);
  });

  it('送不出去时仍然收掉弹窗，并提示用户「未送达」', async () => {
    const { postSidecarJson } = await import('../../../services/http/sidecarPost');
    (postSidecarJson as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 0,
      error: 'timed out',
    });

    const toasts: Array<{ message: string; kind?: string }> = [];
    const listener = (e: Event) => toasts.push((e as CustomEvent).detail);
    window.addEventListener('app:showToast', listener);

    const { store } = await import('../../../store');
    store.dispatch(pushQuestion({
      callId: 'c1',
      sessionKey: 'clawdao:ceo:s1',
      question: 'Q?',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: false,
      receivedAt: '2026-09-12T10:00:00.000Z',
    }));

    const { submitAskUserQuestionAnswer } = await import('../askUserQuestionBridge');
    const ok = await submitAskUserQuestionAnswer('c1', { kind: 'options', labels: ['A'] });
    window.removeEventListener('app:showToast', listener);

    expect(ok).toBe(false);
    expect(store.getState().askQuestion.queue).toEqual([]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe('error');
  });
});

/**
 * v1.0.33 — attention filter. A replayed frame whose decision window
 * closed while it sat in the bus log refers to a sidecar promise that
 * is long gone; surfacing it would only walk the user into a 404.
 */
describe('isStaleReplay (v1.0.33)', () => {
  const T = 1_000_000;

  it('a frame inside its window is fresh', async () => {
    const { isStaleReplay } = await import('../askUserQuestionBridge');
    expect(isStaleReplay(60_000, T, T + 30_000)).toBe(false);
  });

  it('a frame past its window is stale', async () => {
    const { isStaleReplay } = await import('../askUserQuestionBridge');
    expect(isStaleReplay(60_000, T, T + 60_001)).toBe(true);
  });

  it('timeoutMs: 0 (wait forever) never goes stale', async () => {
    const { isStaleReplay } = await import('../askUserQuestionBridge');
    expect(isStaleReplay(0, T, T + 10 * 60_000)).toBe(false);
  });

  it('events from an older sidecar (fields absent) are never filtered', async () => {
    const { isStaleReplay } = await import('../askUserQuestionBridge');
    expect(isStaleReplay(undefined, T, T + 10 * 60_000)).toBe(false);
    expect(isStaleReplay(60_000, undefined, T + 10 * 60_000)).toBe(false);
  });
});

describe('handleAskUserQuestionEvent — stale replay drop (v1.0.33)', () => {
  it('drops an expired replayed frame but lets a fresh one through', async () => {
    const { handleAskUserQuestionEvent } = await import('../askUserQuestionBridge');
    const { store } = await import('../../../store');
    store.dispatch(clearQueue());

    const base = {
      sessionKey: 'clawdao:ceo:s1',
      question: 'Q?',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: false,
      timeoutMs: 60_000,
    };
    // Published 5 minutes ago — the sidecar's 60s promise is gone.
    expect(handleAskUserQuestionEvent({
      ...base,
      callId: 'stale-1',
      publishedAt: Date.now() - 5 * 60_000,
    })).toBe(false);
    expect(store.getState().askQuestion.queue).toEqual([]);

    expect(handleAskUserQuestionEvent({
      ...base,
      callId: 'fresh-1',
      publishedAt: Date.now(),
    })).toBe(true);
    const queued = store.getState().askQuestion.queue;
    expect(queued.map((q) => q.callId)).toEqual(['fresh-1']);
    // The window and the publish stamp survive into the slice — the
    // Modal counts down from these.
    expect(queued[0].timeoutMs).toBe(60_000);
    expect(typeof queued[0].publishedAt).toBe('number');
  });
});
