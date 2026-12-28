import { describe, it, expect } from 'vitest';
import { BUILTIN_WORKFLOWS, validateWorkflow, getWorkflowById } from '../dsl';

describe('BUILTIN_WORKFLOWS', () => {
  it('has 3 workflows', () => {
    expect(BUILTIN_WORKFLOWS.length).toBe(3);
  });

  it('all have unique IDs', () => {
    const ids = BUILTIN_WORKFLOWS.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('all built-in workflows validate', () => {
    for (const w of BUILTIN_WORKFLOWS) {
      const result = validateWorkflow(w);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    }
  });
});

describe('validateWorkflow', () => {
  it('accepts a valid workflow', () => {
    const w = BUILTIN_WORKFLOWS[0];
    expect(validateWorkflow(w).valid).toBe(true);
  });

  it('rejects unknown node reference', () => {
    const w = {
      id: 'x', name: 'X', version: '1.0', inputs: [],
      nodes: [{ id: 'a', kind: 'skill' as const, ref: 'x', inputs: { in: 'missing' } }],
      edges: [],
    };
    const result = validateWorkflow(w);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it('rejects cycle', () => {
    const w = {
      id: 'x', name: 'X', version: '1.0', inputs: [],
      nodes: [
        { id: 'a', kind: 'skill' as const, ref: 'x' },
        { id: 'b', kind: 'skill' as const, ref: 'x' },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
    };
    const result = validateWorkflow(w);
    expect(result.valid).toBe(false);
  });
});

describe('getWorkflowById', () => {
  it('finds the workflow', () => {
    const w = getWorkflowById('podcast-to-blog');
    expect(w).toBeDefined();
  });
  it('returns undefined for unknown id', () => {
    expect(getWorkflowById('unknown')).toBeUndefined();
  });
});
