import { describe, expect, it, vi } from 'vitest';
import {
  StrategyPlanner,
  buildStrategyPrompt,
  parseStrategies,
} from '../strategy-planner';

const VALID_JSON = JSON.stringify({
  strategies: [
    {
      mode: 'serial',
      description: '调研并撰写',
      subStrategies: [
        {
          employeeId: 'emp-1',
          employeeName: '调研员',
          mode: 'serial',
          taskDescription: '收集资料',
          outputKey: 'research',
          retryPolicy: 'retry_once',
          timeoutMs: 300000,
        },
        {
          employeeId: 'emp-2',
          mode: 'serial',
          taskDescription: '撰写报告',
          retryPolicy: 'bogus_policy',
          timeoutMs: -5,
        },
      ],
    },
  ],
});

describe('parseStrategies', () => {
  it('parses a valid strategy tree with defaults applied', () => {
    const strategies = parseStrategies(VALID_JSON);
    expect(strategies).toHaveLength(1);
    const [s] = strategies;
    expect(s.mode).toBe('serial');
    expect(s.subStrategies).toHaveLength(2);
    expect(s.subStrategies[0].outputKey).toBe('research');
    // 非法 retryPolicy / timeoutMs 落回默认
    expect(s.subStrategies[1].retryPolicy).toBe('retry_once');
    expect(s.subStrategies[1].timeoutMs).toBe(300_000);
    // employeeName 缺省回退 employeeId
    expect(s.subStrategies[1].employeeName).toBe('emp-2');
  });

  it('strips ```json fences and surrounding prose', () => {
    const wrapped = `好的，这是策略：\n\`\`\`json\n${VALID_JSON}\n\`\`\`\n希望有帮助。`;
    expect(parseStrategies(wrapped)).toHaveLength(1);
  });

  it('rejects response without JSON object', () => {
    expect(() => parseStrategies('no json here')).toThrow(/no JSON object/);
  });

  it('rejects empty strategies array', () => {
    expect(() => parseStrategies('{"strategies": []}')).toThrow(/non-empty array/);
  });

  it('rejects invalid mode', () => {
    const bad = JSON.stringify({
      strategies: [
        {
          mode: 'spiral',
          description: 'x',
          subStrategies: [{ employeeId: 'e', taskDescription: 't' }],
        },
      ],
    });
    expect(() => parseStrategies(bad)).toThrow(/mode invalid/);
  });

  it('rejects missing employeeId / taskDescription', () => {
    const bad = JSON.stringify({
      strategies: [
        { mode: 'serial', description: 'x', subStrategies: [{ taskDescription: 't' }] },
      ],
    });
    expect(() => parseStrategies(bad)).toThrow(/employeeId missing/);
  });
});

describe('buildStrategyPrompt', () => {
  it('includes objective and employee roster', () => {
    const prompt = buildStrategyPrompt('做调研', [
      { id: 'e1', name: '小研', roleTitle: '调研员', capabilities: ['search'] },
    ]);
    expect(prompt).toContain('做调研');
    expect(prompt).toContain('小研 (id=e1): 调研员, 能力=[search]');
  });
});

describe('StrategyPlanner', () => {
  it('wires roster + LLM + parsing together', async () => {
    const planner = new StrategyPlanner(
      async () => [{ id: 'emp-1', name: '调研员' }],
      vi.fn().mockResolvedValue(VALID_JSON),
    );
    const strategies = await planner.plan('做调研报告');
    expect(strategies).toHaveLength(1);
  });
});
