/**
 * EmployeeTemplateCards —— 能力中心的「员工模板」页（plan 162 D5）
 *
 * ⭐ v1.0.37 / plan 162：这是**新写**的卡片列表页，
 *   **不复用** `EmployeeTemplatePanel`（它被 `EmployeeTab` 与
 *   `EmployeeTemplateLibraryModal` 两处使用，本次不动它）。
 *
 * ## 与旧面板的三处关键差别
 *
 * 1. **默认不选中任何模板** —— 旧面板打开就选中第一个（「夏至」），语义不明。
 *    现在只有卡片列表，**点卡片才弹详情**。
 * 2. **卡片列表 + 分页**，而不是「左列表 / 右详情」两栏常驻。
 * 3. **分类 chip 由数据推导**（只列当前真有模板的分类）——
 *    既有 `ALL_CATEGORIES` 漏了 `design`，导致「视觉设计」按分类筛不出来。
 *    标签名仍取自 `TemplatePanes` 的 `CATEGORY_LABELS`（plan 052 B-8 单一真相）。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../../store';
import { useAppSelector } from '../../../store/hooks';
import {
  fetchAgentPresets,
  selectAllAgentPresets as selectAllPresets,
  createAgentPreset,
  deleteAgentPreset,
} from '../../../store/slices/agentPreset.slice';
import { createEmployee, fetchEmployees } from '../../../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations } from '../../../store/slices/org.slice';
import type { AgentPreset } from '@clawdao/shared-types';
import { MagnifyingGlassIcon, PlusIcon, ArrowDownTrayIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline';
import { CATEGORY_LABELS } from './TemplatePanes';
import { EmployeeTemplateCard } from './EmployeeTemplateCard';
import { EmployeeTemplateRow } from './EmployeeTemplateRow';
import { EmployeeTemplateDetailModal } from './EmployeeTemplateDetailModal';
import {
  UseTemplateConfirmModal,
  type UseTemplateConfirmResult,
} from './UseTemplateConfirmModal';
import { PresetEditorModal, DeleteConfirmModal } from './EmployeeTemplatePanel';
import { CreateEmployeeWizard } from '../../../components/employee-create/CreateEmployeeWizard';
import { ExportEmployeeDialog, type ExportEmployeeInput } from './ExportEmployeeDialog';
import { CapabilityTabs } from '../../../components/common/CapabilityTabs';
import { ViewModeToggle, type ViewMode } from '../../../components/common/ViewModeToggle';
import { ListPagination, pageCountOf } from '../../../components/common/ListPagination';
import { presetToEmployeeInput } from '../../../services/employeeTemplateMapping';
import {
  downloadPresetsAsJson,
  parsePresetsFile,
  pickJsonFile,
} from '../services/presetTransfer';
import { buildEmployeeTemplateSnapshot } from '../../../services/marketplace/marketplaceTransfer';
import {
  EMPLOYEE_CREATE_PROMPT,
  EMPLOYEE_CREATOR_SKILL_ID,
  handoffAiCreate,
} from '../../../features/capabilities/aiCreateHandoff';
import MarketplacePublishModal from '../../../components/Marketplace/MarketplacePublishModal';
import type { MarketplaceSnapshot } from '../../../services/marketplace/marketplaceTransfer';

/** 每页条数（卡片视图 9 条 = 宽屏 3×3，避免每页太少把卡片拉得又大又空） */
export const EMPLOYEE_TEMPLATE_PAGE_SIZE = 9;

type TopView = 'all' | 'mine';

export const EmployeeTemplateCards: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const presets = useAppSelector(selectAllPresets);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const orgId = currentOrg?.id ?? organizations[0]?.id;

  const [topView, setTopView] = useState<TopView>('all');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('card');
  const [category, setCategory] = useState<string>('all');
  const [page, setPage] = useState(1);

  /** ⭐ 默认**不选中**任何模板（plan 162 D5）—— 只有点开卡片才会被设上。 */
  const [detailPreset, setDetailPreset] = useState<AgentPreset | null>(null);
  /** ⭐ 用户 2026-11-29 批注：点「使用此模板」先弹确认框，不直接建员工。 */
  const [useConfirmPreset, setUseConfirmPreset] = useState<AgentPreset | null>(null);
  const [editingPreset, setEditingPreset] = useState<AgentPreset | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [exportInput, setExportInput] = useState<ExportEmployeeInput | null>(null);
  const [publishSnapshot, setPublishSnapshot] = useState<MarketplaceSnapshot | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (presets.length === 0) {
      void dispatch(fetchAgentPresets());
    }
  }, [dispatch, presets.length]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  /** 「我创建的」= 自建 / 导入的模板（`isBuiltIn === false`） */
  const minePresets = useMemo(() => presets.filter((p) => !p.isBuiltIn), [presets]);

  /** 当前视图的数据源 */
  const pool = useMemo(
    () => (topView === 'all' ? presets : minePresets),
    [topView, presets, minePresets],
  );

  /** 搜索 + 分类过滤 */
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pool.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (!q) return true;
      return (
        p.name?.toLowerCase().includes(q) ||
        p.description?.toLowerCase().includes(q) ||
        p.category?.toLowerCase().includes(q) ||
        p.roleTitle?.toLowerCase().includes(q)
      );
    });
  }, [pool, category, search]);

  /**
   * 分类 chip：**由数据推导** —— 只列当前视图里真有模板的分类。
   * （既有 `ALL_CATEGORIES` 漏 `design` ⇒ 「视觉设计」筛不出来；这里天然绕开。）
   */
  const categories = useMemo(() => {
    const ids = ['all', ...new Set(pool.map((p) => p.category).filter(Boolean))];
    return ids.map((id) => ({
      id,
      label: id === 'all' ? '全部' : CATEGORY_LABELS[id] || id,
      count: id === 'all' ? pool.length : pool.filter((p) => p.category === id).length,
    }));
  }, [pool]);

  const currentPage = Math.min(page, pageCountOf(filtered.length, EMPLOYEE_TEMPLATE_PAGE_SIZE));
  const slice = filtered.slice(
    (currentPage - 1) * EMPLOYEE_TEMPLATE_PAGE_SIZE,
    currentPage * EMPLOYEE_TEMPLATE_PAGE_SIZE,
  );

  // ── 使用模板 ⇒ 弹确认框 ⇒（确认后）建员工 ─────────────────────────
  /** 点「使用此模板」：只弹确认框，让用户改名字 / 确认可委派。 */
  const handleUseTemplate = useCallback((preset: AgentPreset) => {
    setUseConfirmPreset(preset);
  }, []);

  /** 确认框确认后：把用户改过的字段作为 overrides 交给唯一映射再建员工。 */
  const handleUseConfirm = useCallback(
    async (preset: AgentPreset, result: UseTemplateConfirmResult) => {
      if (!orgId) {
        setNotice({ kind: 'err', text: '还没有组织 —— 先建一个组织再建员工' });
        return;
      }
      try {
        await dispatch(
          createEmployee(
            presetToEmployeeInput(preset, orgId, {
              name: result.name,
              canDelegate: result.canDelegate,
              ...(result.title ? { roleTitle: result.title } : {}),
              ...(result.roleGoal ? { roleGoal: result.roleGoal } : {}),
              ...(result.systemPrompt ? { systemPrompt: result.systemPrompt } : {}),
            }),
          ),
        ).unwrap();
        setNotice({ kind: 'ok', text: `已依据「${preset.name}」创建员工「${result.name}」` });
        setUseConfirmPreset(null);
        setDetailPreset(null);
      } catch (err) {
        setNotice({
          kind: 'err',
          text: `创建失败：${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
    [dispatch, orgId],
  );

  // ── 导入 ─────────────────────────────────────────────────────────
  const handleImport = useCallback(async () => {
    const file = await pickJsonFile('.json');
    if (!file) return;
    try {
      const list = parsePresetsFile(await file.text());
      for (const raw of list as any[]) {
        await dispatch(createAgentPreset({ ...raw, id: undefined } as any) as any);
      }
      await dispatch(fetchAgentPresets() as any);
      setNotice({ kind: 'ok', text: `已导入 ${list.length} 个模板` });
    } catch (err) {
      setNotice({
        kind: 'err',
        text: `导入失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, [dispatch]);

  // ── 导出（导出当前视图里的模板）──────────────────────────────────
  const handleExport = useCallback(() => {
    if (filtered.length === 0) {
      setNotice({ kind: 'err', text: '当前没有可导出的模板' });
      return;
    }
    downloadPresetsAsJson(filtered, `employee-templates-${topView}`);
    setNotice({ kind: 'ok', text: `已导出 ${filtered.length} 个模板` });
  }, [filtered, topView]);

  // ── 发布到市场 ──────────────────────────────────────────────────
  const handlePublish = useCallback(() => {
    if (filtered.length === 0) {
      setNotice({ kind: 'err', text: '当前没有可发布的模板' });
      return;
    }
    try {
      setPublishSnapshot(
        buildEmployeeTemplateSnapshot({
          presets: filtered,
          name: topView === 'all' ? '员工模板合集' : '我创建的员工模板',
        }),
      );
    } catch (err) {
      setNotice({
        kind: 'err',
        text: `发布失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }, [filtered, topView]);

  // ── 隐藏（删除）──────────────────────────────────────────────────
  const handleDelete = useCallback(async () => {
    if (!deleteConfirmId) return;
    try {
      await dispatch(deleteAgentPreset(deleteConfirmId)).unwrap();
      if (detailPreset?.id === deleteConfirmId) setDetailPreset(null);
      setNotice({ kind: 'ok', text: '已隐藏该模板' });
    } catch (err) {
      setNotice({
        kind: 'err',
        text: `隐藏失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    setDeleteConfirmId(null);
  }, [dispatch, deleteConfirmId, detailPreset]);

  return (
    <div className="flex flex-col h-full">
      {/* 顶部：一级 Tab + 说明 + 操作 */}
      <div className="flex items-center justify-between gap-4 mb-3 flex-wrap">
        <CapabilityTabs
          testId="employee-top-tabs"
          value={topView}
          onChange={(v) => {
            setTopView(v as TopView);
            setSearch('');
            setCategory('all');
            setPage(1);
          }}
          items={[
            { value: 'all', label: '全部模板', count: presets.length },
            { value: 'mine', label: '我创建的', count: minePresets.length },
          ]}
        />
        <p className="text-xs text-claude-textSecondary flex-1 min-w-[160px]">
          选一个模板快速创建数字员工；也可以在对话里直接说「加个会 XX 的员工」。
        </p>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleImport()}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs text-claude-text hover:bg-claude-surfaceMuted transition-colors"
          >
            <ArrowDownTrayIcon className="w-3.5 h-3.5" />
            导入
          </button>
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs text-claude-text hover:bg-claude-surfaceMuted transition-colors"
          >
            <ArrowUpTrayIcon className="w-3.5 h-3.5" />
            导出
          </button>
          <button
            type="button"
            onClick={handlePublish}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs text-claude-text hover:bg-claude-surfaceMuted transition-colors"
          >
            发布到市场
          </button>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accent/90 transition-colors"
          >
            <PlusIcon className="w-4 h-4" />
            从空白创建
          </button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          onClick={() => setNotice(null)}
          className={`mb-3 px-3 py-2 text-xs rounded-md border cursor-pointer ${
            notice.kind === 'ok'
              ? 'bg-green-500/10 border-green-500/30 text-green-700 dark:text-green-300'
              : 'bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* 搜索 + 浏览方式 + 分类 */}
      <div className="flex items-center gap-2 mb-2">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="搜索模板..."
            className="w-full pl-10 pr-4 py-2 bg-claude-surface border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>
        <ViewModeToggle value={viewMode} onChange={setViewMode} />
      </div>

      <div className="flex flex-wrap gap-2 mb-3">
        {categories.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => {
              setCategory(c.id);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
              category === c.id
                ? 'bg-claude-accent text-white'
                : 'bg-claude-surface text-claude-textSecondary hover:text-claude-text border border-claude-border'
            }`}
          >
            {c.label}
            <span className="ml-1.5 opacity-70">({c.count})</span>
          </button>
        ))}
      </div>

      {/* 卡片 / 列表 —— ⭐ 卡片按内容自然高度，不再用 auto-rows-fr 强行拉伸。 */}
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
        {slice.length === 0 ? (
          <div className="py-10 text-center text-sm text-claude-textSecondary">这里还没有内容</div>
        ) : viewMode === 'card' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 content-start flex-1">
            {slice.map((preset) => (
              <EmployeeTemplateCard
                key={preset.id}
                preset={preset}
                categoryLabel={CATEGORY_LABELS[preset.category] || preset.category}
                onOpen={setDetailPreset}
                onUse={(p) => void handleUseTemplate(p)}
                onEdit={setEditingPreset}
                onHide={(p) => setDeleteConfirmId(p.id)}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 content-start flex-1">
            {slice.map((preset) => (
              <EmployeeTemplateRow
                key={preset.id}
                preset={preset}
                categoryLabel={CATEGORY_LABELS[preset.category] || preset.category}
                onOpen={setDetailPreset}
                onUse={(p) => void handleUseTemplate(p)}
                onEdit={setEditingPreset}
                onHide={(p) => setDeleteConfirmId(p.id)}
              />
            ))}
          </div>
        )}

        <ListPagination
          total={filtered.length}
          page={currentPage}
          pageSize={EMPLOYEE_TEMPLATE_PAGE_SIZE}
          onPageChange={setPage}
        />
      </div>

      {/* 详情弹窗（点卡片才打开；默认不选中） */}
      <EmployeeTemplateDetailModal
        preset={detailPreset}
        categoryLabel={
          detailPreset ? CATEGORY_LABELS[detailPreset.category] || detailPreset.category : ''
        }
        onClose={() => setDetailPreset(null)}
        onUse={(p) => void handleUseTemplate(p)}
        onEdit={(p) => {
          setDetailPreset(null);
          setEditingPreset(p);
        }}
        onHide={(p) => {
          setDetailPreset(null);
          setDeleteConfirmId(p.id);
        }}
      />

      {/* 编辑弹窗 */}
      {editingPreset && (
        <PresetEditorModal
          preset={editingPreset}
          onClose={() => setEditingPreset(null)}
          onSave={() => {
            setEditingPreset(null);
            void dispatch(fetchAgentPresets());
          }}
        />
      )}

      {/* 隐藏确认 */}
      {deleteConfirmId && (
        <DeleteConfirmModal
          name={presets.find((p) => p.id === deleteConfirmId)?.name ?? ''}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteConfirmId(null)}
        />
      )}

      {/* 「使用此模板」确认框（点按钮才弹，确认后才建员工） */}
      {useConfirmPreset && (
        <UseTemplateConfirmModal
          preset={useConfirmPreset}
          onConfirm={(result) => void handleUseConfirm(useConfirmPreset, result)}
          onClose={() => setUseConfirmPreset(null)}
        />
      )}

      <ExportEmployeeDialog input={exportInput} onClose={() => setExportInput(null)} />

      <CreateEmployeeWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={() => {
          setWizardOpen(false);
          void dispatch(fetchEmployees(currentOrg?.id ?? 'default'));
        }}
        onAiCreate={() =>
          handoffAiCreate(EMPLOYEE_CREATE_PROMPT, [EMPLOYEE_CREATOR_SKILL_ID])
        }
      />

      <MarketplacePublishModal
        open={!!publishSnapshot}
        snapshot={publishSnapshot}
        sourceLabel="能力中心 · 员工模板"
        onClose={() => setPublishSnapshot(null)}
      />
    </div>
  );
};

export default EmployeeTemplateCards;
