/**
 * marketplaceTransfer 单测 —— 验证「导出到市场的」与「从市场装进来的」是同一份
 *
 * v1.0.32 / plan 069
 *
 * 重点不是覆盖率，是**挡住会让用户画布变空的那类坏数据**：
 * 历史上 handleFileImport 曾经 `if (data.nodes) setNodes(data.nodes)` 就完事，
 * 传个 `{a:1}` 也能过 —— 画布被清成空数组且一声不吭。
 * 市场资产是**别人做的**，比本地文件更不能想当然。
 */

import { describe, it, expect } from 'vitest';
import {
  ASSET_SPECS,
  MARKETPLACE_ASSET_TYPES,
  isMarketplaceAssetType,
  buildOrgTemplateSnapshot,
  validateOrgPayload,
  parseOrgTemplateSnapshot,
  buildEmployeeTemplateSnapshot,
  extractSnapshot,
} from '../marketplaceTransfer';

const okNodes = [
  {
    id: 'n1',
    position: { x: 0, y: 0 },
    data: { name: 'Alex', roleTitle: '架构师', level: 1 },
  },
  {
    id: 'n2',
    position: { x: 200, y: 100 },
    data: { name: 'Mia', roleTitle: '工程师', level: 2 },
  },
];
const okEdges = [
  { id: 'e1', source: 'n1', target: 'n2', type: 'hierarchy' },
];

describe('类型清单', () => {
  it('恰好 6 类，且不含 plugin', () => {
    expect([...MARKETPLACE_ASSET_TYPES].sort()).toEqual(
      ['app', 'employee', 'mcp', 'prompt', 'skill', 'template'].sort(),
    );
    expect(isMarketplaceAssetType('plugin')).toBe(false);
    expect(isMarketplaceAssetType('template')).toBe(true);
  });

  it('template 的动词是「导入」且语义是组织模板，不是提示词', () => {
    // 这条锁的是 2026-10-12 那次误删：template 曾被当成 prompt 的子类型。
    expect(ASSET_SPECS.template.label).toBe('组织模板');
    expect(ASSET_SPECS.template.verb).toBe('导入');
    expect(ASSET_SPECS.template.landsAt).toContain('协作');
    // 与 prompt 的落地位置必须不同 —— 否则就是同一个东西，不该是两个 tab
    expect(ASSET_SPECS.template.landsAt).not.toBe(ASSET_SPECS.prompt.landsAt);
  });

  it('6 类各有各的动词，没有两类同词', () => {
    const verbs = MARKETPLACE_ASSET_TYPES.map((t) => ASSET_SPECS[t].verb);
    // app 安装 / employee 应用 / skill 添加 / mcp 注册 / prompt 复制 / template 导入
    expect(new Set(verbs).size).toBe(verbs.length);
  });
});

describe('组织模板：校验', () => {
  it('合法载荷通过', () => {
    expect(validateOrgPayload({ nodes: okNodes, edges: okEdges })).toEqual([]);
  });

  it('空节点被拒 —— 一个成员都没有的组织不是组织', () => {
    const problems = validateOrgPayload({ nodes: [], edges: [] });
    expect(problems.join()).toContain('没有任何节点');
  });

  it('缺 nodes 字段直接拒（不抛）', () => {
    expect(validateOrgPayload({ a: 1 })[0]).toContain('缺少 nodes');
  });

  it('节点缺 position 被拒', () => {
    const problems = validateOrgPayload({
      nodes: [{ id: 'n1', data: {} }],
      edges: [],
    });
    expect(problems.join()).toContain('position');
  });

  it('边指向不存在的节点被拒 —— 否则装进来是一条断线', () => {
    const problems = validateOrgPayload({
      nodes: okNodes,
      edges: [{ id: 'e1', source: 'n1', target: 'ghost' }],
    });
    expect(problems.join()).toContain('终点不在节点里');
  });

  it('不认识的关系类型被拒', () => {
    const problems = validateOrgPayload({
      nodes: okNodes,
      edges: [{ id: 'e1', source: 'n1', target: 'n2', type: 'telepathy' }],
    });
    expect(problems.join()).toContain('不认识');
  });

  it('非对象载荷不炸', () => {
    expect(validateOrgPayload(null).length).toBeGreaterThan(0);
    expect(validateOrgPayload('x').length).toBeGreaterThan(0);
  });
});

describe('组织模板：往返一致（导出的能被自己装回来）', () => {
  it('build → parse 得到等价载荷', () => {
    const snap = buildOrgTemplateSnapshot({ nodes: okNodes, edges: okEdges, name: 'AI 开发团队' });
    expect(snap.assetType).toBe('template');
    const { payload, problems } = parseOrgTemplateSnapshot(snap);
    expect(problems).toEqual([]);
    expect(payload.nodes).toHaveLength(2);
    expect(payload.edges).toHaveLength(1);
    expect(payload.nodes[0].data.roleTitle).toBe('架构师');
    expect(payload.edges[0].type).toBe('hierarchy');
  });

  it('发布不完整的组织会当场抛错，不产出半成品', () => {
    expect(() => buildOrgTemplateSnapshot({ nodes: [], edges: [] })).toThrow();
  });

  it('类型不符的 snapshot 被明确拒绝，而不是当作组织模板硬解', () => {
    const { problems } = parseOrgTemplateSnapshot({
      snapshotVersion: '1.0',
      assetType: 'prompt',
      payload: {},
    });
    expect(problems[0]).toContain('不是组织模板');
  });
});

describe('员工模板 snapshot', () => {
  it('沿用 presetTransfer 的 bundle 形状', () => {
    const snap = buildEmployeeTemplateSnapshot({
      presets: [{ id: 'tpl-1' }],
      name: '我的员工模板',
    });
    const p = snap.payload as { kind: string; version: string; presets: unknown[] };
    expect(p.kind).toBe('employee-templates');
    expect(p.version).toBe('1.0');
    expect(p.presets).toHaveLength(1);
  });

  it('空模板集拒绝发布', () => {
    expect(() => buildEmployeeTemplateSnapshot({ presets: [] })).toThrow();
  });
});

describe('extractSnapshot', () => {
  it('内联 snapshot 正常取出', () => {
    const snap = buildOrgTemplateSnapshot({ nodes: okNodes, edges: okEdges });
    const { snapshot, problems } = extractSnapshot({ configSnapshot: snap });
    expect(problems).toEqual([]);
    expect(snapshot?.assetType).toBe('template');
  });

  it('只有 configUrl 时给出人话原因，而不是空 snapshot 硬解', () => {
    const { snapshot, problems } = extractSnapshot({ configUrl: 'https://cdn.x/config.json' });
    expect(snapshot).toBeNull();
    expect(problems.join()).toContain('configUrl');
  });

  it('既无 snapshot 也无 configUrl', () => {
    const { problems } = extractSnapshot({});
    expect(problems.join()).toContain('没有内容');
  });

  it('assetType 不在清单里（含 plugin）被拒', () => {
    const { problems } = extractSnapshot({
      configSnapshot: { snapshotVersion: '1.0', assetType: 'plugin', payload: {} },
    });
    expect(problems.join()).toContain('不认识');
  });
});