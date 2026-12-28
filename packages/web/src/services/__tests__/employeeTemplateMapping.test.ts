/**
 * employeeTemplateMapping.test.ts — 模板 ⇄ 员工映射的守卫
 *
 * v1.0.33 / plan 052 §0.2.4（B-8）
 *
 * ⚠️ 这条测试存在的理由：映射实现**曾经有两份**，且已经漂移 ——
 * `EmployeeTemplatePanel` 的私有副本漏传 `systemPrompt`，
 * 而 `systemPrompt` 在 plan 052 §0.2.2 之后是一等公民
 * （CEO L1 语义匹配读它；丢了就派工失败，正是原始事故的形态）。
 *
 * 所以守卫必须钉**语义**（systemPrompt 必须被带过去），
 * 而不只是钉"函数存在"。
 */

import { describe, it, expect } from 'vitest';
import {
  presetToEmployeeInput,
  employeeToPreset,
} from '../employeeTemplateMapping';
import type { AgentPreset, Employee } from '@clawdao/shared-types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function makePreset(overrides: Partial<AgentPreset> = {}): AgentPreset {
  return {
    id: 'p1',
    name: '环境工程师',
    description: '负责装环境',
    category: 'general',
    roleTitle: '环境工程师',
    roleGoal: '让项目跑起来',
    roleBackstory: '专注开发环境',
    skills: ['installation'],
    tools: ['bash'],
    mcpServers: [],
    systemPrompt: '你负责装环境。必须先用 bash 实际执行，不要只给步骤。',
    isBuiltIn: true,
    createdAt: '2026-05-30T00:00:00Z',
    updatedAt: '2026-05-30T00:00:00Z',
    ...overrides,
  } as AgentPreset;
}

describe('presetToEmployeeInput — 模板落地为员工', () => {
  it('① ⭐ systemPrompt 必须被带过去（旧实现漏了它 ⇒ 人格预设静默丢失）', () => {
    const out = presetToEmployeeInput(makePreset(), 'org-1');
    expect(out.systemPrompt).toBe(
      '你负责装环境。必须先用 bash 实际执行，不要只给步骤。',
    );
  });

  it('② ⭐ 模板没有 systemPrompt 时不得凭空造一个（缺失就是缺失）', () => {
    const out = presetToEmployeeInput(
      makePreset({ systemPrompt: undefined as any }),
      'org-1',
    );
    expect(out.systemPrompt).toBeUndefined();
  });

  it('③ 基本字段映射正确', () => {
    const out = presetToEmployeeInput(makePreset(), 'org-42');
    expect(out.name).toBe('环境工程师');
    expect(out.orgId).toBe('org-42');
    expect(out.role).toBe('member');
    expect(out.roleTitle).toBe('环境工程师');
    expect(out.roleBackstory).toBe('专注开发环境');
    expect(out.icon).toBeUndefined(); // preset 没给
    expect(out.category).toBe('general');
  });

  it('④ capabilities / skills 兼容旧字段（defaultXxx ?? xxx）', () => {
    // 只有旧的 skills，没有 defaultCapabilities
    const out = presetToEmployeeInput(makePreset(), 'org-1');
    expect(out.capabilities).toEqual(['installation']);
    expect(out.skills).toEqual(['installation']);

    // 有新的 default* 字段时优先
    const out2 = presetToEmployeeInput(
      makePreset({
        defaultCapabilities: ['devops'],
        defaultSkills: ['devops', 'ci'],
      } as any),
      'org-1',
    );
    expect(out2.capabilities).toEqual(['devops']);
    expect(out2.skills).toEqual(['devops', 'ci']);
  });

  it('⑤ overrides 可覆盖任意字段（弹窗要能塞 is_fallback 等）', () => {
    const out = presetToEmployeeInput(makePreset(), 'org-1', {
      name: '改名了',
      isFallback: true,
      toolAccess: 'readwrite',
    });
    expect(out.name).toBe('改名了');
    expect(out.isFallback).toBe(true);
    expect(out.toolAccess).toBe('readwrite');
  });

  it('⑥ 不传 overrides 时不返回 undefined 键污染', () => {
    const out = presetToEmployeeInput(makePreset(), 'org-1');
    expect(Object.keys(out)).toContain('systemPrompt');
    // 这些是刻意不设的（有 DB 默认值），不该被塞成 undefined
    expect('isFallback' in out).toBe(false);
    expect('toolAccess' in out).toBe(false);
  });
});

describe('employeeToPreset — 员工导出为模板（反向白名单）', () => {
  const emp = {
    id: 'e1',
    name: '环境工程师',
    role: 'member',
    orgId: 'org-1',
    avatarType: 'none',
    status: 'created',
    systemPrompt: '你负责装环境',
    description: '装环境的',
    category: 'general',
    skills: ['installation'],
    tools: ['bash'],
    mcpServers: [],
    roleTitle: '环境工程师',
    createdAt: '2026-05-30T00:00:00Z',
    updatedAt: '2026-05-30T00:00:00Z',
  } as unknown as Employee;

  it('⑦ ⭐ 只映射模板 schema 的字段，不把实例属性带出去', () => {
    const out = employeeToPreset(emp);
    // 实例属性绝不能进模板（带出去会污染别人的库）
    expect('orgId' in out).toBe(false);
    expect('status' in out).toBe(false);
    expect('createdAt' in out).not.toBeUndefined(); // 模板自己有 createdAt 字段
    expect('avatarType' in out).toBe(false);
  });

  it('⑧ 员工 → 模板 → 员工，关键字段不丢', () => {
    const preset = employeeToPreset(emp);
    const back = presetToEmployeeInput(preset, 'org-1');
    expect(back.name).toBe(emp.name);
    expect(back.systemPrompt).toBe(emp.systemPrompt);
    expect(back.roleTitle).toBe(emp.roleTitle);
    expect(back.skills).toEqual(emp.skills);
    expect(back.description).toBe(emp.description);
  });

  it('⑨ category 缺失时兜到 general（不留 undefined 让市场渲染炸掉）', () => {
    const out = employeeToPreset({
      ...emp,
      category: undefined,
    } as unknown as Employee);
    expect(out.category).toBe('general');
  });
});

describe('兜底字段贯通（plan 052 B-6）—— 防「半接通」', () => {
  const read = (rel: string) =>
    readFileSync(resolve(__dirname, rel), 'utf-8');
  const CARD = read('../character.ts');
  const MAP = read('../characterEmployee.ts');

  it('⑪ ⭐⭐ CharacterCard 必须显式声明两个字段', () => {
    const start = CARD.indexOf('export interface CharacterCard');
    expect(start).toBeGreaterThan(-1);
    const block = CARD.slice(start, CARD.indexOf('\n}', start));
    expect(block).toMatch(/isFallback\?:/);
    expect(block).toMatch(/toolAccess\?:/);
  });

  it('⑫ ⭐⭐ employee → card 必须映射（否则 UI 永远显示默认值）', () => {
    const i = MAP.indexOf('export function employeeToCharacterCard');
    const block = MAP.slice(i, MAP.indexOf('export function', i + 10));
    expect(block).toMatch(/isFallback: emp\.isFallback/);
    expect(block).toMatch(/toolAccess: emp\.toolAccess/);
  });

  it('⑬ ⭐⭐ card → create/update 两条路都必须透传', () => {
    // ⚠️ Rust 的 update 是全字段覆盖 ⇒ 漏一条就是「UI 改了存不下去」
    const ci = MAP.indexOf('export function characterCardToCreateInput');
    const ui = MAP.indexOf('export function characterCardToUpdateInput');
    expect(ci).toBeGreaterThan(-1);
    expect(ui).toBeGreaterThan(-1);
    const create = MAP.slice(ci, ui);
    const update = MAP.slice(ui);
    expect(create).toMatch(/isFallback: card\.isFallback/);
    expect(create).toMatch(/toolAccess: card\.toolAccess/);
    expect(update, 'Update 侧漏了 isFallback ⇒ 保存时静默清空').toMatch(
      /isFallback: card\.isFallback/,
    );
    expect(update, 'Update 侧漏了 toolAccess ⇒ 权限被重置').toMatch(
      /toolAccess: card\.toolAccess/,
    );
  });

  it('⑭ ⭐ 两处都必须有默认值兜底（老数据没这两列时）', () => {
    const ui = MAP.indexOf('export function characterCardToUpdateInput');
    const update = MAP.slice(ui);
    expect(update).toMatch(/isFallback \?\? false/);
    expect(update).toMatch(/toolAccess \?\? 'readwrite'/);
  });
});
