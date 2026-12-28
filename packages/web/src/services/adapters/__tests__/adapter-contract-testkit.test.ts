import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AdapterContract, AgentInstance, Task, TaskResult, AgentConfig, EventCallback } from '@clawdao/shared-types';
import {
  createAdapterContractSuite,
  mockInvokeResponses,
  mockWebSocket,
  mockEventSource,
  restoreMocks,
} from './adapter-contract-testkit';

// -----------------------------------------------------------------------
// Minimal conformant adapter for testing the compliance suite
// -----------------------------------------------------------------------

class MinimalAdapter implements AdapterContract {
  readonly type = 'minimal-test';
  readonly config: AgentConfig = {
    id: 'minimal-test',
    name: 'minimal-test',
    displayName: 'Minimal Test',
    description: 'Minimal adapter for test kit verification',
    version: '0.0.0',
    author: 'test',
    tags: ['test'],
  };

  async detect(): Promise<boolean> {
    return true;
  }

  async install(): Promise<{ success: boolean; output: string }> {
    return { success: true, output: 'ok' };
  }

  async start(config: Record<string, unknown>): Promise<AgentInstance> {
    return {
      id: (config.id as string) || 'minimal-instance',
      agentType: 'minimal-test',
      status: 'running',
      config: {},
    };
  }

  async stop(_instanceId: string): Promise<void> {
    // no-op
  }

  async execute(_instanceId: string, task: Task): Promise<TaskResult> {
    return { taskId: task.id, success: true };
  }

  getInstance(_instanceId: string): AgentInstance | undefined {
    return undefined;
  }

  subscribe(_instanceId: string, _callback: EventCallback): () => void {
    return () => {};
  }
}

// -----------------------------------------------------------------------
// mockInvokeResponses
// -----------------------------------------------------------------------

describe('mockInvokeResponses', () => {
  it('returns default responses', () => {
    const responses = mockInvokeResponses();
    expect(responses.detect_agent).toBe(true);
    expect(responses.spawn_agent).toHaveProperty('id', 'test-instance');
    expect(responses.kill_agent).toBeUndefined();
    expect(responses.execute_agent_command).toEqual({ stdout: 'ok', stderr: '', exitCode: 0 });
  });

  it('merges overrides with defaults', () => {
    const responses = mockInvokeResponses({ detect_agent: false });
    expect(responses.detect_agent).toBe(false);
    // Non-overridden defaults remain
    expect(responses.spawn_agent).toHaveProperty('id', 'test-instance');
  });

  it('does not mutate the defaults object', () => {
    const responses = mockInvokeResponses({ detect_agent: false });
    expect(responses.detect_agent).toBe(false);
    // Calling again without overrides should return defaults
    const defaults = mockInvokeResponses();
    expect(defaults.detect_agent).toBe(true);
  });
});

// -----------------------------------------------------------------------
// mockWebSocket
// -----------------------------------------------------------------------

describe('mockWebSocket', () => {
  let wsMock: ReturnType<typeof mockWebSocket>;

  beforeEach(() => {
    wsMock = mockWebSocket();
  });

  afterEach(() => {
    restoreMocks();
  });

  it('stubs WebSocket on globalThis', () => {
    expect(typeof globalThis.WebSocket).toBe('function');
    const instance = new globalThis.WebSocket('ws://test');
    expect(instance).toBe(wsMock);
  });

  it('returns mock with required properties', () => {
    expect(wsMock).toHaveProperty('readyState');
    expect(wsMock.readyState).toBe(WebSocket.OPEN);
    expect(typeof wsMock.send).toBe('function');
    expect(typeof wsMock.close).toBe('function');
    expect(typeof wsMock.addEventListener).toBe('function');
    expect(typeof wsMock.removeEventListener).toBe('function');
  });

  it('provides callable event handler setters', () => {
    const onopen = vi.fn();
    wsMock.onopen = onopen;
    wsMock.onopen?.();
    expect(onopen).toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------
// mockEventSource
// -----------------------------------------------------------------------

describe('mockEventSource', () => {
  let esMock: ReturnType<typeof mockEventSource>;

  beforeEach(() => {
    esMock = mockEventSource();
  });

  afterEach(() => {
    restoreMocks();
  });

  it('stubs EventSource on globalThis', () => {
    expect(typeof globalThis.EventSource).toBe('function');
    const instance = new globalThis.EventSource('http://test');
    expect(instance).toBe(esMock);
  });

  it('returns mock with required properties', () => {
    expect('onmessage' in esMock).toBe(true);
    expect('onerror' in esMock).toBe(true);
    expect(typeof esMock.close).toBe('function');
    expect(esMock.readyState).toBe(1);
  });

  it('allows assigning onmessage handler', () => {
    const handler = vi.fn();
    esMock.onmessage = handler;
    esMock.onmessage?.(new MessageEvent('message'));
    expect(handler).toHaveBeenCalled();
  });

  it('allows assigning onerror handler', () => {
    const handler = vi.fn();
    esMock.onerror = handler;
    esMock.onerror?.(new Event('error'));
    expect(handler).toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------
// restoreMocks
// -----------------------------------------------------------------------

describe('restoreMocks', () => {
  it('restores global WebSocket after stub', () => {
    const OriginalWebSocket = globalThis.WebSocket;
    mockWebSocket();
    expect(globalThis.WebSocket).not.toBe(OriginalWebSocket);
    restoreMocks();
    expect(globalThis.WebSocket).toBe(OriginalWebSocket);
  });

  it('restores global EventSource after stub', () => {
    const OriginalEventSource = globalThis.EventSource;
    mockEventSource();
    expect(globalThis.EventSource).not.toBe(OriginalEventSource);
    restoreMocks();
    expect(globalThis.EventSource).toBe(OriginalEventSource);
  });

  it('is idempotent', () => {
    expect(() => restoreMocks()).not.toThrow();
  });
});

// -----------------------------------------------------------------------
// createAdapterContractSuite — run against minimal conformant adapter
// -----------------------------------------------------------------------

describe('createAdapterContractSuite', () => {
  createAdapterContractSuite('minimal-test', () => ({ adapter: new MinimalAdapter() }));
});
