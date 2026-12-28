/**
 * TemplatePanes.tsx — 员工模板库的左右两栏（可复用）
 *
 * v1.0.33 / plan 052 B-8+D-6：把 `EmployeeTemplatePanel` 里原本内联的
 * 左右两栏抽成两个导出组件，使同一份模板库能被两个容器复用：
 *
 *   1. `EmployeeTemplatePanel`（原样，员工 tab → 员工模板 子视图）
 *   2. `EmployeeTemplateLibraryModal`（新，CEO 右栏「成员」面板 → 员工模板 弹窗）
 *
 * ⚠️ **为什么必须拆**（plan 052 §0.2.10 记的实现坑）：
 * `EmployeeTemplatePanel` 自带 `h-full flex` + 左右分栏 + 一堆 dialog，
 * **不能整块塞进 Modal**。拆成两个 Pane 之后，Modal 内自己做 flex 排布，
 * 且 Pane 本身不带任何"左侧导航"容器 —— 这正是用户要求的弹窗形态。
 *
 * 两个 Pane 都是**受控组件**（选中态由容器持有），
 * 这样弹窗与原面板可以共用同一套 Redux 数据源而不重复取数。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import {
  MagnifyingGlassIcon,
  ArrowUpTrayIcon,
  ArrowDownTrayIcon,
  PencilIcon,
  EyeSlashIcon,
  PlusIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/solid';
import type { AppDispatch } from '../../../store';
import { useAppSelector } from '../../../store/hooks';
import {
  fetchAgentPresets,
  selectAllAgentPresets as selectAllPresets,
} from '../../../store/slices/agentPreset.slice';
import type { AgentPreset } from '@clawdao/shared-types';

// ── 分类（与 EmployeeTemplatePanel 保持同一份真相） ──────────────────

export const CATEGORY_LABELS: Record<string, string> = {
  general: '通用',
  content: '内容',
  enterprise: '企业',
  education: '教育',
  management: '管理',
  development: '开发',
  design: '设计',
  operations: '运营',
  marketing: '营销',
  support: '支持',
  customerService: '客服',
  finance: '财务',
  admin: '行政',
  research: '研究',
  technical: '技术',
  custom: '自定义',
};

export const ALL_CATEGORIES = [
  'all',
  'general',
  'content',
  'enterprise',
  'education',
  'management',
  'development',
  'operations',
  'marketing',
  'support',
  'research',
  'technical',
  'custom',
] as const;

/** 模板列表过滤（搜索 + 分类），两个容器共用同一判据。 */
export function filterPresets(
  presets: AgentPreset[],
  searchQuery: string,
  activeCategory: string,
): AgentPreset[] {
  const q = searchQuery.trim().toLowerCase();
  return presets.filter((p) => {
    const byCategory = activeCategory === 'all' || p.category === activeCategory;
    if (!byCategory) return false;
    if (!q) return true;
    return (
      p.name?.toLowerCase().includes(q) ||
      p.description?.toLowerCase().includes(q) ||
      p.category?.toLowerCase().includes(q)
    );
  });
}

// ── 左栏：模板列表 ──────────────────────────────────────────────────

export interface TemplateListPaneProps {
  presets: AgentPreset[];
  selectedId: string | null;
  /** 传 null 表示「当前没有选中项」（筛选后无结果时）。 */
  onSelect: (preset: AgentPreset | null) => void;
  /** 显示顶部的「新建员工」按钮（弹窗形态下默认不显示，由容器自己决定入口） */
  showCreateButton?: boolean;
  onCreate?: () => void;
  onImport?: () => void;
}

export const TemplateListPane: React.FC<TemplateListPaneProps> = ({
  presets,
  selectedId,
  onSelect,
  showCreateButton = false,
  onCreate,
  onImport,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string>('all');

  const filtered = useMemo(
    () => filterPresets(presets, searchQuery, activeCategory),
    [presets, searchQuery, activeCategory],
  );

  // ⚠️ v1.0.33 / plan 052 B-8：筛选后必须**校正选中项**。
  //
  // 拆分前搜索/分类 state 与 selectedPreset 在**同一个组件**里，
  // 筛选变化会顺带把不在结果里的选中项清掉；
  // 拆成受控 Pane 后 `selectedPreset` 由父组件持有 —— 而父组件
  // 只在 `!selectedPreset` 时才选第一个，于是：
  //   「选中了环境工程师 → 搜索『客服』→ 列表只剩客服专员，
  //     但右栏详情还显示环境工程师」
  // ⇒ 列表与详情指向两个不同的模板。
  //
  // 修法：筛选变化时若当前选中项已不在结果里，就落到第一个结果
  //（都没有就置空 ⇒ 右栏显示空态）。
  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedId !== null) onSelect(null);
      return;
    }
    if (!filtered.some((p) => p.id === selectedId)) {
      onSelect(filtered[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, selectedId]);

  return (
    <div className="w-72 shrink-0 border-r border-claude-border flex flex-col h-full bg-claude-bg">
      {showCreateButton && (
        <div className="p-3 border-b border-claude-border">
          <button
            type="button"
            onClick={onCreate}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
          >
            <PlusIcon className="w-4 h-4" />
            新建员工
          </button>
        </div>
      )}

      {/* 搜索 */}
      <div className="p-3 border-b border-claude-border">
        <div className="relative">
          <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
          <input
            type="text"
            placeholder="搜索模板..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text placeholder:text-claude-textSecondary focus:outline-none focus:border-claude-accent"
          />
        </div>
      </div>

      {/* 分类筛选 */}
      <div className="px-3 py-2 border-b border-claude-border flex flex-wrap gap-1">
        {ALL_CATEGORIES.map((cat) => (
          <button
            key={cat}
            onClick={() => setActiveCategory(cat)}
            className={`px-2.5 py-1 rounded-full text-xs transition-colors ${
              activeCategory === cat
                ? 'bg-claude-accent text-white'
                : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
            }`}
          >
            {cat === 'all' ? '全部' : CATEGORY_LABELS[cat] || cat}
          </button>
        ))}
      </div>

      {/* 列表项 */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="text-center py-8 px-3 text-claude-textSecondary text-sm">
            暂无模板
          </div>
        ) : (
          filtered.map((preset) => (
            <button
              key={preset.id}
              onClick={() => onSelect(preset)}
              className={`w-full text-left px-3 py-2.5 flex items-center gap-3 transition-colors ${
                selectedId === preset.id
                  ? 'bg-claude-accent/10 border-r-2 border-claude-accent'
                  : 'hover:bg-claude-surfaceInset'
              }`}
            >
              <span className="text-lg shrink-0">{preset.icon || '👤'}</span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-medium text-claude-text truncate">
                    {preset.name}
                  </span>
                  {preset.isBuiltIn && (
                    <span className="text-[10px] px-1 py-0.5 rounded bg-claude-accent/10 text-claude-accent shrink-0">
                      内置
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 mt-0.5">
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                    {CATEGORY_LABELS[preset.category] || preset.category}
                  </span>
                </div>
              </div>
            </button>
          ))
        )}
      </div>

      {/* 底部操作 */}
      {onImport && (
        <div className="p-2 border-t border-claude-border flex items-center gap-1">
          <button
            onClick={onImport}
            className="flex-1 flex items-center justify-center gap-1 px-2 py-2 text-xs bg-claude-surfaceInset border border-claude-border rounded-lg text-claude-text hover:bg-claude-surfaceMuted transition-colors"
          >
            {/* ⚠️ v1.0.33：图标曾与语义反了 —— Heroicons 的命名是
                「箭头相对托盘的方向」：ArrowDownTray = 箭头向下进托盘 = 导入，
                ArrowUpTray = 箭头向上出托盘 = 导出。此前两者用反。 */}
            <ArrowDownTrayIcon className="w-3 h-3" />
            导入
          </button>
        </div>
      )}
    </div>
  );
};

// ── 右栏：模板详情 ──────────────────────────────────────────────────

export interface TemplateDetailPaneProps {
  preset: AgentPreset | null;
  onUse?: (preset: AgentPreset) => void;
  onEdit?: (preset: AgentPreset) => void;
  onExport?: (preset: AgentPreset) => void;
  onHide?: (preset: AgentPreset) => void;
  /** 无选中时的空态文案 */
  emptyHint?: string;
}

export const TemplateDetailPane: React.FC<TemplateDetailPaneProps> = ({
  preset,
  onUse,
  onEdit,
  onExport,
  onHide,
  emptyHint = '从左侧列表选择一个模板查看详情',
}) => {
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);

  // 切换模板时收起上一个展开的 prompt —— 否则会带着上一次的展开态。
  useEffect(() => {
    setShowSystemPrompt(false);
  }, [preset?.id]);

  if (!preset) {
    return (
      <div className="flex-1 flex items-center justify-center text-claude-textSecondary text-sm min-w-0">
        {emptyHint}
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-w-0 h-full">
      <div className="flex-1 overflow-y-auto">
        {/* 头部：图标 + 名称 */}
        <div className="p-6 border-b border-claude-border">
          <div className="flex items-start gap-4">
            <div
              className="w-16 h-16 rounded-xl flex items-center justify-center text-3xl shrink-0"
              style={{ backgroundColor: `${preset.color || '#3B82F6'}15` }}
            >
              {preset.icon || '👤'}
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-lg font-bold text-claude-text">{preset.name}</h2>
              <p className="text-sm text-claude-textSecondary mt-0.5">
                {preset.description}
              </p>
              <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                <span className="text-xs px-2 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                  {CATEGORY_LABELS[preset.category] || preset.category}
                </span>
                {preset.isBuiltIn && (
                  <span className="text-xs px-2 py-0.5 rounded bg-claude-accent/10 text-claude-accent">
                    系统预置
                  </span>
                )}
                <span className="text-xs text-claude-textSecondary/50 font-mono">
                  {preset.id}
                </span>
              </div>
            </div>
          </div>

          {/* 操作按钮 */}
          <div className="flex items-center gap-2 mt-4 flex-wrap">
            {onUse && (
              <button
                onClick={() => onUse(preset)}
                className="flex items-center gap-1.5 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
              >
                <PlusIcon className="w-4 h-4" />
                使用此模板
              </button>
            )}
            {onEdit && (
              <button
                onClick={() => onEdit(preset)}
                className="flex items-center gap-1.5 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
              >
                <PencilIcon className="w-4 h-4" />
                编辑
              </button>
            )}
            {onExport && (
              <button
                onClick={() => onExport(preset)}
                className="flex items-center gap-1.5 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
              >
                <ArrowUpTrayIcon className="w-4 h-4" />
                导出
              </button>
            )}
            {onHide && (
              <button
                onClick={() => onHide(preset)}
                className="flex items-center gap-1.5 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-textSecondary hover:bg-red-50 hover:text-red-500 transition-colors"
              >
                <EyeSlashIcon className="w-4 h-4" />
                隐藏
              </button>
            )}
          </div>
        </div>

        {/* 能力标签 */}
        <div className="px-6 py-4 border-b border-claude-border/50">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-claude-textSecondary mb-2">
            能力与技能
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {(preset.skills ?? []).map((skill) => (
              <span
                key={typeof skill === 'string' ? skill : (skill as any).name ?? skill}
                className="text-xs px-2.5 py-1 rounded-full bg-claude-surfaceInset border border-claude-border/50 text-claude-text"
              >
                {typeof skill === 'string' ? skill : (skill as any).name ?? String(skill)}
              </span>
            ))}
            {(preset.tools ?? []).map((tool) => (
              <span
                key={typeof tool === 'string' ? tool : (tool as any).name ?? tool}
                className="text-xs px-2.5 py-1 rounded-full bg-claude-accent/5 border border-claude-accent/20 text-claude-accent"
              >
                🔧 {typeof tool === 'string' ? tool : (tool as any).name ?? String(tool)}
              </span>
            ))}
            {!preset.skills?.length && !preset.tools?.length && (
              <span className="text-xs text-claude-textSecondary">暂无</span>
            )}
          </div>
        </div>

        {/* 系统提示词 */}
        <div className="px-6 py-4 border-b border-claude-border/50">
          <button
            onClick={() => setShowSystemPrompt(!showSystemPrompt)}
            className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-claude-textSecondary hover:text-claude-text transition-colors"
          >
            <DocumentTextIcon className="w-4 h-4" />
            预设 System Prompt
            <span className="text-[10px]">{showSystemPrompt ? '收起' : '展开'}</span>
          </button>
          {showSystemPrompt && (
            <div className="mt-2 p-3 bg-claude-surfaceInset rounded-lg border border-claude-border">
              <pre className="text-xs text-claude-text whitespace-pre-wrap font-mono">
                {preset.systemPrompt || preset.roleBackstory || '暂无预设 System Prompt'}
              </pre>
            </div>
          )}
        </div>

        {/* 关联信息 */}
        <div className="px-6 py-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-claude-textSecondary mb-2">
            角色信息
          </h3>
          <div className="space-y-2 text-xs text-claude-textSecondary">
            <div className="flex gap-2">
              <span className="shrink-0 text-claude-textSecondary/60">职位：</span>
              <span className="text-claude-text">{preset.roleTitle || '-'}</span>
            </div>
            <div className="flex gap-2">
              <span className="shrink-0 text-claude-textSecondary/60">目标：</span>
              <span className="text-claude-text">{preset.roleGoal || '-'}</span>
            </div>
            <div className="flex gap-2">
              <span className="shrink-0 text-claude-textSecondary/60">版本：</span>
              <span className="text-claude-text">{preset.createdAt?.slice(0, 10) || '-'}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};