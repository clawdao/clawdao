/**
 * useOrgCanvasSave — 组织编排的「保存」落盘逻辑
 *
 * v1.0.33 / plan 052 §0.2.4
 *
 * ⚠️ 抽出来的理由：`OrgEditorCanvas.tsx` 已逼近仓库 800 行软阈值
 *   （`ciTestWiring` ⑥ 会红），保存逻辑是自包含的一块，天然该独立。
 *
 * ⚠️ **本 hook 存在的根本原因**（用户 2026-10-12 实测「保存不成功、无提示」）：
 *   按钮原本调的是 `saveCurrentOrg` —— 一个**纯 Redux reducer**
 *   （orgEditor.slice.ts:158），只改内存 `savedOrgs`，**从不写 SQLite**；
 *   真正落盘的是另一个 thunk `saveCanvasData`
 *   （orgEditor.thunks.ts → `org_canvas_node_create` / `edge_create`）。
 *   ⇒ 按钮调错了函数，点了等于没点；又没有三态提示，用户完全无从判断。
 *
 * 「一个看起来能点、实际不落库的按钮」比「没有这个按钮」更糟。
 */
import { useCallback, useState } from 'react';
import { message } from 'antd';
import { useAppDispatch } from '../../../store/hooks';
import { saveCanvasData, saveCurrentOrg } from '../../../store/slices/orgEditor.slice';
import type { OrgNode, OrgEdge } from '../types';

export interface UseOrgCanvasSaveArgs {
  /** 落库用的组织 id —— 必须与加载（useOrgCanvasLoad）用的是**同一个** */
  orgId: string | undefined;
  /**
   * `orgEditor.currentOrgId`（localStorage 本地组织结构）。
   * 只有它 === `orgId` 时才回写内存快照 —— 否则 `saveCurrentOrg({})`
   * 会在 currentOrgId 为 null 时**新建**一个 `org-<Date.now()>` 幽灵组织
   * 并写进 localStorage（实测本机就是这么攒出「组织 2..7」的，
   * 那些边只活在内存里，永远不进 DB）。
   */
  localOrgId?: string;
  orgName?: string;
  nodes: OrgNode[];
  edges: OrgEdge[];
  onSaved?: () => void; // 通知外层清掉 hasChanges
}

export function useOrgCanvasSave({
  orgId,
  localOrgId,
  nodes,
  edges,
  onSaved,
}: UseOrgCanvasSaveArgs) {
  const dispatch = useAppDispatch();
  const [isSaving, setIsSaving] = useState(false);

  const save = useCallback(async () => {
    if (!orgId) {
      message.error('没有当前组织，无法保存。请先在右上角选择一个组织。');
      return;
    }
    setIsSaving(true);
    try {
      const action = await dispatch(
        saveCanvasData({ orgId, nodes, edges }),
      );
      if (saveCanvasData.fulfilled.match(action)) {
        onSaved?.();
        // 顺带把内存快照也对齐（组织列表页显示的节点数才不会滞后）——
        // 但**只在编辑对象就是本地组织本人时**，否则等于凭空造一个组织。
        if (localOrgId && localOrgId === orgId) {
          dispatch(saveCurrentOrg({}));
        }
        // ⭐ 用**服务端返回的计数**，不是本地推算 ——
        //   否则「库里其实只存了 2 条但本地有 4 条」也会报成功
        //   （这正是用户遇到「显示保存成功但关系没保存」的观感来源）。
        message.success(
          `已保存 ${action.payload?.nodeCount ?? nodes.length} 个节点 / ` +
            `${action.payload?.edgeCount ?? edges.length} 条关系到本地数据库`,
        );
      } else {
        // ⚠️ `saveCanvasData.rejected` 的 payload 是**字符串**
        //   （slice 里 `action.payload as string`），不是 `{error}` 对象。
        //   写成 `payload?.error` 会永远拿到 undefined ⇒ 失败提示等于没提示。
        const reason =
          typeof action.payload === 'string'
            ? action.payload
            : (action.error?.message ?? '未知原因');
        message.error(`保存失败：${reason}`);
        console.error('[org-canvas] 保存失败:', action.payload ?? action.error);
      }
    } finally {
      setIsSaving(false);
    }
  }, [dispatch, orgId, localOrgId, nodes, edges, onSaved]);

  return { save, isSaving };
}