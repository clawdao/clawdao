/**
 * ThreadManager 单元测试 — v1.0.26
 *
 * 覆盖:
 *  - 创建/获取引擎
 *  - activeCount / totalCount 追踪
 *  - maxConcurrent 边界
 *  - remove / clear
 *  - pauseAll / resumeAll
 *  - getOrCreate 重用
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ThreadManager } from '../manager';
import type { SessionEngineConfig } from '../types';

function createConfig(sessionId: string): SessionEngineConfig {
  return {
    sessionId,
    agentIds: ['agent-1'],
    onEvent: vi.fn(),
  };
}

describe('ThreadManager', () => {
  let manager: ThreadManager;

  beforeEach(() => {
    manager = new ThreadManager(4);
  });

  // 1. 创建引擎
  it('creates a new engine via getOrCreate', () => {
    const engine = manager.getOrCreate(createConfig('s1'), vi.fn());
    expect(engine.sessionId).toBe('s1');
    expect(manager.totalCount).toBe(1);
    expect(manager.activeCount).toBe(0); // idle
  });

  // 2. getOrCreate 重用
  it('reuses existing engine on getOrCreate', () => {
    const e1 = manager.getOrCreate(createConfig('s1'), vi.fn());
    const e2 = manager.getOrCreate(createConfig('s1'), vi.fn());
    expect(e1).toBe(e2); // 同一引用
    expect(manager.totalCount).toBe(1);
  });

  // 3. get 方法
  it('returns engine by sessionId', () => {
    const engine = manager.getOrCreate(createConfig('s1'), vi.fn());
    expect(manager.get('s1')).toBe(engine);
    expect(manager.get('nonexistent')).toBeUndefined();
  });

  // 4. remove
  it('removes an engine', () => {
    manager.getOrCreate(createConfig('s1'), vi.fn());
    expect(manager.totalCount).toBe(1);

    manager.remove('s1');
    expect(manager.totalCount).toBe(0);
    expect(manager.get('s1')).toBeUndefined();
  });

  // 5. clear
  it('clears all engines', () => {
    manager.getOrCreate(createConfig('s1'), vi.fn());
    manager.getOrCreate(createConfig('s2'), vi.fn());
    expect(manager.totalCount).toBe(2);

    manager.clear();
    expect(manager.totalCount).toBe(0);
    expect(manager.activeCount).toBe(0);
  });

  // 6. pauseAll / resumeAll
  it('pauses and resumes all engines', () => {
    const e1 = manager.getOrCreate(createConfig('s1'), vi.fn());
    const e2 = manager.getOrCreate(createConfig('s2'), vi.fn());

    expect(e1.paused).toBe(false);
    expect(e2.paused).toBe(false);

    manager.pauseAll();
    expect(e1.paused).toBe(true);
    expect(e2.paused).toBe(true);

    manager.resumeAll();
    expect(e1.paused).toBe(false);
    expect(e2.paused).toBe(false);
  });

  // 7. getAllStates
  it('returns all engine states', () => {
    manager.getOrCreate(createConfig('s1'), vi.fn());
    manager.getOrCreate(createConfig('s2'), vi.fn());

    const states = manager.getAllStates();
    expect(states).toHaveLength(2);
    expect(states.map((s) => s.sessionId).sort()).toEqual(['s1', 's2']);
  });

  // 8. 空管理器
  it('handles empty manager gracefully', () => {
    expect(manager.totalCount).toBe(0);
    expect(manager.activeCount).toBe(0);
    expect(manager.isAtCapacity).toBe(false);
    expect(manager.getAllStates()).toEqual([]);
  });

  // 9. 自定义 maxConcurrent
  it('respects custom maxConcurrent', () => {
    const m = new ThreadManager(2);
    expect(m.isAtCapacity).toBe(false);
    // capacity 只在 activeCount >= maxConcurrent 时 true
    // 引擎默认 idle，所以 activeCount 为 0
    expect(m.activeCount).toBe(0);
  });
});
