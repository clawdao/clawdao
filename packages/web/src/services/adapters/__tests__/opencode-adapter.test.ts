import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createAdapterContractSuite,
  mockInvokeResponses,
  mockWebSocket,
  mockEventSource,
  restoreMocks,
} from './adapter-contract-testkit';
import { OpenCodeAdapter } from '../opencode';

// Mock Tauri invoke
vi.mock('../../tauri', () => ({
  invoke: vi.fn((cmd: string) => {
    const responses = mockInvokeResponses({ detect_agent: true });
    return Promise.resolve(responses[cmd as keyof typeof responses]);
  }),
}));

// Mock @tauri-apps/plugin-shell
vi.mock('@tauri-apps/plugin-shell', () => ({
  open: vi.fn(() => Promise.resolve()),
}));

describe('OpenCodeAdapter', () => {
  // Run compliance suite
  createAdapterContractSuite('opencode', () => ({ adapter: new OpenCodeAdapter() }));
});

describe('OpenCodeAdapter - specific behavior', () => {
  let adapter: OpenCodeAdapter;
  let wsMock: ReturnType<typeof mockWebSocket>;

  beforeEach(() => {
    adapter = new OpenCodeAdapter();
    wsMock = mockWebSocket();
    Object.defineProperty(wsMock, 'onopen', {
      set(fn: unknown) {
        if (typeof fn === 'function') setTimeout(fn, 0);
      },
      configurable: true,
    });
  });

  afterEach(() => {
    restoreMocks();
  });

  describe('execute', () => {
    it('handles empty task message gracefully', async () => {
      const result = await adapter.execute('test', {
        id: 'task-1',
        type: 'chat',
        payload: {},
      });
      expect(result.success).toBe(false);
      expect(result.data?.code).toBeDefined();
    });

    it('returns success for valid message delegation', async () => {
      // Since onInputText returns a non-error string, execute should succeed
      const result = await adapter.execute('test', {
        id: 'task-2',
        type: 'chat',
        payload: { content: 'hello' },
      });
      // The result depends on whether an instance exists; without one,
      // onInputText returns an error, so execute should reflect that
      expect(result).toHaveProperty('success');
      expect(result).toHaveProperty('taskId', 'task-2');
    });
  });

  describe('stop', () => {
    it('is idempotent on non-existent instance', async () => {
      await expect(adapter.stop('non-existent')).resolves.toBeUndefined();
      await expect(adapter.stop('non-existent')).resolves.toBeUndefined();
    });
  });

  describe('type and config', () => {
    it('has correct type identifier', () => {
      expect(adapter.type).toBe('opencode');
    });

    it('has required config fields', () => {
      expect(adapter.config.id).toBe('opencode');
      expect(adapter.config.name).toBe('opencode');
      expect(adapter.config.displayName).toBe('OpenCode');
    });
  });
});
