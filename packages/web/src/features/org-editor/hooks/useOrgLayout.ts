import { useCallback } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { OrgNode, OrgEdge } from '../types';
import { NODE_WIDTH, NODE_HEIGHT, LAYOUT_HORIZONTAL_GAP, LAYOUT_VERTICAL_GAP } from '../constants';

interface UseOrgLayoutReturn {
  layoutNodes: () => void;
  fitView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

export function useOrgLayout(nodes: OrgNode[], edges: OrgEdge[]): UseOrgLayoutReturn {
  const { setNodes, fitView, zoomIn, zoomOut } = useReactFlow();

  // 树形布局算法
  const layoutNodes = useCallback(() => {
    if (nodes.length === 0) return;

    // 构建层级结构
    const hierarchyMap = new Map<string, string[]>();
    const rootNodes: string[] = [];

    edges.forEach((edge) => {
      if (edge.type === 'hierarchy' || edge.id.startsWith('hierarchy')) {
        const source = edge.source;
        const target = edge.target;
        if (!hierarchyMap.has(source)) {
          hierarchyMap.set(source, []);
        }
        hierarchyMap.get(source)!.push(target);
      }
    });

    // 找到根节点（没有作为目标的节点）
    const allTargets = new Set(edges.map((e) => e.target));
    nodes.forEach((node) => {
      if (!allTargets.has(node.id)) {
        rootNodes.push(node.id);
      }
    });

    // 如果没有根节点，使用第一个节点作为根
    if (rootNodes.length === 0 && nodes.length > 0) {
      rootNodes.push(nodes[0].id);
    }

    // 计算布局
    const nodePositions = new Map<string, { x: number; y: number }>();
    
    const calculatePosition = (nodeId: string, level: number, index: number, siblingsCount: number) => {
      const x = (index - (siblingsCount - 1) / 2) * (NODE_WIDTH + LAYOUT_HORIZONTAL_GAP) + 400;
      const y = level * (NODE_HEIGHT + LAYOUT_VERTICAL_GAP) + 100;
      nodePositions.set(nodeId, { x, y });

      const children = hierarchyMap.get(nodeId) || [];
      children.forEach((childId, childIndex) => {
        calculatePosition(childId, level + 1, childIndex, children.length);
      });
    };

    rootNodes.forEach((rootId, index) => {
      calculatePosition(rootId, 0, index, rootNodes.length);
    });

    // 更新节点位置
    setNodes((nds) =>
      nds.map((node) => ({
        ...node,
        position: nodePositions.get(node.id) || node.position,
      }))
    );
  }, [setNodes, nodes, edges]);

  return {
    layoutNodes,
    fitView,
    zoomIn,
    zoomOut,
  };
}
