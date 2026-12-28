/**
 * sigmaGraphModel.test.ts —— kg_graph → graphology 映射的**纯函数测试**（2026-12-06）。
 *
 * 渲染组件 `SpaceGraphCanvas` 依赖 WebGL，jsdom 跑不了 ⇒ sigma 渲染层的全部行为契约
 * 都由这里守住（继承自旧 `graphLayout.test.ts` 的守则 + 新增 shape / layer / path 契约）：
 *
 * 1. 节点属性齐全：label / path / kind / size（按度数）/ color（按 kind 与孤立）；
 * 2. ⭐ **记忆节点 shape = square，文件 = circle**（这是"方块=记忆"视觉语义的落点）；
 * 3. 边：显式链接（wiki/md）亮色，记忆引用 / 派生边暗淡（v4 无按边虚线层，用颜色编码）；
 * 4. **自环不进图**、两端不在节点集的边**跳过**（与旧布局同一条规矩，不报错）；
 * 5. **确定性**：同一份输入永远得到同样的初始坐标（不许 Math.random）；
 * 6. 退化输入：空图、单节点不出 NaN。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { buildSigmaGraph, KG_GRAPH_COLORS } from '../sigmaGraphModel';
import type { KgEdge, KgNode } from '../spaceKg';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

function node(over: Partial<KgNode> = {}): KgNode {
  return {
    id: 'file:a.md',
    kind: 'file',
    label: 'a.md',
    path: 'a.md',
    inDegree: 0,
    outDegree: 0,
    orphan: false,
    props: {},
    ...over,
  };
}

function edge(over: Partial<KgEdge> = {}): KgEdge {
  return {
    id: 'e1',
    from: 'file:a.md',
    to: 'file:b.md',
    relation: 'wiki',
    weight: 1,
    ...over,
  };
}

/** #rrggbb 的感知亮度（用于断言"显式链接比派生边亮"）。 */
function lumaOf(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('buildSigmaGraph —— 节点属性', () => {
  it('节点属性齐全：label / path / kind / 尺寸按度数', () => {
    const g = buildSigmaGraph(
      [node({ inDegree: 9, outDegree: 7 }), node({ id: 'file:b.md', path: 'b.md' })],
      [edge()],
    );
    const a = g.getNodeAttributes('file:a.md');
    expect(a.label).toBe('a.md');
    expect(a.path).toBe('a.md');
    expect(a.kind).toBe('file');
    expect(a.size).toBeGreaterThan(g.getNodeAttributes('file:b.md').size);
  });

  it('⭐ 文件 = circle，记忆 = square；颜色按 kind 区分', () => {
    const g = buildSigmaGraph(
      [
        node(),
        node({
          id: 'memory:m1',
          kind: 'memory',
          label: '记忆',
          path: null,
        }),
      ],
      [],
    );
    expect(g.getNodeAttribute('file:a.md', 'shape')).toBe('circle');
    expect(g.getNodeAttribute('file:a.md', 'color')).toBe(KG_GRAPH_COLORS.file);
    expect(g.getNodeAttribute('memory:m1', 'shape')).toBe('square');
    expect(g.getNodeAttribute('memory:m1', 'color')).toBe(KG_GRAPH_COLORS.memory);
    // 记忆节点的 path 恒为 null —— 点不开的判据一路带到渲染层
    expect(g.getNodeAttribute('memory:m1', 'path')).toBeNull();
  });

  it('孤立节点用中性灰', () => {
    const g = buildSigmaGraph([node({ orphan: true })], []);
    expect(g.getNodeAttribute('file:a.md', 'color')).toBe(KG_GRAPH_COLORS.orphan);
  });
});

describe('buildSigmaGraph —— 边的处理', () => {
  it('⭐ 显式链接亮色，记忆引用 / 派生边各按来源着色（颜色编码替代旧 dash 语义）', () => {
    const g = buildSigmaGraph(
      [
        node(),
        node({ id: 'file:b.md', path: 'b.md' }),
        node({ id: 'file:c.md', path: 'c.md' }),
        node({ id: 'file:d.md', path: 'd.md' }),
      ],
      [
        edge(),
        edge({ id: 'e3', from: 'file:b.md', to: 'file:c.md', relation: 'memory-source' }),
        edge({ id: 'e4', from: 'file:b.md', to: 'file:d.md', relation: 'directory' }),
      ],
    );
    const wikiColor = g.getEdgeAttribute(g.edge('file:a.md', 'file:b.md'), 'color');
    expect(wikiColor).toBe(KG_GRAPH_COLORS.edgeWiki);
    expect(g.getEdgeAttribute(g.edge('file:b.md', 'file:c.md'), 'color')).toBe(
      KG_GRAPH_COLORS.edgeMemory,
    );
    const derivedColor = g.getEdgeAttribute(g.edge('file:b.md', 'file:d.md'), 'color');
    expect(derivedColor).toBe(KG_GRAPH_COLORS.edgeDerived);
    // 亮暗差异要肉眼可辨：显式链接（indigo 系）必须比派生边（slate 系）亮
    expect(lumaOf(wikiColor)).toBeGreaterThan(lumaOf(derivedColor));
  });

  it('⭐ 自环不进图；两端不在节点集的边跳过（不报错）', () => {
    const g = buildSigmaGraph(
      [node()],
      [
        edge({ id: 'self', from: 'file:a.md', to: 'file:a.md' }),
        edge({ id: 'dangling', from: 'file:a.md', to: 'file:ghost.md' }),
      ],
    );
    expect(g.order).toBe(1);
    expect(g.size).toBe(0);
  });

  it('同一对节点只保留一条边（multi: false）', () => {
    const g = buildSigmaGraph(
      [node(), node({ id: 'file:b.md', path: 'b.md' })],
      [edge(), edge({ id: 'dup', relation: 'md' })],
    );
    expect(g.size).toBe(1);
  });
});

describe('buildSigmaGraph —— 确定性与退化输入', () => {
  it('⭐ 同一份输入永远得到同一张图（不许 Math.random）', () => {
    const nodes = Array.from({ length: 8 }, (_, i) =>
      node({ id: `file:f${i}.md`, path: `f${i}.md` }),
    );
    const first = buildSigmaGraph(nodes, [edge()]);
    const second = buildSigmaGraph(nodes, [edge()]);
    for (const id of first.nodes()) {
      const a = first.getNodeAttributes(id);
      const b = second.getNodeAttributes(id);
      expect(a.x).toBe(b.x);
      expect(a.y).toBe(b.y);
    }
  });

  it('空图 / 单节点不出 NaN', () => {
    expect(buildSigmaGraph([], []).order).toBe(0);
    const g = buildSigmaGraph([node()], []);
    expect(Number.isFinite(g.getNodeAttribute('file:a.md', 'x'))).toBe(true);
    expect(Number.isFinite(g.getNodeAttribute('file:a.md', 'y'))).toBe(true);
  });
});

describe('sigmaGraphModel —— 源码守卫', () => {
  it('⭐ 映射必须确定性：禁止 Math.random', () => {
    const src = stripSourceComments(
      readFileSync(path.join(__dirname, '../sigmaGraphModel.ts'), 'utf8'),
    );
    expect(src).not.toContain('Math.random');
  });
});
