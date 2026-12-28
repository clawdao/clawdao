/**
 * PresetLibraryPanel.tsx — v1.0.34 改用 shared-types AgentPreset
 *
 * 历史：原版用 presetLibrarySlice 自己的简化版 AgentPreset 类型 + fetchPresets
 * thunk + exportAgentConfig/importAgentConfig 副作用。v1.0.34 把 AgentPreset
 * 数据统一到 agentPreset.slice + shared-types，本组件改为：
 *   - AgentPreset 类型从 `@clawdao/shared-types` import
 *   - 数据源改用 `selectAllAgentPresets` + 本地 filter
 *   - 加载改用 `fetchAgentPresets`
 *   - 编辑/删除改用 `updateAgentPreset` / `deleteAgentPreset`
 *
 * YAML 文件的导入/导出：ponytail rung 1 — 这是多余的抽象。PresetLibraryPanel
 * 只做内存 CRUD；用户跨设备分享 preset 走 Settings → 员工模板（YAML 文件
 * 视图，T4 接管）；preset 备份由 agentPreset.slice 的 localStorage 自动兜底。
 *
 * 配套 ADR：docs/architecture/agent-asset-storage-paradigm.md §3.4
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import {
  XMarkIcon,
  DocumentDuplicateIcon,
  RectangleStackIcon,
} from '@heroicons/react/24/solid';
import { PresetDdnHubLauncher } from './PresetDdnHubLauncher';
import type { AppDispatch } from '../../../store';
import {
  fetchAgentPresets,
  selectAllAgentPresets,
  deleteAgentPreset,
} from '../../../store/slices/agentPreset.slice';
import { PresetCard } from './PresetCard';
import { PresetFilter } from './PresetFilter';
import { PresetPreviewSheet } from './PresetPreviewSheet';
import { PresetEditorSheet } from './PresetEditorSheet';
import type { AgentPreset, AgentPresetCategory } from '@clawdao/shared-types';

interface PresetLibraryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  onUsePreset: (preset: AgentPreset) => void;
}

export const PresetLibraryPanel: React.FC<PresetLibraryPanelProps> = ({
  isOpen,
  onClose,
  onUsePreset,
}) => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();

  const presets = useSelector(selectAllAgentPresets);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<AgentPresetCategory | 'all'>('all');
  const [activeTab, setActiveTab] = useState<'presets' | 'templates'>('presets');
  const [previewPreset, setPreviewPreset] = useState<AgentPreset | null>(null);
  const [editingPreset, setEditingPreset] = useState<AgentPreset | null>(null);

  useEffect(() => {
    if (isOpen) {
      void dispatch(fetchAgentPresets());
    }
  }, [isOpen, dispatch]);

  const filteredPresets = useMemo(() => {
    return presets.filter((preset) => {
      if (selectedCategory !== 'all' && preset.category !== selectedCategory) {
        return false;
      }
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        return (
          preset.name.toLowerCase().includes(query) ||
          (preset.description ?? '').toLowerCase().includes(query)
        );
      }
      return true;
    });
  }, [presets, searchQuery, selectedCategory]);

  const tabs = [
    { key: 'presets' as const, label: t('presetLibrary.tabs.presets'), icon: RectangleStackIcon },
    { key: 'templates' as const, label: t('presetLibrary.tabs.templates'), icon: DocumentDuplicateIcon },
  ];

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-2xl flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-claude-accent/10 rounded-lg flex items-center justify-center">
              <PresetDdnHubLauncher />
              <RectangleStackIcon className="w-5 h-5 text-claude-accent" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-claude-text">
                {t('presetLibrary.title')}
              </h2>
              <p className="text-sm text-claude-textSecondary">
                {t('presetLibrary.subtitle')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-claude-surfaceInset text-claude-textSecondary transition-colors"
            >
              <XMarkIcon className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex border-b border-claude-border">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`flex-1 flex items-center justify-center gap-2 py-3 text-sm font-medium transition-colors relative ${
                  activeTab === tab.key
                    ? 'text-claude-accent'
                    : 'text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
                {activeTab === tab.key && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-claude-accent" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-auto p-4">
          {activeTab === 'presets' && (
            <div className="space-y-4">
              <PresetFilter
                searchQuery={searchQuery}
                selectedCategory={selectedCategory}
                onSearchChange={setSearchQuery}
                onCategoryChange={setSelectedCategory}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredPresets.map((preset) => (
                  <PresetCard
                    key={preset.id}
                    preset={preset}
                    onPreview={setPreviewPreset}
                    onEdit={setEditingPreset}
                    onUse={onUsePreset}
                    onDelete={async (p) => {
                      await dispatch(deleteAgentPreset(p.id));
                    }}
                  />
                ))}
              </div>

              {filteredPresets.length === 0 && (
                <div className="text-center py-12">
                  <RectangleStackIcon className="w-12 h-12 mx-auto text-claude-textSecondary/50 mb-3" />
                  <p className="text-claude-textSecondary">
                    {t('presetLibrary.noResults')}
                  </p>
                </div>
              )}
            </div>
          )}

          {activeTab === 'templates' && (
            <div className="text-center py-12">
              <DocumentDuplicateIcon className="w-12 h-12 mx-auto text-claude-textSecondary/50 mb-3" />
              <p className="text-claude-textSecondary">
                {t('presetLibrary.templatesComingSoon')}
              </p>
            </div>
          )}
        </div>
      </div>

      {previewPreset && (
        <PresetPreviewSheet
          preset={previewPreset}
          onClose={() => setPreviewPreset(null)}
          onUse={() => {
            onUsePreset(previewPreset);
            setPreviewPreset(null);
          }}
        />
      )}

      {editingPreset && (
        <PresetEditorSheet
          preset={editingPreset}
          onClose={() => setEditingPreset(null)}
          onSave={() => setEditingPreset(null)}
        />
      )}
    </div>
  );
};