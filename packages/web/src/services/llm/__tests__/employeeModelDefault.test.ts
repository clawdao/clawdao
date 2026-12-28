/**
 * 新建员工**默认跟随 CEO** 的守卫（用户 2026-12-27 截图批注）。
 *
 * 语义（唯一真值：`employeeBinding.ts`）：
 *   employees.model_provider / model_name 两列**都空** = 跟随 CEO
 *   （不存快照，每次调用读 CEO 当前模型）。
 *
 * 守的是一条线：**所有新建 / 模板 / 复制入口的默认值 = 跟随 CEO**，
 * 而不是把源员工 / 模板里的旧 provider 快照悄悄带进新员工。
 */

import { describe, it, expect } from 'vitest';
import type { Employee } from '@clawdao/shared-types';
import {
  FOLLOW_CEO_MODEL_BINDING,
  withFollowCeoModelDefault,
} from '../employeeBinding';
import { deriveEmployeeInput } from '../../../employees/duplicate';
import { applyTemplate } from '../../../employees/employee-registry';

const pinnedEmployee = {
  id: 'emp-1',
  name: '整理员',
  role: 'member',
  orgId: 'org-1',
  status: 'active',
  avatarType: 'none',
  capabilities: [],
  knowledgeBaseIds: [],
  channels: [],
  modelProvider: 'ollama',
  modelName: 'qwen3.5:latest',
} as unknown as Employee;

describe('FOLLOW_CEO_MODEL_BINDING —— 默认值的唯一真值', () => {
  it('两列都是空串（不存模型快照）', () => {
    expect(FOLLOW_CEO_MODEL_BINDING).toEqual({ modelProvider: '', modelName: '' });
  });
});

describe('withFollowCeoModelDefault —— 创建输入归一', () => {
  it('没指定引擎 ⇒ 两列都写空串（跟随 CEO）', () => {
    const out = withFollowCeoModelDefault({ name: 'A' });
    expect(out.modelProvider).toBe('');
    expect(out.modelName).toBe('');
  });

  it('清掉「有模型名、没引擎」的半吊子 pin', () => {
    const out = withFollowCeoModelDefault({ modelProvider: '', modelName: 'gpt-4o' });
    expect(out.modelProvider).toBe('');
    expect(out.modelName).toBe('');
  });

  it('全空白的 provider 也算「没指定」', () => {
    const out = withFollowCeoModelDefault({ modelProvider: '   ', modelName: 'x' });
    expect(out.modelProvider).toBe('');
    expect(out.modelName).toBe('');
  });

  it('显式指定了引擎 ⇒ 原样保留（用户/模板的主动选择）', () => {
    const out = withFollowCeoModelDefault({ modelProvider: 'ollama', modelName: 'qwen3.5' });
    expect(out.modelProvider).toBe('ollama');
    expect(out.modelName).toBe('qwen3.5');
  });

  it('不修改入参（纯函数）', () => {
    const input = { modelProvider: '', modelName: 'stale' };
    withFollowCeoModelDefault(input);
    expect(input).toEqual({ modelProvider: '', modelName: 'stale' });
  });

  it('没有非空 provider 的所有形态 ⇒ 结果恒为跟随 CEO', () => {
    for (const provider of ['', '  ', null, undefined] as const) {
      const out = withFollowCeoModelDefault({ modelProvider: provider, modelName: 'gpt-4o' });
      expect(out.modelProvider).toBe('');
      expect(out.modelName).toBe('');
    }
  });
});

describe('新建入口的默认值 = 跟随 CEO', () => {
  it('复制员工（基于已有员工初始化）不继承源员工的模型绑定', () => {
    const derived = deriveEmployeeInput(pinnedEmployee);
    expect(derived.modelProvider).toBe('');
    expect(derived.modelName).toBe('');
  });

  it('复制的其它字段仍然照抄（只改模型归属）', () => {
    const derived = deriveEmployeeInput(pinnedEmployee, { name: '整理员 2' });
    expect(derived.name).toBe('整理员 2');
    expect(derived.systemPrompt).toBe(pinnedEmployee.systemPrompt);
  });

  it('复制时显式在 overrides 里钉模型 ⇒ 尊重显式选择', () => {
    const derived = deriveEmployeeInput(pinnedEmployee, {
      modelProvider: 'aliyun',
      modelName: 'qwen4-max',
    });
    expect(derived.modelProvider).toBe('aliyun');
    expect(derived.modelName).toBe('qwen4-max');
  });

  it('内置模板建员工 ⇒ 跟随 CEO', () => {
    const input = applyTemplate('operator', '数据分析', 'org-1');
    expect(input).not.toBeNull();
    expect(input!.modelProvider).toBe('');
    expect(input!.modelName).toBe('');
  });
});
