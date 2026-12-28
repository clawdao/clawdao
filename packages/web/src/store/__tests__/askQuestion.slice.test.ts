/**
 * askQuestion.slice.test.ts — v1.0.32 (hotfix) regression coverage.
 *
 * The cascade bug ("弹窗反复出现" when the user walks away) is
 * killed at the slice layer by `clearQueueForSession` — cancelling
 * a question for `sessionKey X` drops every other pending question
 * with the same key, so the LLM can't queue up 3 questions and have
 * each click only close one.
 *
 * Plus: cover `pushQuestion` de-dup and `popQuestion` basic behavior
 * so the slice contract is locked in.
 */
import { describe, it, expect } from 'vitest';
import askQuestionReducer, {
  pushQuestion,
  popQuestion,
  clearQueue,
  clearQueueForSession,
  hydrateHandledCallIds,
  selectActiveQuestion,
  selectAskQuestionQueue,
  selectQuestionByCallId,
  type AskUserQuestion,
} from '../slices/askQuestion.slice';

const baseQ = (overrides: Partial<AskUserQuestion> = {}): AskUserQuestion => ({
  callId: 'c1',
  sessionKey: 'clawdao:ceo:s1',
  question: 'Q?',
  options: [
    { label: 'A' },
    { label: 'B' },
  ],
  multiSelect: false,
  receivedAt: '2026-09-12T10:00:00.000Z',
  ...overrides,
});

describe('askQuestion.slice', () => {
  it('pushQuestion adds a new question to the queue', () => {
    const state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
    expect(state.queue).toHaveLength(1);
    expect(state.queue[0].callId).toBe('c1');
  });

  it('pushQuestion de-dupes by callId (event re-emit safety)', () => {
    let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
    expect(state.queue).toHaveLength(1);
  });

  it('pushQuestion drops when queue is full (maxQueueSize=3)', () => {
    let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c3' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c4' })));
    expect(state.queue).toHaveLength(3);
    expect(state.queue.map((q) => q.callId)).toEqual(['c1', 'c2', 'c3']);
  });

  it('popQuestion removes the matched callId', () => {
    let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
    state = askQuestionReducer(state, popQuestion({ callId: 'c1' }));
    expect(state.queue.map((q) => q.callId)).toEqual(['c2']);
  });

  it('clearQueue empties the whole queue', () => {
    let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
    state = askQuestionReducer(state, clearQueue());
    expect(state.queue).toEqual([]);
  });

  // v1.0.32 (hotfix) — cascade fix
  describe('clearQueueForSession', () => {
    it('drops only the matching sessionKey (other sessions stay)', () => {
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({
        callId: 'c1',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, pushQuestion(baseQ({
        callId: 'c2',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, pushQuestion(baseQ({
        callId: 'c3',
        sessionKey: 'clawdao:employee:alex',
      })));
      state = askQuestionReducer(state, clearQueueForSession({
        sessionKey: 'clawdao:ceo:s1',
      }));
      expect(state.queue.map((q) => q.callId)).toEqual(['c3']);
    });

    it('clears all 3 in the same session (the cascade case)', () => {
      // Simulates the bug scenario: LLM queued 3 questions in a row
      // for the same session, user clicks one — bridge dispatches
      // clearQueueForSession — all 3 should disappear, not 1.
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({
        callId: 'c1',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, pushQuestion(baseQ({
        callId: 'c2',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, pushQuestion(baseQ({
        callId: 'c3',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, clearQueueForSession({
        sessionKey: 'clawdao:ceo:s1',
      }));
      expect(state.queue).toEqual([]);
    });

    it('no-op when no question matches the sessionKey', () => {
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({
        callId: 'c1',
        sessionKey: 'clawdao:ceo:s1',
      })));
      state = askQuestionReducer(state, clearQueueForSession({
        sessionKey: 'clawdao:ceo:nonexistent',
      }));
      expect(state.queue.map((q) => q.callId)).toEqual(['c1']);
    });
  });

  // v1.0.33 — the SSE channel is at-least-once (`?since=` replay after a
  // reconnect or a page load). Each case below is a replay frame arriving
  // for a question that already left the queue.
  describe('replay guard (v1.0.33)', () => {
    it('a replayed frame does NOT resurrect an answered question', () => {
      // The bug: user answers c1 → modal closes → SSE reconnects and
      // replays the frame → modal re-opens a few seconds later.
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
      state = askQuestionReducer(state, popQuestion({ callId: 'c1' }));
      expect(state.queue).toEqual([]);

      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
      expect(state.queue).toEqual([]);
    });

    it('a replayed frame does NOT revive a session-cancelled question', () => {
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
      state = askQuestionReducer(state, clearQueueForSession({ sessionKey: 'clawdao:ceo:s1' }));
      expect(state.queue).toEqual([]);

      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
      expect(state.queue).toEqual([]);
    });

    it('the LLM asking the SAME question again still shows up (new callId)', () => {
      // Guard is keyed on callId, not question text — a genuinely new
      // tool call must not be swallowed.
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
      state = askQuestionReducer(state, popQuestion({ callId: 'c1' }));
      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
      expect(state.queue.map((q) => q.callId)).toEqual(['c2']);
    });

    it('hydrateHandledCallIds suppresses a pre-reload question', () => {
      // Page load resets the SSE cursor to 0, so the sidecar replays its
      // whole window. Ids answered before the reload come back via
      // sessionStorage and must be dropped.
      let state = askQuestionReducer(
        undefined,
        hydrateHandledCallIds({ callIds: ['c-old-1', 'c-old-2'] }),
      );
      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c-old-1' })));
      expect(state.queue).toEqual([]);

      state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c-new' })));
      expect(state.queue.map((q) => q.callId)).toEqual(['c-new']);
    });

    it('clearQueue forgets the ring (full reset escape hatch)', () => {
      let state = askQuestionReducer(undefined, pushQuestion(baseQ({ callId: 'c1' })));
      state = askQuestionReducer(state, clearQueue());
      expect(state.handledCallIds).toEqual([]);
    });
  });
});

/* ── Selectors ─────────────────────────────────────────────────────────
 * Folded in from the W9-era `slices/askQuestion.slice.test.ts` (deleted
 * v1.0.33) — two test files for one module drift apart. */

describe('askQuestion selectors', () => {
  it('selectActiveQuestion returns the head, or null when empty', () => {
    let state = askQuestionReducer(undefined, { type: '@@INIT' });
    expect(selectActiveQuestion({ askQuestion: state })).toBe(null);
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
    expect(selectActiveQuestion({ askQuestion: state })?.callId).toBe('c1');
  });

  it('selectAskQuestionQueue returns the whole queue in order', () => {
    let state = askQuestionReducer(undefined, { type: '@@INIT' });
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c2' })));
    expect(
      selectAskQuestionQueue({ askQuestion: state }).map((q) => q.callId),
    ).toEqual(['c1', 'c2']);
  });

  it('selectQuestionByCallId finds by id or returns null', () => {
    let state = askQuestionReducer(undefined, { type: '@@INIT' });
    state = askQuestionReducer(state, pushQuestion(baseQ({ callId: 'c1' })));
    expect(selectQuestionByCallId({ askQuestion: state }, 'c1')?.callId).toBe('c1');
    expect(selectQuestionByCallId({ askQuestion: state }, 'missing')).toBe(null);
  });
});
