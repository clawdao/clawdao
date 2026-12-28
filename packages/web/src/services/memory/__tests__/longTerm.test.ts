/**
 * Tests for long-term memory (cross-session persistence + decay).
 *
 * v1.0.12 — 数字员工记忆系统深化。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.12。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  addFact,
  getFacts,
  archiveFact,
  markAccessed,
  runDecay,
  setPreference,
  getPreference,
  getStats,
  replaceUserFacts,
  isValidEmbedding,
  DEFAULT_USER_ID,
  type MemoryFact,
} from '../longTerm';

beforeEach(() => {
  // Reset by re-initialising
});

describe('addFact', () => {
  it('adds a new fact', () => {
    const f = addFact({ userId: 'u1', content: 'likes coffee', tags: ['food'] });
    expect(f.id).toBeDefined();
    expect(f.content).toBe('likes coffee');
    expect(f.accessCount).toBe(0);
  });

  it('dedups same content (bump access count instead of insert)', () => {
    const f1 = addFact({ userId: 'u1', content: 'likes coffee', tags: [] });
    const f2 = addFact({ userId: 'u1', content: 'Likes Coffee', tags: [] });
    expect(f1.id).toBe(f2.id);
    expect(f2.accessCount).toBeGreaterThanOrEqual(1);
  });

  it('archives least-used fact when over cap', () => {
    const facts: MemoryFact[] = [];
    for (let i = 0; i < 510; i++) {
      facts.push(addFact({ userId: 'cap', content: `fact-${i}`, tags: [] }));
    }
    const all = getFacts('cap');
    expect(all.length).toBeLessThanOrEqual(500);
  });
});

describe('getFacts', () => {
  it('returns non-archived facts only', () => {
    const f = addFact({ userId: 'u2', content: 'test', tags: [] });
    archiveFact(f.id, 'u2');
    expect(getFacts('u2')).toEqual([]);
  });
});

describe('runDecay', () => {
  it('archives facts untouched for >90d with low access', () => {
    const f = addFact({ userId: 'decay', content: 'old fact', tags: [] });
    const ninetyOneDaysAgo = Date.now() - 91 * 24 * 60 * 60 * 1000;
    f.lastAccessedAt = ninetyOneDaysAgo;
    f.accessCount = 0;
    const archived = runDecay(Date.now(), 'decay');
    expect(archived).toBe(1);
  });

  it('preserves frequently-accessed facts even after 90d', () => {
    const f = addFact({ userId: 'decay2', content: 'popular', tags: [] });
    f.lastAccessedAt = Date.now() - 365 * 24 * 60 * 60 * 1000;
    f.accessCount = 100;
    const archived = runDecay(Date.now(), 'decay2');
    expect(archived).toBe(0);
  });

  it('preserves recent facts', () => {
    addFact({ userId: 'decay3', content: 'recent', tags: [] });
    const archived = runDecay(Date.now(), 'decay3');
    expect(archived).toBe(0);
  });
});

describe('preferences', () => {
  it('sets and gets preferences', () => {
    setPreference('language', 'zh', 'pref-user');
    expect(getPreference('language', 'pref-user')).toBe('zh');
  });
  it('updates existing preference', () => {
    setPreference('lang', 'zh', 'pref-user-2');
    setPreference('lang', 'en', 'pref-user-2');
    expect(getPreference('lang', 'pref-user-2')).toBe('en');
  });
  it('returns undefined for missing preference', () => {
    expect(getPreference('missing', 'any-user')).toBeUndefined();
  });
});

describe('getStats', () => {
  it('returns counts', () => {
    addFact({ userId: 'stats', content: 'f1', tags: [] });
    addFact({ userId: 'stats', content: 'f2', tags: [] });
    setPreference('theme', 'dark', 'stats');
    const stats = getStats('stats');
    expect(stats.totalFacts).toBeGreaterThanOrEqual(2);
    expect(stats.preferences).toBe(1);
  });
});

describe('replaceUserFacts', () => {
  it('replaces and filters archived', () => {
    replaceUserFacts('rep', [
      { id: 'a', userId: 'rep', content: 'a', tags: [], createdAt: 1, lastAccessedAt: 1, accessCount: 0, archived: false },
      { id: 'b', userId: 'rep', content: 'b', tags: [], createdAt: 1, lastAccessedAt: 1, accessCount: 0, archived: true },
    ]);
    const facts = getFacts('rep');
    expect(facts.length).toBe(1);
    expect(facts[0].id).toBe('a');
  });
});

describe('isValidEmbedding', () => {
  it('accepts a 1536-dim numeric array', () => {
    const arr = new Array(1536).fill(0.1);
    expect(isValidEmbedding(arr)).toBe(true);
  });
  it('rejects wrong length', () => {
    expect(isValidEmbedding(new Array(100).fill(0))).toBe(false);
  });
  it('rejects non-array', () => {
    expect(isValidEmbedding('string')).toBe(false);
  });
  it('rejects array with NaN', () => {
    const arr = new Array(1536).fill(0);
    arr[10] = NaN;
    expect(isValidEmbedding(arr)).toBe(false);
  });
});
