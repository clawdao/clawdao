/**
 * services/memory/dreaming/__tests__/scoring.test.ts — v1.0.28 Dreaming U3.
 *
 * Locks the deterministic scoring gate: weights, normalization formulas,
 * threshold semantics (inclusive boundary), degenerate inputs.
 */

import { describe, it, expect } from 'vitest';
import {
  scoreCandidate,
  DEFAULT_DREAM_THRESHOLDS,
  DREAM_SCORE_WEIGHTS,
  type DreamScoreSignals,
} from '../scoring';

const NOW = Date.parse('2026-08-28T03:00:00.000Z');
const DAY = 86_400_000;

function isoDaysAgo(days: number): string {
  return new Date(NOW - days * DAY).toISOString();
}

function makeSignals(overrides: Partial<DreamScoreSignals> = {}): DreamScoreSignals {
  return {
    recallCount: 0,
    uniqueQueryCount: 0,
    lastRecalledAt: null,
    accessCount: 0,
    ...overrides,
  };
}

describe('scoreCandidate — happy path', () => {
  it('high recall + diverse queries + recent + LLM scores → passes with full breakdown', () => {
    const r = scoreCandidate(
      makeSignals({
        recallCount: 12,
        uniqueQueryCount: 5,
        lastRecalledAt: isoDaysAgo(0.5),
        accessCount: 30,
        reinforcementCount: 3,
        relevance: 0.9,
        conceptualRichness: 0.8,
      }),
      NOW,
    );
    expect(r.passed).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(DEFAULT_DREAM_THRESHOLDS.minScore);
    expect(Object.keys(r.breakdown).sort()).toEqual([
      'conceptualRichness',
      'consolidation',
      'frequency',
      'queryDiversity',
      'recency',
      'relevance',
    ]);
    // 权重合计 1.00
    const w = Object.values(DREAM_SCORE_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(w).toBeCloseTo(1, 10);
  });

  it('same input always yields the same output (deterministic)', () => {
    const s = makeSignals({
      recallCount: 4,
      uniqueQueryCount: 3,
      lastRecalledAt: isoDaysAgo(2),
      relevance: 0.7,
      conceptualRichness: 0.5,
    });
    expect(scoreCandidate(s, NOW)).toEqual(scoreCandidate(s, NOW));
  });
});

describe('scoreCandidate — normalization formulas', () => {
  it('frequency uses log scaling: 20 recalls saturate at 1.0', () => {
    const at20 = scoreCandidate(makeSignals({ recallCount: 20 }), NOW);
    expect(at20.breakdown.frequency).toBeCloseTo(1, 10);
    const at5 = scoreCandidate(makeSignals({ recallCount: 5 }), NOW);
    expect(at5.breakdown.frequency).toBeCloseTo(Math.log1p(5) / Math.log1p(20), 10);
  });

  it('queryDiversity saturates at 5 distinct queries', () => {
    expect(scoreCandidate(makeSignals({ uniqueQueryCount: 5 }), NOW).breakdown.queryDiversity).toBe(1);
    expect(scoreCandidate(makeSignals({ uniqueQueryCount: 10 }), NOW).breakdown.queryDiversity).toBe(1);
    expect(scoreCandidate(makeSignals({ uniqueQueryCount: 2 }), NOW).breakdown.queryDiversity).toBeCloseTo(0.4, 10);
  });

  it('recency decays exponentially with tau=7 days', () => {
    expect(scoreCandidate(makeSignals({ lastRecalledAt: isoDaysAgo(0) }), NOW).breakdown.recency).toBeCloseTo(1, 10);
    expect(scoreCandidate(makeSignals({ lastRecalledAt: isoDaysAgo(7) }), NOW).breakdown.recency).toBeCloseTo(Math.exp(-1), 5);
    // 未来时间戳（时钟漂移）按 0 天处理，不超 1
    expect(scoreCandidate(makeSignals({ lastRecalledAt: isoDaysAgo(-1) }), NOW).breakdown.recency).toBe(1);
  });

  it('consolidation saturates at 3 reinforcements', () => {
    expect(scoreCandidate(makeSignals({ reinforcementCount: 3 }), NOW).breakdown.consolidation).toBe(1);
    expect(scoreCandidate(makeSignals({ reinforcementCount: 1 }), NOW).breakdown.consolidation).toBeCloseTo(1 / 3, 10);
  });
});

describe('scoreCandidate — threshold gate', () => {
  const strongSignals = makeSignals({
    recallCount: 10,
    uniqueQueryCount: 4,
    lastRecalledAt: isoDaysAgo(1),
    reinforcementCount: 2,
    relevance: 0.8,
    conceptualRichness: 0.6,
  });

  it('high recall but single query (repeat刷) → queryDiversity gate blocks', () => {
    const r = scoreCandidate(
      makeSignals({ ...strongSignals, uniqueQueryCount: 1 }),
      NOW,
    );
    expect(r.breakdown.queryDiversity).toBeLessThan(0.5);
    expect(r.passed).toBe(false); // uniqueQueryCount 1 < minUniqueQueries 2
  });

  it('exactly at minScore boundary passes (>= semantics)', () => {
    // 反解：让加权分恰好等于 minScore 0.6。relevance 权重 0.3，
    // 其余信号拉满 = 0.24+0.15+0.15+0.10+0.06 = 0.70 ≥ 0.6，
    // 所以用「只有 relevance」的场景：relevance = 1 时 score = 0.3，
    // 不够——改为自定义阈值演示边界语义。
    const atBoundary = scoreCandidate(strongSignals, NOW, {
      minScore: scoreCandidate(strongSignals, NOW).score, // 阈值 = 实际得分
      minRecallCount: 3,
      minUniqueQueries: 2,
    });
    expect(atBoundary.passed).toBe(true); // 恰好等于 → 过门（含边界）

    const justAbove = scoreCandidate(strongSignals, NOW, {
      minScore: scoreCandidate(strongSignals, NOW).score + 1e-9,
      minRecallCount: 3,
      minUniqueQueries: 2,
    });
    expect(justAbove.passed).toBe(false);
  });

  it('recallCount below minimum blocks even with high score', () => {
    const r = scoreCandidate(makeSignals({ ...strongSignals, recallCount: 2 }), NOW);
    expect(r.passed).toBe(false); // 2 < minRecallCount 3
  });

  it('thresholds are parameterizable', () => {
    const lenient = scoreCandidate(makeSignals({ recallCount: 1, uniqueQueryCount: 1 }), NOW, {
      minScore: 0,
      minRecallCount: 1,
      minUniqueQueries: 1,
    });
    expect(lenient.passed).toBe(true);
  });
});

describe('scoreCandidate — degenerate inputs', () => {
  it('all-zero signals → score 0, not passed, no NaN', () => {
    const r = scoreCandidate(makeSignals(), NOW);
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
    expect(Number.isNaN(r.score)).toBe(false);
  });

  it('missing optional fields (legacy data) treated as 0, no throw', () => {
    const r = scoreCandidate(makeSignals({ recallCount: 5, uniqueQueryCount: 3 }), NOW);
    expect(r.breakdown.relevance).toBe(0);
    expect(r.breakdown.conceptualRichness).toBe(0);
    expect(r.breakdown.consolidation).toBe(0);
    expect(r.breakdown.recency).toBe(0);
    expect(Number.isNaN(r.score)).toBe(false);
  });

  it('invalid lastRecalledAt string → recency 0', () => {
    const r = scoreCandidate(makeSignals({ lastRecalledAt: 'not-a-date' }), NOW);
    expect(r.breakdown.recency).toBe(0);
  });

  it('negative counts clamp to 0 instead of NaN', () => {
    const r = scoreCandidate(makeSignals({ recallCount: -5, uniqueQueryCount: -2 }), NOW);
    expect(r.breakdown.frequency).toBe(0);
    expect(r.breakdown.queryDiversity).toBe(0);
    expect(Number.isNaN(r.score)).toBe(false);
  });
});
