/**
 * OrgOrchestrationModal — 组织编排画布弹窗（v1.0.33 / plan 052 D-6）
 *
 * 落点：CEO 右栏「成员」面板，「员工模板」按钮的**右侧**。
 *
 * ⚠️ **形态约束**（用户 2026-10-11 第四轮明确要求）：
 * · **不含左侧导航 Tab** —— 只有画布本体
 *
 * ⚠️ **语义边界**（plan 052 §0.2.10）：
 * 本弹窗画的是**组织关系**（层级 / 协作 / 升级 / 咨询），
 * 与 plan 053 §3.9 的**任务依赖链**（A 的产出 → B 的输入，`sub.parentId`）
 * 是两个不同概念，UI 上刻意分开，不共用视觉。
 *
 * 画布本体是既有组件（`OrgEditorCanvas` 638 行 + 周边 11 个组件），
 * 本文件**只做弹窗外壳**，不重写任何画布逻辑。
 */

import React from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { OrgEditorCanvas } from '../../features/org-editor/components/OrgEditorCanvas';

export interface OrgOrchestrationModalProps {
  open: boolean;
  onClose: () => void;
}

export const OrgOrchestrationModal: React.FC<OrgOrchestrationModalProps> = ({
  open,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-label="关闭"
      />

      <div className="relative w-[1180px] max-w-[95vw] h-[720px] max-h-[92vh] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border shrink-0">
          <div>
            <h2 className="text-base font-semibold text-claude-text">
              组织编排
            </h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              调整汇报关系与协作结构 —— 任务先后顺序请在「任务」里编排
            </p>
          </div>
          <button
            onClick={onClose}
            className="w-7 h-7 rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        {/* 画布本体
         *
         * ⚠️ `ReactFlowProvider` 是**硬性要求**（2026-10-12 用户实测报错
         *   `[React Flow]: Seems like you have not used zustand provider
         *    as an ancestor`）：ReactFlow 的 store 由该 Provider 建立，
         *   缺它时 `useStore` 直接抛错 ⇒ 整块画布挂掉。
         *   员工 tab 的原用法（EmployeeTab.tsx:104）就是包了它，
         *   本弹窗第一版漏抄了这一层。 */}
        <div className="flex-1 min-h-0">
          <ReactFlowProvider>
            <OrgEditorCanvas />
          </ReactFlowProvider>
        </div>
      </div>
    </div>
  );
};