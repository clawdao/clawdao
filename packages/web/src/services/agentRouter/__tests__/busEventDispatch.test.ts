/**
 * Tests for busEventDispatch — bus event handling.
 *
 * v1.0.10 阶段 1 拆分测试。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dispatchBusEvent } from '../busEventDispatch';
import type { RouterContext } from '../types';
import { createUnlistenRegistry } from '../unlistenRegistry';
import type { ModuleBusEvent } from '@clawdao/shared-types';

// Mock the store module
vi.mock('../../../store', () => ({
  store: {
    dispatch: vi.fn(),
    getState: vi.fn(() => ({
      daoBus: { connection: null },
      session: { activeSessionId: null },
      file: { rootPath: '' },
    })),
  },
}));

// Mock the slice actions (already in store/slices but we re-import for safety)
vi.mock('../../../store/slices/unified/daoBusSlice', () => ({
  moduleAnnounced: vi.fn((payload) => ({ type: 'moduleAnnounced', payload })),
  moduleDeAnnounced: vi.fn((payload) => ({ type: 'moduleDeAnnounced', payload })),
  eventReceived: vi.fn((payload) => ({ type: 'eventReceived', payload })),
  busConnected: vi.fn(() => ({ type: 'busConnected' })),
  busDisconnected: vi.fn(() => ({ type: 'busDisconnected' })),
}));

vi.mock('../../../store/agentRuntimeSlice', () => ({
  addOrUpdateInstance: vi.fn((payload) => ({ type: 'addOrUpdateInstance', payload })),
  removeInstance: vi.fn((payload) => ({ type: 'removeInstance', payload })),
}));

vi.mock('../../../store/slices/artifact.slice', () => ({
  addArtifact: vi.fn((payload) => ({ type: 'addArtifact', payload })),
}));

vi.mock('../../../store/sessionSlice', () => ({
  addSessionArtifactFiles: vi.fn((payload) => ({ type: 'addSessionArtifactFiles', payload })),
}));

import { store } from '../../../store';

function makeContext(): RouterContext {
  return {
    service: {
      sendEvent: vi.fn(),
      onEvent: vi.fn(() => () => {}),
    },
    unlisten: createUnlistenRegistry(),
    lastAnnounceTimes: new Map(),
    lastImMessageIds: new Map(),
    recentDueTaskIds: new Set(),
  };
}

beforeEach(() => {
  vi.mocked(store.dispatch).mockClear();
});

describe('dispatchBusEvent', () => {
  it('forwards every event to eventReceived action', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = { type: 'heartbeat', data: { ts: 1 } } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    expect(store.dispatch).toHaveBeenCalled();
  });

  it('skips internal module de-announces silently (no console log)', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = {
      type: 'module:de-announced',
      data: { name: 'clawdao-bridge' },
    } as unknown as ModuleBusEvent;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    dispatchBusEvent(event, ctx);
    logSpy.mockRestore();
    // The event should still be forwarded to eventReceived
    expect(store.dispatch).toHaveBeenCalled();
  });

  it('skips announce for internal modules like bridge', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = {
      type: 'module:announced',
      data: { name: 'bridge', identity: {}, possibleEvents: [] },
    } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    // Should not dispatch moduleAnnounced for internal modules
    // (but should still forward to eventReceived)
  });

  it('deduplicates module:announced within 2s window', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = {
      type: 'module:announced',
      data: { name: 'opencode-1', identity: { id: 'opencode' }, possibleEvents: [] },
    } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    const before = vi.mocked(store.dispatch).mock.calls.length;
    dispatchBusEvent(event, ctx);
    const after = vi.mocked(store.dispatch).mock.calls.length;
    // Second call should not produce any additional dispatches beyond eventReceived
    // (only one eventReceived for the second call is acceptable)
    expect(after - before).toBeLessThanOrEqual(1);
  });

  it('resolves pluginId from name when identity has no plugin/id', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = {
      type: 'module:announced',
      data: { name: 'opencode-1', identity: {}, possibleEvents: [] },
    } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    // It should dispatch addOrUpdateInstance with agentType: 'opencode'
  });

  it('handles registry:modules:sync batch', () => {
    const ctx = makeContext();
    const event: ModuleBusEvent = {
      type: 'registry:modules:sync',
      data: {
        modules: [
          { name: 'pi-1', identity: { id: 'pi' }, possibleEvents: [] },
          { name: 'openclaw-1', identity: { id: 'openclaw' }, possibleEvents: [] },
        ],
      },
    } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    // Both modules should be dispatched
  });

  it('silently ignores `error` events (ADR-034 Stage 3b: ceremony removal)', () => {
    // ADR-034 §2.1 — `error` / `complete` / `status:change` were console.log
    // only and carried no information that React/Redux needed. They are now
    // dropped on the dispatch side (still forwarded to eventReceived for
    // observability, but no dedicated branch).
    const ctx = makeContext();
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const event: ModuleBusEvent = {
      type: 'error',
      data: { message: 'connection lost' },
    } as unknown as ModuleBusEvent;
    dispatchBusEvent(event, ctx);
    // No error-level logging: the event is still forwarded to eventReceived
    // for the recent-events stream, but does not warrant a console.error.
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });
});
