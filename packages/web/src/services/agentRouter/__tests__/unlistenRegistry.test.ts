/**
 * Tests for UnlistenRegistry — shared Tauri-event cleanup registry.
 *
 * v1.0.10 阶段 1 拆分测试。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.10。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createUnlistenRegistry } from '../unlistenRegistry';

describe('UnlistenRegistry', () => {
  let registry: ReturnType<typeof createUnlistenRegistry>;

  beforeEach(() => {
    registry = createUnlistenRegistry();
  });

  it('stores a unlisten function and clears it on clear()', () => {
    const cleanup = vi.fn();
    registry.set('slot-a', cleanup);
    registry.clear('slot-a');
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('clear() is a no-op for unknown slots', () => {
    expect(() => registry.clear('missing')).not.toThrow();
  });

  it('clearAll() calls every unlisten function', () => {
    const a = vi.fn();
    const b = vi.fn();
    registry.set('a', a);
    registry.set('b', b);
    registry.clearAll();
    expect(a).toHaveBeenCalledOnce();
    expect(b).toHaveBeenCalledOnce();
  });

  it('set() overrides existing unlisten and calls the previous one', () => {
    const first = vi.fn();
    const second = vi.fn();
    registry.set('slot', first);
    registry.set('slot', second);
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
  });

  it('clearAll() on empty registry is a no-op', () => {
    expect(() => registry.clearAll()).not.toThrow();
  });

  it('swallows errors thrown by unlisten functions', () => {
    const erroring = vi.fn(() => { throw new Error('boom'); });
    const good = vi.fn();
    registry.set('a', erroring);
    registry.set('b', good);
    expect(() => registry.clearAll()).not.toThrow();
    expect(good).toHaveBeenCalledOnce();
  });
});
