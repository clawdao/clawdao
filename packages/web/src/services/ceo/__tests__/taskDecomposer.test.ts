import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmCompleteMock = vi.fn();
vi.mock('../../llm', () => ({
  llmComplete: (...args: unknown[]) => llmCompleteMock(...args),
}));
vi.mock('../../llm/dispatchContext', () => ({
  buildLlmDispatchContext: () => ({ ceo: null, employees: [], modelState: { entries: [], activeModelIds: { llm: null } } }),
}));

import { MockTaskDecomposer, LlmTaskDecomposer } from '../taskDecomposer';

describe('MockTaskDecomposer', () => {
  it('returns a 3-node DAG (research -> write -> review)', async () => {
    const decomposer = new MockTaskDecomposer();
    const dag = await decomposer.decompose('write a blog post about ClawDao', { availableEmployees: [] });
    expect(dag.nodes.length).toBe(3);
    expect(dag.edges.length).toBe(2);
    expect(dag.nodes.map((n) => n.id)).toEqual(['research', 'write', 'review']);
  });

  it('total estimated time is the sum of node estimates', async () => {
    const decomposer = new MockTaskDecomposer();
    const dag = await decomposer.decompose('anything', { availableEmployees: [] });
    const sum = dag.nodes.reduce((s, n) => s + n.estimatedTimeMs, 0);
    expect(dag.estimatedTotalTimeMs).toBe(sum);
  });

  it('embeds input in research description', async () => {
    const decomposer = new MockTaskDecomposer();
    const dag = await decomposer.decompose('HELLO WORLD', { availableEmployees: [] });
    const research = dag.nodes.find((n) => n.id === 'research');
    expect(research).toBeDefined();
    expect(research!.description).toContain('HELLO WORLD');
  });
});

describe('LlmTaskDecomposer (037-A dispatch)', () => {
  beforeEach(() => {
    llmCompleteMock.mockReset();
  });

  it('parses the LLM JSON reply into a DAG via the task-decomp use case', async () => {
    llmCompleteMock.mockResolvedValue({
      text: JSON.stringify({
        nodes: [
          { id: 's1', title: 'Scan repo', description: 'inspect', requiredSkills: ['code'], suggestedEmployeeType: 'engineer', priority: 'high', estimatedTimeMs: 5000 },
          { id: 's2', title: 'Write doc', description: 'doc', requiredSkills: ['writing'], suggestedEmployeeType: 'writer', priority: 'medium', estimatedTimeMs: 7000 },
        ],
        edges: [{ from: 's1', to: 's2' }],
      }),
    });

    const decomposer = new LlmTaskDecomposer();
    const dag = await decomposer.decompose('document this repo', { availableEmployees: [] });

    expect(llmCompleteMock).toHaveBeenCalledTimes(1);
    const [opts, ctx] = llmCompleteMock.mock.calls[0] as [{ useCase: string; prompt: string }, unknown];
    expect(opts.useCase).toBe('task-decomp');
    expect(opts.prompt).toContain('document this repo');
    expect(ctx).toEqual(expect.objectContaining({ modelState: expect.anything() }));

    expect(dag.nodes.map((n) => n.id)).toEqual(['s1', 's2']);
    expect(dag.edges).toEqual([{ from: 's1', to: 's2' }]);
    expect(dag.estimatedTotalTimeMs).toBe(12000);
  });

  it('falls back to the mock decomposer when dispatch throws (e.g. no enabled LLM entry)', async () => {
    llmCompleteMock.mockRejectedValue(new Error("[llmDispatch] no enabled LLM entry for useCase 'task-decomp'"));

    const decomposer = new LlmTaskDecomposer();
    const dag = await decomposer.decompose('test', { availableEmployees: [] });

    expect(dag.nodes.length).toBe(3);
    expect(dag.nodes.map((n) => n.id)).toEqual(['research', 'write', 'review']);
  });

  it('falls back to the mock decomposer when the reply has no JSON', async () => {
    llmCompleteMock.mockResolvedValue({ text: 'sorry, I cannot help with that' });

    const decomposer = new LlmTaskDecomposer();
    const dag = await decomposer.decompose('test', { availableEmployees: [] });

    expect(dag.nodes.length).toBe(3);
  });
});
