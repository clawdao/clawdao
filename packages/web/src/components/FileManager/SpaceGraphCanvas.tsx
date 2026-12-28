/**
 * SpaceGraphCanvas —— 空间图谱的 **sigma.js v4（WebGL）渲染组件**（2026-12-06）。
 *
 * ## 为什么替换 SVG 实现
 *
 * 旧实现（plan 166 W1-5/W2-2）是 SVG DOM + 主线程 O(n²) 力导向，实测两个硬伤：
 * ① 400 节点 ≈ 2240 万次斥力计算全在主线程 + 逐节点建 DOM ⇒ 只能截断到 400；
 * ② SVG 根上的 `setPointerCapture` 把 click 重定向到根元素，真机点节点永远没反应。
 * Obsidian 官方也走过同一条路（D3+SVG → Pixi.js WebGL）。本组件与 Obsidian 的
 * 核心思路一致：**WebGL 渲染 + 布局放 Web Worker**，1212 个文件全量画也不卡。
 *
 * ## 职责边界（单一机制）
 *
 * - 数据：`kg_graph`（`spaceKg.ts` 唯一出口）→ `sigmaGraphModel.ts` 唯一映射 → 本组件**只渲染**；
 * - 布局：graphology 的 **ForceAtlas2 worker**（Barnes-Hut，O(n·log n)）——
 *   全仓唯一的图布局实现（旧 `graphLayout.ts` 已退场，不许再出现第二份）；
 * - 交互：`clickNode` 走 WebGL 拾取（不存在 capture 吞 click 的问题），
 *   文件节点 → `onOpenFile(path)`；记忆节点 `path` 恒为 null，不可点开；
 * - 标签：sigma 内置的标签密度控制（`labelDensity` / `labelRenderedSizeThreshold`），
 *   按缩放自动显隐 —— 不再是"超过 120 个就全不画"的硬开关。
 *
 * ## jsdom 里跑不起来是预期行为
 *
 * sigma 需要 WebGL context，容器测试（`space-graph-view.test.tsx`）把本组件整个
 * mock 掉；行为契约由 `sigmaGraphModel.test.ts`（纯函数）+ 容器测试 + 本文件的
 * 源码守卫共同守住。真机验收点：1212 节点流畅缩放 / 点节点开文档 / hover 高亮邻居。
 */

import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import Sigma, { DEFAULT_STYLES, DEPTHLESS_STYLES } from 'sigma';
import { sdfCircle, sdfSquare } from 'sigma/rendering';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import FA2Layout from 'graphology-layout-forceatlas2/worker';
import { buildSigmaGraph } from '../../services/space/sigmaGraphModel';
import type { KgEdge, KgNode } from '../../services/space/spaceKg';

export interface SpaceGraphCanvasHandle {
  /** 复位相机到整图（工具条「复位视图」按钮用）。 */
  resetView: () => void;
}

interface Props {
  nodes: readonly KgNode[];
  edges: readonly KgEdge[];
  /** 点一个**文件**节点 → 打开那个文件（相对空间根的路径）。 */
  onOpenFile: (relPath: string) => void;
}

/** 悬停高亮时，非邻居节点 / 无关边淡成这个中性灰（明暗主题都可读）。 */
const DIM_COLOR = '#94a3b8';

const SpaceGraphCanvas = forwardRef<SpaceGraphCanvasHandle, Props>(
  ({ nodes, edges, onOpenFile }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    // P 泛型用 any：rendererRef 只被 resetView()（getCamera）和 cleanup（kill）碰到，
    // 没必要为 primitives 声明的字面量类型精确建档。
    const rendererRef = useRef<Sigma<any, any, any, any, any, any, any> | null>(null);
    // 用 ref 存回调，避免 onOpenFile 每次渲染变化都重建 sigma 实例
    const onOpenFileRef = useRef(onOpenFile);
    onOpenFileRef.current = onOpenFile;

    useImperativeHandle(
      ref,
      () => ({
        resetView: () => rendererRef.current?.getCamera().reset(),
      }),
      [],
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container || nodes.length === 0) return;

      const graph = buildSigmaGraph(nodes, edges);
      if (graph.order === 0) return;

      const renderer = new Sigma(graph, container, {
        customNodeState: { isActive: false },
        customEdgeState: { isActive: false },
        customGraphState: { hasActiveSubgraph: false },
        primitives: {
          depthLayers: ['edges', 'nodes', 'topEdges', 'topNodes'],
          nodes: { shapes: [sdfCircle(), sdfSquare()] },
        },
        styles: {
          nodes: [
            DEFAULT_STYLES.nodes,
            {
              color: { attribute: 'color' },
              size: { attribute: 'size' },
              label: { attribute: 'label' },
              shape: { attribute: 'shape' },
            },
            {
              // 悬停聚焦：非邻居淡出 + 隐藏标签，把注意力留给当前子图
              when: (_attrs, _state, graphState) => graphState.hasActiveSubgraph,
              then: { color: DIM_COLOR, label: '' },
            },
            {
              whenState: 'isActive',
              then: { depth: 'topNodes', labelVisibility: 'visible' },
            },
          ],
          edges: [
            DEPTHLESS_STYLES.edges,
            { color: { attribute: 'color' }, size: { attribute: 'size' } },
            {
              when: (_attrs, _state, graphState) => graphState.hasActiveSubgraph,
              then: { color: DIM_COLOR },
            },
            { whenState: 'isActive', then: { depth: 'topEdges' } },
          ],
        },
        settings: {
          allowInvalidContainer: true,
          // itemSizesReference 用 screen：size 即屏幕像素，和旧 SVG 视觉语义一致
          itemSizesReference: 'screen',
          // 标签交给 sigma 的密度控制：放大时多显示、缩小时只留重要节点
          labelDensity: 1,
          labelRenderedSizeThreshold: 4,
          renderEdgeLabels: false,
          enableEdgeEvents: false,
        },
      });
      rendererRef.current = renderer;

      // hover 高亮邻居子图（v4 状态层，不污染图数据）
      renderer.on('enterNode', ({ node }) => {
        const neighbors = new Set(graph.neighbors(node));
        neighbors.add(node);
        graph.forEachNode((n) => {
          renderer.setNodeState(n, { isActive: neighbors.has(n) });
        });
        graph.forEachEdge((edge, _attrs, source, target) => {
          renderer.setEdgeState(edge, {
            isActive: source === node || target === node,
          });
        });
        renderer.setGraphState({ hasActiveSubgraph: true });
        renderer.refresh({ skipIndexation: true });
      });
      renderer.on('leaveNode', () => {
        graph.forEachNode((n) => {
          renderer.setNodeState(n, { isActive: false });
        });
        graph.forEachEdge((edge) => {
          renderer.setEdgeState(edge, { isActive: false });
        });
        renderer.setGraphState({ hasActiveSubgraph: false });
        renderer.refresh({ skipIndexation: true });
      });

      // 点节点开文档：WebGL 拾取直接命中节点，path 为 null（记忆）就不开
      renderer.on('clickNode', ({ node }) => {
        const path = graph.getNodeAttribute(node, 'path');
        if (typeof path === 'string' && path) onOpenFileRef.current(path);
      });

      // 布局：FA2 跑在 Web Worker（Barnes-Hut O(n·log n)），主线程只管渲染。
      // 收敛后自动停（约 6s），idle CPU 归零 —— 与 Obsidian 的 settle-then-freeze 一致。
      const layout = new FA2Layout(graph, {
        settings: forceAtlas2.inferSettings(graph),
      });
      layout.start();
      const settleTimer = window.setTimeout(() => layout.stop(), 6000);

      return () => {
        window.clearTimeout(settleTimer);
        layout.kill();
        renderer.kill();
        rendererRef.current = null;
      };
    }, [nodes, edges]);

    return <div ref={containerRef} className="absolute inset-0" style={{ minHeight: 320 }} />;
  },
);

SpaceGraphCanvas.displayName = 'SpaceGraphCanvas';
export default SpaceGraphCanvas;
