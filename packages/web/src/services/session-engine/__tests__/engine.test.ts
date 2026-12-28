/**
 * SessionEngine 单元测试 — v1.0.26
 *
 * 覆盖:
 *  - 初始状态
 *  - 状态机转换 (idle → sending → streaming → idle)
 *  - 暂停/恢复
 *  - abort
 *  - 错误处理
 *  - 并发限制
 *  - 事件回调
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SessionEngine } from '../engine';
import type { EngineEvent, EngineStatus, SessionEngineConfig } from '../types';
import type { SendMessageFn } from '../engine';

// ── 辅助 ──

function createConfig(overrides: Partial<SessionEngineConfig> = {}): SessionEngineConfig {
  return {
    sessionId: 'test-session',
    agentIds: ['agent-1'],
    onEvent: vi.fn(),
    ...overrides,
  };
}

function makeSendMessageFn(
  result: 'resolve' | 'reject' | 'abort' | 'emit-delta' = 'resolve',
  delay = 0,
): SendMessageFn {
  return vi.fn(async (_sessionId, _text, onEvent, signal) => {
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay));
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    if (result === 'emit-delta') {
      onEvent({
        type: 'message:delta',
        sessionId: _sessionId,
        payload: { delta: 'hello' },
      } as EngineEvent);
      return;
    }
    if (result === 'reject') throw new Error('Agent error');
    // resolve: do nothing, success
  });
}

// ── 测试 ──

describe('SessionEngine', () => {
  let config: SessionEngineConfig;
  let sendMessageFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    config = createConfig();
    sendMessageFn = vi.fn();
  });

  // 1. 初始状态
  it('starts in idle state', () => {
    const engine = new SessionEngine(config, sendMessageFn);
    expect(engine.status).toBe('idle');
    expect(engine.paused).toBe(false);
    expect(engine.state.sessionId).toBe('test-session');
    expect(engine.state.messageCount).toBe(0);
  });

  // 2. 状态转换: idle → sending → idle
  it('transitions idle → sending → idle on message completion', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('resolve', 10));
    engine.start();
    expect(engine.status).toBe('idle');

    await engine.sendMessage('Hello');

    expect(engine.status).toBe('idle');
    // 应该发出 status-change 事件: idle → sending, sending → streaming? (no, no delta), streaming → idle? (no streaming without delta)
    expect(config.onEvent).toHaveBeenCalled();
  });

  // 3. 状态转换: idle → sending → streaming → idle
  it('transitions to streaming on delta events', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('emit-delta', 10));
    engine.start();

    const statusChanges: EngineStatus[] = [];

    const origEvent = config.onEvent;
    config.onEvent = vi.fn((event: EngineEvent) => {
      if (event.type === 'engine:status-change') {
        const payload = event.payload as { current: EngineStatus };
        statusChanges.push(payload.current);
      }
      origEvent(event);
    });

    await engine.sendMessage('Generate');

    // 应该看到: sending → streaming → idle
    expect(statusChanges).toContain('sending');
    expect(statusChanges).toContain('streaming');
    expect(engine.status).toBe('idle');
  });

  // 4. abort
  it('handles abort correctly', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('resolve', 100));
    engine.start();

    const sendPromise = engine.sendMessage('Hello');

    // 在 resolve 之前 abort
    engine.abortCurrentMessage();

    await expect(sendPromise).rejects.toThrow("Aborted");
    expect(engine.status).toBe('idle');
    expect(engine.state.currentMessageId).toBeNull();
  });

  // 5. 错误处理
  it('handles errors correctly', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('reject', 10));
    engine.start();

    await expect(engine.sendMessage('Hello')).rejects.toThrow('Agent error');
    expect(engine.status).toBe('error');
    // 应该有 error 事件
    const errorEvents = (config.onEvent as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([e]: [EngineEvent]) => e.type === 'message:error',
    );
    expect(errorEvents.length).toBe(1);
  });

  // 6. 暂停时拒绝发送
  it('rejects send when paused', async () => {
    const engine = new SessionEngine(config, sendMessageFn);
    engine.start();
    engine.pause();

    await expect(engine.sendMessage('Hello')).rejects.toThrow('is paused');
    // sendMessageFn 不应该被调用
    expect(sendMessageFn).not.toHaveBeenCalled();
  });

  // 7. 并发限制 — 已处理时拒绝新消息
  it('rejects concurrent send when already processing', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('resolve', 50));
    engine.start();

    // 开始第一个消息（不 await）
    const first = engine.sendMessage('First');

    // 立即尝试第二个
    await expect(engine.sendMessage('Second')).rejects.toThrow(
      'already processing',
    );

    // 等待第一个完成
    await first;
    expect(engine.status).toBe('idle');
  });

  // 8. messageCount 追踪
  it('tracks message count', async () => {
    const engine = new SessionEngine(config, makeSendMessageFn('resolve', 5));
    engine.start();

    expect(engine.state.messageCount).toBe(0);

    await engine.sendMessage('First');
    expect(engine.state.messageCount).toBe(1);

    await engine.sendMessage('Second');
    expect(engine.state.messageCount).toBe(2);
  });

  // 9. pause/resume
  it('supports pause and resume', () => {
    const engine = new SessionEngine(config, sendMessageFn);
    engine.start();

    expect(engine.paused).toBe(false);

    engine.pause();
    expect(engine.paused).toBe(true);

    engine.resume();
    expect(engine.paused).toBe(false);
  });

  // 10. stop clears state
  it('stops and clears state', () => {
    const engine = new SessionEngine(config, sendMessageFn);
    engine.start();
    engine.pause();

    engine.stop();

    expect(engine.status).toBe('idle');
    expect(engine.paused).toBe(false);
    expect(engine.state.currentMessageId).toBeNull();
  });
});
