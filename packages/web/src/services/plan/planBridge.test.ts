import { describe, expect, it } from 'vitest';
import { consumeUpdatePlanToolResult, extractPlanArgsFromToolResult } from './planBridge';
import { store } from '../../store';
import { selectCurrentPlan } from '../../store/slices/planSlice';

function validArgs() {
  return {
    plan: [
      { step: '分析结构', status: 'in_progress' },
      { step: '写代码', status: 'pending' },
    ],
  };
}

describe('extractPlanArgsFromToolResult', () => {
  it('parses the sidecar echo as a JSON string', () => {
    const payload = JSON.stringify({ ok: true, args: validArgs() });
    expect(extractPlanArgsFromToolResult(payload)).toEqual(validArgs());
  });

  it('parses the sidecar echo as an object', () => {
    expect(extractPlanArgsFromToolResult({ ok: true, args: validArgs() })).toEqual(validArgs());
  });

  it('parses a raw arguments object', () => {
    expect(extractPlanArgsFromToolResult(validArgs())).toEqual(validArgs());
  });

  it('parses a content-block wrapper holding the echo text', () => {
    const payload = {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, args: validArgs() }) }],
    };
    expect(extractPlanArgsFromToolResult(payload)).toEqual(validArgs());
  });

  it('returns null for non-plan payloads', () => {
    expect(extractPlanArgsFromToolResult('not json')).toBeNull();
    expect(extractPlanArgsFromToolResult({ foo: 1 })).toBeNull();
    expect(extractPlanArgsFromToolResult(null)).toBeNull();
  });
});

describe('consumeUpdatePlanToolResult', () => {
  it('mirrors a sidecar echo into planSlice + message flow', () => {
    const ok = consumeUpdatePlanToolResult(
      's-consume-1',
      JSON.stringify({ ok: true, args: validArgs() }),
    );
    expect(ok).toBe(true);
    const current = selectCurrentPlan(store.getState(), 's-consume-1');
    expect(current?.plan).toHaveLength(2);
    expect(current?.plan[0]).toEqual({ step: '分析结构', status: 'in_progress' });
  });

  it('rejects invalid plans without touching the store', () => {
    const before = selectCurrentPlan(store.getState(), 's-consume-invalid');
    const ok = consumeUpdatePlanToolResult(
      's-consume-invalid',
      JSON.stringify({ ok: true, args: { plan: [] } }),
    );
    expect(ok).toBe(false);
    expect(selectCurrentPlan(store.getState(), 's-consume-invalid')).toEqual(before);
  });

  it('tolerates an object payload with content blocks', () => {
    const ok = consumeUpdatePlanToolResult('s-consume-2', {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, args: validArgs() }) }],
    });
    expect(ok).toBe(true);
    expect(selectCurrentPlan(store.getState(), 's-consume-2')?.plan[1].status).toBe('pending');
  });
});
