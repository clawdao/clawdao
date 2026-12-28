/**
 * EmployeeTemplateLibraryModal — 员工模板库弹窗（v1.0.33 / plan 052 D-6）
 *
 * 落点：CEO 右栏「成员」面板的「员工模板」按钮（`right-panel.tsx` 的 `renderMembers()`）。
 *
 * ⚠️ **形态约束**（用户 2026-10-11 第四/五轮明确要求）：
 * · **不含左侧导航 Tab** —— 只有「模板列表 | 模板详情」两栏
 * · 纯增量第二入口，不改左侧员工列表的既有结构
 *
 * 内容复用 `TemplatePanes.tsx`（与员工 tab 的 `EmployeeTemplatePanel`
 * 共用同一份组件 + 同一份 Redux 数据源）—— plan 052 B-8 的单一机制。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { message } from 'antd';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../store';
import { useAppSelector } from '../../store/hooks';
import {
  fetchAgentPresets,
  selectAllAgentPresets as selectAllPresets,
  deleteAgentPreset,
} from '../../store/slices/agentPreset.slice';
import { createEmployee, fetchEmployees } from '../../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations } from '../../store/slices/org.slice';
import type { AgentPreset, CreateEmployeeInput } from '@clawdao/shared-types';
import {
  TemplateListPane,
  TemplateDetailPane,
} from '../../features/employee-tab/components/TemplatePanes';
import {
  PresetEditorModal,
  DeleteConfirmModal,
} from '../../features/employee-tab/components/EmployeeTemplatePanel';
import {
  downloadPresetsAsJson,
  pickJsonFile,
  parsePresetsFile,
} from '../../features/employee-tab/services/presetTransfer';
import { createAgentPreset } from '../../store/slices/agentPreset.slice';
import { presetToEmployeeInput } from '../../services/employeeTemplateMapping';
import { buildEmployeeTemplateSnapshot } from '../../services/marketplace/marketplaceTransfer';
import MarketplacePublishModal from '../../components/Marketplace/MarketplacePublishModal';

interface ToastMsg {
  kind: 'success' | 'error';
  text: string;
}

export interface EmployeeTemplateLibraryModalProps {
  open: boolean;
  onClose: () => void;
  /**
   * 「从空白创建」逃生口 —— 直接开旧的创建弹窗，绕过模板。
   *
   * ⚠️ 保留而非删除：模板是默认路径，但「手搓一个空白员工」仍是真实需求
   * （plan 052 §0.2.2「prompt 是一等公民」—— 用户也可以先建个空的再写人格）。
   */
  onCreateBlank?: () => void;
}

export const EmployeeTemplateLibraryModal: React.FC<EmployeeTemplateLibraryModalProps> = ({
  open,
  onClose,
  onCreateBlank,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const presets = useAppSelector(selectAllPresets);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const orgId = currentOrg?.id ?? organizations[0]?.id;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [confirmingHideId, setConfirmingHideId] = useState<string | null>(null);
  // ⚠️ v1.0.33 补回：编辑弹窗此前**只有员工 tab 的面板有**，
  // 本弹窗没接 ⇒ 用户反馈「编辑、导入、导出按钮不见了」。
  const [editingPreset, setEditingPreset] =
    useState<AgentPreset | null>(null);

  // 按 id 取选中项，避免持有过期对象引用（presets 刷新后不失效）。
  const selectedPreset = presets.find((p) => p.id === selectedId) ?? null;

  useEffect(() => {
    if (open && presets.length === 0) {
      void dispatch(fetchAgentPresets());
    }
  }, [open, dispatch, presets.length]);

  // 打开时默认选中第一个；关闭时清空，避免残留上一次会话的选中项。
  useEffect(() => {
    if (open) {
      setSelectedId((cur) =>
        cur && presets.some((p) => p.id === cur)
          ? cur
          : presets.length > 0
            ? presets[0].id
            : null,
      );
    } else {
      setSelectedId(null);
      setToast(null);
      setConfirmingHideId(null);
    }
  }, [open, presets]);

  const handleUse = useCallback(
    async (preset: AgentPreset) => {
      if (!orgId) {
        setToast({ kind: 'error', text: '没有可用组织，无法创建员工' });
        return;
      }
      try {
        await dispatch(
          createEmployee(presetToEmployeeInput(preset, orgId)),
        ).unwrap();
        await dispatch(fetchEmployees(orgId)).unwrap();
        setToast({ kind: 'success', text: `已创建「${preset.name}」` });
      } catch (err) {
        setToast({
          kind: 'error',
          text: `创建失败: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [dispatch, orgId],
  );

  const handleExport = useCallback(() => {
    if (!selectedPreset) {
      message.info('先在左侧选一个模板再导出');
      return;
    }
    downloadPresetsAsJson([selectedPreset], `employee-template-${selectedPreset.name}`);
    message.success(`已导出「${selectedPreset.name}」`);
  }, [selectedPreset]);

  // ⭐ 发布到「发现」市场（plan 069）—— 与「导出」同一份正文，两个去向。
  //   导出 = 存文件给自己；发布 = 交给市场。别人点「应用」走的是
  //   MarketplaceImportHandler → importEmployeeTemplateSnapshot → employees 表。
  const [publishSnapshot, setPublishSnapshot] = useState<any>(null);
  const [publishOpen, setPublishOpen] = useState(false);

  const handlePublish = useCallback(() => {
    if (!selectedPreset) {
      message.info('先在左侧选一个模板再发布');
      return;
    }
    try {
      setPublishSnapshot(
        buildEmployeeTemplateSnapshot({
          presets: [selectedPreset],
          name: selectedPreset.name,
        }),
      );
      setPublishOpen(true);
    } catch (err: any) {
      message.error(err?.message || '发布失败');
    }
  }, [selectedPreset]);

  const handleImport = useCallback(async () => {
    const file = await pickJsonFile('.json');
    if (!file) return;
    try {
      const list = parsePresetsFile(await file.text());
      // 交给 store 的 createAgentPreset 走统一校验
      for (const raw of list as any[]) {
        await dispatch(createAgentPreset({ ...raw, id: undefined } as any) as any);
      }
      await dispatch(fetchAgentPresets() as any);
      message.success(`已导入 ${list.length} 个模板`);
    } catch (err) {
      message.error(
        `导入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [dispatch]);

  const handleHide = useCallback(
    async (preset: AgentPreset) => {
      try {
        await dispatch(deleteAgentPreset(preset.id)).unwrap();
        setSelectedId(null);
        setToast({ kind: 'success', text: `已隐藏「${preset.name}」` });
      } catch (err) {
        setToast({
          kind: 'error',
          text: `隐藏失败: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [dispatch],
  );

  if (!open) return null;

  const hidingPreset = confirmingHideId
    ? presets.find((p) => p.id === confirmingHideId) ?? null
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
        aria-label="关闭"
      />

      <div className="relative w-[880px] max-w-[92vw] h-[600px] max-h-[88vh] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* 头部 */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-claude-border shrink-0">
          <div>
            <h2 className="text-base font-semibold text-claude-text">员工模板</h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              选一个模板快速创建员工 · 也可以在对话里直接说「加个会 XX 的员工」
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/* ⚠️ v1.0.33：导入/编辑/导出此前只在员工 tab 的面板里有，
                本弹窗没接 ⇒ 用户反馈「按钮不见了」。现补回并与面板共用实现。 */}
            <button
              type="button"
              onClick={handleImport}
              className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-text hover:bg-claude-surfaceInset transition-colors"
            >
              ⬇ 导入
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-text hover:bg-claude-surfaceInset transition-colors"
            >
              ⬆ 导出
            </button>
            <button
              type="button"
              onClick={handlePublish}
              title="把这个员工模板发布到「发现」市场"
              className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-text hover:bg-claude-surfaceInset transition-colors"
            >
              🌐 发布到市场
            </button>
            {onCreateBlank && (
              <button
                onClick={onCreateBlank}
                className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
              >
                从空白创建
              </button>
            )}
            <button
              onClick={onClose}
              className="w-7 h-7 rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>

        {/* 主体：左右两栏（无左侧导航） */}
        <div className="flex-1 flex min-h-0">
          <TemplateListPane
            presets={presets}
            selectedId={selectedId}
            onSelect={(p) => setSelectedId(p.id)}
          />
          {/* ⚠️ v1.0.33：此处**刻意不传** onExport。
              导出现在只在弹窗 header（上方 ⬆ 导出）一处 ——
              此前 header 与详情栏「编辑」旁边渲染的是**同一个 handleExport**，
              用户反馈「重复了，删掉编辑旁边那个」。
              ⇒ 员工 tab 面板那边不受影响（它仍传 onExport）。 */}
          <TemplateDetailPane
            preset={selectedPreset}
            onUse={handleUse}
            onEdit={setEditingPreset}
            onHide={(p) => setConfirmingHideId(p.id)}
          />
        </div>

        {/* 隐藏二次确认 */}
        {hidingPreset && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 rounded-xl">
            <div className="bg-claude-surface rounded-lg shadow-xl p-5 w-[360px]">
              <h3 className="text-sm font-semibold text-claude-text mb-2">
                隐藏模板
              </h3>
              <p className="text-xs text-claude-textSecondary mb-4">
                将「{hidingPreset.name}」从模板库移除？
                <br />
                已创建的员工不受影响。
              </p>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setConfirmingHideId(null)}
                  className="px-3 py-1.5 text-xs rounded-md border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset"
                >
                  取消
                </button>
                <button
                  onClick={() => {
                    void handleHide(hidingPreset);
                    setConfirmingHideId(null);
                  }}
                  className="px-3 py-1.5 text-xs rounded-md bg-red-500 text-white hover:bg-red-600"
                >
                  确认隐藏
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 编辑模板（复用员工 tab 面板的同一个编辑器） */}
      {editingPreset && (
        <PresetEditorModal
          preset={editingPreset}
          onClose={() => setEditingPreset(null)}
          onSave={async () => {
            setEditingPreset(null);
            await dispatch(fetchAgentPresets() as any);
            message.success(`已保存「${editingPreset.name}」`);
          }}
        />
      )}

      {/* 反馈 —— 不静默失败（对齐 plan 061/065 的诚实性纪律） */}
        {toast && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 px-4 py-2 rounded-lg shadow-lg text-sm
            bg-claude-surface border border-claude-border
            text-claude-text flex items-center gap-3">
            <span className={toast.kind === 'error' ? 'text-red-500' : 'text-emerald-600'}>
              {toast.kind === 'error' ? '✕' : '✓'}
            </span>
            <span>{toast.text}</span>
            <button
              onClick={() => setToast(null)}
              className="text-claude-textSecondary hover:text-claude-text"
              aria-label="关闭提示"
            >
              ✕
            </button>
          </div>
        )}

        {/* ⭐ 发布到「发现」市场：正文已带过去，用户补完信息即可提审 */}
        <MarketplacePublishModal
          open={publishOpen}
          onClose={() => setPublishOpen(false)}
          snapshot={publishSnapshot}
          sourceLabel={`员工模板 · ${selectedPreset?.name || '未命名'}`}
        />
      </div>
    </div>
  );
};