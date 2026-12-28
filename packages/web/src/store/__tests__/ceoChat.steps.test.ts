/**
 * Smoke tests for the live execution-step reducers added in v2.18+.
 *
 * v1.0.28-pi plan 20 stage 5 — the `addMessageStep` reducer was retired
 * to a no-op. The live execution timeline now flows through
 * `chatSession.slice.ts` (thinkingBlocks + toolCalls) via the unified
 * `processUserInput` reducer. `CeoChatMessage.steps` is preserved on
 * the shape purely so already-persisted localStorage payloads still
 * deserialize; new code writes nothing there.
 *
 * Goal of the updated contract: `addMessageStep` MUST NOT mutate any
 * message state. If this assertion ever flips, a caller has re-introduced
 * a parallel timeline path and ChatBubble's rendering will drift.
 */
import { describe, it, expect } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import ceoChatReducer, {
  addCeoMessage,
  updateCeoMessage,
  addMessageStep,
  pushToolCall,
  pushToolResult,
} from '../slices/ceoChat.slice';

function makeStore() {
  return configureStore({ reducer: { ceoChat: ceoChatReducer } });
}

describe('ceoChat slice — live execution steps', () => {
  it('creates a placeholder with an explicit messageId then lets updateCeoMessage fill in the reply', () => {
    const store = makeStore();
    const pendingId = 'ceo-pending-test-1';
    store.dispatch(addCeoMessage('', undefined, pendingId));

    const before = store.getState().ceoChat.messages[0];
    expect(before.id).toBe(pendingId);
    expect(before.content).toBe('');
    expect(before.role).toBe('ceo');

    store.dispatch(updateCeoMessage({ id: pendingId, content: 'final reply' }));
    const after = store.getState().ceoChat.messages[0];
    expect(after.id).toBe(pendingId);
    expect(after.content).toBe('final reply');
  });

  it('addMessageStep is a no-op — the live timeline now lives in chatSession.slice', () => {
    const store = makeStore();
    const id = 'ceo-pending-test-2';
    store.dispatch(addCeoMessage('', undefined, id));
    const startedAt = new Date().toISOString();

    store.dispatch(
      addMessageStep({
        messageId: id,
        step: { id: 'a', label: '思考中…', status: 'running', startedAt },
      }),
    );
    store.dispatch(
      addMessageStep({
        messageId: id,
        step: { id: 'b', label: '思考中…', status: 'done', startedAt, finishedAt: startedAt },
      }),
    );

    const msg = store.getState().ceoChat.messages[0];
    // ponytail: the reducer body is intentionally a no-op so legacy
    // callers keep compiling while the timeline moves to chatSession.
    expect(msg.steps ?? []).toHaveLength(0);
    expect(msg.content).toBe('');
  });

  it('addMessageStep ignores distinct-label dispatches as well', () => {
    const store = makeStore();
    const id = 'ceo-pending-test-3';
    store.dispatch(addCeoMessage('', undefined, id));

    store.dispatch(
      addMessageStep({
        messageId: id,
        step: { id: 'x', label: '🔧 add-memory', status: 'running', startedAt: '' },
      }),
    );
    store.dispatch(
      addMessageStep({
        messageId: id,
        step: { id: 'y', label: '完成', status: 'done', startedAt: '', finishedAt: '' },
      }),
    );

    const msg = store.getState().ceoChat.messages[0];
    expect(msg.steps ?? []).toHaveLength(0);
  });
});

describe('ceoChat slice — tool call timeline + persistence', () => {
  it('pushToolCall / pushToolResult record and pair by name', () => {
    const store = makeStore();
    const id = 'ceo-pending-tools-1';
    store.dispatch(addCeoMessage('', undefined, id));

    store.dispatch(pushToolCall({ id, name: 'web-search', argsPreview: '"kimi k3"' }));
    let msg = store.getState().ceoChat.messages[0];
    expect(msg.toolCalls).toHaveLength(1);
    expect(msg.toolCalls![0].status).toBe('running');

    store.dispatch(pushToolResult({ id, name: 'web-search', content: '10 results' }));
    msg = store.getState().ceoChat.messages[0];
    expect(msg.toolCalls![0].status).toBe('done');
    expect(msg.toolResults).toHaveLength(1);
    // result pairs back to the call's minted id
    expect(msg.toolResults![0].toolCallId).toBe(msg.toolCalls![0].id);
  });

  it('an error result flips the paired call to error', () => {
    const store = makeStore();
    const id = 'ceo-pending-tools-2';
    store.dispatch(addCeoMessage('', undefined, id));
    store.dispatch(pushToolCall({ id, name: 'bash' }));
    store.dispatch(pushToolResult({ id, name: 'bash', content: 'boom', isError: true }));
    const msg = store.getState().ceoChat.messages[0];
    expect(msg.toolCalls![0].status).toBe('error');
    expect(msg.toolResults![0].isError).toBe(true);
  });

  // Plan 048 W6 — `persistCeoChatState` removed. CEO no longer round-trips
  // through localStorage on reload; the unified chatSession slice + sidecar
  // JSONL hold the cross-reload truth. The previous "tool history survives
  // a persist → reload round-trip" test no longer applies.
});