import { describe, expect, test } from 'bun:test';

import { evaluate, scoreTriage, type EvalCase } from '../issue-agent/eval';

const cases: EvalCase[] = [
  { id: 'a', title: 'x', body: 'y', expected: { type: 'bug', priority: 2, needsInfo: false } },
  { id: 'b', title: 'x', body: 'y', expected: { type: 'crash', priority: 1, needsInfo: true } },
];

describe('issue triage eval', () => {
  test('exact match scores 100', () => {
    const result = scoreTriage({ type: 'bug', priority: 2, needsInfo: false }, cases[0].expected);
    expect(result.passed).toBe(true);
    expect(result.score).toBe(100);
  });

  test('reports each mismatched field', () => {
    const result = scoreTriage({ type: 'feature', priority: 3, needsInfo: true }, cases[0].expected);
    expect(result.passed).toBe(false);
    expect(result.errors).toEqual([ 'type', 'priority', 'needsInfo' ]);
  });

  test('aggregate pass/average', () => {
    const report = evaluate(cases, {
      a: { type: 'bug', priority: 2, needsInfo: false },
      b: { type: 'crash', priority: 1, needsInfo: false },
    });
    expect(report.total).toBe(2);
    expect(report.passed).toBe(1);
    expect(report.averageScore).toBeGreaterThan(0);
  });
});
