/**
 * store/slices/chatSession.slice.test.ts — v1.0.28-pi plan 20 stage 1
 *
 * ponytail: lazy code without its check is unfinished. The chatSession
 * slice is the unified truth for plan 20 — a missed reducer here
 * cascades to every chat panel. Run with `bun test` / `vitest`.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import reducer, {
  addSession,
  pushMessage,
  addUserMessage,
  setTextDelta,
  pushThinkingDelta,
  pushToolCall,
  setToolResult,
  setStatus,
  setStoppedAt,
  setSessionMeta,
  setSessionMessages,
  removeSession,
  selectChatMessages,
  selectRunningMessages,
  pushExecStep,
  completeExecStep,
  persistChatSession,
  _resetDroppedSessionKeys,
  _peekDroppedSessionKeys,
} from './chatSession.slice';
import type { ChatSessionStateData } from './chatSession.slice';
import type { ToolCallEntry, ToolResultEntry } from '../../services/chat/types';

const initial = (): ChatSessionStateData => ({
  sessions: {},
  runningMessages: {},
  schemaVersion: 1,
});

const sessionKey = 'clawdao:employee:test';

describe('chatSession.slice', () => {
  it('addSession creates a session shell', () => {
    const state = reducer(initial(), addSession({
      sessionKey,
      title: 'Test',
      role: 'employee',
    }));
    const session = state.sessions[sessionKey];
    expect(session).toBeTruthy();
    expect(session.title).toBe('Test');
    expect(session.role).toBe('employee');
    expect(session.messages).toHaveLength(0);
    expect(session.meta.compactions).toEqual([]);
  });

  it('addSession is idempotent — re-adding the same key no-ops', () => {
    let state = reducer(initial(), addSession({ sessionKey, title: 'A' }));
    const firstCreatedAt = state.sessions[sessionKey].createdAt;
    state = reducer(state, addSession({ sessionKey, title: 'B' }));
    expect(state.sessions[sessionKey].title).toBe('A');
    expect(state.sessions[sessionKey].createdAt).toBe(firstCreatedAt);
  });

  it('pushMessage adds a message + tracks running state', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey,
      messageId: 'm1',
      role: 'assistant',
      text: '',
      createdAt: new Date().toISOString(),
    }));
    expect(state.sessions[sessionKey].messages).toHaveLength(1);
    expect(state.runningMessages['m1']).toBe(true);
  });

  it('setTextDelta accumulates Markdown body (no per-token steps)', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, setTextDelta({ messageId: 'm1', delta: '你好，' }));
    state = reducer(state, setTextDelta({ messageId: 'm1', delta: '世界！' }));
    expect(state.sessions[sessionKey].messages[0].text).toBe('你好，世界！');
    // ponytail: the per-token disaster is structurally impossible —
    // there's no step array to push into, only a single text field.
  });

  it('pushThinkingDelta opens a new block on the first chunk', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, pushThinkingDelta({ messageId: 'm1', delta: '让我想想' }));
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks).toHaveLength(1);
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks[0].text).toBe('让我想想');
  });

  it('pushThinkingDelta tail-merges within an open block', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, pushThinkingDelta({ messageId: 'm1', delta: 'A' }));
    state = reducer(state, pushThinkingDelta({ messageId: 'm1', delta: 'B' }));
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks).toHaveLength(1);
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks[0].text).toBe('AB');
  });

  it('setToolResult de-dupes by toolCallId and flips call status', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    const call: ToolCallEntry = {
      id: 'tc1', name: 'kb_search', startedAt: new Date().toISOString(), status: 'running',
    };
    state = reducer(state, pushToolCall({ messageId: 'm1', call }));
    const result: ToolResultEntry = {
      toolCallId: 'tc1', content: 'OK', finishedAt: new Date().toISOString(),
    };
    state = reducer(state, setToolResult({ messageId: 'm1', result }));
    // Re-deliver the same result — should not double-append.
    state = reducer(state, setToolResult({ messageId: 'm1', result }));
    expect(state.sessions[sessionKey].messages[0].toolResults).toHaveLength(1);
    expect(state.sessions[sessionKey].messages[0].toolCalls[0].status).toBe('done');
  });

  it('setStatus drops runningMessages when transitioning away from running', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    expect(state.runningMessages['m1']).toBe(true);
    state = reducer(state, setStatus({ messageId: 'm1', status: 'completed' }));
    expect(state.runningMessages['m1']).toBeUndefined();
    expect(state.sessions[sessionKey].messages[0].status).toBe('completed');
  });

  it('setStatus closes in-flight thinking blocks on turn_end', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, pushThinkingDelta({ messageId: 'm1', delta: 'thinking…' }));
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks[0].finishedAt).toBeUndefined();
    state = reducer(state, setStatus({ messageId: 'm1', status: 'completed' }));
    expect(state.sessions[sessionKey].messages[0].thinkingBlocks[0].finishedAt).toBeTruthy();
  });

  it('setStoppedAt is the non-overriding stop marker (plan 19 stage 2)', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '已渲染的正文不能丢', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, setStoppedAt({
      messageId: 'm1',
      stoppedAt: '2026-07-18T00:00:00Z',
    }));
    // ponytail: text is preserved verbatim — the bug-fix invariant.
    expect(state.sessions[sessionKey].messages[0].text).toBe('已渲染的正文不能丢');
    expect(state.sessions[sessionKey].messages[0].stoppedAt).toBe('2026-07-18T00:00:00Z');
    expect(state.sessions[sessionKey].messages[0].status).toBe('cancelled');
  });

  it('addUserMessage appends a finalized user message', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, addUserMessage({
      sessionKey, messageId: 'u1', text: 'hello',
    }));
    expect(state.sessions[sessionKey].messages).toHaveLength(1);
    expect(state.sessions[sessionKey].messages[0].role).toBe('user');
    expect(state.sessions[sessionKey].messages[0].status).toBe('completed');
  });

  it('setSessionMessages + setSessionMeta hydrate the disk-truth block', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, setSessionMessages({
      sessionKey,
      messages: [{
        id: 'm1', role: 'assistant', text: 'hi', status: 'completed',
        createdAt: new Date().toISOString(),
        thinkingBlocks: [], toolCalls: [], toolResults: [],
      }],
    }));
    state = reducer(state, setSessionMeta({
      sessionKey,
      meta: {
        compactions: [{ id: 'c1', summary: 'short', tokensBefore: 50000, at: 'x' }],
        labels: [], branchSummaries: [], modelChanges: [], thinkingLevelChanges: [],
      },
    }));
    expect(state.sessions[sessionKey].messages).toHaveLength(1);
    expect(state.sessions[sessionKey].meta.compactions[0].tokensBefore).toBe(50000);
  });

  it('removeSession cascades runningMessages cleanup', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: '', createdAt: new Date().toISOString(),
    }));
    expect(state.runningMessages['m1']).toBe(true);
    state = reducer(state, removeSession({ sessionKey }));
    expect(state.sessions[sessionKey]).toBeUndefined();
    expect(state.runningMessages['m1']).toBeUndefined();
  });

  it('selectors project the right shape', () => {
    let state = reducer(initial(), addSession({ sessionKey }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm1', role: 'assistant', text: 'hello', createdAt: new Date().toISOString(),
    }));
    state = reducer(state, pushMessage({
      sessionKey, messageId: 'm2', role: 'user', text: 'hi', createdAt: new Date().toISOString(),
    }));
    // Build a RootState-shaped object so the selectors can read from
    // `state.chatSession` without TS complaint.
    const rootState = { chatSession: state } as unknown as Parameters<ReturnType<typeof selectChatMessages>>[0];
    expect(selectChatMessages(sessionKey)(rootState)).toHaveLength(2);
    expect(selectRunningMessages(rootState).has('m1')).toBe(true);
  });

  // 2026-07-20 — persistent execution timeline reducers.
  describe('execSteps (2026-07-20)', () => {
    const now = '2026-07-20T10:00:00Z';
    const stepA = {
      id: 's1',
      callId: 'call-1',
      kind: 'bash' as const,
      command: 'bash',
      argsPreview: 'ls',
      status: 'running' as const,
      startedAt: now,
    };

    it('pushExecStep appends to meta.execSteps and de-dupes by callId', () => {
      let state = reducer(initial(), addSession({ sessionKey }));
      state = reducer(state, pushExecStep({ sessionKey, step: stepA }));
      state = reducer(state, pushExecStep({ sessionKey, step: stepA }));
      expect(state.sessions[sessionKey].meta.execSteps).toHaveLength(1);
    });

    it('completeExecStep flips the matching running step', () => {
      let state = reducer(initial(), addSession({ sessionKey }));
      state = reducer(state, pushExecStep({ sessionKey, step: stepA }));
      state = reducer(state, completeExecStep({
        sessionKey,
        callId: 'call-1',
        status: 'completed',
        finishedAt: '2026-07-20T10:00:01Z',
        output: 'file1\nfile2',
        durationMs: 1000,
      }));
      const step = state.sessions[sessionKey].meta.execSteps![0];
      expect(step.status).toBe('completed');
      expect(step.output).toBe('file1\nfile2');
      expect(step.durationMs).toBe(1000);
      expect(step.finishedAt).toBe('2026-07-20T10:00:01Z');
    });

    it('completeExecStep appends a one-shot step when no open call exists', () => {
      let state = reducer(initial(), addSession({ sessionKey }));
      state = reducer(state, completeExecStep({
        sessionKey,
        callId: 'orphan',
        status: 'failed',
        finishedAt: now,
        output: 'late error',
      }));
      const steps = state.sessions[sessionKey].meta.execSteps!;
      expect(steps).toHaveLength(1);
      expect(steps[0].callId).toBe('orphan');
      expect(steps[0].status).toBe('failed');
      expect(steps[0].command).toBe('(orphan tool call)');
    });

    it('completeExecStep preserves outputKind when provided', () => {
      let state = reducer(initial(), addSession({ sessionKey }));
      state = reducer(state, pushExecStep({ sessionKey, step: stepA }));
      state = reducer(state, completeExecStep({
        sessionKey,
        callId: 'call-1',
        status: 'completed',
        finishedAt: now,
        output: 'a/\nb/',
        outputKind: 'tree',
      }));
      expect(state.sessions[sessionKey].meta.execSteps![0].outputKind).toBe('tree');
    });
  });
});

// ── 2026-08-29 quota-safe persistence tests ─────────────────────────────
//
// Real localStorage can't be coerced into throwing QuotaExceededError
// deterministically, so we stub it with a counter-based fake. The
// dropped-set is module-level state inside the slice — reset between
// tests via the test hook to avoid cross-test bleed.

describe('persistChatSession (quota-safe, 2026-08-29)', () => {
  type Store = Record<string, string>;
  let store: Store;
  let setItemImpl: (k: string, v: string) => void;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  function makeQuotaError(): Error {
    const e = new Error('Quota exceeded');
    e.name = 'QuotaExceededError';
    return e;
  }

  beforeEach(() => {
    _resetDroppedSessionKeys();
    store = {};
    setItemImpl = (k, v) => { store[k] = v; };
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => setItemImpl(k, v),
      removeItem: (k: string) => { delete store[k]; },
      clear: () => { for (const k of Object.keys(store)) delete store[k]; },
    });
  });

  afterEach(() => {
    warnSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  function buildState(sessionCount: number): ChatSessionStateData {
    const sessions: ChatSessionStateData['sessions'] = {};
    for (let i = 0; i < sessionCount; i++) {
      const key = `clawdao:test:${i}`;
      sessions[key] = {
        id: key,
        title: `Session ${i}`,
        role: 'employee',
        projectId: null,
        messages: [],
        meta: {
          compactions: [],
          labels: [],
          branchSummaries: [],
          modelChanges: [],
          thinkingLevelChanges: [],
          citations: [],
          execSteps: [],
        },
        // Older = smaller index. updatedAt orders them.
        createdAt: new Date(2026, 0, 1, 0, i).toISOString(),
        updatedAt: new Date(2026, 0, 1, 0, i).toISOString(),
      };
    }
    return { sessions, runningMessages: {}, schemaVersion: 1 };
  }

  it('happy path: persists all sessions when localStorage has room', () => {
    const state = buildState(3);
    persistChatSession(state);
    expect(Object.keys(store)).toEqual(['clawdao.chatSession.sessions.v1']);
    const written = JSON.parse(store['clawdao.chatSession.sessions.v1']);
    expect(Object.keys(written).sort()).toEqual([
      'clawdao:test:0',
      'clawdao:test:1',
      'clawdao:test:2',
    ]);
  });

  it('drops oldest session when localStorage throws QuotaExceededError on first write', () => {
    let firstCall = true;
    setItemImpl = (k, v) => {
      if (firstCall) {
        firstCall = false;
        throw makeQuotaError();
      }
      store[k] = v;
    };
    const state = buildState(3);
    persistChatSession(state);
    const written = JSON.parse(store['clawdao.chatSession.sessions.v1']);
    // session 0 is the oldest (updatedAt smallest) → dropped.
    expect(Object.keys(written).sort()).toEqual([
      'clawdao:test:1',
      'clawdao:test:2',
    ]);
    expect(_peekDroppedSessionKeys()).toEqual(['clawdao:test:0']);
  });

  it('drops multiple sessions in 20% batches until write fits', () => {
    let attempts = 0;
    setItemImpl = (k, v) => {
      attempts++;
      // Succeed only when the working set has been trimmed to <= 4 sessions.
      // (We assert based on the persisted size below.)
      const currentSize = JSON.parse(v) ? Object.keys(JSON.parse(v)).length : 10;
      if (currentSize > 4) throw makeQuotaError();
      store[k] = v;
    };
    const state = buildState(10);
    persistChatSession(state);
    const written = JSON.parse(store['clawdao.chatSession.sessions.v1']);
    const kept = Object.keys(written)
      .map((k) => Number(k.split(':').pop()))
      .sort((a, b) => a - b);
    // 10 sessions, batch = ceil(10*0.2)=2 per loop iter. After enough drops
    // the working set has 4 sessions (the 4 newest). Newest = highest index.
    expect(kept).toEqual([6, 7, 8, 9]);
    expect(attempts).toBeGreaterThanOrEqual(3);
  });

  it('subsequent persist calls skip already-dropped keys (no re-trim spam)', () => {
    let dropState: 'first-fail' | 'always-pass' = 'first-fail';
    setItemImpl = (k, v) => {
      if (dropState === 'first-fail') {
        dropState = 'always-pass';
        throw makeQuotaError();
      }
      store[k] = v;
    };
    const state = buildState(3);
    persistChatSession(state);
    // First call dropped oldest. Verify.
    expect(_peekDroppedSessionKeys()).toEqual(['clawdao:test:0']);
    const firstWrite = JSON.parse(store['clawdao.chatSession.sessions.v1']);
    expect(Object.keys(firstWrite).sort()).toEqual(['clawdao:test:1', 'clawdao:test:2']);

    // Second call: oldest already dropped, full state is same → should write only
    // the surviving 2, no extra quota error.
    persistChatSession(state);
    const secondWrite = JSON.parse(store['clawdao.chatSession.sessions.v1']);
    expect(Object.keys(secondWrite).sort()).toEqual(['clawdao:test:1', 'clawdao:test:2']);
    expect(_peekDroppedSessionKeys()).toEqual(['clawdao:test:0']); // unchanged
  });

  it('non-quota errors are logged and the write is abandoned (no trim)', () => {
    setItemImpl = () => { throw new TypeError('something else broke'); };
    const state = buildState(3);
    persistChatSession(state);
    expect(warnSpy).toHaveBeenCalledWith(
      '[chatSession] Failed to persist sessions:',
      expect.any(TypeError),
    );
    // No sessions should be added to the dropped set on a non-quota failure.
    expect(_peekDroppedSessionKeys()).toEqual([]);
    expect(Object.keys(store)).toEqual([]);
  });

  it('gives up gracefully when single session still does not fit after full trim', () => {
    // Always throw quota error — even after dropping everything.
    setItemImpl = () => { throw makeQuotaError(); };
    const state = buildState(3);
    persistChatSession(state);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Quota exhausted; could not persist'),
    );
  });
});
