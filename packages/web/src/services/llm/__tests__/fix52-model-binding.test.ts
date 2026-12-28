/**
 * fix-52 守卫 G1~G3 —— 员工模型 binding 的**单一真相**。
 *
 * 真机三种存量形态（2026-10-31）：
 *   · 列 = 条目 id（`api-llm-deepseek-…`，CEO 旧数据）
 *   · 列 = wire id（`deepseek` / `minimax-cn`，Lisa/Jason）
 *   · `extensions.provider` = 旧快照（kimi）—— 读侧**不许**再信它
 */
import { describe, expect, it } from 'vitest';
import { bindingToUi, bindingToWire } from '../employeeBinding';
import { employeeToCharacterCard, characterCardToUpdateInput } from '../../characterEmployee';
import type { ModelEntry } from '../catalog';
import type { Employee } from '@clawdao/shared-types';

const entries = [
  {
    id: 'entry-ds',
    name: 'DeepSeek',
    providerId: 'deepseek',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['deepseek-flash', 'deepseek-chat'],
    defaultModel: 'deepseek-flash',
  },
  {
    id: 'entry-mm',
    name: 'MiniMax (CN)',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['MiniMax-M3.1-Flash'],
  },
  {
    id: 'entry-kimi',
    name: 'Kimi Coding',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['k3-256k'],
  },
  {
    // 自定义显示名（非 ASCII）—— 归一化会变成空串，必须靠显式 providerId 匹配
    id: 'entry-official',
    name: '亿检链官方算力',
    providerId: 'ddn-official',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['official-chat'],
  },
] as unknown as ModelEntry[];

function makeEmployee(over: Partial<Employee>): Employee {
  return {
    id: 'lisa',
    name: 'Lisa',
    role: 'member',
    orgId: 'org-1',
    createdAt: '',
    updatedAt: '',
    ...over,
  } as unknown as Employee;
}

describe('G1 bindingToWire —— 写入只产生 wire id', () => {
  it('条目 id + 空模型 ⇒ 该条目的 wire id + 默认模型', () => {
    expect(bindingToWire({ engineId: 'entry-ds' }, entries)).toEqual({
      providerId: 'deepseek',
      modelName: 'deepseek-flash',
    });
  });

  it('已经是 wire id 也能解析（存量数据）', () => {
    expect(bindingToWire({ engineId: 'deepseek', model: 'deepseek-chat' }, entries)).toEqual({
      providerId: 'deepseek',
      modelName: 'deepseek-chat',
    });
  });

  it('跟随 CEO（无引擎）⇒ null（库里两列都空）', () => {
    expect(bindingToWire({ temperature: 0.7 }, entries)).toBeNull();
    expect(bindingToWire(undefined, entries)).toBeNull();
  });

  it('悬空引擎 ⇒ null（由 UI 报「引擎已删除」，不猜一个别的）', () => {
    expect(bindingToWire({ engineId: 'api-llm-gone-1' }, entries)).toBeNull();
  });

  it('`characterCardToUpdateInput` 落库的是 wire id（不是条目 id）', () => {
    const card = {
      id: 'lisa',
      name: 'Lisa',
      role: 'member' as const,
      systemPrompt: '',
      provider: { engineId: 'entry-mm' },
    } as any;
    const input = characterCardToUpdateInput(card, undefined, entries);
    expect(input.modelProvider).toBe('minimax-cn');
    expect(input.modelName).toBe('MiniMax-M3.1-Flash');
    // 快照里不再携带 binding
    const ext = (input.extensions as any)?.provider;
    expect(ext?.engineId).toBeUndefined();
    expect(ext?.model).toBeUndefined();
  });
});

describe('G2/G3 读侧 —— 列赢快照，回显认得三种形态', () => {
  it('列=wire id、快照=kimi ⇒ 投影出列的值（不是 kimi）', () => {
    const emp = makeEmployee({
      modelProvider: 'deepseek',
      modelName: 'deepseek-flash',
      extensions: { provider: { engineId: 'entry-kimi', model: 'k3-256k' } } as any,
    });
    const card = employeeToCharacterCard(emp);
    expect(card.provider?.engineId).toBe('deepseek');
    expect(card.provider?.model).toBe('deepseek-flash');
  });

  it('列=条目 id（旧数据）⇒ 回显能映射到条目', () => {
    const ui = bindingToUi({ modelProvider: 'entry-ds', modelName: 'deepseek-flash' }, entries);
    expect(ui.entryId).toBe('entry-ds');
    expect(ui.dangling).toBeFalsy();
  });

  it('列=自定义条目的 wire id（非 ASCII 显示名）⇒ 靠显式 providerId 命中', () => {
    const ui = bindingToUi({ modelProvider: 'ddn-official', modelName: 'official-chat' }, entries);
    expect(ui.entryId).toBe('entry-official');
    expect(ui.dangling).toBeFalsy();
  });

  it('列=wire id ⇒ 回显映射到条目（下拉不会掉成第一项）', () => {
    const ui = bindingToUi({ modelProvider: 'minimax-cn', modelName: '' }, entries);
    expect(ui.entryId).toBe('entry-mm');
    expect(ui.modelName).toBe('MiniMax-M3.1-Flash');
  });

  it('引擎已删除 ⇒ dangling，且保留原引用（不许显示成「跟随 CEO」）', () => {
    const ui = bindingToUi({ modelProvider: 'api-llm-gone-1', modelName: 'x' }, entries);
    expect(ui.dangling).toBe(true);
    expect(ui.rawRef).toBe('api-llm-gone-1');
  });

  it('列全空但快照有 binding（旧员工）⇒ 兼容一次', () => {
    const emp = makeEmployee({
      modelProvider: null,
      modelName: null,
      extensions: { provider: { engineId: 'entry-kimi', model: 'k3-256k' } } as any,
    });
    const card = employeeToCharacterCard(emp);
    expect(card.provider?.engineId).toBe('entry-kimi');
  });
});
