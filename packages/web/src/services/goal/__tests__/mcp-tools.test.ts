import { describe, expect, it, vi } from 'vitest';
import { createGoalTools } from '../mcp-tools';
import type { GoalService } from '../GoalService';
import type { SessionGoal } from '../types';

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    sessionId: 's-1',
    goalId: 'g-1',
    objective: 'obj',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeService() {
  return {
    createGoal: vi.fn().mockResolvedValue(makeGoal()),
    getGoal: vi.fn().mockResolvedValue(makeGoal()),
    updateGoal: vi.fn().mockResolvedValue(makeGoal({ status: 'complete' })),
  } as unknown as GoalService & {
    createGoal: ReturnType<typeof vi.fn>;
    getGoal: ReturnType<typeof vi.fn>;
    updateGoal: ReturnType<typeof vi.fn>;
  };
}

function getTool(tools: ReturnType<typeof createGoalTools>, name: string) {
  const tool = tools.find((t) => t.definition.name === name);
  if (!tool) throw new Error(`tool not found: ${name}`);
  return tool;
}

describe('createGoalTools', () => {
  it('exposes exactly create_goal / get_goal / update_goal', () => {
    const tools = createGoalTools(makeService());
    expect(tools.map((t) => t.definition.name)).toEqual([
      'create_goal',
      'get_goal',
      'update_goal',
    ]);
  });

  it('create_goal passes objective and token budget through', async () => {
    const service = makeService();
    const tool = getTool(createGoalTools(service), 'create_goal');
    const result = await tool.handler({
      name: 'create_goal',
      arguments: { objective: 'ship it', token_budget: 5000 },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(true);
    expect(service.createGoal).toHaveBeenCalledWith('s-1', 'ship it', 5000, undefined);
  });

  it('create_goal rejects non-string objective', async () => {
    const tool = getTool(createGoalTools(makeService()), 'create_goal');
    const result = await tool.handler({
      name: 'create_goal',
      arguments: { objective: 42 },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('objective must be a string');
  });

  it('get_goal returns the goal', async () => {
    const service = makeService();
    const tool = getTool(createGoalTools(service), 'get_goal');
    const result = await tool.handler({
      name: 'get_goal',
      arguments: {},
      sessionId: 's-1',
    });
    expect(result.ok).toBe(true);
    expect(service.getGoal).toHaveBeenCalledWith('s-1');
  });

  it('update_goal allows complete with matching expected_goal_id', async () => {
    const service = makeService();
    const tool = getTool(createGoalTools(service), 'update_goal');
    const result = await tool.handler({
      name: 'update_goal',
      arguments: { status: 'complete', expected_goal_id: 'g-1' },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(true);
    expect(service.updateGoal).toHaveBeenCalledWith('s-1', 'complete', 'g-1');
  });

  it('update_goal rejects statuses outside complete/blocked', async () => {
    const tool = getTool(createGoalTools(makeService()), 'update_goal');
    const result = await tool.handler({
      name: 'update_goal',
      arguments: { status: 'paused', expected_goal_id: 'g-1' },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('agent can only set');
  });

  it('update_goal requires expected_goal_id', async () => {
    const tool = getTool(createGoalTools(makeService()), 'update_goal');
    const result = await tool.handler({
      name: 'update_goal',
      arguments: { status: 'complete' },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('expected_goal_id');
  });

  it('surfaces service errors as { ok: false }', async () => {
    const service = makeService();
    service.createGoal.mockRejectedValueOnce(new Error('already exists'));
    const tool = getTool(createGoalTools(service), 'create_goal');
    const result = await tool.handler({
      name: 'create_goal',
      arguments: { objective: 'x' },
      sessionId: 's-1',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('already exists');
  });
});
