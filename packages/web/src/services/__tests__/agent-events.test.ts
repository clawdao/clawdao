/**
 * agent-events.test.ts — Plan 045 (v1.0.29) T4 singleton behavior coverage.
 *
 *   - Same topic: subsequent subscribes REUSE the existing EventSource
 *     (no duplicate network connection).
 *   - Last unsub: closes the EventSource and releases the bus slot.
 *   - Different topic: opens a new EventSource (per-topic isolation).
 *   - lastSeq cursor: advances on every event with a seq, used as
 *     `?since=` on the next reconnect.
 *
 * The test stubs the browser's `EventSource` to a controllable fake
 * so we can simulate server frames without a real sidecar. The
 * fake records every constructor call + every message it dispatches,
 * which is what lets the tests assert the singleton's contract.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { _resetAgentEventsForTests, subscribeAgentEvents } from '../agent-events';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static lastInstance(): FakeEventSource {
    const last = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    if (!last) throw new Error('No FakeEventSource instance has been created');
    return last;
  }
  url: string;
  readyState: number = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
    this.readyState = 2; // CLOSED
  }

  // Test helpers
  sendOpen(): void {
    this.readyState = 1; // OPEN
    this.onopen?.();
  }
  sendMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  sendError(): void {
    this.onerror?.();
  }
}

let originalEventSource: typeof EventSource | undefined;

beforeEach(() => {
  FakeEventSource.instances = [];
  originalEventSource = (globalThis as { EventSource?: typeof EventSource }).EventSource;
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource as unknown as typeof EventSource;
  // gatewayService.getGatewayUrl + getGatewayToken — stub to a fixed
  // pair so the URL assertions below are deterministic.
  vi.mock('../http/gatewayService', () => ({
    getGatewayUrl: () => 'http://127.0.0.1:5291',
    getGatewayToken: async () => 'test-token',
  }));
});

afterEach(() => {
  (globalThis as { EventSource?: unknown }).EventSource = originalEventSource;
  _resetAgentEventsForTests();
  vi.restoreAllMocks();
});

describe('agent-events singleton', () => {
  test('first subscriber opens one EventSource; second reuses it', async () => {
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = subscribeAgentEvents('clawdao:employee:ceo', a);
    // Wait one microtask so the async openEventSource runs.
    await Promise.resolve();
    expect(FakeEventSource.instances).toHaveLength(1);

    const unsubB = subscribeAgentEvents('clawdao:employee:ceo', b);
    await Promise.resolve();
    // Same topic → no new EventSource opened.
    expect(FakeEventSource.instances).toHaveLength(1);

    FakeEventSource.lastInstance().sendMessage({ type: 'delta', text: 'hi', seq: 1 });
    expect(a).toHaveBeenCalledWith(expect.objectContaining({ type: 'delta', topic: 'clawdao:employee:ceo', seq: 1 }));
    expect(b).toHaveBeenCalledWith(expect.objectContaining({ type: 'delta', topic: 'clawdao:employee:ceo', seq: 1 }));

    unsubA();
    unsubB();
  });

  test('last unsubscribe closes the EventSource', async () => {
    const unsub = subscribeAgentEvents('clawdao:employee:alice', () => {});
    await Promise.resolve();
    const es = FakeEventSource.lastInstance();
    expect(es.closed).toBe(false);
    unsub();
    expect(es.closed).toBe(true);
  });

  test('different topics open separate EventSources', async () => {
    subscribeAgentEvents('clawdao:employee:alice', () => {});
    subscribeAgentEvents('clawdao:employee:bob', () => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  test('lastSeq advances and is encoded as since= on the next connection', async () => {
    const unsub1 = subscribeAgentEvents('clawdao:employee:carol', () => {});
    await Promise.resolve();
    const es1 = FakeEventSource.lastInstance();
    expect(es1.url).toContain('since=0'); // fresh cursor starts at 0 (no events yet)

    es1.sendMessage({ type: 'connected' });
    es1.sendMessage({ type: 'delta', text: 'a', seq: 7 });
    es1.sendMessage({ type: 'delta', text: 'b', seq: 8 });

    unsub1();
    expect(es1.closed).toBe(true);

    // A new subscriber on the same topic should re-open with since=8
    // (the highest seq we observed). The bus is process-wide, so the
    // lastSeq survives the close/open cycle.
    const unsub2 = subscribeAgentEvents('clawdao:employee:carol', () => {});
    await Promise.resolve();
    const es2 = FakeEventSource.lastInstance();
    expect(es2).not.toBe(es1);
    expect(es2.url).toContain('since=8');
    unsub2();
  });

  test('onStatus fires connecting → connected on first frame', async () => {
    const statuses: string[] = [];
    const unsub = subscribeAgentEvents('clawdao:employee:dave', () => {}, {
      onStatus: (s) => statuses.push(s),
    });
    await Promise.resolve();
    // 'connecting' fires synchronously inside openEventSource after
    // EventSource is constructed; 'connected' fires on the server's
    // handshake.
    expect(statuses[0]).toBe('connecting');
    FakeEventSource.lastInstance().sendMessage({ type: 'connected' });
    expect(statuses).toContain('connected');
    unsub();
  });
});
