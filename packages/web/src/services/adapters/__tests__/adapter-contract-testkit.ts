import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AdapterContract } from '@clawdao/shared-types';

// ---------------------------------------------------------------------------
// Mock Helpers
// ---------------------------------------------------------------------------

/**
 * Create mock invoke responses for common adapter Tauri commands.
 */
export function mockInvokeResponses(overrides?: Record<string, unknown>) {
  const defaults: Record<string, unknown> = {
    detect_agent: true,
    spawn_agent: {
      id: 'test-instance',
      agentType: 'test',
      status: 'running',
      port: 4321,
      config: {},
      startedAt: new Date().toISOString(),
    },
    kill_agent: undefined,
    execute_agent_command: { stdout: 'ok', stderr: '', exitCode: 0 },
  };
  return { ...defaults, ...overrides };
}

/**
 * Mock WebSocket constructor for bus registration tests.
 * Call before your adapter's start() to intercept WebSocket connections.
 */
export function mockWebSocket() {
  const wsMock = {
    readyState: WebSocket.OPEN,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    onopen: null as unknown as (() => void) | null,
    onclose: null as unknown as (() => void) | null,
    onmessage: null as unknown as ((ev: MessageEvent) => void) | null,
    onerror: null as unknown as ((ev: Event) => void) | null,
  };

  // Override the mock's readyState to always show OPEN
  Object.defineProperty(wsMock, 'readyState', { get: () => WebSocket.OPEN });

  // NOTE: must be a `function` (not an arrow) — tests/adapters call
  // `new WebSocket(...)` and arrow functions are not constructable
  // (throws under vitest ≥ 2 / tinyspy 3 Reflect.construct path).
  // Returning the object from a regular function makes `new` yield it.
  vi.stubGlobal('WebSocket', vi.fn(function () {
    return wsMock;
  }));

  return wsMock;
}

/**
 * Mock EventSource constructor for SSE tests (OpenCodeAdapter).
 */
export function mockEventSource() {
  const esMock = {
    onmessage: null as unknown as ((event: MessageEvent) => void) | null,
    onerror: null as unknown as ((event: Event) => void) | null,
    close: vi.fn(),
    readyState: 1,
  };

  // See mockWebSocket note: regular `function` so `new EventSource()` works.
  vi.stubGlobal('EventSource', vi.fn(function () {
    return esMock;
  }));

  return esMock;
}

/**
 * Restore all globals stubbed by mockWebSocket / mockEventSource.
 */
export function restoreMocks() {
  vi.unstubAllGlobals();
}

// ---------------------------------------------------------------------------
// Compliance Test Suite Factory
// ---------------------------------------------------------------------------

export interface AdapterFactoryResult {
  adapter: AdapterContract;
  /** Cleanup function called after tests complete */
  cleanup?: () => void;
}

/**
 * Create a standard compliance test suite for an adapter.
 *
 * Usage:
 * ```ts
 * import { createAdapterContractSuite, mockInvokeResponses } from './adapter-contract-testkit';
 * import { MyAdapter } from '../my-adapter';
 *
 * createAdapterContractSuite('my-adapter', () => {
 *   vi.mock('../../tauri', () => ({
 *     invoke: vi.fn((cmd: string) => mockInvokeResponses()[cmd]),
 *   }));
 *   return { adapter: new MyAdapter() };
 * });
 * ```
 */
export function createAdapterContractSuite(
  adapterName: string,
  factory: () => AdapterFactoryResult
): void {
  let adapter: AdapterContract;

  describe(`AdapterContract compliance: ${adapterName}`, () => {
    let factoryResult: AdapterFactoryResult;

    beforeEach(() => {
      factoryResult = factory();
      adapter = factoryResult.adapter;
    });

    afterEach(() => {
      factoryResult.cleanup?.();
    });

    // -----------------------------------------------------------------------
    // Interface Compliance
    // -----------------------------------------------------------------------

    describe('interface compliance', () => {
      it('has required string properties', () => {
        expect(adapter.type).toBeDefined();
        expect(typeof adapter.type).toBe('string');
      });

      it('has required config properties', () => {
        expect(adapter.config).toBeDefined();
        expect(adapter.config.id).toBeDefined();
        expect(adapter.config.name).toBeDefined();
        expect(typeof adapter.config.id).toBe('string');
      });

      it('implements all required methods', () => {
        expect(typeof adapter.detect).toBe('function');
        expect(typeof adapter.install).toBe('function');
        expect(typeof adapter.start).toBe('function');
        expect(typeof adapter.stop).toBe('function');
        expect(typeof adapter.execute).toBe('function');
        expect(typeof adapter.subscribe).toBe('function');
        expect(typeof adapter.getInstance).toBe('function');
      });
    });

    // -----------------------------------------------------------------------
    // Lifecycle Compliance
    // -----------------------------------------------------------------------

    describe('lifecycle', () => {
      it('detect() returns a boolean', async () => {
        const result = await adapter.detect();
        expect(typeof result).toBe('boolean');
      });

      it('detect() never throws', async () => {
        // If the adapter throws, the test should still pass by catching
        // but we verify it returns a boolean or false
        try {
          const result = await adapter.detect();
          expect(typeof result).toBe('boolean');
        } catch {
          // detect() should never throw per contract — but if it does,
          // the compliance test should still report it
          expect.unreachable('detect() must not throw');
        }
      });

      it('install() returns { success, output }', async () => {
        const result = await adapter.install();
        expect(result).toHaveProperty('success');
        expect(typeof result.success).toBe('boolean');
        expect(result).toHaveProperty('output');
        expect(typeof result.output).toBe('string');
      });
    });

    // -----------------------------------------------------------------------
    // Error Handling
    // -----------------------------------------------------------------------

    describe('error handling', () => {
      it('execute() never throws', async () => {
        const task = {
          id: 'test-task',
          type: 'test',
          payload: {},
        };
        // execute() must return TaskResult, never throw
        const result = await adapter.execute('non-existent', task);
        expect(result).toHaveProperty('taskId');
        expect(result).toHaveProperty('success');
      });

      it('stop() is idempotent for non-existent instances', async () => {
        // Should not throw for unknown instance ID
        await expect(adapter.stop('non-existent-instance')).resolves.toBeUndefined();
      });

      it('stop() is idempotent when called twice', async () => {
        // Call stop twice with same ID — should not error
        const instanceId = 'dup-stop-test';
        await expect(adapter.stop(instanceId)).resolves.toBeUndefined();
        await expect(adapter.stop(instanceId)).resolves.toBeUndefined();
      });
    });

    // -----------------------------------------------------------------------
    // Instance Management
    // -----------------------------------------------------------------------

    describe('instance management', () => {
      it('getInstance() returns undefined for unknown instance', () => {
        const instance = adapter.getInstance('non-existent');
        expect(instance).toBeUndefined();
      });
    });

    // -----------------------------------------------------------------------
    // Bus Registration
    // -----------------------------------------------------------------------

    describe('bus registration', () => {
      it('has unregisterFromBus behavior (no-op when no connection)', async () => {
        // Calling stop (which should call unregisterFromBus) with no prior
        // bus connection should not throw
        await expect(adapter.stop('no-bus-test')).resolves.toBeUndefined();
      });
    });

    // -----------------------------------------------------------------------
    // Subscription
    // -----------------------------------------------------------------------

    describe('subscription', () => {
      it('subscribe() returns an unsubscribe function', () => {
        const unsub = adapter.subscribe('test-instance', () => {});
        expect(typeof unsub).toBe('function');
        // Unsubscribe should not throw
        expect(() => unsub()).not.toThrow();
      });
    });
  });
}
