/**
 * taskDecomposer — break a complex user task into a DAG of sub-tasks.
 *
 * v1.0.13 — 数字员工 CEO 主动规划。
 * 见 `docs/plans/v1/05-employee-self-evolution.md` §v1.0.13。
 *
 * Given a user prompt, produce a `TaskDag` with sub-task nodes and
 * dependency edges.  Two strategies:
 *  - `LlmTaskDecomposer` (default) — calls the active LLM with a
 *    structured prompt requesting JSON output
 *  - `MockTaskDecomposer` — returns a hard-coded 3-node DAG (testing)
 */
import { llmComplete } from '../llm';
import { buildLlmDispatchContext } from '../llm/dispatchContext';

export type SubTaskPriority = 'low' | 'medium' | 'high';

export interface SubTask {
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  suggestedEmployeeType: string;
  priority: SubTaskPriority;
  estimatedTimeMs: number;
}

export interface TaskDep {
  from: string;
  to: string;
}

export interface TaskDag {
  nodes: SubTask[];
  edges: TaskDep[];
  estimatedTotalTimeMs: number;
}

export interface TaskDecomposer {
  decompose(input: string, context: DecomposerContext): Promise<TaskDag>;
}

export interface DecomposerContext {
  availableEmployees: Array<{
    id: string;
    name: string;
    role?: string;
    capabilities?: string[];
  }>;
}

/**
 * Default LLM-backed decomposer.
 *
 * Plan 037-A: the LLM call goes through the unified dispatch
 * (`llmComplete({ useCase: 'task-decomp' })`) instead of a hand-rolled
 * fetch that read the non-existent `entry.config` (always undefined).
 *
 * Falls back to MockTaskDecomposer on failure.
 */
export class LlmTaskDecomposer implements TaskDecomposer {
  constructor(
    private readonly fallback: TaskDecomposer = new MockTaskDecomposer(),
  ) {}

  async decompose(input: string, context: DecomposerContext): Promise<TaskDag> {
    try {
      const prompt = this.buildPrompt(input, context);
      const { text } = await llmComplete(
        { useCase: 'task-decomp', prompt },
        buildLlmDispatchContext(),
      );
      return this.parseReply(text);
    } catch (err) {
      console.warn('[TaskDecomposer] LLM call failed, falling back to mock:', err);
      return this.fallback.decompose(input, context);
    }
  }

  private buildPrompt(input: string, context: DecomposerContext): string {
    const empList = context.availableEmployees
      .map((e) => `- ${e.name} (${e.role || 'engineer'}): skills=[${(e.capabilities || []).join(', ')}]`)
      .join('\n');
    return [
      `User request: ${input.slice(0, 500)}`,
      '',
      'Available employees:',
      empList || '(none)',
      '',
      'Break this request into a DAG of sub-tasks.  Each sub-task should be',
      'independently executable by a single employee.  Specify dependencies',
      'between sub-tasks (e.g. "B depends on A").',
      '',
      'Reply with JSON only:',
      '{',
      '  "nodes": [',
      '    {"id": "s1", "title": "...", "description": "...", "requiredSkills": [...], "suggestedEmployeeType": "...", "priority": "low|medium|high", "estimatedTimeMs": 60000}',
      '  ],',
      '  "edges": [{"from": "s1", "to": "s2"}]',
      '}',
    ].join('\n');
  }

  private parseReply(raw: string): TaskDag {
    const cleaned = raw.replace(/```(?:json)?/g, '').trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1) throw new Error('no JSON in reply');
    const json = JSON.parse(cleaned.slice(start, end + 1));
    const nodes: SubTask[] = Array.isArray(json.nodes)
      ? json.nodes.map((n: Record<string, unknown>, i: number) => ({
          id: String(n.id || `s${i + 1}`),
          title: String(n.title || '').slice(0, 200),
          description: String(n.description || '').slice(0, 1000),
          requiredSkills: Array.isArray(n.requiredSkills) ? n.requiredSkills.map(String) : [],
          suggestedEmployeeType: String(n.suggestedEmployeeType || 'engineer'),
          priority: (['low', 'medium', 'high'].includes(String(n.priority)) ? String(n.priority) : 'medium') as SubTaskPriority,
          estimatedTimeMs: Math.max(1000, Number(n.estimatedTimeMs) || 60_000),
        }))
      : [];
    const edges: TaskDep[] = Array.isArray(json.edges)
      ? json.edges
          .filter((e: Record<string, unknown>) => typeof e === 'object' && e !== null)
          .map((e: Record<string, unknown>) => ({ from: String(e.from), to: String(e.to) }))
      : [];
    const estimatedTotalTimeMs = nodes.reduce((sum, n) => sum + n.estimatedTimeMs, 0);
    return { nodes, edges, estimatedTotalTimeMs };
  }
}

/**
 * Hard-coded fallback.  Returns a 3-node DAG: research → write → review.
 */
export class MockTaskDecomposer implements TaskDecomposer {
  async decompose(input: string, _context: DecomposerContext): Promise<TaskDag> {
    return {
      nodes: [
        { id: 'research', title: 'Research', description: `Gather info for: ${input.slice(0, 200)}`, requiredSkills: ['search'], suggestedEmployeeType: 'researcher', priority: 'high', estimatedTimeMs: 60_000 },
        { id: 'write', title: 'Write', description: 'Draft the content', requiredSkills: ['writing'], suggestedEmployeeType: 'writer', priority: 'high', estimatedTimeMs: 120_000 },
        { id: 'review', title: 'Review', description: 'Final review pass', requiredSkills: ['editing'], suggestedEmployeeType: 'editor', priority: 'medium', estimatedTimeMs: 30_000 },
      ],
      edges: [
        { from: 'research', to: 'write' },
        { from: 'write', to: 'review' },
      ],
      estimatedTotalTimeMs: 210_000,
    };
  }
}
