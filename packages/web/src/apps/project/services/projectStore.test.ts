/**
 * 删除墓碑（tombstone）测试 —— 守护"删除后不复活"的根因修复。
 *
 * v1.0.30 — also covers the quota-safe + throttled save path. The
 * pre-W6 legacy CEO chat blob can fill macOS WebKit's 5 MB localStorage
 * quota; once full, every project store setItem throws
 * QuotaExceededError and the *sync* write stalls the main thread for
 * several seconds, which blocks the splash `setIsReady(1500ms)` path
 * and triggers the 8s fallback. `saveProjects` must cope:
 *   - throttle to 1 write / 200ms (collapses burst reducer chains)
 *   - cooldown 30s after a QuotaExceededError (no retry storm)
 *   - keep the existing try/catch (slice keeps working even if the
 *     write is dropped)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  loadDeletedPaths,
  addDeletedPath,
  removeDeletedPath,
  saveProjects,
  loadProjects,
  PERSIST_KEY,
} from './projectStore';

beforeEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function makeProject(id: string, name: string) {
  return {
    id,
    name,
    description: '',
    path: `/p/${id}`,
    sourceType: 'local' as const,
    tags: [],
    version: '1.0.0',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    pinned: false,
    status: 'active' as const,
  };
}

describe('deleted-path tombstone', () => {
  it('starts empty', () => {
    expect(loadDeletedPaths().size).toBe(0);
  });

  // ⭐⭐⭐ v1.0.33 fix-17 —— 墓碑是**按 path 字符串比对**的 ⇒
  //   存量墓碑（混合分隔符）与新建项目（归一后的串）必须能对上，
  //   否则「删掉的应用」会被复活。
  it('⭐⭐⭐ 墓碑按**归一后的**分隔符存取（存量混合串也能对上）', () => {
    addDeletedPath('C:\\Users\\devuser\\ClawDao\\projects/测试应用');
    expect(loadDeletedPaths().has('C:\\Users\\devuser\\ClawDao\\projects\\测试应用')).toBe(true);
  });

  it('records a deleted path and survives reload', () => {
    addDeletedPath('/a/b');
    expect(loadDeletedPaths().has('/a/b')).toBe(true);
    // 再读一次（模拟切标签/重启后重新从 localStorage 读）
    expect(loadDeletedPaths().has('/a/b')).toBe(true);
  });

  it('dedupes repeated adds', () => {
    addDeletedPath('/a/b');
    addDeletedPath('/a/b');
    expect(loadDeletedPaths().size).toBe(1);
  });

  it('ignores empty path', () => {
    addDeletedPath('');
    expect(loadDeletedPaths().size).toBe(0);
  });

  it('removeDeletedPath clears the tombstone so the path can be re-added', () => {
    addDeletedPath('/a/b');
    removeDeletedPath('/a/b');
    expect(loadDeletedPaths().has('/a/b')).toBe(false);
  });
});

describe('saveProjects — quota-safe (v1.0.30)', () => {
  it('1. writes synchronously on the first call', () => {
    const projects = [makeProject('a', 'A')];
    saveProjects(projects);
    expect(loadProjects()).toEqual(projects);
  });

  it('2. throttles a burst of calls — only the trailing payload is persisted', () => {
    // 5 dispatches within 50ms (typical after a project sync) → 1
    // write, the trailing payload wins. Mirrors the chatSession slice
    // pattern: the user can't tell from the UI which intermediate
    // state was persisted, only the final one matters.
    //
    // NB: we drain ALL pending fake timers synchronously at the end
    // so the trailing write fires inside this `it`. Otherwise the
    // queued setTimeout survives into the next it() and races with
    // its `_lastSaveAt` calculation, leading to a flaky negative
    // `elapsed`. (`vi.useFakeTimers` does NOT fake `Date.now` in
    // vitest 4 by default, so the trailing setTimeout's Date.now() is
    // the real wall-clock at fire time, not the fake clock.)
    vi.useFakeTimers();
    const a = [makeProject('a', 'A')];
    const b = [makeProject('a', 'A'), makeProject('b', 'B')];
    const c = [makeProject('a', 'A'), makeProject('b', 'B'), makeProject('c', 'C')];
    saveProjects(a);
    saveProjects(b);
    saveProjects(c);
    // Trailing write is still queued.
    expect(localStorage.getItem(PERSIST_KEY)).toBe(null);
    vi.runAllTimers();
    const persisted = JSON.parse(localStorage.getItem(PERSIST_KEY) ?? '[]');
    expect(persisted.map((p: { id: string }) => p.id)).toEqual(['a', 'b', 'c']);
  });

  it('3. swallows QuotaExceededError and enters a 30s cooldown', () => {
    // Simulate macOS WebKit's behavior once the 5 MB quota is full.
    // The first call must trigger the warn once, the second call must
    // be silently dropped by the 30s cooldown (no warning spam).
    // We use fakeTimers + runAllTimers to make the throttle's
    // trailing timer fully deterministic — leaving real timers in
    // place would race with test 2's leftover `_lastSaveAt` from
    // the previous it() block and make the elapsed calculation
    // non-deterministic (vitest 4's `useFakeTimers` doesn't fake
    // Date.now by default, so the trailing setTimeout's Date.now()
    // would be real wall-clock and could land after test 3's first
    // saveProjects, yielding a negative elapsed).
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Override `setItem` to throw QuotaExceededError — the way it
    // does in macOS WebKit when the 5 MB origin quota is full.
    const protoSet = Storage.prototype.setItem;
    const throwQuota = function (this: Storage, _k: string, _v: string) {
      const err = new Error('Quota exceeded') as Error & { name: string };
      err.name = 'QuotaExceededError';
      throw err;
    };
    Storage.prototype.setItem = throwQuota as typeof Storage.prototype.setItem;

    try {
      saveProjects([makeProject('a', 'A')]);
      vi.runAllTimers();
      // First call: synchronous path (fakeTime just started, no
      // pending save), setItem throws, warn is called once.
      expect(warn).toHaveBeenCalledTimes(1);

      saveProjects([makeProject('b', 'B')]);
      vi.runAllTimers();
      // Second call within the 30s cooldown — silently dropped, no
      // additional warn. (`Date.now()` is real wall-clock because
      // vitest 4 doesn't fake it; cooldown is 30s in real time so
      // the elapsed-since-cooldown check trips.)
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      Storage.prototype.setItem = protoSet;
      warn.mockRestore();
    }
  });
});

// ⭐⭐⭐ v1.0.33 fix-17 —— **存量数据的分隔符归一**。
//
// 用户实测（2026-10-23）：卡片上显示 `C:\Users\devuser\ClawDao\projects/测试应用`
// —— 混合分隔符被**原样存进了 localStorage**（旧实现硬拼 '/'）。
// ⇒ 读出来时归一（Windows 上两者指向同一个目录 ⇒ 零风险）。
describe('loadProjects — 存量路径的分隔符归一（v1.0.33 fix-17）', () => {
  it('⭐⭐⭐ Windows 混合串 ⇒ 读出来是全反斜杠', () => {
    localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify([
        {
          id: 'p1',
          name: '测试应用',
          path: 'C:\\Users\\devuser\\ClawDao\\projects/测试应用',
          sourceType: 'local',
        },
      ]),
    );

    const projects = loadProjects();
    expect(projects[0].path).toBe('C:\\Users\\devuser\\ClawDao\\projects\\测试应用');
    expect(projects[0].path).not.toContain('projects/');
  });

  it('⭐ POSIX 路径**原样**（那里的 `/` 是对的）', () => {
    localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify([
        { id: 'p2', name: 'app', path: '/Users/devuser/ClawDao/projects/app', sourceType: 'local' },
      ]),
    );

    expect(loadProjects()[0].path).toBe('/Users/devuser/ClawDao/projects/app');
  });
});
