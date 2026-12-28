/**
 * useOrgCanvasBootstrap — 画布首次进入时的引导（真实员工名册 / 演示模板兜底）
 *
 * v1.0.33 / plan 052 §0.2.4 + plan 053 §0.2.10
 *
 * ⚠️ 抽出来的理由：`OrgEditorCanvas.tsx` 已越过仓库 800 行**硬**阈值
 *   （`scripts/check-file-length.mjs`，tsx hard=800）。这段「员工名册 /
 *   模板兜底」是自包含的一块，天然该独立。
 *
 * ⚠️ **本 hook 修的是两处真实缺陷**（用户 2026-10-12 实测）：
 *   ① 画布首次进入直接套 `orgTemplates[0]`（一人公司演示图），
 *      与 `employees` 表毫无关系 ⇒ 用户看到的是一套不存在的团队。
 *   ② **竞态**：bootstrap 是同步的、`loadCanvasData` 是异步的。
 *      不等加载回来就铺员工名册 ⇒ 把库里存好的协作关系**整个盖掉**
 *      ⇒ 用户的观感正是「显示保存成功，重开线全没了」。
 */
import { useEffect, useMemo, useRef } from 'react';
import type { OrgTemplate } from '@clawdao/shared-types';
import type { Employee } from '@clawdao/shared-types';
import type { OrgNode } from '../types';

/**
 * 把真实员工摊成画布节点。
 *
 * ⭐ `employeeId` 必须是**真实员工 id** —— 节点详情面板靠它查名称/职位/运行状态。
 *   旧的「添加员工」造 `node-<ts>` 假 id ⇒ 一套幽灵员工（见 EmployeePickerModal）。
 */
export function buildEmployeeNodes(employees: Employee[]): OrgNode[] {
  return employees.map((e: Employee, i: number) => {
    const isDirector = e.role === 'director';
    return {
      id: `emp-node-${e.id}`,
      type: 'org',
      position: {
        x: isDirector ? 420 : 60 + (i % 6) * 170,
        y: isDirector ? 40 : 210 + Math.floor(i / 6) * 170,
      },
      data: {
        employeeId: e.id,
        name: e.name,
        roleTitle: e.title || e.roleTitle || e.role,
        icon: e.icon || '👤',
        color: e.color || '#3B82F6',
        status: 'idle',
      },
    };
  });
}

export interface UseOrgCanvasBootstrapArgs {
  employees: Employee[];
  /** 外层传入的 initialNodes（有值 ⇒ 调用方自带数据，不该再兜底） */
  initialNodeCount: number;
  /** 当前画布上已有的节点数（> 0 ⇒ 不该再兜底） */
  nodeCount: number;
  /** 异步加载是否已结束（未结束**禁止**兜底，否则盖掉库里的关系） */
  canvasLoaded: boolean;
  /** 仅用于日志，便于对账「这轮铺的是哪个组织」 */
  orgId?: string;
  setNodes: (updater: OrgNode[]) => void;
  /** 一个员工都没有时的兜底（演示模板）；调用方负责判空 */
  fallbackTemplate?: OrgTemplate;
  /** 应用兜底模板（调用方已有的 handleApplyTemplate） */
  applyFallbackTemplate: (template: OrgTemplate) => void;
}

export function useOrgCanvasBootstrap({
  employees,
  initialNodeCount,
  nodeCount,
  canvasLoaded,
  orgId,
  setNodes,
  fallbackTemplate,
  applyFallbackTemplate,
}: UseOrgCanvasBootstrapArgs) {
  const didBootstrapRef = useRef(false);

  // v1.0.33：把真实员工画成节点（不再自动套 orgTemplates[0] 那张演示图，
  // 它的 presetId 是模板 id 而非 employee id ⇒ 与真人完全无关）。
  const employeeNodes = useMemo(() => buildEmployeeNodes(employees), [employees]);

  // 首次进入时的引导：优先真实员工，其次演示模板
  useEffect(() => {
    if (didBootstrapRef.current) return;
    if (initialNodeCount > 0 || nodeCount > 0) return;
    // ⭐⭐ 关键：等异步加载**回来**再决定要不要兜底。
    //   否则员工名册会在 loadCanvasData 到达前铺满画布，
    //   把库里存好的协作关系整个盖掉 ⇒ 「保存了但看不见」。
    if (!canvasLoaded) return;

    if (employeeNodes.length > 0) {
      didBootstrapRef.current = true;
      setNodes(employeeNodes);
      console.log(
        `[org-canvas] bootstrap: 用 ${employeeNodes.length} 名真实员工铺画布` +
          `（org=${orgId ?? '-'}）`,
      );
      // ⭐ 用户明确要求：演示模板降级为**官方模板**（可选），不再自动套用
      return;
    }

    if (fallbackTemplate) {
      didBootstrapRef.current = true;
      applyFallbackTemplate(fallbackTemplate);
      console.warn(
        '[org-canvas] 当前组织**没有员工**，退回演示模板「一人公司」。' +
          '这是示例数据，不是你的团队 —— 去「员工」页建人后重新打开本弹窗即可。',
      );
    }
  }, [
    initialNodeCount,
    nodeCount,
    employeeNodes,
    canvasLoaded,
    setNodes,
    fallbackTemplate,
    applyFallbackTemplate,
  ]);
}
