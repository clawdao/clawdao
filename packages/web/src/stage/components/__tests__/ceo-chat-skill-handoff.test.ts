/**
 * ceo-chat —— 交接稿携带「能力」选中的守卫（2026-11-29 图1批注）
 *
 * 用户批注：点 CEO 提示词模板 / 能力中心的「让AI帮我创建」后，
 * 输入框下方「能力」没有选中 skill-creator / employee-creator，
 * 担心 AI 无法调用对应技能。守卫必须证明**两条路径都设置了选中态**。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 剥掉 // 与 /* *\/ 注释，避免「注释里写了代码字样」造成假绿。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const source = stripComments(
  readFileSync(join(__dirname, '..', 'ceo-chat.tsx'), 'utf8'),
);

describe('CEO 对话 —— 模板 / 快捷按钮交接时自动选中 skill', () => {
  it('① 消费技能交接稿并设置 selectedSkillIds', () => {
    expect(source).toContain('consumeSkillHandoff()');
    expect(source).toMatch(/setSelectedSkillIds\(skillIds\)/);
  });

  it('② 点提示词模板时按模板 skillIds 选中', () => {
    expect(source).toContain('tpl.skillIds');
    expect(source).toMatch(/setSelectedSkillIds\(tpl\.skillIds\)/);
  });

  it('③ 技能状态声明在交接 effect 之前（避免 TDZ）', () => {
    const decl = source.indexOf('const [selectedSkillIds, setSelectedSkillIds]');
    const consume = source.indexOf('consumeSkillHandoff()');
    expect(decl).toBeGreaterThanOrEqual(0);
    expect(consume).toBeGreaterThan(decl);
  });
});
