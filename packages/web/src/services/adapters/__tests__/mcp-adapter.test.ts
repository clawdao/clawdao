import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createAdapterContractSuite,
  mockInvokeResponses,
  mockWebSocket,
  mockEventSource,
  restoreMocks,
} from './adapter-contract-testkit';
import { MCPAdapter } from '../mcp';

// Mock Tauri invoke
vi.mock('../../tauri', () => ({
  invoke: vi.fn((cmd: string) => {
    const responses = mockInvokeResponses({ detect_agent: true });
    return Promise.resolve(responses[cmd as keyof typeof responses]);
  }),
}));

// Mock fetch for HTTP transport tests
function mockFetch(response: unknown, ok = true) {
  return vi.stubGlobal('fetch', vi.fn(() =>
    Promise.resolve({
      ok,
      status: ok ? 200 : 500,
      json: () => Promise.resolve(response),
      text: () => Promise.resolve(JSON.stringify(response)),
    })
  ));
}

// Mock crypto.randomUUID for deterministic IDs
function mockCrypto() {
  vi.stubGlobal('crypto', {
    ...globalThis.crypto,
    randomUUID: () => '00000000-0000-0000-0000-000000000001',
  });
}

describe('MCPAdapter', () => {
  // Run compliance suite
  createAdapterContractSuite('mcp', () => ({ adapter: new MCPAdapter() }));
});

describe('MCPAdapter - specific behavior', () => {
  let adapter: MCPAdapter;
  let wsMock: ReturnType<typeof mockWebSocket>;

  beforeEach(() => {
    adapter = new MCPAdapter();
    // Mock WebSocket to auto-resolve bus registration on start()
    wsMock = mockWebSocket();
    Object.defineProperty(wsMock, 'onopen', {
      set(fn: unknown) {
        if (typeof fn === 'function') setTimeout(fn, 0);
      },
      configurable: true,
    });
    // Mock fetch to prevent real HTTP calls during HTTP transport tests
    vi.stubGlobal('fetch', vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ tools: [] }),
        text: () => Promise.resolve('{"tools":[]}'),
      })
    ));
    mockCrypto();
  });

  afterEach(() => {
    restoreMocks();
  });

  describe('start', () => {
    it('throws when no MCP config provided', async () => {
      await expect(adapter.start({ id: 'test' })).rejects.toThrow(/config/i);
    });

    it('starts with HTTP transport config', async () => {
      mockFetch({ tools: [{ name: 'test-tool', description: 'A test tool', inputSchema: {} }] });
      const instance = await adapter.start({
        id: 'test-mcp',
        mcpConfig: { transport: 'http', baseUrl: 'http://localhost:9999' },
      });
      expect(instance.status).toBe('running');
      expect(instance.config).toHaveProperty('tools');
    });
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

    it('returns tool info when no tool match', async () => {
      adapter.start({
        id: 'test-mcp',
        mcpConfig: { transport: 'http', baseUrl: 'http://localhost:9999' },
      });
      const result = await adapter.execute('test', {
        id: 'task-2',
        type: 'chat',
        payload: { content: 'hello' },
      });
      expect(result.success).toBe(true);
      expect(result.data?.text).toBeDefined();
    });
  });

  describe('error handling', () => {
    it('stop() is idempotent on non-existent instance', async () => {
      await expect(adapter.stop('non-existent')).resolves.toBeUndefined();
    });
  });
});
