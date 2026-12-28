/**
 * 市场落地（employee / template）单测
 *
 * v1.0.32 / plan 069
 *
 * 验证三件容易出事的事：
 * 1. 坏正文**不会**把人画布/员工列表清空（先校验后落地）
 * 2. 协作关系的端点必须是**这次真建出来**的员工，不能拿脏 id 去连
 * 3. 中途失败**不整批回滚**，且结果里说清「建成几个、漏了什么」
 */

import { describe, it, expect, vi } from 'vitest';
import {
  readPresets,
  importEmployeeTemplateSnapshot,
} from '../employeeImport';
import { installOrgTemplate, orgNodeToEmployeeInput } from '../orgImport';
import { buildOrgTemplateSnapshot, buildEmployeeTemplateSnapshot } from '../marketplaceTransfer';

const nodes = [
  { id: 'n1', position: { x: 0, y: 0 }, data: { name: 'Alex', roleTitle: '架构师', roleGoal: '定技术方案' } },
  { id: 'n2', position: { x: 100, y: 0 }, data: { name: 'Mia', roleTitle: '工程师' } },
  { id: 'n3', position: { x: 200, y: 0 }, data: { name: 'Tom', roleTitle: '测试' } },
];
const edges = [
  { id: 'e1', source: 'n1', target: 'n2', type: 'hierarchy' },
  { id: 'e2', source: 'n1', target: 'n3', type: 'hierarchy' },
];

describe('readPresets', () => {
  it('类型不符直接拒', () => {
    const snap = buildOrgTemplateSnapshot({ nodes, edges });
    expect(readPresets(snap).problems[0]).toContain('不是数字员工');
  });

  it('空数组被拒（否则会以「建成 0 个」糊弄过去）', () => {
    const snap = buildEmployeeTemplateSnapshot({ presets: [{ name: 'a' }] });
    const tampered = { ...snap, payload: { ...(snap.payload as any), presets: [] } };
    expect(readPresets(tampered).problems[0]).toContain('没有任何员工模板');
  });
});

describe('员工模板落地', () => {
  it('逐个建成并计数', async () => {
    const snap = buildEmployeeTemplateSnapshot({
      presets: [{ name: '架构师', roleTitle: '架构' }, { name: '工程师' }],
    });
    const createEmployee = vi.fn().mockResolvedValue({ id: 'x' });
    const r = await importEmployeeTemplateSnapshot(snap, '我的模板', {
      createEmployee,
      orgId: 'org-1',
    });
    expect(r.ok).toBe(true);
    expect(createEmployee).toHaveBeenCalledTimes(2);
    if (r.ok) expect(r.created).toBe(2);
  });

  it('orgId 缺失时明确拒绝，不建孤儿员工', async () => {
    const snap = buildEmployeeTemplateSnapshot({ presets: [{ name: 'a' }] });
    const createEmployee = vi.fn();
    const r = await importEmployeeTemplateSnapshot(snap, 'x', {
      createEmployee,
      orgId: '',
    });
    expect(r.ok).toBe(false);
    expect(createEmployee).not.toHaveBeenCalled();
  });

  it('部分失败时不整批回滚，并说清漏了什么', async () => {
    const snap = buildEmployeeTemplateSnapshot({
      presets: [{ name: '好员工' }, { name: '坏员工' }],
    });
    const createEmployee = vi
      .fn()
      .mockResolvedValueOnce({ id: '1' })
      .mockRejectedValueOnce(new Error('库满了'));
    const r = await importEmployeeTemplateSnapshot(snap, 'x', {
      createEmployee,
      orgId: 'org-1',
    });
    expect(r.ok).toBe(true);
    expect(r.message).toContain('库满了');
  });

  it('全军覆没时 ok=false，而不是报「已建成 0 个」', async () => {
    const snap = buildEmployeeTemplateSnapshot({ presets: [{ name: 'a' }] });
    const createEmployee = vi.fn().mockRejectedValue(new Error('挂了'));
    const r = await importEmployeeTemplateSnapshot(snap, 'x', {
      createEmployee,
      orgId: 'org-1',
    });
    expect(r.ok).toBe(false);
  });
});

describe('组织模板：节点 → 员工输入', () => {
  it('roleGoal 折叠进 systemPrompt（CreateEmployeeInput 没有独立字段）', () => {
    const input = orgNodeToEmployeeInput(
      'n1',
      { name: 'Alex', roleTitle: '架构师', roleGoal: '定方案', systemPrompt: '你是架构师' },
      'org-1',
    );
    expect(input.systemPrompt).toContain('你是架构师');
    expect(input.systemPrompt).toContain('定方案');
  });

  it('无 name 时给兜底名，不落一个空名字', () => {
    const input = orgNodeToEmployeeInput('n7', {}, 'org-1');
    expect(input.name).toBe('成员-n7');
  });
});

describe('组织模板落地', () => {
  it('建 3 员工 + 2 条边', async () => {
    const snap = buildOrgTemplateSnapshot({ nodes, edges, name: 'AI 开发团队' });
    let n = 0;
    const createEmployee = vi.fn().mockImplementation(async () => ({ id: `emp-${++n}` }));
    const createOrgEdge = vi.fn().mockResolvedValue({});
    const r = await installOrgTemplate(snap, 'AI 开发团队', {
      createEmployee,
      createOrgEdge,
      orgId: 'org-1',
    });
    expect(r.ok).toBe(true);
    expect(r.createdEmployees).toBe(3);
    expect(r.createdEdges).toBe(2);
    // 边连的是**新建出来的** id，不是 snapshot 里的 n1/n2
    expect(createOrgEdge).toHaveBeenCalledWith(
      expect.objectContaining({ sourceEmployeeId: 'emp-1', targetEmployeeId: 'emp-2' }),
    );
  });

  it('成员建失败 ⇒ 指向它的边自动跳过，不拿脏 id 去连', async () => {
    const snap = buildOrgTemplateSnapshot({ nodes, edges });
    let n = 0;
    const createEmployee = vi.fn().mockImplementation(async () => {
      n += 1;
      if (n === 2) throw new Error('建 Mia 失败'); // n2 建不出来
      return { id: `emp-${n}` };
    });
    const createOrgEdge = vi.fn().mockResolvedValue({});
    const r = await installOrgTemplate(snap, 'x', {
      createEmployee,
      createOrgEdge,
      orgId: 'org-1',
    });
    expect(r.ok).toBe(true);
    expect(r.createdEmployees).toBe(2);
    expect(r.createdEdges).toBe(1); // e1 断了，e2 保留
    expect(r.message).toContain('没连上');
    // 断掉的边不能出现在 createOrgEdge 的参数里
    for (const call of createOrgEdge.mock.calls) {
      expect(call[0].sourceEmployeeId).not.toBeUndefined();
      expect(call[0].sourceEmployeeId).toMatch(/^emp-/);
    }
  });

  it('坏正文 → 一条消息说完第一个问题，且不建任何员工', async () => {
    const createEmployee = vi.fn();
    const createOrgEdge = vi.fn();
    const r = await installOrgTemplate(
      { snapshotVersion: '1.0', assetType: 'template', payload: { nodes: [], edges: [] } },
      '空团队',
      { createEmployee, createOrgEdge, orgId: 'org-1' },
    );
    expect(r.ok).toBe(false);
    expect(createEmployee).not.toHaveBeenCalled();
    expect(createOrgEdge).not.toHaveBeenCalled();
  });

  it('orgId 缺失时不建员工', async () => {
    const snap = buildOrgTemplateSnapshot({ nodes, edges });
    const createEmployee = vi.fn();
    const r = await installOrgTemplate(snap, 'x', {
      createEmployee,
      createOrgEdge: vi.fn(),
      orgId: '',
    });
    expect(r.ok).toBe(false);
    expect(createEmployee).not.toHaveBeenCalled();
  });
});