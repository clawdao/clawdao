/**
 * ceoChat.slice.test.ts — plan 040 (v1.0.29)
 *
 * Pins the wire-level `toolCallId`-based pairing contract for
 * `pushToolResult`. The previous pre-plan-040 name-heuristic
 * implementation cross-paired concurrent `bash` + `bash` tool
 * results when their `tool_result` events arrived in the wrong
 * order — visually the execSteps timeline showed result of
 * call#2 attached to call#1's running step (and vice versa).
 *
 * This test file covers the three contract surfaces:
 *
 *   1. **concurrent** — two `bash` calls, distinct `toolCallId`,
 *      result arrival order shuffled. Each result must attach to
 *      its own call (PRIMARY pairing key).
 *   2. **orphan** — `tool_result` arrives without a matching
 *      `tool_call` (e.g. SDK late event after the LLM already
 *      returned). The result is stored but does NOT mis-attribute
 *      any call's status.
 *   3. **back-compat** — pre-v1.0.29 messages with no
 *      `toolCallId` on either side fall back to the legacy
 *      name + reverse-running heuristic.
 *
 * Run with `vitest run src/store/slices/ceoChat.slice.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import reducer, {
  addUserMessage,
  addCeoMessage,
  pushToolCall,
  pushToolResult,
  createSession,
  setActiveSession,
  updateCeoMessage,
  setMessageStopped,
  toggleCeoPin,
  deleteSession,
  type CeoChatState,
  type CeoChatMessage,
} from './ceoChat.slice';

/** Helper: build a fresh state with a CEO placeholder message
 *  that has the `thinking` status. Returns the message id. */
function makePlaceholder(state: CeoChatState): string {
  const msgId = 'msg-1';
  const next = reducer(state, addUserMessage('hi'));
  // After addUserMessage the last message is the user msg. Append
  // a ceo placeholder via addCeoMessage.
  const placeholderId = 'ceo-thinking-1';
  return reducer(next, addCeoMessage('', undefined, placeholderId, 'thinking')).messages.find(
    (m) => m.id === placeholderId,
  ) ? placeholderId : placeholderId;
}

function getCeoMsg(state: CeoChatState, id: string): CeoChatMessage {
  const m = state.messages.find((x) => x.id === id);
  if (!m) throw new Error(`msg ${id} not found`);
  return m;
}

function initialState(): CeoChatState {
  // ceoChatSlice exports `buildInitialState` as private. The
  // slice action `addUserMessage` works on whatever state it
  // gets, so start with the default reducer({}) result.
  return reducer(undefined, { type: '@@INIT' } as never);
}

describe('pushToolResult — convergent pairing (plan 040)', () => {
  it('two concurrent bash with different toolCallIds pair independently (order-shuffled)', () => {
    const msgId = makePlaceholder(initialState());

    let state = reducer(initialState(), addUserMessage('run two bash'));
    state = reducer(state, addCeoMessage('', undefined, msgId, 'thinking'));

    // Two concurrent bash calls — Pi SDK's executeToolCallsParallel
    // assigns distinct wire ids (`tc-1`, `tc-2`).
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash', args: { cmd: 'ls' }, toolCallId: 'tc-1' }));
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash', args: { cmd: 'pwd' }, toolCallId: 'tc-2' }));

    // Pre-fix this would have mis-attributed: reverse-running
    // finds the LAST running call (tc-2) and marks IT done for
    // the first-arriving result, then finds tc-1 for the second.
    // With plan 040 the wire id steers the pairing.
    state = reducer(state, pushToolResult({ id: msgId, name: 'bash', content: '/home', toolCallId: 'tc-2' }));
    state = reducer(state, pushToolResult({ id: msgId, name: 'bash', content: 'file.txt', toolCallId: 'tc-1' }));

    const msg = getCeoMsg(state, msgId);
    const tc1 = msg.toolCalls!.find((c) => c.toolCallId === 'tc-1');
    const tc2 = msg.toolCalls!.find((c) => c.toolCallId === 'tc-2');
    expect(tc1?.status).toBe('done');
    expect(tc2?.status).toBe('done');

    // The key invariant: each `result.content` must be reachable
    // by the call that produced it. Pre-plan-040 the name+reverse
    // logic would have swapped them: "file.txt" → tc-2.
    const r1 = msg.toolResults!.find((r) => r.content === 'file.txt');
    const r2 = msg.toolResults!.find((r) => r.content === '/home');
    expect(r1?.toolCallId).toBe('tc-1');
    expect(r2?.toolCallId).toBe('tc-2');
  });

  it('orphan tool_result (no matching wire-id call) falls back to name heuristic and settles a real call (by design)', () => {
    // plan 040 D2 — the fallback chain is:
    //   1. wire-id match against a running call
    //   2. wire-id match against ANY call
    //   3. name + reverse-running (legacy)
    //   4. reverse-running
    //
    // When a result arrives for a wire id that doesn't match
    // any call, we fall through to the name heuristic. This
    // is intentional — an "orphan" result with a name that
    // matches a running call is treated as that call's result
    // (defensive against the SDK re-ordering events on slow
    // networks). The result's `toolCallId` field STILL stores
    // the original wire id for debugging, so the timeline
    // consumer can see the mismatch.
    const msgId = makePlaceholder(initialState());
    let state = reducer(initialState(), addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, msgId, 'thinking'));
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash', toolCallId: 'tc-only' }));
    state = reducer(state, pushToolResult({
      id: msgId,
      name: 'bash',
      content: 'orphan result',
      toolCallId: 'tc-orphan',
    }));

    const msg = getCeoMsg(state, msgId);
    // No wire-id match → fall through to name heuristic →
    // settle the `bash` call (the only running one with the
    // matching name).
    const call = msg.toolCalls!.find((c) => c.toolCallId === 'tc-only');
    expect(call?.status).toBe('done');
    // Result IS stored with its original wire id (informative).
    const orphan = msg.toolResults!.find((r) => r.content === 'orphan result');
    expect(orphan?.toolCallId).toBe('tc-orphan');
  });

  it('truly orphan tool_result (no matching name OR wire id) stores result but leaves all calls running', () => {
    // If the result's wire id AND name both don't match any
    // call, the result is stored but the call is not found,
    // so the call status is untouched. The `toolCallId`
    // gets the synthetic 'orphan-…' fallback because the wire
    // id doesn't match anything either.
    const msgId = makePlaceholder(initialState());
    let state = reducer(initialState(), addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, msgId, 'thinking'));
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash', toolCallId: 'tc-bash' }));
    // Result for a totally unknown name+id combination.
    state = reducer(state, pushToolResult({
      id: msgId,
      name: 'unknown_tool',
      content: 'orphan result',
      toolCallId: 'tc-stranger',
    }));

    const msg = getCeoMsg(state, msgId);
    // bash call is not touched.
    const call = msg.toolCalls!.find((c) => c.toolCallId === 'tc-bash');
    expect(call?.status).toBe('running');
    // Result IS stored, with the wire id (the fallback
    // `genStepId('orphan')` only kicks in when both the wire
    // id lookup AND the call lookup miss, but here we have
    // a wire id).
    const orphan = msg.toolResults!.find((r) => r.content === 'orphan result');
    expect(orphan?.toolCallId).toBe('tc-stranger');
  });

  it('back-compat: pre-v1.0.29 pushToolResult without toolCallId falls back to name + reverse-running', () => {
    const msgId = makePlaceholder(initialState());
    let state = reducer(initialState(), addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, msgId, 'thinking'));
    // Two legacy `bash` calls without `toolCallId` (pre-v1.0.29
    // persisted data shape). Result without toolCallId — must
    // pair by name + reverse-running to preserve the pre-v1.0.29
    // behavior for users with un-migrated localStorage.
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash' }));
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash' }));
    state = reducer(state, pushToolResult({ id: msgId, name: 'bash', content: 'second' }));

    const msg = getCeoMsg(state, msgId);
    // Last running bash is the one the (single) result should
    // mark done; the first one stays running. This is the
    // exact behavior the pre-v1.0.29 reducer had.
    expect(msg.toolCalls![0].status).toBe('running');
    expect(msg.toolCalls![1].status).toBe('done');
    // No wire id → result stores the slice's synthetic id.
    expect(msg.toolResults![0].toolCallId).toBe(msg.toolCalls![1].id);
  });

  it('wire-level toolCallId match takes priority over name+reverse when both are available', () => {
    // This is the asymmetric case: wire id is present on
    // some calls but not others (e.g. mid-migration). The
    // wire-id matches should win, even if name heuristic
    // would pick a different call.
    const msgId = makePlaceholder(initialState());
    let state = reducer(initialState(), addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, msgId, 'thinking'));
    // Call#1 has no wire id (legacy), Call#2 has wire id.
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash' }));
    state = reducer(state, pushToolCall({ id: msgId, name: 'bash', toolCallId: 'tc-2' }));
    // Result for tc-2 arrives: must hit Call#2, not Call#1
    // (which is what name+reverse would pick, since Call#2
    // was added second and is the most-recent reverse-running).
    state = reducer(state, pushToolResult({ id: msgId, name: 'bash', content: 'tc-2 result', toolCallId: 'tc-2' }));

    const msg = getCeoMsg(state, msgId);
    expect(msg.toolCalls![0].status).toBe('running'); // legacy call#1 untouched
    expect(msg.toolCalls![1].status).toBe('done');    // wire-id call#2 settled
    expect(msg.toolResults![0].toolCallId).toBe('tc-2');
  });
});

// ponytail: v1.0.32 — late-update reducers must locate a CEO
// message across ALL sessions, not just `state.messages`.
// Pre-fix: when the user switched the active session mid-turn,
// every subsequent `updateCeoMessage` / `setMessageStopped` /
// `pushToolCall` / `pushToolResult` silently returned because
// `state.messages.find()` only scans the new active session's
// array — leaving the in-flight placeholder's `content` stuck
// at '' and the visible session showing an empty chat after the
// turn finished.
//
// 2026-09-07 review note (bug D — execSteps 找不回来了): the
// primary test for this fix is the SAME-session case (active
// session is A, user sends a turn that streams tool_call +
// tool_result events, then final updateCeoMessage). The
// cross-session switch below is a bonus regression guard, not
// the main scenario the user is reporting. Keep both: the
// in-session test is what ships with the user's symptom.

describe('execSteps render pipeline (v1.0.32 — bug D)', () => {
  it('pushToolCall + pushToolResult + updateCeoMessage land on the SAME active session\'s placeholder', () => {
    // Same-session scenario — the one the user actually reported
    // in figure 3 (the CEO chat bubble shows the final reply
    // without any tool-call steps). With everything routed through
    // `state.messages.find(id)`, every dispatch in the chain
    // lands on the in-flight placeholder and `effectiveSteps`
    // (via `stepsFromToolCalls`) produces the ExecBlocksPanel.
    let state = reducer(undefined, { type: '@@INIT' } as never);
    // No session switch — A stays active for the whole turn.
    state = reducer(state, addUserMessage('scan the project'));
    state = reducer(state, addCeoMessage('', undefined, 'pending-A', 'thinking'));

    // Tool call lands on the placeholder (the live tool bus
    // dispatches pushToolCall with msg.id === pendingId).
    state = reducer(state, pushToolCall({ id: 'pending-A', name: 'list', args: { dir: '.' }, toolCallId: 'tc-1' }));
    state = reducer(state, pushToolResult({ id: 'pending-A', name: 'list', content: 'README.md', toolCallId: 'tc-1' }));
    // Final reply lands on the same placeholder.
    state = reducer(state, updateCeoMessage({ id: 'pending-A', content: 'project has 1 file' }));

    const placeholder = state.messages.find((m) => m.id === 'pending-A');
    expect(placeholder?.toolCalls?.length).toBe(1);
    expect(placeholder?.toolCalls?.[0].name).toBe('list');
    expect(placeholder?.toolResults?.length).toBe(1);
    expect(placeholder?.toolResults?.[0].content).toBe('README.md');
    expect(placeholder?.content).toBe('project has 1 file');
    // The tool call + result are still present after the final
    // update — `updateCeoMessage` only touches content/tasks/
    // steps/status, never `toolCalls` / `toolResults`.
    expect(placeholder?.toolCalls?.length).toBe(1);
    expect(placeholder?.toolResults?.length).toBe(1);
  });

  it('updateCeoMessage lands in the inactive session after the user navigates away mid-turn', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    // Session A is active by default. Create an extra session B
    // so we can switch and prove the placeholder isn't reachable
    // from `state.messages` after the switch.
    const sessionA = state.activeSessionId!;
    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    // setActiveSession to B. Now `state.messages` points at B's
    // empty array; A is still in `state.sessions` with its own
    // `messages` reference.
    state = reducer(state, setActiveSession(sessionA));
    state = reducer(state, addUserMessage('hello'));
    state = reducer(state, addCeoMessage('', undefined, 'pending-A', 'thinking'));
    // Sanity: A holds the placeholder, state.messages reflects it.
    expect(state.sessions.find((s) => s.id === sessionA)!.messages.map((m) => m.id))
      .toContain('pending-A');

    // User switches to B mid-turn.
    state = reducer(state, setActiveSession('B'));
    expect(state.messages.map((m) => m.id)).not.toContain('pending-A');

    // LLM returns the final reply — this dispatch arrives while
    // B is active. Pre-fix, `state.messages.find` returns
    // undefined and the reducer silently returns. Post-fix, the
    // reducer scans all sessions and lands on A's placeholder.
    state = reducer(state, updateCeoMessage({ id: 'pending-A', content: 'final reply' }));
    const aMsgs = state.sessions.find((s) => s.id === sessionA)!.messages;
    const placeholder = aMsgs.find((m) => m.id === 'pending-A');
    expect(placeholder?.content).toBe('final reply');
  });

  it('setMessageStopped lands on the inactive session the same way', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    const sessionA = state.activeSessionId!;
    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    state = reducer(state, setActiveSession(sessionA));
    state = reducer(state, addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, 'pending-A', 'thinking'));
    state = reducer(state, setActiveSession('B'));
    state = reducer(state, setMessageStopped({ id: 'pending-A', stoppedAt: '2026-09-07T00:00:00Z' }));
    const placeholder = state.sessions
      .find((s) => s.id === sessionA)!
      .messages.find((m) => m.id === 'pending-A');
    expect(placeholder?.stoppedAt).toBe('2026-09-07T00:00:00Z');
  });
});

describe('fast-hit updates survive a setActiveSession round-trip (2026-09-08 — bug 1)', () => {
  // `state.messages` and `sessions[active].messages` alias the same
  // base array, but Immer tracks mutations per draft path: an update
  // landing through the root `state.messages` (the fast-hit branch
  // of findMessageAcrossSessions) never marks the session-row
  // property, so the stored row kept the PRE-mutation array. The
  // chat looked correct until the next `setActiveSession` re-pointed
  // `state.messages` at the stale row — the last reply "disappeared"
  // after navigating away and back. (Bug 2 of the same report — the
  // whole list vanishing on reload — was the sidecar `/api/sessions`
  // missing `sessions/ceo/`; fixed in pi-runtime.ts.)
  it('updateCeoMessage content survives switch away and back', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    const sessionA = state.activeSessionId!;
    state = reducer(state, addUserMessage('帮我看看'));
    state = reducer(state, addCeoMessage('', undefined, 'pending-A'));
    state = reducer(state, updateCeoMessage({ id: 'pending-A', content: '最终回复', tasks: [] }));
    // Fast-hit path must leave the session row updated too.
    const row = state.sessions.find((s) => s.id === sessionA)!;
    expect(row.messages.find((m) => m.id === 'pending-A')?.content).toBe('最终回复');

    // Navigate away (switch to another session) and back.
    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    state = reducer(state, setActiveSession(sessionA));
    const tail = state.messages[state.messages.length - 1];
    expect(tail?.content).toBe('最终回复');
    expect(tail?.content).not.toBe('');
  });

  it('tool events pushed via fast-hit also survive the round-trip', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    const sessionA = state.activeSessionId!;
    state = reducer(state, addUserMessage('hi'));
    state = reducer(state, addCeoMessage('', undefined, 'pending-A'));
    state = reducer(state, pushToolCall({ id: 'pending-A', name: 'bash', args: { cmd: 'ls' }, toolCallId: 'tc-1' }));
    state = reducer(state, pushToolResult({ id: 'pending-A', name: 'bash', content: 'out', toolCallId: 'tc-1' }));
    const rowA = state.sessions.find((s) => s.id === sessionA)!;
    expect(rowA.messages.find((m) => m.id === 'pending-A')!.toolResults).toHaveLength(1);

    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    state = reducer(state, setActiveSession(sessionA));
    const restored = state.messages.find((m) => m.id === 'pending-A');
    expect(restored?.toolResults).toHaveLength(1);
    expect(restored?.toolCalls?.[0]?.status).toBe('done');
  });
});

// 2026-09-08 — pin ("置顶") bookkeeping. Reducer-level contract: the
// toggle only maintains the id set; ordering is the rail's job. Delete
// must prune the pin so storage never carries a dangling id.
describe('ceoChat pin (2026-09-08)', () => {
  it('toggleCeoPin adds then removes the id', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    const id = state.activeSessionId!;
    expect(state.pinnedIds).toEqual([]);

    state = reducer(state, toggleCeoPin(id));
    expect(state.pinnedIds).toEqual([id]);

    state = reducer(state, toggleCeoPin(id));
    expect(state.pinnedIds).toEqual([]);
  });

  it('pins accumulate in toggle order', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    state = reducer(state, createSession({ id: 'A', title: 'A' }));
    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    state = reducer(state, toggleCeoPin('A'));
    state = reducer(state, toggleCeoPin('B'));
    expect(state.pinnedIds).toEqual(['A', 'B']);
  });

  it('deleteSession prunes the pin of the deleted session only', () => {
    let state = reducer(undefined, { type: '@@INIT' } as never);
    state = reducer(state, createSession({ id: 'A', title: 'A' }));
    state = reducer(state, createSession({ id: 'B', title: 'B' }));
    state = reducer(state, toggleCeoPin('A'));
    state = reducer(state, toggleCeoPin('B'));

    state = reducer(state, deleteSession('A'));
    expect(state.pinnedIds).toEqual(['B']);

    // Unpinned delete leaves the set untouched.
    state = reducer(state, deleteSession('B'));
    expect(state.pinnedIds).toEqual([]);
  });
});
