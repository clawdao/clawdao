/**
 * services/chat/chatTaskRegistry.test.ts — v1.0.28
 *
 * Unit tests for the runtime registry. The headline scenario is
 * the "切页面停止" bug fix: registering a task, simulating a
 * component unmount (just dropping the component's reference),
 * then asserting that the in-flight task state is still queryable
 * and the `aborter` is still callable from any later mount.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ChatTaskRegistry } from './chatTaskRegistry';

describe('ChatTaskRegistry', () => {
  let registry: ChatTaskRegistry;

  beforeEach(() => {
    registry = new ChatTaskRegistry();
  });

  // ── register ────────────────────────────────────────────────

  describe('register', () => {
    it('marks a new task as processing', () => {
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      expect(registry.isProcessing('s1')).toBe(true);
    });
    it('seeds a placeholder when provided', () => {
      registry.register({
        sessionId: 's1',
        aborter: vi.fn(),
        placeholder: { moduleKey: 'pi-alex', msgId: 'm1' },
      });
      const ph = registry.getPlaceholder('s1', 'pi-alex');
      expect(ph?.msgId).toBe('m1');
      expect(ph?.status).toBe('thinking');
      expect(ph?.cancelled).toBe(false);
    });

    it('overwrites an existing task and aborts the old one', () => {
      const oldAbort = vi.fn();
      const newAbort = vi.fn();
      registry.register({ sessionId: 's1', aborter: oldAbort });
      registry.register({ sessionId: 's1', aborter: newAbort });
      expect(oldAbort).toHaveBeenCalledTimes(1);
      // After a new register, the entry is the new one; calling abort
      // through the registry should hit the new aborter.
      registry.abort('s1');
      expect(newAbort).toHaveBeenCalledTimes(1);
    });
  });

  // ── placeholder lifecycle ───────────────────────────────────

  describe('placeholder lifecycle', () => {
    beforeEach(() => {
      registry.register({ sessionId: 's1', aborter: vi.fn() });
    });

    it('setPlaceholder adds a new entry', () => {
      registry.setPlaceholder('s1', 'pi-bob', 'm2');
      expect(registry.getPlaceholder('s1', 'pi-bob')?.msgId).toBe('m2');
    });

    it('completePlaceholder transitions thinking → completed', () => {
      registry.setPlaceholder('s1', 'pi-bob', 'm2');
      registry.completePlaceholder('s1', 'pi-bob', 'completed');
      expect(registry.getPlaceholder('s1', 'pi-bob')?.status).toBe('completed');
    });

    it('clearPlaceholder removes the entry', () => {
      registry.setPlaceholder('s1', 'pi-bob', 'm2');
      registry.clearPlaceholder('s1', 'pi-bob');
      expect(registry.getPlaceholder('s1', 'pi-bob')).toBeUndefined();
    });

    it('isPlaceholderCancelled is false before cancel, true after', () => {
      registry.setPlaceholder('s1', 'pi-bob', 'm2');
      expect(registry.isPlaceholderCancelled('s1', 'pi-bob')).toBe(false);
      registry.markPlaceholderCancelled('s1', 'pi-bob');
      expect(registry.isPlaceholderCancelled('s1', 'pi-bob')).toBe(true);
    });
  });

  // ── abort ───────────────────────────────────────────────────

  describe('abort', () => {
    it('calls the aborter', () => {
      const aborter = vi.fn();
      registry.register({ sessionId: 's1', aborter });
      registry.abort('s1');
      expect(aborter).toHaveBeenCalledTimes(1);
    });

    it('marks every live placeholder as cancelled', () => {
      registry.register({
        sessionId: 's1',
        aborter: vi.fn(),
        placeholder: { moduleKey: 'pi-alex', msgId: 'm1' },
      });
      registry.setPlaceholder('s1', 'pi-bob', 'm2');
      registry.abort('s1');
      expect(registry.getPlaceholder('s1', 'pi-alex')?.cancelled).toBe(true);
      expect(registry.getPlaceholder('s1', 'pi-bob')?.cancelled).toBe(true);
    });

    it('does not call aborter when no task is registered', () => {
      const aborter = vi.fn();
      registry.register({ sessionId: 's1', aborter });
      registry.abort('s2'); // unknown sessionId
      expect(aborter).not.toHaveBeenCalled();
    });

    it('swallows a thrown aborter (transport already closed)', () => {
      const aborter = vi.fn(() => { throw new Error('transport closed'); });
      registry.register({ sessionId: 's1', aborter });
      expect(() => registry.abort('s1')).not.toThrow();
    });
  });

  // ── finish ──────────────────────────────────────────────────

  describe('finish', () => {
    it('clears isProcessing and drops placeholders', () => {
      registry.register({
        sessionId: 's1',
        aborter: vi.fn(),
        placeholder: { moduleKey: 'pi-alex', msgId: 'm1' },
      });
      registry.finish('s1');
      expect(registry.isProcessing('s1')).toBe(false);
      expect(registry.getPlaceholder('s1', 'pi-alex')).toBeUndefined();
    });

    it('does not call aborter (natural completion ≠ user stop)', () => {
      const aborter = vi.fn();
      registry.register({ sessionId: 's1', aborter });
      registry.finish('s1');
      expect(aborter).not.toHaveBeenCalled();
    });
  });

  // ── subscribe ───────────────────────────────────────────────

  describe('subscribe', () => {
    it('fires the listener on register', () => {
      const listener = vi.fn();
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      registry.subscribe('s1', listener);
      registry.setPlaceholder('s1', 'pi-alex', 'm1');
      expect(listener).toHaveBeenCalled();
    });

    it('unsubscribe stops the listener', () => {
      const listener = vi.fn();
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      const unsub = registry.subscribe('s1', listener);
      listener.mockClear();
      unsub();
      registry.setPlaceholder('s1', 'pi-alex', 'm1');
      expect(listener).not.toHaveBeenCalled();
    });

    it('returns a noop when subscribing to an unknown sessionId', () => {
      const listener = vi.fn();
      const unsub = registry.subscribe('nope', listener);
      expect(typeof unsub).toBe('function');
      expect(() => unsub()).not.toThrow();
    });
  });

  // ── subscribeAll (ponytail: RightPanel badge) ────────────────
  //
  // Mirrors the v1.0.32 plan: RightPanel's session list needs to
  // know when ANY session's lifecycle changes without mounting
  // one hook per sessionId. `subscribeAll` is the cheaper knob.

  describe('subscribeAll', () => {
    it('fires for register / setPlaceholder / finish across any session', () => {
      const listener = vi.fn();
      registry.subscribeAll(listener);
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      registry.register({ sessionId: 's2', aborter: vi.fn() });
      registry.setPlaceholder('s1', 'pi-alex', 'm1');
      registry.finish('s2');
      expect(listener.mock.calls.length).toBeGreaterThanOrEqual(4);
    });

    it('unsubscribe stops the listener globally', () => {
      const listener = vi.fn();
      const unsub = registry.subscribeAll(listener);
      listener.mockClear();
      unsub();
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      expect(listener).not.toHaveBeenCalled();
    });

    it('isolates a throwing subscriber so siblings still fire', () => {
      const bad = vi.fn(() => { throw new Error('boom'); });
      const good = vi.fn();
      registry.subscribeAll(bad);
      registry.subscribeAll(good);
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      expect(bad).toHaveBeenCalled();
      expect(good).toHaveBeenCalled();
    });
  });

  // ── 切页面停止 regression ───────────────────────────────────

  describe('navigation: panel unmount / remount', () => {
    /**
     * Mirrors the v1.0.28 fix: a panel mounts, registers a task,
     * the user navigates to another view (panel unmounts, all
     * local refs are dropped), then comes back. The task should
     * still be in the registry and the aborter still callable
     * from the new mount.
     */
    it('task state survives component unmount/remount', () => {
      // Mount #1
      const aborter1 = vi.fn();
      registry.register({
        sessionId: 's1',
        aborter: aborter1,
        placeholder: { moduleKey: 'pi-alex', msgId: 'm1' },
      });
      const ph1 = registry.getPlaceholder('s1', 'pi-alex');
      expect(ph1?.msgId).toBe('m1');

      // Simulate unmount: drop all local refs. Registry outlives.
      void ph1;

      // Mount #2 (later)
      expect(registry.isProcessing('s1')).toBe(true);
      expect(registry.getPlaceholder('s1', 'pi-alex')?.msgId).toBe('m1');

      // Late SSE chunk arrives while the user is on another view —
      // the bus listener (still mounted in App.tsx after v1.0.28)
      // can read the placeholder and decide whether to dispatch.
      expect(registry.isPlaceholderCancelled('s1', 'pi-alex')).toBe(false);

      // The user comes back and clicks 停止. From any new mount,
      // calling abort() hits the original `aborter1` because the
      // registry is the one that holds the reference.
      registry.abort('s1');
      expect(aborter1).toHaveBeenCalledTimes(1);
      expect(registry.isPlaceholderCancelled('s1', 'pi-alex')).toBe(true);
    });

    it('finish() cleans up so the next turn starts fresh', () => {
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      registry.finish('s1');
      // The next send re-registers; the entry should be reset.
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      expect(registry.isProcessing('s1')).toBe(true);
      expect(registry.activeSessionIds().filter((id) => id === 's1').length).toBe(1);
    });
  });

  // ── v1.0.29 (plan 045) — graceful close handshake helpers ──
  //
  // The Rust lifecycle layer calls back into JS to ask "are there
  // in-flight tasks?" before letting the OS close. These two
  // methods drive that handshake: `activeCount` decides whether
  // to show the dialog at all, `listActiveSessions` powers the
  // "停止所有任务并退出" path that aborts each one.

  describe('activeCount + listActiveSessions (plan 045)', () => {
    it('reports 0 when no tasks are registered', () => {
      expect(registry.activeCount()).toBe(0);
      expect(registry.listActiveSessions()).toEqual([]);
    });

    it('counts only isProcessing entries, ignoring finished/cancelled ones', () => {
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      registry.register({ sessionId: 's2', aborter: vi.fn() });
      expect(registry.activeCount()).toBe(2);
      expect(registry.listActiveSessions().sort()).toEqual(['s1', 's2']);

      registry.finish('s1');
      // After finish, the entry is no longer isProcessing.
      expect(registry.activeCount()).toBe(1);
      expect(registry.listActiveSessions()).toEqual(['s2']);
    });

    it('listActiveSessions returns a copy that callers can iterate without mutation races', () => {
      registry.register({ sessionId: 's1', aborter: vi.fn() });
      registry.register({ sessionId: 's2', aborter: vi.fn() });
      const snapshot = registry.listActiveSessions();
      // Mutating the snapshot must not affect the registry.
      snapshot.push('forged-id');
      expect(registry.activeCount()).toBe(2);
      expect(registry.listActiveSessions()).toEqual(['s1', 's2']);
    });
  });
});
