/**
 * agentEvents.slice.test.ts — Plan 045 (v1.0.29) Day 4 P1
 *
 * Reducer-level coverage of the per-topic "last seen event"
 * mirror. The `agent-events.ts` singleton dispatches into this
 * slice on every event; SessionStatusBadge reads it for the
 * `thinking` 5th-state branch.
 */
import { describe, expect, it } from 'vitest';
import { agentEventsSlice, type AgentEventsState } from '../agentEvents.slice';

const initial = (): AgentEventsState => ({ lastByTopic: {} });

describe('agentEventsSlice', () => {
  it('records a thinking event for a new topic', () => {
    const next = agentEventsSlice.reducer(
      initial(),
      agentEventsSlice.actions.record({
        topic: 'clawdao:employee:alice',
        type: 'thinking',
        seq: 7,
      }),
    );
    expect(next.lastByTopic['clawdao:employee:alice']).toMatchObject({
      type: 'thinking',
      seq: 7,
    });
    expect(next.lastByTopic['clawdao:employee:alice']?.receivedAt).toBeGreaterThan(0);
  });

  it('strict newer-than: out-of-order seq is dropped', () => {
    const start = agentEventsSlice.reducer(
      initial(),
      agentEventsSlice.actions.record({ topic: 't1', type: 'complete', seq: 100 }),
    );
    const next = agentEventsSlice.reducer(
      start,
      agentEventsSlice.actions.record({ topic: 't1', type: 'thinking', seq: 50 }),
    );
    // seq 50 < seq 100 → ignored, entry unchanged.
    expect(next.lastByTopic['t1']?.seq).toBe(100);
    expect(next.lastByTopic['t1']?.type).toBe('complete');
  });

  it('forget drops the topic entry', () => {
    const start = agentEventsSlice.reducer(
      initial(),
      agentEventsSlice.actions.record({ topic: 't1', type: 'thinking', seq: 1 }),
    );
    expect(start.lastByTopic['t1']).toBeDefined();
    const next = agentEventsSlice.reducer(
      start,
      agentEventsSlice.actions.forget({ topic: 't1' }),
    );
    expect(next.lastByTopic['t1']).toBeUndefined();
  });

  it('overwrites with a newer seq of any type', () => {
    const start = agentEventsSlice.reducer(
      initial(),
      agentEventsSlice.actions.record({ topic: 't1', type: 'thinking', seq: 1 }),
    );
    const next = agentEventsSlice.reducer(
      start,
      agentEventsSlice.actions.record({ topic: 't1', type: 'error', seq: 5 }),
    );
    expect(next.lastByTopic['t1']).toMatchObject({ type: 'error', seq: 5 });
  });
});
