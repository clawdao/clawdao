/**
 * plan 076 W3 —— **数字员工族**（employee_*）的守卫。
 *
 * ⭐ 它守的是三个最容易做错的语义：
 * 1. **新建的默认值**：没传的普通字段存 **空串**，JSON 字段存 **"[]" / "{}"**
 *    （不是 NULL）⇒ 与 Rust 侧一致。
 * 2. **更新的合并**：没传 ⇒ 保留旧值；但
 *    - `is_fallback: false` 是**显式取值** ⇒ 必须生效（不能被旧值覆盖）
 *    - `toolAccess: ''`（空串）⇒ 算「没传」⇒ 保留旧值
 * 3. **命名**：接口 camelCase / 库里 snake_case。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  employeeCreate,
  employeeList,
  employeeGet,
  employeeUpdate,
  employeeDelete,
  employeeStart,
  employeeStop,
} from '../commands/employee';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

const baseInput = {
  name: '小王',
  role: 'dev',
  orgId: 'org-1',
  avatarType: '2d',
};

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-emp-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('employee 族', () => {
  test('⭐ create：没传的字段存空串 / "[]" / "{}"，status = created', () => {
    const emp = employeeCreate({ input: { ...baseInput } });
    expect(emp.status).toBe('created');
    expect(emp.title).toBe('');
    expect(emp.department).toBe('');
    expect(emp.avatarModelUrl).toBe('');
    expect(emp.capabilities).toEqual([]); // JSON 字段 ⇒ 空串 ⇒ 读回是 null？
    // ⭐ 库里存的是 "[]"（不是 NULL）⇒ 读回解析成 []。
    const row = getMainDb().prepare('SELECT * FROM employees WHERE id = ?').get(emp.id) as any;
    expect(row.capabilities).toBe('[]');
    expect(row.avatar_params).toBe('{}');
    expect(row.tags).toBe('[]');
    expect(row.title).toBe('');
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/); // RFC3339
  });

  test('⭐ 接口字段是 camelCase（权威来源：shared-types 的 Employee）', () => {
    const emp = employeeCreate({ input: { ...baseInput } });
    expect(emp).toHaveProperty('orgId');
    expect(emp).toHaveProperty('avatarType');
    expect(emp).toHaveProperty('avatarModelUrl');
    expect(emp).toHaveProperty('systemPrompt');
    expect(emp).toHaveProperty('createdAt');
    expect(emp).not.toHaveProperty('org_id');
    expect(emp).not.toHaveProperty('avatar_type');
    expect(emp).not.toHaveProperty('created_at');
  });

  test('⭐ create：默认模型绑定 = 跟随 CEO（两列空串、不存快照）', () => {
    const emp = employeeCreate({ input: { ...baseInput } });
    const row = getMainDb().prepare('SELECT * FROM employees WHERE id = ?').get(emp.id) as any;
    expect(row.model_provider).toBe('');
    expect(row.model_name).toBe('');
    expect(emp.modelProvider).toBe('');
    expect(emp.modelName).toBe('');
  });

  test('⭐ create：「有模型名、没引擎」的半吊子 pin ⇒ 模型名也清掉', () => {
    const emp = employeeCreate({
      input: { ...baseInput, modelProvider: '', modelName: 'gpt-4o' },
    });
    const row = getMainDb().prepare('SELECT * FROM employees WHERE id = ?').get(emp.id) as any;
    expect(row.model_provider).toBe('');
    expect(row.model_name).toBe('');
  });

  test('create：显式指定了引擎 ⇒ 两列都落库（用户主动钉模型）', () => {
    const emp = employeeCreate({
      input: { ...baseInput, modelProvider: 'aliyun', modelName: 'qwen4-max' },
    });
    const row = getMainDb().prepare('SELECT * FROM employees WHERE id = ?').get(emp.id) as any;
    expect(row.model_provider).toBe('aliyun');
    expect(row.model_name).toBe('qwen4-max');
  });

  test('list / get', () => {
    employeeCreate({ input: { ...baseInput, name: 'A' } });
    employeeCreate({ input: { ...baseInput, name: 'B' } });
    expect(employeeList({ orgId: 'org-1' }).length).toBe(2);
    expect(employeeList({ orgId: 'other' }).length).toBe(0);
    expect(employeeGet({ id: employeeList({ orgId: 'org-1' })[0].id }).name).toBeTruthy();
    expect(() => employeeGet({ id: 'nope' })).toThrow('Employee not found');
  });

  test('⭐ update：没传的字段保留旧值', () => {
    const created = employeeCreate({
      input: { ...baseInput, title: '架构师', systemPrompt: '你是架构师' },
    });
    const updated = employeeUpdate({ input: { id: created.id, name: '小王改' } });
    expect(updated.name).toBe('小王改');
    expect(updated.title).toBe('架构师');
    expect(updated.systemPrompt).toBe('你是架构师');
    expect(updated.role).toBe('dev');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt).not.toBe(created.updatedAt);
  });

  test('⭐ update：is_fallback=false 是显式取值（不能被旧值覆盖）', () => {
    const created = employeeCreate({ input: { ...baseInput, isFallback: true } });
    expect(employeeGet({ id: created.id }).isFallback).toBe(true);
    const updated = employeeUpdate({ input: { id: created.id, isFallback: false } });
    expect(updated.isFallback).toBe(false);
    // 不传 ⇒ 保留
    const again = employeeUpdate({ input: { id: created.id, name: 'x' } });
    expect(again.isFallback).toBe(false);
  });

  test('⭐ update：toolAccess 传空串 ⇒ 算「没传」⇒ 保留旧值', () => {
    const created = employeeCreate({ input: { ...baseInput, toolAccess: 'readonly' } });
    expect(employeeGet({ id: created.id }).toolAccess).toBe('readonly');
    const updated = employeeUpdate({ input: { id: created.id, toolAccess: '' } });
    expect(updated.toolAccess).toBe('readonly');
  });

  test('⭐ update：can_delegate / can_escalate 同理', () => {
    const created = employeeCreate({ input: { ...baseInput, canDelegate: true } });
    expect(employeeGet({ id: created.id }).canDelegate).toBe(true);
    expect(employeeUpdate({ input: { id: created.id, canDelegate: false } }).canDelegate).toBe(false);
  });

  test('update：找不到 ⇒ 报错', () => {
    expect(() => employeeUpdate({ input: { id: 'nope', name: 'x' } })).toThrow('Employee not found');
  });

  test('delete：删掉 + 连带清理 org_members / turns', () => {
    const created = employeeCreate({ input: { ...baseInput } });
    getMainDb()
      .prepare(
        "INSERT INTO org_members (id, org_id, employee_id, role, joined_at) VALUES ('om1', 'org-1', ?, 'member', '2026-01-01')",
      )
      .run(created.id);
    getMainDb()
      .prepare(
        `INSERT INTO turns (id, employee_id, state, turn_id, attempts, created_at, updated_at)
         VALUES ('t1', ?, 'done', 'tn1', 0, '2026-01-01', '2026-01-01')`,
      )
      .run(created.id);

    employeeDelete({ id: created.id });
    expect(employeeList({ orgId: 'org-1' }).length).toBe(0);
    const om = getMainDb().prepare('SELECT COUNT(*) AS n FROM org_members').get() as any;
    expect(om.n).toBe(0);
    const turns = getMainDb().prepare('SELECT COUNT(*) AS n FROM turns').get() as any;
    expect(turns.n).toBe(0);
  });

  test('delete：不存在的 ⇒ 报错', () => {
    expect(() => employeeDelete({ id: 'nope' })).toThrow(/not found/);
  });

  test('start / stop 改状态', () => {
    const created = employeeCreate({ input: { ...baseInput } });
    employeeStart({ id: created.id });
    expect(employeeGet({ id: created.id }).status).toBe('working');
    employeeStop({ id: created.id });
    expect(employeeGet({ id: created.id }).status).toBe('idle');
  });

  test('⭐ 删员工会把它从 stage 的 employee_ids 里摘掉', () => {
    const created = employeeCreate({ input: { ...baseInput } });
    getMainDb()
      .prepare(
        `INSERT INTO stages (id, stage_mode, employee_ids, employee_positions, created_at, updated_at)
         VALUES ('stg-1', 'single', ?, ?, '2026-01-01', '2026-01-01')`,
      )
      .run(JSON.stringify([created.id, 'emp1']), JSON.stringify({ [created.id]: { x: 1 }, emp1: { y: 2 } }));

    employeeDelete({ id: created.id });
    const stage = getMainDb().prepare('SELECT * FROM stages WHERE id = ?').get('stg-1') as any;
    // ⭐ 只摘掉**这个员工**的条目（Rust：`new_obj.remove(employee_id)`）
    expect(JSON.parse(stage.employee_ids)).toEqual(['emp1']);
    expect(JSON.parse(stage.employee_positions)).toEqual({ emp1: { y: 2 } });
  });
});
