/**
 * plan 076 W3 —— **模板族**（agent_preset_*）与 **gpu_vram_info** 的守卫。
 *
 * ⭐ 盯的是三件容易做错的：
 * 1. `skills`/`tools`/`mcpServers` 在**接口上是数组**、在**库里是 JSON 字符串**
 *    （**空串 ⇒ null**、解析失败 ⇒ null）。
 * 2. `list` 的**排序分两种**：给了 category ⇒ `created_at ASC`；
 *    没给 ⇒ `is_built_in DESC, created_at ASC`（内置模板排前面）。
 * 3. 更新时**数组类字段**传了新的就用新的、没传就保留旧的（Rust 的 `.or(existing)`）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import {
  agentPresetCreate,
  agentPresetList,
  agentPresetGet,
  agentPresetUpdate,
  agentPresetDelete,
  gpuVramInfo,
} from '../commands/agent-preset';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

const baseInput = {
  name: '销售机器人',
  category: 'sales',
  icon: '💼',
  color: '#f00',
  isBuiltIn: false,
};

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-preset-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('模板族', () => {
  test('create → get → list → update → delete', () => {
    const created = agentPresetCreate({
      input: { ...baseInput, skills: ['a', 'b'], tools: ['t1'] },
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    // ⭐ 接口上 skills/tools 是**数组**
    expect(created.skills).toEqual(['a', 'b']);
    expect(created.tools).toEqual(['t1']);
    expect(created.mcpServers).toBeNull();
    // ⭐ 字段是 camelCase
    expect(created).toHaveProperty('isBuiltIn');
    expect(created).toHaveProperty('roleTitle');
    expect(created).toHaveProperty('createdAt');
    expect(created).not.toHaveProperty('is_built_in');
    expect(created).not.toHaveProperty('created_at');

    expect(agentPresetGet({ id: created.id }).name).toBe('销售机器人');
    expect(agentPresetList({}).length).toBe(1);
    expect(agentPresetList({ category: 'sales' }).length).toBe(1);
    expect(agentPresetList({ category: 'other' }).length).toBe(0);

    const updated = agentPresetUpdate({ input: { id: created.id, name: '改名' } });
    expect(updated.name).toBe('改名');
    // ⭐ 没传的字段保留旧值
    expect(updated.skills).toEqual(['a', 'b']);
    expect(updated.category).toBe('sales');
    expect(updated.createdAt).toBe(created.createdAt);

    agentPresetDelete({ id: created.id });
    expect(agentPresetList({}).length).toBe(0);
  });

  test('⭐ list 不给 category ⇒ 内置模板排前面', () => {
    agentPresetCreate({ input: { ...baseInput, name: '自定义的', isBuiltIn: false } });
    agentPresetCreate({ input: { ...baseInput, name: '内置的', isBuiltIn: true } });
    const list = agentPresetList({});
    expect(list.length).toBe(2);
    expect(list[0].isBuiltIn).toBe(true); // 内置在前
    expect(list[1].isBuiltIn).toBe(false);
  });

  test('update：数组类字段传了新的就用新的', () => {
    const created = agentPresetCreate({ input: { ...baseInput, skills: ['a'] } });
    const updated = agentPresetUpdate({ input: { id: created.id, skills: ['x', 'y'] } });
    expect(updated.skills).toEqual(['x', 'y']);
  });

  test('get / update 不存在的 ⇒ 报错', () => {
    expect(() => agentPresetGet({ id: 'nope' })).toThrow('AgentPreset not found');
    expect(() => agentPresetUpdate({ input: { id: 'nope', name: 'x' } })).toThrow(
      'AgentPreset not found',
    );
  });

  test('缺 input ⇒ 报错（不静默造一条）', () => {
    expect(() => agentPresetCreate({})).toThrow(/missing field input/);
  });
});

describe('gpu_vram_info', () => {
  test('⭐ Rust 侧恒返回 null（v1 不做平台探测）⇒ 照搬', () => {
    expect(gpuVramInfo()).toBeNull();
  });
});
