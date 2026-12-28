import React, { useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '../../../store';
import { useAppSelector } from '../../../store/hooks';
import {
  fetchAgentPresets,
  selectAllAgentPresets as selectAllPresets,
  createAgentPreset,
  updateAgentPreset,
  deleteAgentPreset,
} from '../../../store/slices/agentPreset.slice';
import type { AgentPreset } from '@clawdao/shared-types';
import { createEmployee, fetchEmployees } from '../../../store/slices/employee.slice';
import { selectCurrentOrg, selectOrganizations } from '../../../store/slices/org.slice';
import type { CreateEmployeeInput } from '@clawdao/shared-types';
import { ExportEmployeeDialog, type ExportEmployeeInput } from './ExportEmployeeDialog';
import { CreateEmployeeWizard } from '../../../components/employee-create/CreateEmployeeWizard';
import {
  TemplateListPane,
  TemplateDetailPane,
  CATEGORY_LABELS,
  filterPresets,
} from './TemplatePanes';
import { presetToEmployeeInput } from '../../../services/employeeTemplateMapping';

// 分类标签映射已上移到 TemplatePanes（两个容器共用一份真相，
// plan 052 B-8：消除"同一个枚举写两份必然漂移"）。
// 这里保留一个 re-export，避免既有引用方（含测试）全部改路径。
export { CATEGORY_LABELS };

// ⚠️ v1.0.33 / plan 052 §0.2.4：这里原来有一份**模块私有**的
// `presetToEmployeeInput`，且**漏传 `systemPrompt`** —— 模板的人格预设在
// 建员工时被静默丢弃。现统一从 services 取唯一实现，两个容器共用。
export { presetToEmployeeInput };

export const EmployeeTemplatePanel: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const [selectedPreset, setSelectedPreset] = useState<AgentPreset | null>(null);
  const [editingPreset, setEditingPreset] = useState<AgentPreset | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const presets = useAppSelector(selectAllPresets);
  const currentOrg = useAppSelector(selectCurrentOrg);
  const organizations = useAppSelector(selectOrganizations);
  const orgId = currentOrg?.id ?? organizations[0]?.id;

  useEffect(() => {
    if (presets.length === 0) {
      void dispatch(fetchAgentPresets());
    }
  }, [dispatch, presets.length]);

  // 默认选中第一个（搜索/分类状态在 Pane 内部，见 plan 052 B-8）
  const filteredPresets = useMemo(() => filterPresets(presets, '', 'all'), [presets]);

  // 切换左侧选中
  const handleSelectPreset = (preset: AgentPreset) => {
    setSelectedPreset(preset);
  };

  // 使用模板
  const handleUseTemplate = () => {
    if (!selectedPreset || !orgId) return;
    const input = presetToEmployeeInput(selectedPreset, orgId);
    void dispatch(createEmployee(input));
  };

  // 导入
  const handleImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const config = JSON.parse(text);
        if (config.agent) {
          await dispatch(createAgentPreset({
            name: config.agent.name,
            description: config.agent.description,
            icon: config.agent.icon,
            color: config.agent.color,
            category: config.agent.category,
            roleTitle: config.agent.roleTitle,
            roleGoal: config.agent.roleGoal,
            roleBackstory: config.agent.roleBackstory,
            skills: config.agent.skills,
            tools: config.agent.tools,
            systemPrompt: config.agent.systemPrompt,
            isBuiltIn: false,
            type: 'custom',
          })).unwrap();
          void dispatch(fetchAgentPresets());
        }
      } catch (err) {
        console.error('Import failed:', err);
        alert('导入失败: ' + (err instanceof Error ? err.message : String(err)));
      }
    };
    input.click();
  };

  // 导出 (Plan 052 §1.1 — replaced raw JSON download with dialog + 4-destination YAML)
  const [exportInput, setExportInput] = useState<ExportEmployeeInput | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const handleExport = () => {
    if (!selectedPreset) return;
    setExportInput({ kind: 'preset', preset: selectedPreset });
  };

  // 删除
  const handleDelete = async () => {
    if (!deleteConfirmId) return;
    try {
      await dispatch(deleteAgentPreset(deleteConfirmId)).unwrap();
      if (selectedPreset?.id === deleteConfirmId) setSelectedPreset(null);
    } catch (err) {
      alert('删除失败: ' + (err instanceof Error ? err.message : String(err)));
    }
    setDeleteConfirmId(null);
  };

  // 选中第一个
  useEffect(() => {
    if (!selectedPreset && filteredPresets.length > 0) {
      setSelectedPreset(filteredPresets[0]);
    }
  }, [filteredPresets, selectedPreset]);

  return (
    <div className="h-full flex bg-claude-bg">
      {/* ====== 左侧列表（复用 Pane） ====== */}
      <TemplateListPane
        presets={presets}
        selectedId={selectedPreset?.id ?? null}
        onSelect={handleSelectPreset}
        showCreateButton
        onCreate={() => setWizardOpen(true)}
        onImport={handleImport}
      />

      {/* ====== 右侧详情（复用 Pane） ====== */}
      <TemplateDetailPane
        preset={selectedPreset}
        onUse={handleUseTemplate}
        onEdit={setEditingPreset}
        onExport={handleExport}
        onHide={(p) => setDeleteConfirmId(p.id)}
      />

      {/* ====== 编辑弹窗 ====== */}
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

      {/* ====== 删除确认 ====== */}
      {deleteConfirmId && (
        <DeleteConfirmModal
          name={presets.find((p) => p.id === deleteConfirmId)?.name ?? ''}
          onConfirm={handleDelete}
          onCancel={() => setDeleteConfirmId(null)}
        />
      )}
      <ExportEmployeeDialog
        input={exportInput}
        onClose={() => setExportInput(null)}
      />
      <CreateEmployeeWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onCreated={() => {
          setWizardOpen(false);
          void dispatch(fetchEmployees(currentOrg?.id ?? 'default'));
        }}
      />
    </div>
  );
};

// ====== PresetEditorModal ======
// ⚠️ v1.0.33：导出给 CEO 右栏的「员工模板」弹窗复用。
//   此前只有 EmployeeTemplatePanel 内部用得到，弹窗那边拿不到
//   ⇒ 用户反馈「模板库原来的编辑、导入、导出等按钮功能不见了」。
export function PresetEditorModal({
  preset,
  onClose,
  onSave,
}: {
  preset: AgentPreset;
  onClose: () => void;
  onSave: () => void;
}) {
  const dispatch = useDispatch<AppDispatch>();
  const [name, setName] = useState(preset.name);
  const [description, setDescription] = useState(preset.description ?? '');
  const [category, setCategory] = useState<string>(preset.category);
  const [icon, setIcon] = useState(preset.icon ?? '👤');
  const [color, setColor] = useState(preset.color ?? '#3B82F6');
  const [roleTitle, setRoleTitle] = useState(preset.roleTitle ?? '');
  const [roleGoal, setRoleGoal] = useState(preset.roleGoal ?? '');
  const [roleBackstory, setRoleBackstory] = useState(preset.roleBackstory ?? '');
  const [skillsInput, setSkillsInput] = useState('');
  const [skills, setSkills] = useState<string[]>(() => {
    const s = preset.skills ?? [];
    return s.map((x) => (typeof x === 'string' ? x : (x as any).name ?? String(x)));
  });
  const [toolsInput, setToolsInput] = useState('');
  const [tools, setTools] = useState<string[]>(() => {
    const t = preset.tools ?? [];
    return t.map((x) => (typeof x === 'string' ? x : (x as any).name ?? String(x)));
  });
  const [systemPrompt, setSystemPrompt] = useState(preset.systemPrompt ?? '');
  const [maxTasks, setMaxTasks] = useState(preset.defaultMaxConcurrentTasks ?? 2);
  const [canDelegate, setCanDelegate] = useState(preset.defaultCanDelegate ?? false);
  const [canEscalate, setCanEscalate] = useState(preset.defaultCanEscalate ?? true);

  const addSkill = () => {
    const v = skillsInput.trim();
    if (v && !skills.includes(v)) {
      setSkills([...skills, v]);
    }
    setSkillsInput('');
  };

  const removeSkill = (s: string) => setSkills(skills.filter((x) => x !== s));

  const addTool = () => {
    const v = toolsInput.trim();
    if (v && !tools.includes(v)) {
      setTools([...tools, v]);
    }
    setToolsInput('');
  };

  const removeTool = (t: string) => setTools(tools.filter((x) => x !== t));

  const handleSave = async () => {
    try {
      await dispatch(
        updateAgentPreset({
          id: preset.id,
          updates: {
            name,
            description,
            category,
            icon,
            color,
            roleTitle,
            roleGoal,
            roleBackstory,
            skills,
            tools,
            systemPrompt,
            defaultMaxConcurrentTasks: maxTasks,
            defaultCanDelegate: canDelegate,
            defaultCanEscalate: canEscalate,
          } as any,
        })
      ).unwrap();
      onSave();
    } catch (err) {
      alert('保存失败: ' + (err instanceof Error ? err.message : String(err)));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <h3 className="text-base font-semibold text-claude-text">编辑模板</h3>
          <button onClick={onClose} className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary">✕</button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* 名称 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">名称</label>
            <input
              type="text" value={name} onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
              placeholder="模板名称"
            />
          </div>

          {/* 描述 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">描述</label>
            <textarea
              value={description} onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm resize-none"
              placeholder="简短描述该模板的用途"
            />
          </div>

          {/* 类别 + 图标 + 颜色 */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-claude-textSecondary mb-1">类别</label>
              <select
                value={category} onChange={(e) => setCategory(e.target.value)}
                className="w-full px-2 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
              >
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-claude-textSecondary mb-1">图标</label>
              <input
                type="text" value={icon} onChange={(e) => setIcon(e.target.value)}
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                placeholder="emoji"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-claude-textSecondary mb-1">颜色</label>
              <div className="flex items-center gap-2">
                <input
                  type="color" value={color} onChange={(e) => setColor(e.target.value)}
                  className="w-8 h-8 rounded border border-claude-border cursor-pointer"
                />
                <input
                  type="text" value={color} onChange={(e) => setColor(e.target.value)}
                  className="flex-1 px-2 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs font-mono"
                />
              </div>
            </div>
          </div>

          {/* 职位 + 角色目标 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-claude-textSecondary mb-1">职位</label>
              <input
                type="text" value={roleTitle} onChange={(e) => setRoleTitle(e.target.value)}
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                placeholder="例如：CEO"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-claude-textSecondary mb-1">角色目标</label>
              <input
                type="text" value={roleGoal} onChange={(e) => setRoleGoal(e.target.value)}
                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                placeholder="该角色的核心目标"
              />
            </div>
          </div>

          {/* 角色背景 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">角色背景</label>
            <textarea
              value={roleBackstory} onChange={(e) => setRoleBackstory(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm resize-none"
              placeholder="角色的背景故事和能力描述"
            />
          </div>

          {/* 技能 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">技能</label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {skills.map((s) => (
                <span key={s} className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-claude-surfaceInset border border-claude-border/50 text-claude-text">
                  {s}
                  <button onClick={() => removeSkill(s)} className="text-claude-textSecondary hover:text-red-500">×</button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text" value={skillsInput} onChange={(e) => setSkillsInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addSkill())}
                className="flex-1 px-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs"
                placeholder="输入技能名称，回车添加"
              />
              <button onClick={addSkill} className="px-3 py-1.5 text-xs bg-claude-accent text-white rounded-lg">添加</button>
            </div>
          </div>

          {/* 工具 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">工具</label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {tools.map((t) => (
                <span key={t} className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-claude-accent/5 border border-claude-accent/20 text-claude-accent">
                  🔧 {t}
                  <button onClick={() => removeTool(t)} className="text-claude-textSecondary hover:text-red-500">×</button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                type="text" value={toolsInput} onChange={(e) => setToolsInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addTool())}
                className="flex-1 px-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs"
                placeholder="输入工具名称，回车添加"
              />
              <button onClick={addTool} className="px-3 py-1.5 text-xs bg-claude-accent text-white rounded-lg">添加</button>
            </div>
          </div>

          {/* 系统提示词 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-1">系统提示词 (System Prompt)</label>
            <textarea
              value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)}
              rows={4}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-xs resize-none font-mono"
              placeholder="Agent 的 System Prompt..."
            />
          </div>

          {/* 运行参数 */}
          <div>
            <label className="block text-xs font-medium text-claude-textSecondary mb-2">运行参数</label>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] text-claude-textSecondary mb-1">最大并发任务</label>
                <input
                  type="number" min={1} max={10}
                  value={maxTasks} onChange={(e) => setMaxTasks(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm text-claude-text cursor-pointer">
                  <input
                    type="checkbox" checked={canDelegate}
                    onChange={(e) => setCanDelegate(e.target.checked)}
                    className="rounded"
                  />
                  可委派
                </label>
              </div>
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm text-claude-text cursor-pointer">
                  <input
                    type="checkbox" checked={canEscalate}
                    onChange={(e) => setCanEscalate(e.target.checked)}
                    className="rounded"
                  />
                  可升级
                </label>
              </div>
            </div>
          </div>
        </div>

        <div className="flex gap-3 justify-end px-5 py-3 border-t border-claude-border">
          <button onClick={onClose} className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm">
            取消
          </button>
          <button onClick={handleSave} className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium">
            保存修改
          </button>
        </div>
      </div>
    </div>
  );
}

// ====== DeleteConfirmModal ======
// ⚠️ v1.0.33：同 PresetEditorModal，导出给模板库弹窗复用。
export function DeleteConfirmModal({
  name,
  onConfirm,
  onCancel,
}: {
  name: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative bg-white rounded-xl shadow-2xl p-6 max-w-sm w-full">
        <h3 className="text-lg font-semibold text-claude-text mb-2">确认隐藏</h3>
        <p className="text-sm text-claude-textSecondary mb-6">
          确定要隐藏模板「{name}」吗？隐藏后可在预设库中恢复。
        </p>
        <div className="flex gap-3 justify-end">
          <button onClick={onCancel} className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm">
            取消
          </button>
          <button onClick={onConfirm} className="px-4 py-2 bg-red-500 text-white rounded-lg text-sm">
            确认隐藏
          </button>
        </div>
      </div>
    </div>
  );
}

export default EmployeeTemplatePanel;
