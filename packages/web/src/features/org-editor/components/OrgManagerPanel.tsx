// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../../services/confirmService';
import React, { useState, useMemo } from 'react';
import { useDispatch } from 'react-redux';
import {
  XMarkIcon,
  TrashIcon,
  PlayIcon,
  PauseIcon,
  ArrowUpTrayIcon,
  BuildingLibraryIcon,
  DocumentDuplicateIcon,
  SquaresPlusIcon,
  BookmarkIcon,
} from '@heroicons/react/24/solid';
import type { AppDispatch } from '../../../store';
import { useAppSelector } from '../../../store/hooks';
import type { OrgTemplate } from '@clawdao/shared-types';
import { orgTemplates as builtInTemplates } from '../data/orgTemplates';
import {
  selectSavedOrgs,
  selectAllTemplates,
  saveCurrentOrg,
  loadSavedOrg,
  deleteSavedOrg,
  renameSavedOrg,
  updateSavedOrgStatus,
  createOrgTemplate,
  deleteUserTemplate,
  setNodes,
  setEdges,
} from '../../../store/slices/orgEditor.slice';
import { setCurrentOrg, setOrganizations } from '../../../store/slices/org.slice';
import type { SavedOrg } from '../../../store/slices/orgEditor.slice';

type ManagerTab = 'orgs' | 'templates' | 'create' | 'import';

interface OrgManagerPanelProps {
  onClose: () => void;
  onApplyTemplate: (template: OrgTemplate) => void;
  /**
   * ⭐ v1.0.32 / plan 071 W4 —— **按模板真的建出团队**（员工 + 画布 + 编排边）。
   * 不传 ⇒ 只显示「应用到画布」（旧行为：画示意图，不建人）。
   */
  onBuildTeam?: (template: OrgTemplate) => void;
  onImportOrg: (data: { nodes: any[]; edges: any[] }) => void;
}

export const OrgManagerPanel: React.FC<OrgManagerPanelProps> = ({
  onClose,
  onApplyTemplate,
  onBuildTeam,
  onImportOrg,
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const [activeTab, setActiveTab] = useState<ManagerTab>('orgs');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [newOrgName, setNewOrgName] = useState('');
  const [editingOrgId, setEditingOrgId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [showSaveAsTemplate, setShowSaveAsTemplate] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');

  const savedOrgs = useAppSelector(selectSavedOrgs);
  const allTemplates = useAppSelector(selectAllTemplates);

  const selectedTemplate = useMemo(
    () => allTemplates.find((t: any) => t.id === selectedTemplateId),
    [allTemplates, selectedTemplateId]
  );

  const handleApplyTemplate = () => {
    if (selectedTemplate) {
      onApplyTemplate(selectedTemplate as OrgTemplate);
    }
  };

  const handleCreateBlank = () => {
    dispatch(saveCurrentOrg({}));
    dispatch(setNodes([]));
    dispatch(setEdges([]));
    setNewOrgName('');
    onClose();
  };

  const handleLoadOrg = (id: string) => {
    dispatch(loadSavedOrg(id));
    // 同步到 org.slice - 设置为当前组织并更新列表
    const org = savedOrgs.find((o: SavedOrg) => o.id === id);
    if (org) {
      dispatch(setCurrentOrg({
        id: org.id,
        name: org.name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));
      // 更新 org.slice 的 organizations列表，确保舞台能看到
      const updatedOrgs = savedOrgs.map((o: any) => ({
        id: o.id,
        name: o.name,
      }));
      dispatch(setOrganizations(updatedOrgs));
    }
    onClose();
  };

  const handleDeleteOrg = async (id: string) => {
    if (await safeConfirm('确定要删除该组织吗？此操作不可恢复。', { title: '删除确认', kind: 'danger' })) {
      dispatch(deleteSavedOrg(id));
      // 从 org.slice 同步删除
      const org = savedOrgs.find((o: SavedOrg) => o.id === id);
      if (org) {
        dispatch(setOrganizations(
          savedOrgs.filter((o: any) => o.id !== id).map((o: any) => ({
            id: o.id,
            name: o.name,
            description: o.description,
          }))
        ));
      }
    }
  };

  const handleRenameOrg = (id: string) => {
    if (editingName.trim()) {
      dispatch(renameSavedOrg({ id, name: editingName.trim() }));
    }
    setEditingOrgId(null);
    setEditingName('');
  };

  const handleToggleStatus = (id: string, currentStatus: string) => {
    const next = currentStatus === 'active' ? 'paused' : 'active';
    dispatch(updateSavedOrgStatus({ id, status: next }));
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const data = JSON.parse(event.target?.result as string);
        onImportOrg(data);
      } catch {
        alert('导入失败：文件格式不正确');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSaveAsTemplate = () => {
    if (!tplName.trim()) return;
    dispatch(createOrgTemplate({
      name: tplName.trim(),
      description: tplDesc.trim(),
      icon: '🏢',
      category: 'custom',
    }));
    setShowSaveAsTemplate(false);
    setTplName('');
    setTplDesc('');
  };

  const tabs = [
    { key: 'orgs' as ManagerTab, label: '组织', icon: BuildingLibraryIcon },
    { key: 'templates' as ManagerTab, label: '模板', icon: DocumentDuplicateIcon },
    { key: 'create' as ManagerTab, label: '新建', icon: SquaresPlusIcon },
    { key: 'import' as ManagerTab, label: '导入', icon: ArrowUpTrayIcon },
  ];

  return (
    <div className="flex flex-col h-full bg-white border-r border-claude-border"
      style={{ width: '360px' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border shrink-0">
        <h2 className="text-sm font-semibold text-claude-text">组织管理</h2>
        <button onClick={onClose} className="p-1 rounded hover:bg-claude-surfaceInset">
          <XMarkIcon className="w-4 h-4 text-claude-textSecondary" />
        </button>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-claude-border shrink-0">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium transition-colors relative ${
                isActive
                  ? 'text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
              {isActive && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-claude-accent" />}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        {/* 组织列表 */}
        {activeTab === 'orgs' && (
          <div>
            {savedOrgs.length === 0 ? (
              <div className="text-center py-8 text-claude-textSecondary text-sm">
                <div className="text-3xl mb-2">📊</div>
                <p>暂无已保存的组织</p>
                <p className="text-xs mt-1">可从模板创建或导入已有组织</p>
              </div>
            ) : (
              savedOrgs.map((org: SavedOrg) => (
                <div
                  key={org.id}
                  className="flex items-center gap-2.5 px-4 py-3 border-b border-claude-border/50 hover:bg-claude-surfaceInset/50 transition-colors"
                >
                  <div className="w-9 h-9 rounded-lg bg-claude-accent/10 flex items-center justify-center shrink-0">
                    <BuildingLibraryIcon className="w-4 h-4 text-claude-accent" />
                  </div>
                  <div className="flex-1 min-w-0">
                    {editingOrgId === org.id ? (
                      <input
                        autoFocus
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={() => handleRenameOrg(org.id)}
                        onKeyDown={(e) => e.key === 'Enter' && handleRenameOrg(org.id)}
                        className="w-full px-2 py-0.5 text-xs border border-claude-border rounded"
                      />
                    ) : (
                      <h4
                        className="text-sm font-medium text-claude-text truncate cursor-pointer hover:text-claude-accent"
                        onClick={() => { setEditingOrgId(org.id); setEditingName(org.name); }}
                      >
                        {org.name}
                      </h4>
                    )}
                    <p className="text-[11px] text-claude-textSecondary">
                      {org.nodes.length} 节点 · {org.edges.length} 连线 · {new Date(org.updatedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                      org.status === 'active' ? 'bg-green-100 text-green-600' : 'bg-yellow-100 text-yellow-600'
                    }`}>
                      {org.status === 'active' ? '运行中' : '休眠'}
                    </span>
                    <button
                      onClick={() => handleToggleStatus(org.id, org.status)}
                      className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
                    >
                      {org.status === 'active' ? <PauseIcon className="w-3 h-3" /> : <PlayIcon className="w-3 h-3" />}
                    </button>
                    <button
                      onClick={() => handleLoadOrg(org.id)}
                      className="px-2 py-1 text-[11px] bg-claude-accent text-white rounded hover:bg-claude-accentHover"
                    >
                      加载
                    </button>
                    <button
                      onClick={() => { void handleDeleteOrg(org.id); }}
                      className="p-1 rounded hover:bg-red-50 text-claude-textSecondary hover:text-red-500"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* 模板列表 */}
        {activeTab === 'templates' && (
          <div>
            {allTemplates.length === 0 ? (
              <div className="text-center py-8 text-claude-textSecondary text-sm">暂无模板</div>
            ) : (
              allTemplates.map((tpl: any) => {
                const isBuiltIn = builtInTemplates.some((b) => b.id === tpl.id);
                const isSelected = selectedTemplateId === tpl.id;
                return (
                  <div key={tpl.id}>
                    <button
                      onClick={() => setSelectedTemplateId(tpl.id)}
                      className={`w-full text-left px-4 py-3 border-b border-claude-border/50 hover:bg-claude-surfaceInset/50 transition-colors ${
                        isSelected ? 'bg-claude-accent/10 border-r-2 border-r-claude-accent' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="text-lg shrink-0">{tpl.icon ?? '🏢'}</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-medium text-claude-text">{tpl.name}</span>
                            {isBuiltIn && <span className="text-[10px] px-1 py-0.5 rounded bg-claude-accent/10 text-claude-accent">内置</span>}
                          </div>
                          <span className="text-[11px] text-claude-textSecondary">
                            {(tpl.presetNodes ?? tpl.nodes ?? []).length} 节点 · {(tpl.presetEdges ?? tpl.edges ?? []).length} 连线
                          </span>
                        </div>
                        {!isBuiltIn && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (confirm('删除该模板？')) dispatch(deleteUserTemplate(tpl.id));
                            }}
                            className="p-1 rounded hover:bg-red-50 text-claude-textSecondary hover:text-red-500 shrink-0"
                          >
                            <TrashIcon className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </button>

                    {/* 选中模板的预览 */}
                    {isSelected && (
                      <div className="px-4 py-3 bg-claude-surfaceInset/40 border-b border-claude-border/50">
                        {tpl.description && (
                          <p className="text-xs text-claude-textSecondary mb-2">{tpl.description}</p>
                        )}
                        <button
                          onClick={handleApplyTemplate}
                          className="w-full py-1.5 bg-claude-accent text-white rounded text-xs font-medium hover:bg-claude-accentHover"
                        >
                          应用到画布
                        </button>
                        {onBuildTeam && (
                          <button
                            onClick={() => onBuildTeam(selectedTemplate as OrgTemplate)}
                            className="w-full mt-1.5 py-1.5 border border-claude-accent text-claude-accent rounded text-xs font-medium hover:bg-claude-accent/10"
                          >
                            建团队（真的创建员工）
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
            {/* 保存为模板 */}
            <div className="p-3 border-t border-claude-border">
              {showSaveAsTemplate ? (
                <div className="space-y-2">
                  <input
                    placeholder="模板名称"
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-claude-surfaceInset border border-claude-border rounded"
                  />
                  <input
                    placeholder="描述（可选）"
                    value={tplDesc}
                    onChange={(e) => setTplDesc(e.target.value)}
                    className="w-full px-2 py-1.5 text-xs bg-claude-surfaceInset border border-claude-border rounded"
                  />
                  <div className="flex gap-1">
                    <button
                      onClick={handleSaveAsTemplate}
                      className="flex-1 py-1.5 bg-claude-accent text-white rounded text-xs"
                    >
                      保存
                    </button>
                    <button
                      onClick={() => setShowSaveAsTemplate(false)}
                      className="px-3 py-1.5 text-xs bg-claude-surfaceInset border border-claude-border rounded"
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => setShowSaveAsTemplate(true)}
                  className="flex items-center gap-1.5 text-xs text-claude-accent hover:text-claude-accentHover"
                >
                  <BookmarkIcon className="w-3.5 h-3.5" />
                  保存当前画布为模板
                </button>
              )}
            </div>
          </div>
        )}

        {/* 新建 */}
        {activeTab === 'create' && (
          <div className="px-4 py-8">
            <div className="text-center mb-6">
              <div className="text-4xl mb-2">➕</div>
              <h3 className="text-sm font-semibold text-claude-text">创建空白组织</h3>
              <p className="text-xs text-claude-textSecondary mt-1">从零开始搭建你的组织架构</p>
            </div>
            <div className="space-y-3">
              <input
                type="text"
                placeholder="组织名称"
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
              />
              <button
                onClick={handleCreateBlank}
                className="w-full py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover"
              >
                创建
              </button>
            </div>
          </div>
        )}

        {/* 导入 */}
        {activeTab === 'import' && (
          <div className="px-4 py-8">
            <label className="block w-full py-8 border-2 border-dashed border-claude-border rounded-xl text-center cursor-pointer hover:border-claude-accent/50 transition-colors">
              <ArrowUpTrayIcon className="w-8 h-8 mx-auto text-claude-textSecondary mb-2" />
              <span className="text-sm text-claude-text">点击选择 JSON 文件</span>
              <p className="text-xs text-claude-textSecondary mt-1">导入已导出的组织架构</p>
              <input type="file" accept=".json" className="hidden" onChange={handleFileImport} />
            </label>
          </div>
        )}
      </div>
    </div>
  );
};

export default OrgManagerPanel;
