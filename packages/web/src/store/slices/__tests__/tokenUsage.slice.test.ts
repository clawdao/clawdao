/**
 * tokenUsage.slice.test.ts — Plan 048 W4
 */
import { describe, expect, test } from 'vitest';
import reducer, {
  setContextWindow,
  setUsage,
  clearUsage,
  setCompactPhase,
  setCompactResult,
  applySessionCompactedEvent,
  selectTokenPercent,
  selectCompactPhase,
} from '../tokenUsage.slice';

describe('tokenUsage.slice', () => {
  // ponytail: wrap the slice state in `{ tokenUsage: ... }` so the
  // selectors (which read `state.tokenUsage.<field>`) work in isolation
  // without standing up the full Redux store.
  const wrap = (sliceState: ReturnType<typeof reducer>) => ({ tokenUsage: sliceState });

  test('1. setUsage stores per-session usage', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(
      s,
      setUsage({ sessionKey: 'k1', tokens: 5000, chars: 20000, updatedAt: 't1' }),
    );
    expect(s.bySession.k1?.tokens).toBe(5000);
  });

  test('2. setContextWindow + selectTokenPercent computes percent', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setContextWindow({ sessionKey: 'k1', contextWindow: 128000 }));
    s = reducer(s, setUsage({ sessionKey: 'k1', tokens: 64000, chars: 256000, updatedAt: 't1' }));
    const pct = selectTokenPercent(wrap(s), 'k1');
    expect(pct.used).toBe(64000);
    expect(pct.total).toBe(128000);
    expect(pct.percent).toBe(50);
  });

  test('3. percent clamps to 100', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setContextWindow({ sessionKey: 'k1', contextWindow: 1000 }));
    s = reducer(s, setUsage({ sessionKey: 'k1', tokens: 9999, chars: 40000, updatedAt: 't1' }));
    expect(selectTokenPercent(wrap(s), 'k1').percent).toBe(100);
  });

  test('4. clearUsage wipes a session', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setUsage({ sessionKey: 'k1', tokens: 1, chars: 4, updatedAt: 't1' }));
    s = reducer(s, clearUsage({ sessionKey: 'k1' }));
    expect(s.bySession.k1).toBeUndefined();
  });

  test('5. setCompactPhase + selectCompactPhase', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setCompactPhase({ sessionKey: 'k1', phase: 'compacting' }));
    expect(selectCompactPhase(wrap(s), 'k1')).toBe('compacting');
  });

  test('6. setCompactResult stores error + success', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(
      s,
      setCompactResult({
        sessionKey: 'k1',
        result: { error: 'boom', at: 't1' },
      }),
    );
    s = reducer(
      s,
      setCompactResult({
        sessionKey: 'k1',
        result: {
          sessionKey: 'k1',
          tokensBefore: 5000,
          tokensAfter: 500,
          percentBefore: 80,
          percentAfter: 8,
          at: 't2',
        },
      }),
    );
    const r = s.compactResultBySession.k1 as { tokensBefore: number; tokensAfter: number };
    expect(r.tokensBefore).toBe(5000);
    expect(r.tokensAfter).toBe(500);
  });

  test('7. applySessionCompactedEvent updates cached tokens (manual=true)', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setUsage({ sessionKey: 'k1', tokens: 90000, chars: 360000, updatedAt: 't0' }));
    s = reducer(
      s,
      applySessionCompactedEvent({
        sessionKey: 'k1',
        tokensBefore: 90000,
        tokensAfter: 10000,
        manual: true,
      }),
    );
    expect(s.bySession.k1?.tokens).toBe(10000);
    expect(selectCompactPhase(wrap(s), 'k1')).toBe('success');
  });

  test('8. applySessionCompactedEvent auto path (manual=undefined) does NOT flip phase', () => {
    let s = reducer(undefined, { type: '@@INIT' });
    s = reducer(s, setCompactPhase({ sessionKey: 'k1', phase: 'idle' }));
    s = reducer(
      s,
      applySessionCompactedEvent({
        sessionKey: 'k1',
        tokensBefore: 90000,
        tokensAfter: 10000,
      }),
    );
    expect(s.bySession.k1?.tokens).toBe(10000);
    expect(selectCompactPhase(wrap(s), 'k1')).toBe('idle'); // not flipped
  });
});