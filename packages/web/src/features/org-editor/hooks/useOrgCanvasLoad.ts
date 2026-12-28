/**
 * useOrgCanvasLoad — 组织编排「从数据库载入画布」
 *
 * v1.0.33 / plan 052 §0.2.4
 *
 * ⚠️ 抽出来的理由：`OrgEditorCanvas.tsx` 已逼近仓库 800 行软阈值，
 *   加载逻辑（尤其带解释性注释）是自包含的一块，天然该独立。
 *
 * ⚠️ **本 hook 修的是本轮最深的那个 bug**（用户 2026-10-12
 *   「显示保存成功，但协作关系仍然没有保存成功」）：
 *
 *   原实现只 `dispatch(loadCanvasData(orgId))` —— 结果写进 **Redux**，
 *   而画布的节点/边来自 **`useNodesState` 的本地 state**，
 *   两者**从未连通** ⇒ 数据库里的关系永远进不了画布。
 *   表现：保存提示成功（确实写进去了），但**重开画布关系全没了**。
 */
import { useEffect, useRef } from 'react';
import type { AppDispatch } from '../../../store';
import { loadCanvasData } from '../../../store/slices/orgEditor.slice';
import type { OrgNode, OrgEdge } from '../types';

export interface UseOrgCanvasLoadArgs {
  orgId: string | undefined;
  dispatch: AppDispatch;
  setNodes: (updater: OrgNode[]) => void;
  setEdges: (updater: OrgEdge[]) => void;
  /** 供 bootstrap 等待：加载结束后放行，避免员工名册盖掉库里的关系 */
  onLoaded: (loaded: { nodes: number; edges: number } | null) => void;
}

export function useOrgCanvasLoad({
  orgId,
  dispatch,
  setNodes,
  setEdges,
  onLoaded,
}: UseOrgCanvasLoadArgs) {
  // ⭐ 竞态闸门：bootstrap 是**同步**的、加载是**异步**的。
  //   不等加载回来就铺员工名册 ⇒ 存好的协作关系会被整个盖掉。
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!orgId) return;
    loadedRef.current = false;
    dispatch({ type: 'orgEditor/loadCanvasData/pending' } as any);

    let cancelled = false;
    (async () => {
      const action: any = await dispatch(loadCanvasData(orgId) as any);
      if (cancelled) return;
      if (!loadCanvasData.fulfilled.match(action)) {
        console.warn(
          '[org-canvas] 读取已保存的画布失败，回退到员工名册：',
          action.payload ?? action.error,
        );
        onLoaded(null);
        return;
      }
      const loaded = action.payload as { nodes: OrgNode[]; edges: OrgEdge[] };
      // ⭐ 有任何已保存内容就以它为准；空画布才交给 bootstrap 兜底
      if (loaded.nodes.length > 0) {
        setNodes(loaded.nodes);
        setEdges(loaded.edges);
        console.log(
          `[org-canvas] 从数据库载入 ${loaded.nodes.length} 节点 / ` +
            `${loaded.edges.length} 条关系（org=${orgId}）`,
        );
        onLoaded({ nodes: loaded.nodes.length, edges: loaded.edges.length });
      } else {
        onLoaded({ nodes: 0, edges: 0 });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [orgId, dispatch, setNodes, setEdges, onLoaded]);

  return loadedRef;
}