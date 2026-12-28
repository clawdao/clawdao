/**
 * plan 186 W2 —— ⭐ **首启向导的模板里不许写死模型**。
 *
 * ## 事故（2026-12-11 真机）
 *
 *   用户反馈：「旧的数据居然出现 anthropic/claude-3-opus？」
 *   真机 `clawdao.db` 的 `employees` 表里，Arch / Codey / Rusty 三行写着
 *   `model_provider='anthropic'`、`model_name='claude-3-opus' / 'claude-3-sonnet' /
 *   'claude-3-haiku'` ⇒ 每次派工都撞同一句
 *   `Pinned model not found: anthropic/claude-3-opus` ⇒ 这三个人**永远派不动**。
 *
 *   取证：这三条记录**只可能**来自首启向导的「开发团队」模板
 *   （`OnboardingWizard.tsx` 里 `modelProvider: 'anthropic'` / `modelName: 'claude-3-opus'`），
 *   而这两个 id 在任何真实模型目录里都不存在 ⇒ **建出来的员工从第一天起就是坏的**。
 *
 * ## 这条守卫守的是什么
 *
 *   ① 模板数据里**不许**出现 `modelProvider` / `modelName` 字段；
 *   ② 模板数据里**不许**出现任何 provider / 模型的字面量
 *      （`anthropic` / `openai` / `claude-3-*` / `gpt-4o*` …）；
 *   ③ 源码里**不许**再把成员模板的模型字段传给 `createEmployee`。
 *
 * ⭐ 判据不与被测对象共用口径：断言的是**数据**（导出的 `TEAM_TEMPLATES`），
 *   不是「源码里有没有出现某个字符串」那种会漏注释、也会被改名绕过的弱判据。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TEAM_TEMPLATES } from '../OnboardingWizard';

/** 会让员工「从第一天起就派不动」的 provider / 模型字面量黑名单。 */
const FORBIDDEN_LITERALS = [
  'anthropic',
  'openai',
  'claude-3-opus',
  'claude-3-sonnet',
  'claude-3-haiku',
  'gpt-4o',
  'gpt-4o-mini',
];

/**
 * ⭐ **读源码的守卫必须先剥注释再匹配**（仓内反复踩过的坑：守卫恒绿 / 守卫误报）。
 *
 * 块注释 `/* … *\/` 与整行行注释 `// …` 都要剥掉 ⇒ 只剩**真正的代码**参与匹配。
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');
}

describe('plan 186 W2 · 首启向导模板不许钉死模型', () => {
  it('⭐ ① 模板成员上**不许**有 modelProvider / modelName 字段', () => {
    for (const [templateId, template] of Object.entries(TEAM_TEMPLATES)) {
      for (const member of template.members) {
        expect(
          Object.prototype.hasOwnProperty.call(member, 'modelProvider'),
          `${templateId} / ${member.name} 上还有 modelProvider 字段 ⇒ ` +
            '它会把一个可能不存在的模型钉死到这个员工身上',
        ).toBe(false);
        expect(
          Object.prototype.hasOwnProperty.call(member, 'modelName'),
          `${templateId} / ${member.name} 上还有 modelName 字段 ⇒ 同上`,
        ).toBe(false);
      }
    }
  });

  it('⭐ ② 模板里**不许**出现任何 provider / 模型的字面量', () => {
    for (const [templateId, template] of Object.entries(TEAM_TEMPLATES)) {
      const text = JSON.stringify(template);
      for (const literal of FORBIDDEN_LITERALS) {
        expect(
          text.toLowerCase().includes(literal.toLowerCase()),
          `${templateId} 模板里出现了 "${literal}" ⇒ 该模型在用户本机的目录里未必存在 ⇒ ` +
            '员工会被钉死在「Pinned model not found」上（真机事故：anthropic/claude-3-opus）',
        ).toBe(false);
      }
    }
  });

  it('⭐ ③ 建员工的调用里**不许**再传模板的模型字段', () => {
    // 源码级守卫：防止有人把 `member.modelProvider` / `member.modelName` 加回 payload。
    const src = readFileSync(resolve(__dirname, '../OnboardingWizard.tsx'), 'utf-8');
    const start = src.indexOf('createEmployee({');
    expect(start).toBeGreaterThan(-1);
    // ⭐ 剥掉注释再匹配 ⇒ 注释里提到「modelProvider」不算违规（否则守卫会误报）。
    const createBlock = stripComments(src.slice(start, start + 2000));
    expect(createBlock).toContain('createEmployee({');
    expect(
      /\bmodelProvider\s*:/.test(createBlock),
      'createEmployee 的 payload 里又出现了 modelProvider ⇒ 模板字段被加回来了',
    ).toBe(false);
    expect(
      /\bmodelName\s*:/.test(createBlock),
      'createEmployee 的 payload 里又出现了 modelName ⇒ 模板字段被加回来了',
    ).toBe(false);
  });

  it('④ 模板本身仍然是完整的一套团队（别为了修 bug 把人删了）', () => {
    const ids = Object.keys(TEAM_TEMPLATES);
    expect(ids).toContain('live');
    expect(ids).toContain('dev');
    for (const template of Object.values(TEAM_TEMPLATES)) {
      expect(template.members.length).toBeGreaterThan(0);
      for (const member of template.members) {
        expect(member.name.length).toBeGreaterThan(0);
        expect(member.systemPrompt && member.systemPrompt.length).toBeGreaterThan(0);
      }
    }
  });
});
