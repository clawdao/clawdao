import { describe, it, expect, vi } from 'vitest';
import { computeDagLevels, runDag, type DagProgress } from '../dagRunner';
import type { TaskDag, SubTask } from '../taskDecomposer';

function makeDag(): TaskDag {
  return {
    nodes: [
      { id: 'a', title: 'A', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1000 },
      { id: 'b', title: 'B', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1000 },
      { id: 'c', title: 'C', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1000 },
    ],
    edges: [{ from: 'a', to: 'c' }],
    estimatedTotalTimeMs: 3000,
  };
}

describe('computeDagLevels', () => {
  it('returns levels for a linear chain', () => {
    const dag: TaskDag = {
      nodes: [
        { id: 'a', title: 'A', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
        { id: 'b', title: 'B', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
        { id: 'c', title: 'C', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
      estimatedTotalTimeMs: 3,
    };
    const levels = computeDagLevels(dag);
    expect(levels.length).toBe(3);
    expect(levels[0]).toEqual(['a']);
    expect(levels[1]).toEqual(['b']);
    expect(levels[2]).toEqual(['c']);
  });

  it('groups independent nodes into the same level', () => {
    const levels = computeDagLevels(makeDag());
    expect(levels[0].slice().sort()).toEqual(['a', 'b']);
    expect(levels[1]).toEqual(['c']);
  });

  it('throws on a cycle', () => {
    const dag: TaskDag = {
      nodes: [
        { id: 'a', title: 'A', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
        { id: 'b', title: 'B', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
      ],
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
      estimatedTotalTimeMs: 2,
    };
    expect(() => computeDagLevels(dag)).toThrow();
  });

  it('throws on edges referencing unknown nodes', () => {
    const dag: TaskDag = {
      nodes: [
        { id: 'a', title: 'A', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
      ],
      edges: [{ from: 'a', to: 'missing' }],
      estimatedTotalTimeMs: 1,
    };
    expect(() => computeDagLevels(dag)).toThrow();
  });

  it('returns empty for empty DAG', () => {
    expect(computeDagLevels({ nodes: [], edges: [], estimatedTotalTimeMs: 0 })).toEqual([]);
  });
});

describe('runDag', () => {
  it('executes all sub-tasks and reports progress', async () => {
    const dag = makeDag();
    const executor = vi.fn(async (subTask: SubTask) => `result of ${subTask.id}`);
    const progressUpdates: DagProgress[] = [];
    const result = await runDag(dag, executor, (p) => progressUpdates.push(p), 4);
    expect(executor).toHaveBeenCalledTimes(3);
    expect(result.status).toBe('completed');
    expect(result.completed.length).toBe(3);
    expect(progressUpdates.length).toBeGreaterThan(0);
    expect(progressUpdates[progressUpdates.length - 1].progress).toBe(1);
  });

  it('respects maxConcurrency', async () => {
    const dag = makeDag();
    let inFlight = 0;
    let maxInFlight = 0;
    const executor = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return 'ok';
    });
    await runDag(dag, executor, () => {}, 2);
    expect(maxInFlight).toBeLessThanOrEqual(2);
  });

  it('reports partial-failure when some nodes fail', async () => {
    const dag = makeDag();
    const executor = vi.fn(async (subTask: SubTask) => {
      if (subTask.id === 'b') throw new Error('boom');
      return 'ok';
    });
    const result = await runDag(dag, executor, () => {}, 4);
    expect(result.completed.length).toBe(2);
    expect(result.failed.length).toBe(1);
    expect(result.failed[0].id).toBe('b');
    expect(['partial-failure', 'cancelled']).toContain(result.status);
  });

  it('respects AbortSignal', async () => {
    const dag = makeDag();
    const controller = new AbortController();
    const executor = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return 'ok';
    });
    const p = runDag(dag, executor, () => {}, 4, controller.signal);
    controller.abort();
    const result = await p;
    expect(result.status).toBe('cancelled');
  });

  it('handles cycle-detected DAG gracefully', async () => {
    const dag: TaskDag = {
      nodes: [
        { id: 'a', title: 'A', description: '', requiredSkills: [], suggestedEmployeeType: '', priority: 'medium', estimatedTimeMs: 1 },
      ],
      edges: [{ from: 'a', to: 'a' }],
      estimatedTotalTimeMs: 1,
    };
    const result = await runDag(dag, async () => 'ok', () => {});
    expect(result.status).toBe('cycle-detected');
  });
});
