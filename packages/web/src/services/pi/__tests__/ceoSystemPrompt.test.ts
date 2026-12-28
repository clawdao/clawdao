/**
 * Tests for ceoSystemPrompt (Sub-Plan D U1)
 *
 * Coverage:
 *   - happy: prompt contains every required section heading
 *   - happy: prompt lists employees in the org section
 *   - happy: prompt includes self-evolution instruction
 *   - happy: prompt lists custom tool names
 *   - edge:  empty employees → "暂无员工" message
 *   - edge:  > 50 employees → summary fallback
 *   - util:  buildSelfEvolutionTemplate picks an existing match
 *   - util:  buildSelfEvolutionTemplate proposes self-evolution when no match
 *   - util:  exported constants (SELF_EVOLUTION_INSTRUCTION, CEO_DISPATCH_STRATEGY) are non-empty
 */
import { describe, it, expect } from 'vitest';
import {
  buildCeoSystemPrompt,
  buildSelfEvolutionTemplate,
  SELF_EVOLUTION_INSTRUCTION,
  CEO_DISPATCH_STRATEGY,
  CEO_ROLE_DESCRIPTION,
  type CeoEmployeeSummary,
} from '../ceoSystemPrompt';

function makeEmployees(n: number): CeoEmployeeSummary[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `emp-${i}`,
    name: `Alice ${i}`,
    roleTitle: `角色 ${i}`,
    capabilities: ['read', 'write'],
    status: 'ready',
  }));
}

describe('buildCeoSystemPrompt', () => {
  it('contains all required section headings', () => {
    const prompt = buildCeoSystemPrompt({ employees: makeEmployees(2) });
    // ⭐ v1.0.32 / plan 071 W2：花名册**不再由前端构建**（真值在 sidecar 的
    //   prompt/system-prompt.ts）⇒ 这里断言的段落里**没有**「# 组织结构」。
    for (const heading of ['# 角色', '# 调度策略', '# 自我进化', '# 工具', '# 访问权限', '## 任务描述质量要求']) {
      expect(prompt).toContain(heading);
    }
  });

  // ⭐ v1.0.32 / plan 071 W2 —— 花名册**已移交 sidecar**（真值只有一处）
  it('⭐ 不再自建花名册（避免与 sidecar 形成两份真值）', () => {
    const prompt = buildCeoSystemPrompt({ employees: makeEmployees(3) });
    expect(prompt).not.toContain('emp-0');
    expect(prompt).not.toContain('组织共有 3 名员工');
    expect(prompt).not.toContain('# 组织结构');
    // 角色 / 策略段仍在（前端侧其它消费者还在用）
    expect(prompt).toContain('# 角色');
    expect(prompt).toContain('# 调度策略');
  });

  it('includes task description quality requirements with background, task, method, quality, output', () => {
    const prompt = buildCeoSystemPrompt({ employees: makeEmployees(1) });
    expect(prompt).toContain('背景：用户原始需求');
    expect(prompt).toContain('任务：具体做什么');
    expect(prompt).toContain('方法：建议使用什么工具');
    expect(prompt).toContain('质量标准：结果要求');
    expect(prompt).toContain('预期输出：最终交付格式');
  });

  it('includes rootTaskId auto-association note', () => {
    const prompt = buildCeoSystemPrompt({ employees: makeEmployees(1) });
    expect(prompt).toContain('rootTaskId 会自动关联到上级任务');
  });

  it('includes self-evolution instruction with skills dir', () => {
    const prompt = buildCeoSystemPrompt({ employees: [] });
    expect(prompt).toContain('write_skill');
    expect(prompt).toContain('.clawdao/skills');
  });

  it('lists custom tool names in the tools section', () => {
    const prompt = buildCeoSystemPrompt({
      employees: [],
      customTools: [{ name: 'dispatch_to_employee' }, { name: 'write_skill' }],
    });
    expect(prompt).toContain('dispatch_to_employee');
    expect(prompt).toContain('write_skill');
  });

  it('⭐ 空名册也不会出现前端侧的花名册段', () => {
    const prompt = buildCeoSystemPrompt({ employees: [] });
    expect(prompt).not.toContain('暂无员工');
    expect(prompt).toContain('# 角色');
  });

  it('⭐ 超过 50 人时也不再由前端出摘要（sidecar 侧统一处理）', () => {
    const prompt = buildCeoSystemPrompt({ employees: makeEmployees(60) });
    expect(prompt).not.toContain('组织共有 60 名员工');
    expect(prompt).not.toContain('已超出 50 人摘要阈值');
  });
});

describe('buildSelfEvolutionTemplate', () => {
  it('returns "use existing employee" template when matches exist', () => {
    const out = buildSelfEvolutionTemplate('做数据分析', [makeEmployees(1)[0]!]);
    expect(out).toContain('建议使用');
    expect(out).toContain('emp-0');
  });

  it('returns self-evolution proposal when no matches', () => {
    const out = buildSelfEvolutionTemplate('做数据分析', []);
    expect(out).toContain('做数据分析');
    expect(out).toContain('write_skill');
    expect(out).toContain('.clawdao/skills');
  });
});

describe('exported constants', () => {
  it('SELF_EVOLUTION_INSTRUCTION mentions write_skill and skills dir', () => {
    expect(SELF_EVOLUTION_INSTRUCTION).toContain('write_skill');
    expect(SELF_EVOLUTION_INSTRUCTION).toContain('.clawdao/skills');
  });

  it('CEO_DISPATCH_STRATEGY is non-empty and mentions dispatch strategy', () => {
    expect(CEO_DISPATCH_STRATEGY.length).toBeGreaterThan(20);
    expect(CEO_DISPATCH_STRATEGY).toContain('调度策略');
  });

  it('CEO_ROLE_DESCRIPTION mentions CEO role', () => {
    expect(CEO_ROLE_DESCRIPTION).toContain('CEO');
  });
});
