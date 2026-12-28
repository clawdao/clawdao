/**
 * services/space/sigmaGraphModel —— **kg_graph → graphology 图的唯一映射**（2026-12-06）。
 *
 * ## 它是什么
 *
 * plan 166 W2-2 的图谱渲染层从 SVG 换成 **sigma.js v4 + graphology** 后，
 * 这里是 kg_graph 数据（`spaceKg.ts` 唯一出口）与 graphology 图实例之间**唯一**的转换层：
 * 节点 / 边的展示属性（坐标、尺寸、颜色、形状、虚线层）**只在这里算一次**。
 *
 * ## 为什么映射逻辑放 services 而不是组件里
 *
 * sigma 渲染组件（`SpaceGraphCanvas.tsx`）依赖 WebGL，jsdom 里跑不起来；
 * 而映射是纯函数，放这里可以脱离 WebGL 单测 —— 「点节点要带 path」「自环不进图」
 * 这些契约由本模块的测试守住（coding-standards §11 重构前测试）。
 *
 * ## 继承自旧 `graphLayout.ts` 的两条硬约束（该模块已随 FA2 上位而退场）
 *
 * 1. **确定性**：初始位置按序号均分圆周，**完全不用 `Math.random`** ——
 *   FA2 本身对同样的初始位置和边序是确定性的，同一份数据永远得到同一张图。
 * 2. **不许出 NaN**：两点重合不影响（圆周初始位置天然互异）；n=1 时放原点。
 *
 * ## WebGL 的颜色是字面值
 *
 * sigma 在 WebGL 里画图元，吃不了 CSS 变量 ⇒ 色值在这里写成字面量，
 * 与 `index.css` 的 `--claude-accent (#6366f1)` / Tailwind `emerald-500 (#10b981)`
 * 对齐；改主题色时**这里要跟着改**。
 */

import Graph from 'graphology';
import type { KgEdge, KgNode } from './spaceKg';

/** 主题对齐色：文件 = accent(indigo)，记忆 = emerald，孤立/派生 = 中性灰系。
 *  ⚠️ v4 的边没有按边选虚线层的机制（layer 是静态图层声明）⇒ 显式 vs 派生的
 *  区分改用**颜色深浅**：显式链接亮（indigo/emerald），派生边暗淡（slate）。 */
export const KG_GRAPH_COLORS = {
  file: '#6366f1',
  memory: '#10b981',
  orphan: '#94a3b8',
  edgeWiki: '#818cf8',
  edgeMd: '#a5b4fc',
  edgeMemory: '#34d399',
  edgeDerived: '#64748b',
} as const;

export interface SigmaNodeAttrs {
  label: string;
  /** 文件节点才有：相对空间根的路径；记忆节点恒为 null。 */
  path: string | null;
  kind: 'file' | 'memory';
  orphan: boolean;
  size: number;
  color: string;
  /** v4 形状原语名：`circle`（文件） / `square`（记忆）。 */
  shape: 'circle' | 'square';
  x: number;
  y: number;
}

export interface SigmaEdgeAttrs {
  relation: string;
  color: string;
  size: number;
}

/** 节点尺寸：延续旧 radiusOf 的度数语义（4 + sqrt(度数) * 2.2，封顶 14）。 */
function sizeOf(node: KgNode): number {
  return Math.min(14, 4 + Math.sqrt(node.inDegree + node.outDegree) * 2.2);
}

function colorOf(node: KgNode): string {
  if (node.orphan) return KG_GRAPH_COLORS.orphan;
  return node.kind === 'memory' ? KG_GRAPH_COLORS.memory : KG_GRAPH_COLORS.file;
}

/** 显式链接亮色（indigo / emerald 系），记忆引用与派生边暗淡（slate）—— 一眼区分来源。 */
function edgeColorOf(relation: string): string {
  if (relation === 'wiki') return KG_GRAPH_COLORS.edgeWiki;
  if (relation === 'md') return KG_GRAPH_COLORS.edgeMd;
  if (relation.startsWith('memory-')) return KG_GRAPH_COLORS.edgeMemory;
  return KG_GRAPH_COLORS.edgeDerived;
}

/**
 * 把 `kg_graph` 的节点 / 边装进 graphology 图。
 *
 * @param nodes  kg_graph 返回的节点（顺序即确定性来源）
 * @param edges  kg_graph 返回的边；自环、两端不在节点集里的**跳过**（与旧布局一致，不报错）
 */
export function buildSigmaGraph(
  nodes: readonly KgNode[],
  edges: readonly KgEdge[],
): Graph<SigmaNodeAttrs, SigmaEdgeAttrs> {
  const graph = new Graph<SigmaNodeAttrs, SigmaEdgeAttrs>({ multi: false, type: 'directed' });

  const n = nodes.length;
  const R = Math.max(200, n * 6);
  for (let i = 0; i < n; i += 1) {
    const node = nodes[i];
    // 圆周均分：确定性初始位置（FA2 在 worker 里接着收敛）
    const angle = n === 1 ? 0 : (2 * Math.PI * i) / n;
    graph.addNode(node.id, {
      label: node.label,
      path: node.path,
      kind: node.kind,
      orphan: node.orphan,
      size: sizeOf(node),
      color: colorOf(node),
      shape: node.kind === 'memory' ? 'square' : 'circle',
      x: n === 1 ? 0 : R * Math.cos(angle),
      y: n === 1 ? 0 : R * Math.sin(angle),
    });
  }

  const seen = new Set<string>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!graph.hasNode(e.from) || !graph.hasNode(e.to)) continue;
    // multi: false ⇒ 同一对节点只保留第一条边（kg_graph 已按强度去重，这里是兜底）
    const key = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    graph.addDirectedEdge(e.from, e.to, {
      relation: e.relation,
      color: edgeColorOf(e.relation),
      size: 1,
    });
  }

  return graph;
}
