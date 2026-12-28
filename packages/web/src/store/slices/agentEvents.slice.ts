/**
 * store/slices/agentEvents.slice.ts — Plan 045 (v1.0.29) Day 4 P1
 *
 * Global "last seen event" mirror of the per-topic EventSource
 * singleton (`services/agent-events.ts`). Powers:
 *
 *   1. `SessionStatusBadge` thinking state — "the most recent
 *      event for this session was a thinking chunk" → purple
 *      ● ● ● 呼吸点 (plan 045 §3.2.2 5 态之一)。Without the slice
 *      the badge has no way to know which topic got which event;
 *      the event bus is process-local and the badge lives in
 *      a different component tree.
 *
 *   2. `chatTaskRegistry` resume cursor — `lastSeqByTopic` is the
 *      authoritative per-topic seq counter. The agent-events
 *      singleton currently tracks `lastSeq` in its own map; the
 *      slice is a re-render-friendly mirror so any component
 *      (e.g. a future "last received" debugger) can read it
 *      without subscribing to the singleton directly.
 *
 * Why a separate slice (not extending `chatTaskRegistry`)?
 *   - The registry tracks "is the task alive" (process-local,
 *     per-session). The slice tracks "what was the last event
 *     for this topic" (per-topic, finer-grained, also per-session
 *     because the topic name embeds the sessionId). Conflating
 *     them would force a single Map keyed by something that's
 *     neither topic nor sessionId.
 *
 * Why a sparse map (only entries for active topics)?
 *   - Topics that haven't published in a while are pruned from
 *     the singleton (last-unsub close). The slice follows the
 *     same lifecycle via `forget` — bounded memory even with
 *     thousands of ephemeral topics.
 */
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

/** Event categories the badge cares about. Anything else is
 *  treated as a non-displayable event (delta chunks, etc.). */
export type DisplayableEventType = 'thinking' | 'complete' | 'error' | 'tool_call';

export interface TopicLastEvent {
  type: DisplayableEventType | 'other';
  /** Monotonic seq — set on every dispatch so consumers can
   *  tell when the slice updates (cheap useSelector dep). */
  seq: number;
  /** When the event landed (Date.now() at dispatch). Used by
   *  the badge to fade `thinking` after a few seconds of silence
   *  (a thinking chunk that never gets a follow-up should
   *  stop blinking). */
  receivedAt: number;
}

export interface AgentEventsState {
  /** topic → most recent event. Sparse — only topics that have
   *  published at least once. */
  lastByTopic: Record<string, TopicLastEvent>;
}

const initialState: AgentEventsState = {
  lastByTopic: {},
};

export const agentEventsSlice = createSlice({
  name: 'agentEvents',
  initialState,
  reducers: {
    /** Called from `services/agent-events.ts` for every event
     *  the singleton dispatches. `seq` is the bus-side seq
     *  (when present) so the slice is strictly newer-than for
     *  out-of-order frames. */
    record(
      state,
      action: PayloadAction<{
        topic: string;
        type: DisplayableEventType | 'other';
        seq: number;
      }>,
    ) {
      const { topic, type, seq } = action.payload;
      const prev = state.lastByTopic[topic];
      // Strict newer-than: out-of-order events (e.g. a late
      // replay frame after a reconnect) should not overwrite a
      // newer state. The seq is the bus's monotonic counter
      // from `services/agent-events.ts`; missing seqs default
      // to 0 which is always "older than anything real".
      if (prev && prev.seq >= seq) return;
      state.lastByTopic[topic] = {
        type,
        seq,
        receivedAt: Date.now(),
      };
    },
    /** Drop a topic's entry. Called when the singleton's
     *  EventSource closes (last unsub) so the slice doesn't
     *  leak. */
    forget(state, action: PayloadAction<{ topic: string }>) {
      delete state.lastByTopic[action.payload.topic];
    },
  },
});

export const agentEventsReducer = agentEventsSlice.reducer;
