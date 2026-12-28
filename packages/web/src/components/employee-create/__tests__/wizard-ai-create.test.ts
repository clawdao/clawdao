/**
 * 新建员工向导的「让AI帮我创建」入口（2026-11-29 图3批注）
 *
 * 用户批注：员工弹窗标题栏（参考技能弹窗）要有醒目的「让AI帮我创建」按钮；
 * 上一轮只在 SourceStep 里放了个卡片，但调用方没传 onAiCreate ⇒ 根本没显示。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const wizard = stripComments(
  readFileSync(join(__dirname, '..', 'CreateEmployeeWizard.tsx'), 'utf8'),
);
const cards = stripComments(
  readFileSync(
    join(__dirname, '..', '..', '..', 'features', 'employee-tab', 'components', 'EmployeeTemplateCards.tsx'),
    'utf8',
  ),
);

describe('新建员工 —— 标题栏「让AI帮我创建」', () => {
  it('① 标题栏有按钮（不再藏在 SourceStep 卡片里）', () => {
    expect(wizard).toContain('让AI帮我创建');
    const titleAt = wizard.indexOf('title=');
    const btnAt = wizard.indexOf('让AI帮我创建');
    expect(btnAt).toBeGreaterThan(titleAt);
    expect(btnAt - titleAt).toBeLessThan(1200);
  });

  it('② SourceStep 不再重复调用 handoff（避免双重交接）', () => {
    const sourceStepAt = wizard.indexOf('const SourceStep');
    expect(sourceStepAt).toBeGreaterThan(0);
    expect(wizard.slice(sourceStepAt)).not.toContain('handoffAiCreate(');
  });

  it('③ 调用方传入 onAiCreate，且带 employee-creator 技能 id', () => {
    expect(cards).toContain('onAiCreate={() =>');
    expect(cards).toContain('EMPLOYEE_CREATOR_SKILL_ID');
    expect(cards).toContain('EMPLOYEE_CREATE_PROMPT');
  });
});
