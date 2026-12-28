// @ts-nocheck
// file-length-exempt: CharacterSettingsModal.tsx: 角色 46 字段编辑 + 真人形象（B2）+ 员工关联；与 character → employee 迁移强耦合，留 character 迁移完成后处理

import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { open } from '@tauri-apps/plugin-dialog';

import { type RootState, type AppDispatch } from '../../store';
import { agentRuntimeSlice } from '../../store/agentRuntimeSlice';
import { fetchRealAvatarModels } from '../../store/realAvatarSlice';
import { RealAvatarSelector } from '../../components/avatar/RealAvatarSelector';
import { RealAvatarCreator } from '../../components/avatar/RealAvatarCreator';
import StageErrorBoundary from '../../components/avatar/StageErrorBoundary';
import type { CharacterCard, AvatarParams } from '../../services/character';
import type { ModelEntry } from '../../services/llm';
import { resolveEntryApiKey } from '../../services/llm';
import {
  updateEmployee,
  createEmployee,
  selectAllEmployees,
} from '../../store/slices/employee.slice';
import { employeeToCharacterCard, characterCardToUpdateInput, characterCardToCreateInput } from '../../services/characterEmployee';
import { defaultSettings } from '../../services/settings';
import { ImSettingsTab } from './ImSettingsTab';
import { normalizeAvatarType } from '@clawdao/shared-types';
import { useAssetUrl } from '../../hooks/useAssetUrl';
// v1.0.33 / plan 052 D-4：简化版「关联已安装应用」。此前本弹窗渲染的是
// 旧 `ApplicationsTab`（逐员工手填连接配置），简化版写好了却从未接上。
import { InstalledAppsTab } from './InstalledAppsTab';
// v1.0.25 fix-llm-chat-params — chatParams editor at the call site
// (per-character / per-employee). The user said "使用参数在使用的页面
// 去配置更合适" — this is "the page" for per-character LLM params.
import { ChatParamsEditor } from '../../components/model-management/ChatParamsEditor';

// v1.0.39 —— VRM / Live2D 渲染器与 stub 组件已删除，形象类型只剩 real / none。
type AvatarType = import('@clawdao/shared-types').AvatarType;
type SettingsTab = 'character_card' | 'modules' | 'avatar_model' | 'im' | 'skills' | 'memory' | 'data' | 'applications' | 'scene' | 'stage';

const SETTINGS_TABS: { key: SettingsTab; label: string; icon: string }[] = [
  { key: 'character_card', label: '个性', icon: '🎭' },
  { key: 'modules',        label: '五官', icon: '🧠' },
  { key: 'avatar_model',   label: '形象', icon: '🎨' },
  { key: 'im',             label: 'IM',   icon: '💬' },
  // v1.0.33 / plan 052 §0.2.4：删掉 能力/记忆/数据 三个 Tab。
  // ⚠️ **删 Tab ≠ 删能力**：记忆与数据背后是 memory_v2 / knowledge_base_ids /
  //   dreaming 全套体系，plan 053 的员工记忆也依赖它 —— **底层一行不动**。
  { key: 'applications',   label: '应用', icon: '📱' },
];

interface CharacterSettingsModalProps {
  mode: 'create' | 'edit';
  employeeId?: string;
  orgId?: string;
  onClose: () => void;
  /** plan 098 W5 — 从老板页 IM 徽标直接打开「IM」Tab。 */
  initialTab?: SettingsTab;
  /** plan 098 W5 — 同时定位到指定平台（feishu / dingtalk / ...）。 */
  initialImPlatform?: IMChannelType;
}

// v1.0.33 / plan 052 B-8：这份 8 项候选表原本在**两个文件里各写一遍**
// （与 `employees/components/employee-detail.tsx`）⇒ 必然漂移。现统一取唯一实现。
// ⚠️ 标签**不是门禁** —— 真正的语义在 systemPrompt（plan 052 §0.2.1）。
import {
  CAPABILITY_OPTIONS,
  isKnownCapability,
} from '../../services/employeeCapabilityOptions';
// ⭐ v1.0.33 / fix-37 —— 员工模型解析的**唯一口径**（派工路同一份）。
import { resolveEmployeeLlm } from '../../services/llm/employeeLlm';
// ⭐ v1.0.33 / fix-52 —— 回显 / 悬空判断 / 铅笔弹窗
import { findEntryByProviderRef } from '../../services/llm/employeeBinding';
// ⭐ v1.0.40 / plan 196 P0-2 —— 官方算力开启时，员工「指定模型」只该列官方
// 白名单模型（否则那条 pin 会把**自定义 Key** 用起来 ⇒ 官方算力开着却不消耗
// 官方算力，「算力监控」永远没数）。过滤函数与模型弹窗**同一份**。
import {
  filterEntriesByComputeSource,
  isOfficialComputeOn,
} from '../../components/model-management/computeSource';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
import { ModelPickerPopover } from '../../components/chat/ModelPickerPopover';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import { sttLocalUrlForEntry } from '../../services/stt-endpoint';
import type { IMChannel, IMChannelType } from '@clawdao/shared-types';

const EMPTY_CHARACTER: CharacterCard = {
  id: '',
  name: '',
  systemPrompt: 'You are a helpful assistant.',
  role: 'member',
  capabilities: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

export const CharacterSettingsModal: React.FC<CharacterSettingsModalProps> = ({
  mode,
  employeeId,
  orgId,
  onClose,
  initialTab,
  initialImPlatform,
}) => {
  const dispatch = useDispatch<AppDispatch>();

  const employees = useSelector(selectAllEmployees);
  const modelState = useSelector((state: RootState) => state.model);
  const modelEntries = modelState?.entries ?? [];
  const llmEntries = modelEntries.filter((e: ModelEntry) => e.type === 'llm' && e.enabled);
  /**
   * ⭐ v1.0.40 / plan 196 P0-2 —— 算力来源（与 resolver 第 0 步同源）。
   *
   * `llmEntries` 保持**不过滤**：回显 / 悬空判断 / 保存都还要认得员工当前
   * 绑定的那条（哪怕它是自定义引擎）。被过滤的只有**可选**的那些（见
   * `selectableLlmEntries`）—— 两者混用会让「当前值」变成「已删除」。
   */
  const activeLlmId = modelState?.activeModelIds?.llm ?? null;
  const officialOn = isOfficialComputeOn(activeLlmId);
  const selectableLlmEntries = filterEntriesByComputeSource(llmEntries, activeLlmId);
  const visionEngines = modelEntries.filter((e: ModelEntry) => e.type === 'vision' && e.enabled);
  const ttsEngines = modelEntries.filter((e: ModelEntry) => e.type === 'tts' && e.enabled);
  const sttEngines = modelEntries.filter((e: ModelEntry) => e.type === 'stt' && e.enabled);
  const settings = defaultSettings as any;

  // ⭐ v1.0.33 / fix-37 —— 「跟随 CEO」**现在真的跟 CEO**（引擎与模型都跟）。
  //   这里显示 CEO 当前实际会用的那一个 ⇒ 用户不必猜「跟随」到底跟谁、
  //   跟哪个模型（2026-10-28 用户原话：「之前不是用默认兜底吗？」）。
  //
  //   解析口径与派工路**同一份**（`services/llm/employeeLlm.ts`）⇒
  //   界面显示的与实际执行的**必然一致**。
  const ceoBinding = useMemo(() => {
    const ceo = employees.find((e: any) => e.role === 'director') ?? null;
    if (!ceo) return null;
    return resolveEmployeeLlm({
      employee: null,
      employees,
      ceo,
      modelState,
    }).binding ?? null;
  }, [employees, modelState]);

  const character = useMemo(() => {
    if (mode === 'create') return EMPTY_CHARACTER;
    return employees.map(employeeToCharacterCard).find((c: CharacterCard) => c.id === employeeId) || null;
  }, [employees, employeeId, mode]);

  const [settingsTab, setSettingsTab] = useState<SettingsTab>(initialTab ?? 'character_card');
  const [settingsCharacter, setSettingsCharacter] = useState<CharacterCard | null>(character);
  const [moduleDetailFor, setModuleDetailFor] = useState<string | null>(null);
  const [avatarSubTab, setAvatarSubTab] = useState<'type' | 'params'>('type');
  const [previewLoadFailed, setPreviewLoadFailed] = useState(false);
  const [showRealAvatarCreator, setShowRealAvatarCreator] = useState(false);
  const [customCapability, setCustomCapability] = useState('');
  // v1.0.33 / plan 052 D-4：「个性」Tab 分层 ——
  //   前置高频字段不折叠 /「更多设置」默认收起 /「记忆与数据」再嵌一层
  const [showMoreSettings, setShowMoreSettings] = useState(false);
  // ⭐ fix-52 —— 运行配置的铅笔弹窗（与 CEO 头部共用组件）
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showMemoryAndData, setShowMemoryAndData] = useState(false);
  const [saving, setSaving] = useState(false);

  /**
   * 形象类型的**唯一读口径** —— 老角色卡里可能仍是已废弃的 'vrm' / 'live2d'
   * （v1.0.39 前写入的），这里统一降级成 'none'，不给用户一个选不回来的死值。
   */
  const settingAvatarType = normalizeAvatarType(settingsCharacter?.avatarType);

  /**
   * ⭐ v1.0.40「图片形象」预览：照片路径与 real 复用 `avatarModelFilePath`
   * （asset:// 在 WebView 的 <img> 里读不了 ⇒ 走 useAssetUrl 转 blob:）。
   * ⚠️ 只在类型是 image 时才去读文件 —— real 的那份是视频，别白白读成 blob。
   */
  const imageAvatarPreviewUrl = useAssetUrl(
    settingAvatarType === 'image'
      ? (settingsCharacter?.avatarModelFilePath || settingsCharacter?.avatarModelUrl || null)
      : null,
  );

  /** 选一张本地图片作为图片形象（Tauri 文件对话框，与场景背景同一个选图口径）。 */
  const pickImageAvatar = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
      });
      if (selected && typeof selected === 'string') {
        setSettingsCharacter((prev) =>
          prev
            ? { ...prev, avatarType: 'image', avatarModelFilePath: selected, avatarModelUrl: undefined }
            : prev,
        );
      }
    } catch (e) {
      console.error('[CharacterSettingsModal] 选择图片形象失败:', e);
    }
  }, []);

  /**
   * ⭐ fix-52 —— 运行配置的回显口径（**只在这里**做 entry id ⇄ 库值映射）。
   *
   * 旧代码 `value={provider.engineId}` + 选项 `entry.id`：库里若是 wire id
   * （`minimax-cn`）⇒ 无匹配 ⇒ 浏览器显示第一项「跟随 CEO」—— UI 在撒谎。
   */
  const runConfig = useMemo(() => {
    const ref = settingsCharacter?.provider?.engineId;
    const entry = findEntryByProviderRef(llmEntries, ref);
    const model = settingsCharacter?.provider?.model || '';
    const followCeo = !ref;
    const dangling = !!ref && !entry;
    const effectiveModel = entry
      ? (model || entry.defaultModel || entry.models?.[0] || '—')
      : '—';
    return {
      ref,
      entry,
      model,
      followCeo,
      dangling,
      engineValue: entry?.id ?? (ref || ''),
      effectiveLabel: followCeo
        ? (ceoBinding ? `${ceoBinding.entry.name} / ${ceoBinding.modelName}` : 'CEO 当前模型')
        : entry
          ? `${entry.name} / ${effectiveModel}`
          : `⚠️ 引擎已删除：${ref}`,
      source: followCeo ? '跟随 CEO' : (entry ? '员工指定' : '悬空引用'),
    };
  }, [settingsCharacter?.provider, llmEntries, ceoBinding]);

  /**
   * ⭐ v1.0.40 / plan 196 P0-2 —— 官方算力开着，但这个员工仍绑着**自定义**引擎。
   *
   * ⚠️ 这不是「显示问题」：员工 pin 在 `resolveEmployeeLlm` ① / `resolveCharacterLLM`
   * 里**优先于**官方总开关 ⇒ 这名员工实际仍走自定义 Key、**不消耗官方算力**。
   * 若不显式说明，下拉框被过滤后浏览器会显示第一项「跟随 CEO」，
   * 而实际跑的是自定义引擎 ⇒ UI 在撒谎。
   */
  const pinnedOutsideOfficial =
    officialOn && !!runConfig.entry && runConfig.entry.id !== OFFICIAL_GATEWAY_ENTRY_ID;

  useEffect(() => {
    setSettingsCharacter(character);
    setSettingsTab(initialTab ?? 'character_card');
    setModuleDetailFor(null);
    setPreviewLoadFailed(false);
    setAvatarSubTab('type');
    setCustomCapability('');
  }, [character?.id, mode, initialTab]);

  const toggleCapability = useCallback((capId: string) => {
    setSettingsCharacter((prev) => {
      if (!prev) return prev;
      const caps = prev.capabilities || [];
      return {
        ...prev,
        capabilities: caps.includes(capId)
          ? caps.filter((c) => c !== capId)
          : [...caps, capId],
      };
    });
  }, []);

  const addCustomCapability = useCallback(() => {
    const trimmed = customCapability.trim();
    if (!trimmed) return;
    setSettingsCharacter((prev) => {
      if (!prev) return prev;
      const caps = prev.capabilities || [];
      if (caps.includes(trimmed)) return prev;
      return { ...prev, capabilities: [...caps, trimmed] };
    });
    setCustomCapability('');
  }, [customCapability]);

  const removeCapability = useCallback((capId: string) => {
    setSettingsCharacter((prev) => {
      if (!prev) return prev;
      return { ...prev, capabilities: (prev.capabilities || []).filter((c) => c !== capId) };
    });
  }, []);

  /**
   * plan 098 W4 —— 扫码成功后只把 channels 落库（不把其它未保存的编辑一起写掉）。
   * 用 store 里的员工做底，合并新的 channels。
   */
  const persistChannelsOnly = useCallback(
    async (nextChannels: IMChannel[]) => {
      const id = settingsCharacter?.id;
      if (!id) return;
      const stored = employees.find((e: { id: string }) => e.id === id);
      if (!stored) return;
      const card = { ...employeeToCharacterCard(stored), channels: nextChannels };
      await dispatch(
        updateEmployee(characterCardToUpdateInput(card, undefined, llmEntries)),
      ).unwrap();
      setSettingsCharacter((prev) =>
        prev ? { ...prev, channels: nextChannels } : prev,
      );
    },
    [settingsCharacter?.id, employees, llmEntries, dispatch],
  );

  const handleSave = useCallback(async () => {
    if (!settingsCharacter) return;
    if (!settingsCharacter.name.trim()) {
      alert('请填写员工姓名');
      return;
    }
    if (mode === 'create' && !orgId) {
      alert('无法创建员工：未找到组织信息，请先创建或选择一个组织');
      return;
    }
    setSaving(true);
    try {
      if (mode === 'create') {
        await dispatch(createEmployee(characterCardToCreateInput(settingsCharacter, orgId!, llmEntries))).unwrap();
      } else {
        await dispatch(updateEmployee(characterCardToUpdateInput(settingsCharacter, undefined, llmEntries))).unwrap();
      }
      onClose();
    } catch (err: any) {
      const msg = err?.message || String(err) || '未知错误';
      console.error(`[CharacterSettingsModal] ${mode === 'create' ? '创建' : '更新'}员工失败:`, err);
      alert(`${mode === 'create' ? '创建' : '保存'}失败: ${msg}`);
    } finally {
      setSaving(false);
    }
  }, [settingsCharacter, mode, orgId, dispatch, onClose]);

  return (
    <>
      {settingsCharacter && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-claude-surface rounded-xl shadow-modal w-[90vw] max-w-[80rem] h-[85vh] flex overflow-hidden">
            {/* 左侧导航 */}
            <div className="w-44 border-r border-claude-border flex flex-col bg-claude-surface shrink-0">
              <div className="p-4 border-b border-claude-border">
                <h3 className="text-sm font-semibold text-claude-text">
                  {mode === 'create' ? '新建员工' : '员工设置'}
                </h3>
                <p className="text-xs text-claude-textSecondary mt-1 truncate">
                  {settingsCharacter.name || '请填写员工信息'}
                </p>
              </div>
              <div className="flex-1 overflow-auto py-2">
                {SETTINGS_TABS.map((tab) => (
                  <button
                    key={tab.key}
                    onClick={() => setSettingsTab(tab.key)}
                    className={`w-full text-left px-4 py-2.5 text-sm transition-colors flex items-center gap-2 ${
                      settingsTab === tab.key
                        ? 'bg-claude-accent/10 text-claude-accent font-medium'
                        : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
                    }`}
                  >
                    <span>{tab.icon}</span>
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
              <div className="p-3 border-t border-claude-border">
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="w-full px-3 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {saving ? '保存中...' : (mode === 'create' ? '创建员工' : '保存')}
                </button>
                <button
                  onClick={onClose}
                  className="w-full mt-2 px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors"
                >
                  取消
                </button>
              </div>
            </div>

            {/* 中间设置内容 */}
            <div className="flex-1 min-w-0 overflow-auto p-6 bg-claude-bg">
              {/* 角色卡 — 丰富的个性化设置 */}
              {settingsTab === 'character_card' && (
                <div className="space-y-4 w-full">
                  <h4 className="text-base font-medium text-claude-text">🎭 个性</h4>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* 左栏：基础信息 */}
                    <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                      {/* ⚠️ v1.0.33 / plan 052 demo §1：按设计稿重排为
                          「基础信息 = 5 个高频字段聚合」。其中 systemPrompt 与
                          isFallback 是 plan 053 三层兜底的**承重字段**
                          （前者是 L1 语义匹配依据、后者是 L2 判据），
                          出错就直接导致派工失败 ⇒ 必须一眼可见。
                          描述/标签/个性/职位/部门移入折叠区「📝 补充信息」。 */}
                      <div className="flex items-center justify-between">
                        <h5 className="text-sm font-medium text-claude-text">📋 基础信息</h5>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent">高频 · 永远可见</span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">名称</label>
                          <input
                            type="text"
                            value={settingsCharacter.name}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, name: e.target.value })}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">类别</label>
                          <select
                            value={settingsCharacter.category || 'general'}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, category: e.target.value })}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          >
                            {['general','content','enterprise','development','marketing','support'].map((c) => (
                              <option key={c} value={c}>
                                {{ general:'通用', content:'内容', enterprise:'企业',
                                   development:'开发', marketing:'营销', support:'支持' }[c] ?? c}
                              </option>
                            ))}
                          </select>
                          <p className="text-[10px] text-claude-textSecondary mt-1">市场检索用</p>
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">角色</label>
                          <select
                            value={settingsCharacter.role || 'member'}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, role: e.target.value as CharacterCard['role'] })}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          >
                            <option value="member">成员</option>
                            <option value="manager">经理</option>
                            <option value="director">CEO</option>
                          </select>
                          <p className="text-[10px] text-claude-textSecondary mt-1">影响派工</p>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs text-claude-textSecondary mb-1">系统提示词</label>
                        <textarea
                          value={settingsCharacter.systemPrompt}
                          onChange={(e) => setSettingsCharacter({ ...settingsCharacter, systemPrompt: e.target.value })}
                          placeholder="定义角色的行为、知识和限制..."
                          rows={5}
                          className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                        />
                        <p className="text-[10px] text-claude-textSecondary mt-1">
                          ★ 过去散落在「角色 / 性格 / 能力 / 工具说明」里的全部语义，现在这一处说清。
                          CEO 派工时<b>先读这段判断相关性</b> —— 不再依赖标签匹配。
                        </p>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">兜底员工</label>
                          <select
                            value={settingsCharacter.isFallback ? 'true' : 'false'}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, isFallback: e.target.value === 'true' })}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          >
                            <option value="false">否</option>
                            <option value="true">是 — 没有精确匹配时由他接单</option>
                          </select>
                          <p className="text-[10px] text-claude-textSecondary mt-1">
                            plan 053 L2 判据 · 全局至多 1 名。
                          </p>
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">
                            工具权限 <span className="text-[10px] px-1 rounded bg-claude-accent/10 text-claude-accent">运行时权限 · 不受系统提示词约束</span>
                          </label>
                          <select
                            value={settingsCharacter.toolAccess || 'readwrite'}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, toolAccess: e.target.value as CharacterCard['toolAccess'] })}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          >
                            <option value="readwrite">可读写 + 可执行命令（默认）</option>
                            <option value="read">只读</option>
                            <option value="none">无工具</option>
                          </select>
                          <p className="text-[10px] text-claude-textSecondary mt-1">
                            默认给最大权限，不让配置成为使用门槛。
                            ⚠️ 但在系统提示词里写「别用 bash」<b>拦不住</b>它。
                          </p>
                        </div>
                      </div>
                      {/* ⚠️ v1.0.33：能力标签原先在「更多设置」折叠区里，
                          本轮按用户要求移到「📋 基础信息」下方 ——
                          它与系统提示词 / 兜底员工同属「这个员工能干什么」的高频判断依据，
                          不该藏在需要展开才看得见的低频折叠区里。
                          外壳由「卡片」改为「分隔线」：它现在嵌在基础信息这张卡内，
                          再套一层卡片会变成卡中卡。 */}
                      {/* 能力标签（可选）—— 原「能力」Tab 内容 */}
                      <div className="border-t border-claude-border pt-4 mt-1 space-y-3">
                        <div>
                          <h5 className="text-sm font-medium text-claude-text">能力标签（可选）</h5>
                          <p className="text-xs text-claude-textSecondary mt-1">
                            仅用于检索加速。CEO 判断能不能派活先读<b>系统提示词</b>；留空也能正常工作。
                          </p>
                        </div>
                        {/* ⚠️ v1.0.33 二次返工：**自由堆积**，不做等分拉伸。
                          前一版用 `flex-1 min-w-[7.5rem]` 想「铺满」，结果**更糟** ——
                          flex-1 让每个按钮尽量伸展，容器一窄就退化成**一列**，
                          比原来的两列还挤（用户截图）。
                          ⇒ 现在不设任何 flex 生长 / 最小宽度：按钮按文字自然宽度排列，
                          flex-wrap 自动换行，放不下就换行直到铺满。
                          这才是「自由堆积」—— 列数由容器宽度与文字长度自然决定，不写死。 */}
                        <div className="flex flex-wrap gap-2">
                          {CAPABILITY_OPTIONS.map((cap) => {
                            const sel = (settingsCharacter.capabilities || []).includes(cap.id);
                            return (
                              <button key={cap.id} type="button" onClick={() => toggleCapability(cap.id)}
                                className={`px-3 py-2 rounded-lg text-sm border transition-colors ${
                                  sel ? 'bg-claude-accent/10 border-claude-accent text-claude-accent'
                                      : 'bg-claude-surfaceInset border-claude-border text-claude-textSecondary hover:text-claude-text'
                                }`}
                              >{cap.label}</button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {(settingsCharacter.capabilities || []).filter((c) => !isKnownCapability(c)).map((cap) => (
                            <span key={cap}
                              className="inline-flex items-center gap-1 px-2 py-1 bg-claude-accent/10 text-claude-accent rounded text-xs">
                              {cap}
                              <button type="button" onClick={() => removeCapability(cap)} className="hover:text-claude-text">×</button>
                            </span>
                          ))}
                        </div>
                        {/* ⚠️ v1.0.33：input 加 `min-w-0`（flex 子项默认 min-width:auto，
                            会把输入框顶到容器宽度之外），button 加 `shrink-0 whitespace-nowrap`
                            —— 否则「添加」二字被压成竖排（用户截图里可见）。 */}
                        <div className="flex gap-2">
                          <input type="text" value={customCapability}
                            onChange={(e) => setCustomCapability(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomCapability(); } }}
                            placeholder="输入自定义能力，按回车添加"
                            className="flex-1 min-w-0 px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm" />
                          <button onClick={addCustomCapability}
                            className="shrink-0 whitespace-nowrap px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm text-claude-textSecondary hover:text-claude-text transition-colors">添加</button>
                        </div>
                      </div>

                      {/* ⭐⭐ v1.0.33 / fix-52 —— 「运行配置」搬到这里：
                          **基础信息底部 / 能力标签之后**（左栏，永远可见），
                          不再藏在右栏「更多设置（默认收起）」里。
                          用户 2026-10-31 批注：「移到基础信息底部即可，不是新增 Tab」。 */}
                      <div className="border-t border-claude-border pt-4 mt-1 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <h5 className="text-sm font-medium text-claude-text">🧩 运行配置</h5>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent shrink-0">
                              常用 · 永远可见
                            </span>
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => setShowModelPicker((v) => !v)}
                                className="p-1 rounded-md border border-claude-border bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-accent hover:border-claude-accent/40 transition-colors"
                                title="打开模型列表（含 effort 档位）"
                                aria-label="选择模型"
                                aria-expanded={showModelPicker}
                              >
                                <PencilSquareIcon className="w-3.5 h-3.5" />
                              </button>
                              {showModelPicker && (
                                <ModelPickerPopover
                                  title="选择该员工的模型"
                                  entries={selectableLlmEntries}
                                  current={{
                                    entryId: runConfig.entry?.id,
                                    model: runConfig.model || runConfig.entry?.defaultModel,
                                  }}
                                  onSelect={(sel) => {
                                    setSettingsCharacter({
                                      ...settingsCharacter,
                                      provider: {
                                        ...settingsCharacter.provider,
                                        engineId: sel.entry.id,
                                        model: sel.model,
                                      },
                                    });
                                    setShowModelPicker(false);
                                  }}
                                  onClose={() => setShowModelPicker(false)}
                                />
                              )}
                            </div>
                          </div>
                        </div>

                        {/* 两个模式：跟随 CEO / 指定模型（语义与 fix-37 一致，只是位置变了） */}
                        <div className="inline-flex rounded-lg border border-claude-border bg-claude-surfaceInset p-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              // 跟随 CEO = 清掉 binding 两键，但**保留**用户其它偏好
                              // （temperature / maxTokens / chatParams）——
                              // 它们不是 binding，不该被这次切换抹掉。
                              const prev = settingsCharacter.provider;
                              if (!prev) {
                                setSettingsCharacter({ ...settingsCharacter, provider: undefined });
                                return;
                              }
                              const { engineId: _e, model: _m, ...rest } = prev;
                              void _e;
                              void _m;
                              setSettingsCharacter({
                                ...settingsCharacter,
                                provider: Object.keys(rest).length > 0 ? rest : undefined,
                              });
                            }}
                            className={`px-3 py-1 rounded-md text-xs transition-colors ${
                              runConfig.followCeo
                                ? 'bg-claude-surface text-claude-accent font-medium shadow-sm'
                                : 'text-claude-textSecondary hover:text-claude-text'
                            }`}
                          >
                            跟随 CEO（默认）
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!runConfig.followCeo) return;
                              // 从 CEO 的模型起手，避免「切过去先空一屏」
                              // ⭐ plan 196 P0-2：官方算力开着时，起手条目必须是
                              // **可选**的那批（否则一上来就写下一个自定义 pin）。
                              const seedEntry = ceoBinding?.entry ?? selectableLlmEntries[0] ?? llmEntries[0];
                              if (!seedEntry) return;
                              setSettingsCharacter({
                                ...settingsCharacter,
                                provider: {
                                  ...settingsCharacter.provider,
                                  engineId: seedEntry.id,
                                  model: ceoBinding?.modelName || seedEntry.defaultModel || seedEntry.models?.[0],
                                },
                              });
                            }}
                            className={`px-3 py-1 rounded-md text-xs transition-colors ${
                              !runConfig.followCeo
                                ? 'bg-claude-surface text-claude-accent font-medium shadow-sm'
                                : 'text-claude-textSecondary hover:text-claude-text'
                            }`}
                          >
                            指定模型
                          </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">LLM 引擎（服务商）</label>
                            <select
                              value={runConfig.engineValue}
                              disabled={runConfig.followCeo}
                              onChange={(e) => {
                                const nextId = e.target.value || undefined;
                                const nextEntry = selectableLlmEntries.find((x) => x.id === nextId);
                                setSettingsCharacter({
                                  ...settingsCharacter,
                                  provider: nextId
                                    ? {
                                        ...settingsCharacter.provider,
                                        engineId: nextId,
                                        model: nextEntry ? (nextEntry.defaultModel || nextEntry.models?.[0]) : undefined,
                                      }
                                    : undefined,
                                });
                              }}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <option value="">跟随 CEO</option>
                              {runConfig.dangling && runConfig.ref && (
                                <option value={runConfig.ref}>⚠️ 引擎已删除：{runConfig.ref}</option>
                              )}
                              {/* ⭐ plan 196 P0-2：官方算力开着而员工仍绑自定义引擎时，
                                  当前值必须**留在选项里**，否则浏览器会静默显示第一项
                                  「跟随 CEO」⇒ UI 与实际（仍走自定义算力）不符。 */}
                              {pinnedOutsideOfficial && runConfig.entry && (
                                <option value={runConfig.engineValue}>
                                  ⚠️ 当前绑定：{runConfig.entry.name}（不走官方算力）
                                </option>
                              )}
                              {selectableLlmEntries.map((entry) => (
                                <option key={entry.id} value={entry.id}>{entry.name}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">模型（该引擎下的具体模型）</label>
                            <select
                              value={runConfig.model}
                              disabled={runConfig.followCeo || !runConfig.entry}
                              onChange={(e) => setSettingsCharacter({
                                ...settingsCharacter,
                                provider: { ...settingsCharacter.provider, model: e.target.value || undefined },
                              })}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              <option value="">跟随引擎默认</option>
                              {(runConfig.entry?.models || []).map((m: string) => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                              {/* 旧值不在当前引擎模型清单里时也要能回显（不许静默改成别的） */}
                              {runConfig.model && !(runConfig.entry?.models || []).includes(runConfig.model) && (
                                <option value={runConfig.model}>{runConfig.model}（旧值）</option>
                              )}
                            </select>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 text-xs min-w-0">
                          <span className="text-claude-textSecondary shrink-0">实际生效</span>
                          <span className={`font-medium truncate ${runConfig.dangling ? 'text-red-500' : 'text-claude-text'}`}>
                            {runConfig.effectiveLabel}
                          </span>
                          <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent shrink-0">
                            {runConfig.source}
                          </span>
                        </div>

                        <p className="text-[10px] text-claude-textSecondary leading-relaxed">
                          {runConfig.followCeo
                            ? '跟随 CEO：不存快照，每次调用时读 CEO 当前模型（CEO 换了，下一轮自动跟上）。'
                            : '指定模型：只对这个员工生效；落库统一存服务商 wire id + 具体模型。'}
                          {' '}员工聊天 / CEO 派工 / 定时任务都读这一份配置。
                        </p>

                        {runConfig.dangling && (
                          <p className="text-[10px] text-red-500">
                            ⚠️ 这个引擎在模型管理里已被删除 —— 请重新选择（不会自动回落到「跟随 CEO」）。
                          </p>
                        )}

                        {/* ⭐ v1.0.40 / plan 196 P0-2 —— 官方算力开启时的口径说明。 */}
                        {officialOn && (
                          <p className="text-[10px] text-amber-600 leading-relaxed">
                            官方算力开启中：这里只能选官方白名单模型。
                            {pinnedOutsideOfficial
                              ? '该员工当前仍绑定自定义引擎 —— 实际请求会继续走自定义算力（不消耗官方算力）；选「跟随 CEO」或官方模型即可改回。'
                              : '想用自定义引擎，请先到「设置 → 模型」把算力来源切回「自定义算力」。'}
                          </p>
                        )}
                      </div>
                  </div>

                    {/* 右栏：角色补充 + 对话设置 */}
                    <div className="space-y-4">
                      {/* ⚠️ v1.0.33：这里原先**又有一份系统提示词**，
                          与左栏「📋 基础信息」里的重复 ⇒ 两处可改、只存一份，
                          用户改左栏右栏不变 ⇒ 配置漂移。已删，真值唯一在基础信息。
                          本区按设计稿改称「🎭 角色补充」。 */}
                      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                        <h5 className="text-sm font-medium text-claude-text">🎭 角色补充</h5>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">角色简介 / 背景故事</label>
                          <textarea
                            value={settingsCharacter.bio || ''}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, bio: e.target.value })}
                            placeholder="角色的背景故事、身世、经历..."
                            rows={3}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">创作者备注</label>
                          <textarea
                            value={settingsCharacter.creatorNotes || ''}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, creatorNotes: e.target.value })}
                            placeholder="关于这个角色的创作思路、使用建议..."
                            rows={2}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          />
                        </div>
                      </div>

                      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                        <h5 className="text-sm font-medium text-claude-text">对话设置</h5>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">欢迎语 / 开场白</label>
                          <textarea
                            value={settingsCharacter.greeting || ''}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, greeting: e.target.value })}
                            placeholder="用户首次与角色见面时，角色会说的第一句话..."
                            rows={2}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">首次消息</label>
                          <textarea
                            value={settingsCharacter.firstMessage || ''}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, firstMessage: e.target.value })}
                            placeholder="新建会话时角色自动发送的第一条消息..."
                            rows={2}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-claude-textSecondary mb-1">示例对话</label>
                          <textarea
                            value={settingsCharacter.exampleDialogs || ''}
                            onChange={(e) => setSettingsCharacter({ ...settingsCharacter, exampleDialogs: e.target.value })}
                            placeholder="{'{{user}}'}: 你好！&#10;{'{{char}}'}: 你好呀，很高兴见到你！&#10;..."
                            rows={4}
                            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm font-mono"
                          />
                          <p className="text-[10px] text-claude-textSecondary mt-1">使用 {'{{user}}'} 和 {'{{char}}'} 占位符来定义角色说话的示例风格</p>
                        </div>
                      </div>

                      {/* ══════ v1.0.33 / plan 052 D-4：以下为折叠区 ══════
                       * 前置高频字段（名称/类别/角色/职位/系统提示词/兜底员工/
                       * 工具权限）留在上面不折叠，低频的全收进这里。 */}
                      <button type="button" onClick={() => setShowMoreSettings((v) => !v)}
                        className="w-full flex items-center justify-between px-4 py-3 rounded-lg bg-claude-surfaceInset border border-claude-border text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                      >
                        <span>更多设置（补充信息 · 调度开关）</span>
                        <span className="text-claude-textSecondary">{showMoreSettings ? '收起 ▲' : '展开 ▼'}</span>
                      </button>

                      {showMoreSettings && (
                        <div className="space-y-4">
                          {/* ⚠️ v1.0.33 / plan 052 demo §1：以下 section 是
                              从左栏「基础信息」拆出来的低频字段（描述/职位/部门/
                              标签/个性）。
                              ⭐ fix-52：运行配置**不在**这里了 —— 它已搬到左栏
                              「基础信息」底部（常用配置，永远可见）。 */}
                          <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                            <h5 className="text-sm font-medium text-claude-text">📝 补充信息</h5>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">描述</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.description || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, description: e.target.value })}
                                  placeholder="一句话描述角色"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">职位</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.title || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, title: e.target.value })}
                                  placeholder="输入职位名称"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">部门</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.department || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, department: e.target.value })}
                                  placeholder="输入部门名称"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">图标</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.icon || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, icon: e.target.value })}
                                  placeholder="如 🌱"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">颜色</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.color || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, color: e.target.value })}
                                  placeholder="如 #4A90D9"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm font-mono"
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">标签</label>
                                <input
                                  type="text"
                                  value={(settingsCharacter.tags || []).join(', ')}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })}
                                  placeholder="用逗号分隔，如：助手, 可爱, 专业"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">个性</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.personality || ''}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, personality: e.target.value })}
                                  placeholder="如：温柔、活泼、严肃"
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                            </div>
                          </div>

                          {/* 调度开关 —— 与「员工模板」面板对齐（plan 052 D-9） */}
                          <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                            <h5 className="text-sm font-medium text-claude-text">调度开关</h5>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={settingsCharacter.canDelegate !== false}
                                onChange={(e) => setSettingsCharacter({ ...settingsCharacter, canDelegate: e.target.checked })} />
                              <span className="text-xs text-claude-text">允许向下级委派</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input type="checkbox" checked={settingsCharacter.canEscalate !== false}
                                onChange={(e) => setSettingsCharacter({ ...settingsCharacter, canEscalate: e.target.checked })} />
                              <span className="text-xs text-claude-text">允许向上级上报</span>
                            </label>
                          </div>

                          {/* v1.0.33：原「执行 Agent」绑定块已删（2026-10-12 用户拍板）。
                           * 理由：执行能力已由「应用 / LLM 模型」这条主路承担 ——
                           * taskQueue.slice.ts 的执行判定是 `hasAdapter || hasDirectLlm` 双轨，
                           * 员工配了 modelProvider + modelName 就走直接 LLM，不经过 agentId。
                           *
                           * ⚠️ 只删入口，底层一行没动：`agentId` 字段仍在
                           * employee.types.ts / character.ts，imRouter / publish / install
                           * 仍读写它 —— 存量员工数据带着这个值，删字段即破坏存量兼容。
                           * 旧 agentId 命中的员工仍走 adapter 轨（那条路依然有效）。 */}

                          {/* 记忆与数据 —— 原 memory / data 两个 Tab 的内容 */}
                          <button type="button" onClick={() => setShowMemoryAndData((v) => !v)}
                            className="w-full flex items-center justify-between px-4 py-3 rounded-lg bg-claude-surfaceInset border border-claude-border text-sm text-claude-text hover:bg-claude-surfaceMuted transition-colors"
                          >
                            <span>记忆与数据
                              <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-claude-accent/10 text-claude-accent">能力保留，仅收起入口</span>
                            </span>
                            <span className="text-claude-textSecondary">{showMemoryAndData ? '收起 ▲' : '展开 ▼'}</span>
                          </button>

                          {showMemoryAndData && (
                            <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                              <div className="space-y-2">
                                <h5 className="text-sm font-medium text-claude-text">🧠 记忆</h5>
                                {([['shortTermEnabled','启用短期记忆压缩'],
                                   ['longTermEnabled','启用长期记忆']] as const).map(([k,label]) => (
                                  <label key={k} className="flex items-center gap-2 cursor-pointer">
                                    <input type="checkbox"
                                      checked={(settingsCharacter.memory as any)?.[k] ?? (k==='shortTermEnabled')}
                                      onChange={(e) => setSettingsCharacter({
                                        ...settingsCharacter,
                                        memory: { ...(settingsCharacter.memory as any), [k]: e.target.checked },
                                      })} />
                                    <span className="text-sm text-claude-text">{label}</span>
                                  </label>
                                ))}
                                <div className="flex items-center gap-2 pl-6">
                                  <span className="text-xs text-claude-textSecondary">短期记忆压缩阈值</span>
                                  <input type="number" min={0} max={1} step={0.05}
                                    value={(settingsCharacter.memory as any)?.shortTermThreshold ?? 0.8}
                                    onChange={(e) => setSettingsCharacter({
                                      ...settingsCharacter,
                                      memory: { ...(settingsCharacter.memory as any), shortTermThreshold: Number(e.target.value) },
                                    })}
                                    className="w-20 px-2 py-1 bg-claude-surfaceInset border border-claude-border rounded text-xs" />
                                </div>
                              </div>
                              <div className="space-y-2 pt-2 border-t border-claude-border/50">
                                <h5 className="text-sm font-medium text-claude-text">💾 数据</h5>
                                {([['exportEnabled','允许导出角色数据'],
                                   ['resetEnabled','允许重置角色数据']] as const).map(([k,label]) => (
                                  <label key={k} className="flex items-center gap-2 cursor-pointer">
                                    <input type="checkbox"
                                      checked={(settingsCharacter.data as any)?.[k] ?? true}
                                      onChange={(e) => setSettingsCharacter({
                                        ...settingsCharacter,
                                        data: { ...(settingsCharacter.data as any), [k]: e.target.checked },
                                      })} />
                                    <span className="text-sm text-claude-text">{label}</span>
                                  </label>
                                ))}
                              </div>
                              <p className="text-[10px] text-claude-textSecondary">
                                ⚠️ 背后是 memory_v2 / knowledge_base_ids / dreaming 全套体系，
                                plan 053 的员工记忆也依赖它们 —— 本次只把入口收起，<b>底层一行未改</b>。
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 机体模块 — 左栏模块列表 + 右栏详细设置 */}
              {settingsTab === 'modules' && (
                <div className="flex w-full h-full">
                  {/* Left sidebar */}
                  <div className="w-52 border-r border-claude-border overflow-y-auto p-3 space-y-1">
                    <h4 className="text-xs font-semibold text-claude-textSecondary uppercase tracking-wider mb-2 px-1">机体模块</h4>
                    {([
                      { key: 'consciousness', label: '大脑', desc: '人格设定、使用的模型等配置', icon: '👻' },
                      { key: 'voice', label: '嘴巴', desc: '语音合成', icon: '🔊' },
                      { key: 'hearing', label: '耳朵', desc: '语音识别', icon: '🎙️' },
                      { key: 'vision', label: '眼睛', desc: '视觉识别', icon: '👁️' },
                      // 以下模块留待后续处理
                      // { key: 'artistry', label: 'Artistry', desc: '图像生成、场景背景、绘画', icon: '🎨' },
                      // { key: 'discord', label: 'Discord', desc: 'Discord 集成', icon: '💬' },
                      // { key: 'twitter', label: 'Twitter', desc: 'Twitter 集成', icon: '🐦' },
                      // { key: 'minecraft', label: 'Minecraft', desc: 'Minecraft 集成', icon: '⛏️' },
                      // { key: 'factorio', label: 'Factorio', desc: 'Factorio 集成', icon: '🏭' },
                      // MCP 已移至系统级别能力管理
                      { key: 'rhythm', label: '动作', desc: '随音源节拍律动', icon: '🎵' },
                    ] as const).map((mod) => {
                      const isEnabled = !!settingsCharacter.modules?.[mod.key as keyof typeof settingsCharacter.modules];
                      const isSelected = moduleDetailFor === mod.key;
                      return (
                        <div
                          key={mod.key}
                          onClick={() => setModuleDetailFor(mod.key)}
                          className={`flex items-center gap-2 px-2 py-2 rounded-lg cursor-pointer transition-colors ${
                            isSelected ? 'bg-claude-accent/10 border border-claude-accent/30' : 'hover:bg-claude-surfaceInset border border-transparent'
                          }`}
                        >
                          <div className="text-lg shrink-0">{mod.icon}</div>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium text-claude-text">{mod.label}</div>
                            <div className="text-[10px] text-claude-textSecondary truncate">{mod.desc}</div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSettingsCharacter({
                                ...settingsCharacter,
                                modules: { ...settingsCharacter.modules, [mod.key]: !isEnabled },
                              });
                            }}
                            // ADR-025: replaced `transition-transform` +
                            // `translate-x-3.5` / `translate-x-0.5` with
                            // `transition-[left]` + `left-0.5` / `left-3.5`.
                            //
                            // macOS 13 (Ventura) ships Safari 16.0-16.3 where
                            // `transition-transform` over arbitrary Tailwind
                            // values (`translate-x-3.5` / `translate-x-0.5`)
                            // intermittently left the knob in the wrong
                            // position (it visually "flew" to the top-right
                            // of the row). Reproduced on `大脑` toggle in
                            // the 员工设置 modal — knob rendered in
                            // top-right of the parent <div>, not inside the
                            // <button>.
                            //
                            // Switching to animating the CSS `left` property
                            // instead of `transform: translate()`:
                            //   • `left` is a basic CSS property supported
                            //     on every engine since the CSS2 box model
                            //     (no special-casing in any Safari version).
                            //   • Tailwind's arbitrary spacing values
                            //     (`left-0.5` = 2px, `left-3.5` = 14px) are
                            //     just pixel values — no math, no quirks.
                            //   • `transition-[left]` (Tailwind's arbitrary
                            //     property transition) animates the same
                            //     knob motion; the only difference is the
                            //     underlying property being animated.
                            //   • No layout reflow during animation: `left`
                            //     on a `position: absolute` element with
                            //     `position: relative` parent is GPU-cheap,
                            //     same as `transform`.
                            className={`w-8 h-5 rounded-full transition-colors relative shrink-0 ${
                              isEnabled ? 'bg-claude-accent' : 'bg-claude-border'
                            }`}
                          >
                            <div
                              className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-[left] duration-200 ${
                                isEnabled ? 'left-3.5' : 'left-0.5'
                              }`}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Right detail panel */}
                  <div className="flex-1 overflow-y-auto p-6">
                    {!moduleDetailFor && (
                      <div className="h-full flex items-center justify-center text-claude-textSecondary text-sm">
                        请选择一个模块以查看详细设置
                      </div>
                    )}

                    {moduleDetailFor === 'consciousness' && (
                      <div className="space-y-4">
                        <h4 className="text-base font-medium text-claude-text">👻 大脑 — 详细设置</h4>
                        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                          <div>
                            {/* v1.0.33 / plan 052 D-7：系统提示词 + LLM 引擎 + 模型原本
                             * 在「大脑」各有一个可编辑控件，与「个性」Tab 重复
                             * （提示词那个还是 readOnly 的重复展示）。
                             * 现降级为**只读摘要** —— 真值统一在「个性」Tab。
                             * ⚠️ 保留 Temperature / MaxTokens 在本模块：
                             *   那是「推理手感」参数，与「选哪个模型」是两类东西。 */}
                            <div className="p-3 bg-claude-surfaceInset rounded-lg border border-claude-border/50">
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <label className="block text-xs text-claude-textSecondary">人格与模型</label>
                                <button type="button" onClick={() => setSettingsTab('character_card')}
                                  className="text-[10px] px-2 py-0.5 rounded bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20"
                                >在「个性」中修改</button>
                              </div>
                              <p className="text-xs text-claude-text truncate">
                                {settingsCharacter.systemPrompt
                                  ? `${settingsCharacter.systemPrompt.slice(0, 80)}${settingsCharacter.systemPrompt.length > 80 ? '…' : ''}`
                                  : '（未设置系统提示词）'}
                              </p>
                              <p className="text-[10px] text-claude-textSecondary mt-1.5">
                                模型：<span className="text-claude-text">{settingsCharacter.provider?.model || '未设置'}</span>
                              </p>
                            </div>
                          </div>
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">Temperature</label>
                            <input
                              type="range"
                              min="0"
                              max="2"
                              step="0.1"
                              value={settingsCharacter.provider?.temperature ?? 0.7}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, provider: { ...settingsCharacter.provider, temperature: parseFloat(e.target.value) } })}
                              className="w-full"
                            />
                            <div className="text-xs text-claude-textSecondary text-right">{settingsCharacter.provider?.temperature ?? 0.7}</div>
                          </div>
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">Max Tokens</label>
                            <input
                              type="number"
                              value={settingsCharacter.provider?.maxTokens || 2048}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, provider: { ...settingsCharacter.provider, maxTokens: parseInt(e.target.value, 10) } })}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                            />
                          </div>

                          {/* v1.0.25 fix-llm-chat-params — chatParams (top_p /
                              reasoning.* / thinking.* / vendor-private) per
                              character. Edited at the call site (here) per
                              the user's design call: "使用参数在使用的页面
                              去配置更合适". The legacy `temperature` /
                              `maxTokens` fields above stay as the most-
                              common controls; chatParams covers the long
                              tail. resolveChatParams merges with model
                              defaults at call time. */}
                          <details className="mt-2">
                            <summary className="text-xs text-claude-textSecondary cursor-pointer hover:text-claude-text">
                              高级 · LLM 推理参数 (top_p / reasoning / thinking)
                            </summary>
                            <div className="mt-2 p-2 border border-claude-border rounded bg-claude-surface/30">
                              <ChatParamsEditor
                                value={settingsCharacter.provider?.chatParams ?? {}}
                                onChange={(next) =>
                                  setSettingsCharacter({
                                    ...settingsCharacter,
                                    provider: {
                                      ...settingsCharacter.provider,
                                      chatParams: next,
                                    },
                                  })
                                }
                              />
                            </div>
                          </details>
                        </div>
                      </div>
                    )}

                    {moduleDetailFor === 'voice' && (
                      <div className="space-y-4">
                        <h4 className="text-base font-medium text-claude-text">🔊 嘴巴 — 详细设置</h4>
                        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                          {/* Use global voice settings */}
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settingsCharacter.voice?.useGlobalVoice ?? true}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, useGlobalVoice: e.target.checked } })}
                              className="w-4 h-4 rounded accent-claude-accent"
                            />
                            <span className="text-sm text-claude-text font-medium">使用全局默认语音设置</span>
                          </label>
                          {settingsCharacter.voice?.useGlobalVoice !== false && (
                            <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset p-2 rounded">
                              <div>当前使用全局 TTS 配置：</div>
                              <div className="mt-1">提供商: {settings?.voice?.ttsProvider === 'edge-tts' ? 'Edge TTS' : settings?.voice?.ttsProvider === 'openai' ? 'OpenAI' : settings?.voice?.ttsProvider === 'openai-compatible' ? 'OpenAI Compatible' : settings?.voice?.ttsProvider === 'web-speech-api' ? 'Web Speech API' : settings?.voice?.ttsProvider || '—'}</div>
                              <div>音色: {settings?.voice?.ttsVoice || '—'}</div>
                              <div>语速: {settings?.voice?.ttsSpeed ?? 1}x</div>
                              <div>自动 TTS: {settings?.voice?.autoTTS ? '开启' : '关闭'}</div>
                            </div>
                          )}
                          {settingsCharacter.voice?.useGlobalVoice === false && (
                            <>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">TTS 模型</label>
                                <select
                                  value={
                                    settingsCharacter.voice?.ttsProvider === 'web-speech-api'
                                      ? 'web-speech-api'
                                      : settingsCharacter.voice?.ttsProvider === 'edge-tts'
                                        ? 'edge-tts'
                                        : settingsCharacter.voice?.ttsEngineId || ''
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    if (value === 'web-speech-api') {
                                      setSettingsCharacter({
                                        ...settingsCharacter,
                                        voice: {
                                          ...settingsCharacter.voice,
                                          ttsProvider: 'web-speech-api',
                                          ttsEngineId: undefined,
                                          ttsApiKey: undefined,
                                          ttsBaseUrl: undefined,
                                          ttsModel: undefined,
                                          ttsVoice: undefined,
                                        },
                                      });
                                    } else if (value === 'edge-tts') {
                                      setSettingsCharacter({
                                        ...settingsCharacter,
                                        voice: {
                                          ...settingsCharacter.voice,
                                          ttsProvider: 'edge-tts',
                                          ttsEngineId: undefined,
                                          ttsApiKey: undefined,
                                          ttsBaseUrl: undefined,
                                          ttsModel: undefined,
                                          ttsVoice: 'zh-CN-XiaoxiaoNeural',
                                        },
                                      });
                                    } else {
                                      const entry = ttsEngines.find((en) => en.id === value);
                                      if (!entry) return;
                                      if (entry.category === 'cloud') {
                                        setSettingsCharacter({
                                          ...settingsCharacter,
                                          voice: {
                                            ...settingsCharacter.voice,
                                            ttsProvider: 'openai-compatible',
                                            ttsEngineId: entry.id,
                                            ttsApiKey: resolveEntryApiKey(entry),
                                            ttsBaseUrl: entry.baseUrl,
                                            ttsModel: entry.defaultModel || entry.models[0],
                                            ttsVoice: undefined,
                                          },
                                        });
                                      } else {
                                        setSettingsCharacter({
                                          ...settingsCharacter,
                                          voice: {
                                            ...settingsCharacter.voice,
                                            ttsProvider: 'openai-compatible',
                                            ttsEngineId: entry.id,
                                            ttsLocalUrl: entry.localUrl,
                                            ttsApiKey: undefined,
                                            ttsBaseUrl: undefined,
                                            ttsModel: undefined,
                                            ttsVoice: undefined,
                                          },
                                        });
                                      }
                                    }
                                  }}
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                >
                                  <option value="web-speech-api">Web Speech API (Browser)</option>
                                  <option value="edge-tts">Edge TTS (Microsoft Free)</option>
                                  {ttsEngines.filter((e) => e.category === 'cloud').length > 0 && (
                                    <optgroup label="云端模型">
                                      {ttsEngines
                                        .filter((e) => e.category === 'cloud')
                                        .map((entry) => (
                                          <option key={entry.id} value={entry.id}>
                                            {entry.name} {entry.version ? `v${entry.version}` : ''}
                                          </option>
                                        ))}
                                    </optgroup>
                                  )}
                                  {ttsEngines.filter((e) => e.category === 'local').length > 0 && (
                                    <optgroup label="本地模型">
                                      {ttsEngines
                                        .filter((e) => e.category === 'local')
                                        .map((entry) => (
                                          <option key={entry.id} value={entry.id}>
                                            {entry.name} {entry.version ? `v${entry.version}` : ''}
                                          </option>
                                        ))}
                                    </optgroup>
                                  )}
                                </select>
                                {ttsEngines.length === 0 && (
                                  <p className="text-[10px] text-claude-textSecondary mt-1">
                                    暂无可用模型，请先到「设置 → 模型管理」中添加 TTS 模型
                                  </p>
                                )}
                              </div>
                              {/* Selected model info */}
                              {settingsCharacter.voice?.ttsEngineId && (
                                <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset p-2 rounded space-y-1">
                                  {(() => {
                                    const entry = ttsEngines.find((e) => e.id === settingsCharacter.voice?.ttsEngineId);
                                    return entry ? (
                                      <>
                                        <div>模型: {entry.name}</div>
                                        <div>来源: {entry.category === 'local' ? '本地' : '云端'}</div>
                                      </>
                                    ) : null;
                                  })()}
                                </div>
                              )}
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">语速</label>
                                <input
                                  type="range"
                                  min="0.5"
                                  max="2"
                                  step="0.1"
                                  value={settingsCharacter.voice?.ttsSpeed ?? 1}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, ttsSpeed: parseFloat(e.target.value) } })}
                                  className="w-full"
                                />
                                <div className="text-xs text-claude-textSecondary text-right">{settingsCharacter.voice?.ttsSpeed ?? 1}x</div>
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">音高</label>
                                <input
                                  type="range"
                                  min="-20"
                                  max="20"
                                  step="1"
                                  value={settingsCharacter.voice?.ttsPitch ?? 0}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, ttsPitch: parseInt(e.target.value, 10) } })}
                                  className="w-full"
                                />
                                <div className="text-xs text-claude-textSecondary text-right">{settingsCharacter.voice?.ttsPitch ?? 0}</div>
                              </div>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={settingsCharacter.voice?.autoTTS || false}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, autoTTS: e.target.checked } })}
                                  className="w-4 h-4 rounded accent-claude-accent"
                                />
                                <span className="text-sm text-claude-text">自动 TTS（角色回复时自动朗读）</span>
                              </label>
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    {moduleDetailFor === 'hearing' && (
                      <div className="space-y-4">
                        <h4 className="text-base font-medium text-claude-text">🎙️ 耳朵 — 详细设置</h4>
                        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                          {/* Use global voice settings */}
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settingsCharacter.voice?.useGlobalVoice ?? true}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, useGlobalVoice: e.target.checked } })}
                              className="w-4 h-4 rounded accent-claude-accent"
                            />
                            <span className="text-sm text-claude-text font-medium">使用全局默认语音设置</span>
                          </label>
                          {settingsCharacter.voice?.useGlobalVoice !== false && (
                            <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset p-2 rounded">
                              <div>当前使用全局 STT 配置：</div>
                              <div className="mt-1">提供商: {settings?.voice?.sttProvider === 'web-speech-api' ? 'Web Speech API' : settings?.voice?.sttProvider === 'openai' ? 'OpenAI Whisper' : settings?.voice?.sttProvider === 'openai-compatible' ? 'OpenAI Compatible' : settings?.voice?.sttProvider === 'funasr-local' ? 'FunASR (Local)' : settings?.voice?.sttProvider || '—'}</div>
                              <div>语言: {settings?.voice?.sttLanguage || 'zh-CN'}</div>
                              <div>VAD 阈值: {settings?.voice?.vadThreshold ?? 0.5}</div>
                            </div>
                          )}
                          {settingsCharacter.voice?.useGlobalVoice === false && (
                            <>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">STT 模型</label>
                                <select
                                  value={
                                    settingsCharacter.voice?.sttProvider === 'web-speech-api'
                                      ? 'web-speech-api'
                                      : settingsCharacter.voice?.sttEngineId || ''
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    if (value === 'web-speech-api') {
                                      setSettingsCharacter({
                                        ...settingsCharacter,
                                        voice: {
                                          ...settingsCharacter.voice,
                                          sttProvider: 'web-speech-api',
                                          sttEngineId: undefined,
                                          sttApiKey: undefined,
                                          sttBaseUrl: undefined,
                                          sttModel: undefined,
                                          sttLocalUrl: undefined,
                                          sttLocalModelPath: undefined,
                                        },
                                      });
                                    } else {
                                      const entry = sttEngines.find((en) => en.id === value);
                                      if (!entry) return;
                                      if (entry.category === 'cloud') {
                                        setSettingsCharacter({
                                          ...settingsCharacter,
                                          voice: {
                                            ...settingsCharacter.voice,
                                            sttProvider: 'openai-compatible',
                                            sttEngineId: entry.id,
                                            sttApiKey: resolveEntryApiKey(entry),
                                            sttBaseUrl: entry.baseUrl,
                                            sttModel: entry.defaultModel || entry.models[0],
                                            sttLocalUrl: undefined,
                                            sttLocalModelPath: undefined,
                                          },
                                        });
                                      } else {
                                        setSettingsCharacter({
                                          ...settingsCharacter,
                                          voice: {
                                            ...settingsCharacter.voice,
                                            sttProvider: 'funasr-local',
                                            sttEngineId: entry.id,
                                            // ⭐ **写规则只有一份**（services/stt-endpoint.ts）——
                                            // 与 `VoiceTab.tsx` 共用同一份实现（修复前两份规则不一致）。
                                            sttLocalUrl: sttLocalUrlForEntry(entry),
                                            sttLocalModelPath: entry.localPath,
                                            sttApiKey: undefined,
                                            sttBaseUrl: undefined,
                                            sttModel: undefined,
                                          },
                                        });
                                      }
                                    }
                                  }}
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                >
                                  <option value="web-speech-api">Web Speech API (Browser)</option>
                                  {sttEngines.filter((e) => e.category === 'cloud').length > 0 && (
                                    <optgroup label="云端模型">
                                      {sttEngines
                                        .filter((e) => e.category === 'cloud')
                                        .map((entry) => (
                                          <option key={entry.id} value={entry.id}>
                                            {entry.name} {entry.version ? `v${entry.version}` : ''}
                                          </option>
                                        ))}
                                    </optgroup>
                                  )}
                                  {sttEngines.filter((e) => e.category === 'local').length > 0 && (
                                    <optgroup label="本地模型">
                                      {sttEngines
                                        .filter((e) => e.category === 'local')
                                        .map((entry) => (
                                          <option key={entry.id} value={entry.id}>
                                            {entry.name} {entry.version ? `v${entry.version}` : ''}
                                          </option>
                                        ))}
                                    </optgroup>
                                  )}
                                </select>
                                {sttEngines.length === 0 && (
                                  <p className="text-[10px] text-claude-textSecondary mt-1">
                                    暂无可用模型，请先到「设置 → 模型管理」中添加 STT 模型
                                  </p>
                                )}
                              </div>
                              {/* Selected model info */}
                              {settingsCharacter.voice?.sttEngineId && (
                                <div className="text-xs text-claude-textSecondary bg-claude-surfaceInset p-2 rounded space-y-1">
                                  {(() => {
                                    const entry = sttEngines.find((e) => e.id === settingsCharacter.voice?.sttEngineId);
                                    return entry ? (
                                      <>
                                        <div>模型: {entry.name}</div>
                                        <div>来源: {entry.category === 'local' ? '本地' : '云端'}</div>
                                      </>
                                    ) : null;
                                  })()}
                                </div>
                              )}
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">识别语言</label>
                                <input
                                  type="text"
                                  value={settingsCharacter.voice?.sttLanguage || 'zh-CN'}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, sttLanguage: e.target.value } })}
                                  className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                                />
                              </div>
                              <div>
                                <label className="block text-xs text-claude-textSecondary mb-1">VAD 阈值（语音活动检测）</label>
                                <input
                                  type="range"
                                  min="0"
                                  max="1"
                                  step="0.05"
                                  value={settingsCharacter.voice?.vadThreshold ?? 0.5}
                                  onChange={(e) => setSettingsCharacter({ ...settingsCharacter, voice: { ...settingsCharacter.voice, vadThreshold: parseFloat(e.target.value) } })}
                                  className="w-full"
                                />
                                <div className="text-xs text-claude-textSecondary text-right">{settingsCharacter.voice?.vadThreshold ?? 0.5}</div>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    )}

                    {moduleDetailFor === 'vision' && (
                      <div className="space-y-4">
                        <h4 className="text-base font-medium text-claude-text">👁️ 眼睛 — 详细设置</h4>
                        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">视觉引擎</label>
                            <select
                              value={settingsCharacter.modules?.visionEngineId || ''}
                              onChange={(e) => {
                                const engineId = e.target.value;
                                if (!engineId) {
                                  setSettingsCharacter({
                                    ...settingsCharacter,
                                    modules: { ...settingsCharacter.modules, visionEngineId: undefined, visionModel: 'default' },
                                  });
                                  return;
                                }
                                const entry = visionEngines.find((en) => en.id === engineId);
                                setSettingsCharacter({
                                  ...settingsCharacter,
                                  modules: {
                                    ...settingsCharacter.modules,
                                    visionEngineId: engineId,
                                    visionModel: entry?.defaultModel || entry?.models[0] || '',
                                  },
                                });
                              }}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                            >
                              <option value="">默认（跟随 LLM Provider）</option>
                              {visionEngines.map((entry) => (
                                <option key={entry.id} value={entry.id}>
                                  {entry.name} ({entry.category === 'local' ? '本地' : '云端'})
                                </option>
                              ))}
                            </select>
                            {visionEngines.length === 0 && (
                              <p className="text-[10px] text-claude-textSecondary mt-1">
                                暂无可用视觉引擎，请先到「设置 → 模型管理」中添加
                              </p>
                            )}
                          </div>
                          {settingsCharacter.modules?.visionEngineId && (
                            <div>
                              <label className="block text-xs text-claude-textSecondary mb-1">视觉模型</label>
                              <select
                                value={settingsCharacter.modules?.visionModel || ''}
                                onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, visionModel: e.target.value } })}
                                className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                              >
                                <option value="">— 选择模型 —</option>
                                {(() => {
                                  const entry = visionEngines.find((en) => en.id === settingsCharacter.modules?.visionEngineId);
                                  return (entry?.models || []).map((m) => (
                                    <option key={m} value={m}>{m}</option>
                                  ));
                                })()}
                              </select>
                            </div>
                          )}
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settingsCharacter.modules?.visionScreenshot || false}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, visionScreenshot: e.target.checked } })}
                              className="w-4 h-4 rounded accent-claude-accent"
                            />
                            <span className="text-sm text-claude-text">启用截图分析</span>
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={settingsCharacter.modules?.visionCamera || false}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, visionCamera: e.target.checked } })}
                              className="w-4 h-4 rounded accent-claude-accent"
                            />
                            <span className="text-sm text-claude-text">启用摄像头识别</span>
                          </label>
                        </div>
                      </div>
                    )}

                    {/* 以下模块详情留待后续处理
                    {moduleDetailFor === 'artistry' && (...)}
                    {moduleDetailFor === 'discord' && (...)}
                    {moduleDetailFor === 'twitter' && (...)}
                    {moduleDetailFor === 'minecraft' && (...)}
                    {moduleDetailFor === 'factorio' && (...)}
                    */}
                    {/* MCP 已移至系统级别能力管理 */}

                    {moduleDetailFor === 'rhythm' && (
                      <div className="space-y-4">
                        <h4 className="text-base font-medium text-claude-text">🎵 动作 — 详细设置</h4>
                        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">音频输入源</label>
                            <select
                              value={settingsCharacter.modules?.rhythmSource || 'microphone'}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, rhythmSource: e.target.value } })}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                            >
                              <option value="microphone">麦克风</option>
                              <option value="system">系统音频</option>
                              <option value="file">音频文件</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">律动模式</label>
                            <select
                              value={settingsCharacter.modules?.rhythmMode || 'bounce'}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, rhythmMode: e.target.value } })}
                              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                            >
                              <option value="bounce">弹跳</option>
                              <option value="sway">摇摆</option>
                              <option value="pulse">脉冲</option>
                              <option value="dance">舞蹈</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs text-claude-textSecondary mb-1">敏感度</label>
                            <input
                              type="range"
                              min="0"
                              max="2"
                              step="0.1"
                              value={settingsCharacter.modules?.rhythmSensitivity ?? 1}
                              onChange={(e) => setSettingsCharacter({ ...settingsCharacter, modules: { ...settingsCharacter.modules, rhythmSensitivity: parseFloat(e.target.value) } })}
                              className="w-full"
                            />
                            <div className="text-xs text-claude-textSecondary text-right">{settingsCharacter.modules?.rhythmSensitivity ?? 1}</div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {settingsTab === 'avatar_model' && (
                <div className="space-y-4 w-full">
                  <h4 className="text-base font-medium text-claude-text">🎨 形象</h4>

                  {/* Sub-tabs: 形象类型 / 参数设置 */}
                  <div className="flex rounded-lg bg-claude-surface border border-claude-border p-1">
                    {(['type', 'params'] as const).map((subTab) => (
                      <button
                        key={subTab}
                        onClick={() => setAvatarSubTab(subTab)}
                        className={`flex-1 px-3 py-1.5 text-sm rounded-md transition-colors ${
                          avatarSubTab === subTab
                            ? 'bg-claude-accent/10 text-claude-accent font-medium'
                            : 'text-claude-textSecondary hover:text-claude-text'
                        }`}
                      >
                        {subTab === 'type' ? '形象类型' : '参数设置'}
                      </button>
                    ))}
                  </div>

                  {/* 形象类型面板 */}
                  {avatarSubTab === 'type' && (
                    <div className="space-y-4">
                      {/* 形象类型 */}
                      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
                        <label className="block text-xs text-claude-textSecondary mb-2">形象类型</label>
                        <select
                          value={settingAvatarType}
                          onChange={(e) => {
                            const type = e.target.value as AvatarType;
                            setSettingsCharacter({
                              ...settingsCharacter,
                              avatarType: type,
                              avatarModelUrl: type === 'none' ? undefined : settingsCharacter.avatarModelUrl,
                            });
                          }}
                          className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                        >
                          <option value="none">无形象</option>
                          <option value="real">真人形象</option>
                          <option value="image">图片形象</option>
                        </select>
                      </div>

                      {/* ⭐ v1.0.40「图片形象」：一张照片当 2D 数字人（纯前端） */}
                      {settingAvatarType === 'image' && (
                        <div className="space-y-3 p-4 rounded-lg bg-claude-surface border border-claude-border">
                          <div className="flex items-center justify-between">
                            <h5 className="text-sm font-medium text-claude-text">上传照片形象</h5>
                            <button
                              type="button"
                              onClick={pickImageAvatar}
                              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-claude-accent text-white hover:opacity-90 transition-opacity"
                            >
                              {settingsCharacter.avatarModelFilePath ? '更换照片' : '选择照片'}
                            </button>
                          </div>
                          <p className="text-xs text-claude-textSecondary">
                            支持 png / jpg / webp / gif / bmp。照片会在舞台里当 2D 数字人，说话和聆听时会有状态动效。
                          </p>
                          {imageAvatarPreviewUrl ? (
                            <div className="flex items-center justify-center rounded-lg bg-claude-surfaceInset border border-claude-border p-2">
                              <img
                                src={imageAvatarPreviewUrl}
                                alt={settingsCharacter.name ? `${settingsCharacter.name} 的形象预览` : '形象预览'}
                                className="max-h-64 max-w-full object-contain rounded"
                              />
                            </div>
                          ) : (
                            <div className="flex items-center justify-center h-40 rounded-lg bg-claude-surfaceInset border border-dashed border-claude-border text-xs text-claude-textSecondary">
                              {settingsCharacter.avatarModelFilePath ? '加载预览中...' : '还没有照片，点「选择照片」上传一张'}
                            </div>
                          )}
                          {settingsCharacter.avatarModelFilePath && (
                            <p className="text-[11px] text-claude-textSecondary truncate" title={settingsCharacter.avatarModelFilePath}>
                              {settingsCharacter.avatarModelFilePath}
                            </p>
                          )}
                        </div>
                      )}

                      {settingAvatarType === 'real' && (
                        <div className="space-y-4">
                          {showRealAvatarCreator ? (
                            <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
                              <div className="flex items-center justify-between mb-4">
                                <h5 className="text-sm font-medium text-claude-text">创建真人形象</h5>
                                <button
                                  onClick={() => setShowRealAvatarCreator(false)}
                                  className="text-xs text-claude-textSecondary hover:text-claude-accent"
                                >
                                  ✕ 关闭
                                </button>
                              </div>
                              <RealAvatarCreator
                                onComplete={() => {
                                  setShowRealAvatarCreator(false);
                                  dispatch(fetchRealAvatarModels());
                                }}
                                onCancel={() => setShowRealAvatarCreator(false)}
                              />
                            </div>
                          ) : (
                            <RealAvatarSelector
                              onCreateNew={() => setShowRealAvatarCreator(true)}
                            />
                          )}
                        </div>
                      )}

                      {settingAvatarType === 'none' && (
                        <div className="p-8 rounded-lg bg-claude-surface border border-claude-border text-center">
                          <div className="text-4xl mb-3">🎭</div>
                          <p className="text-sm text-claude-textSecondary">选择形象类型以查看可用模型</p>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 参数设置面板 */}
                  {avatarSubTab === 'params' && (
                    <div className="space-y-4">
                      {/* 缩放与位置 */}
                      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-4">
                        <h5 className="text-sm font-medium text-claude-text flex items-center gap-2">
                          <span>📐</span> 缩放与位置
                        </h5>

                        {/* Scale */}
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-xs text-claude-textSecondary">缩放</label>
                            <span className="text-xs text-claude-text font-mono">{settingsCharacter.avatarParams?.scale ?? 1}</span>
                          </div>
                          <input
                            type="range"
                            min="0.1"
                            max="3"
                            step="0.01"
                            value={settingsCharacter.avatarParams?.scale ?? 1}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value);
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), scale: val },
                              });
                            }}
                            className="w-full accent-claude-accent"
                          />
                        </div>

                        {/* Position X */}
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-xs text-claude-textSecondary">X 偏移</label>
                            <span className="text-xs text-claude-text font-mono">{settingsCharacter.avatarParams?.positionX ?? 0}</span>
                          </div>
                          <input
                            type="range"
                            min="-500"
                            max="500"
                            step="1"
                            value={settingsCharacter.avatarParams?.positionX ?? 0}
                            onChange={(e) => {
                              const val = parseInt(e.target.value, 10);
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), positionX: val },
                              });
                            }}
                            className="w-full accent-claude-accent"
                          />
                        </div>

                        {/* Position Y */}
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-xs text-claude-textSecondary">Y 偏移</label>
                            <span className="text-xs text-claude-text font-mono">{settingsCharacter.avatarParams?.positionY ?? 0}</span>
                          </div>
                          <input
                            type="range"
                            min="-500"
                            max="500"
                            step="1"
                            value={settingsCharacter.avatarParams?.positionY ?? 0}
                            onChange={(e) => {
                              const val = parseInt(e.target.value, 10);
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), positionY: val },
                              });
                            }}
                            className="w-full accent-claude-accent"
                          />
                        </div>
                      </div>

                      {/* 高级参数 */}
                      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-4">
                        <h5 className="text-sm font-medium text-claude-text flex items-center gap-2">
                          <span>⚙️</span> 高级参数
                        </h5>

                        {/* Auto Blink */}
                        <label className="flex items-center justify-between cursor-pointer">
                          <span className="text-sm text-claude-text">自动眨眼</span>
                          <button
                            onClick={() => {
                              const current = settingsCharacter.avatarParams?.autoBlink ?? false;
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), autoBlink: !current },
                              });
                            }}
                            className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${
                              (settingsCharacter.avatarParams?.autoBlink ?? false) ? 'bg-claude-accent' : 'bg-claude-border'
                            }`}
                          >
                            <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-transform ${
                              (settingsCharacter.avatarParams?.autoBlink ?? false) ? 'translate-x-5' : 'translate-x-1'
                            }`} />
                          </button>
                        </label>

                        {/* Force Auto Blink */}
                        <label className="flex items-center justify-between cursor-pointer">
                          <span className="text-sm text-claude-text">强制自动眨眼（降级定时器）</span>
                          <button
                            onClick={() => {
                              const current = settingsCharacter.avatarParams?.forceAutoBlink ?? true;
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), forceAutoBlink: !current },
                              });
                            }}
                            className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${
                              (settingsCharacter.avatarParams?.forceAutoBlink ?? true) ? 'bg-claude-accent' : 'bg-claude-border'
                            }`}
                          >
                            <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-transform ${
                              (settingsCharacter.avatarParams?.forceAutoBlink ?? true) ? 'translate-x-5' : 'translate-x-1'
                            }`} />
                          </button>
                        </label>

                        {/* Shadow */}
                        <label className="flex items-center justify-between cursor-pointer">
                          <span className="text-sm text-claude-text">阴影</span>
                          <button
                            onClick={() => {
                              const current = settingsCharacter.avatarParams?.shadow ?? true;
                              setSettingsCharacter({
                                ...settingsCharacter,
                                avatarParams: { ...(settingsCharacter.avatarParams || {}), shadow: !current },
                              });
                            }}
                            className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${
                              (settingsCharacter.avatarParams?.shadow ?? true) ? 'bg-claude-accent' : 'bg-claude-border'
                            }`}
                          >
                            <div className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-transform ${
                              (settingsCharacter.avatarParams?.shadow ?? true) ? 'translate-x-5' : 'translate-x-1'
                            }`} />
                          </button>
                        </label>
                      </div>

                      {/* 重置按钮 */}
                      <button
                        onClick={() => {
                          setSettingsCharacter({
                            ...settingsCharacter,
                            avatarParams: {
                              scale: 1,
                              positionX: 0,
                              positionY: 0,
                              autoBlink: false,
                              forceAutoBlink: true,
                              shadow: true,
                            },
                          });
                        }}
                        className="w-full px-3 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors border border-claude-border"
                      >
                        重置为默认参数
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 记忆 */}
              {/* v1.0.33 / plan 052 §0.2.4：该渲染分支已删除，内容移入「个性」Tab 的折叠区。底层字段与数据层一行未动，只是入口收起。 */}

              {/* 能力关联 */}
              {/* v1.0.33 / plan 052 §0.2.4：该渲染分支已删除，内容移入「个性」Tab 的折叠区。底层字段与数据层一行未动，只是入口收起。 */}

              {/* Data */}
              {/* v1.0.33 / plan 052 §0.2.4：该渲染分支已删除，内容移入「个性」Tab 的折叠区。底层字段与数据层一行未动，只是入口收起。 */}

              {/* IM */}
              {settingsTab === 'im' && (
                <ImSettingsTab
                  channels={settingsCharacter.channels || []}
                  onChange={(newChannels) =>
                    setSettingsCharacter((prev) =>
                      prev ? { ...prev, channels: newChannels } : prev,
                    )
                  }
                  employeeId={settingsCharacter.id}
                  initialType={initialImPlatform}
                  onPersistChannels={persistChannelsOnly}
                />
              )}

              {/* 应用 —— v1.0.33 / plan 052 D-4
                ⚠️ 这里曾一直渲染旧的 `ApplicationsTab`（367 行，要求逐员工手填
                应用类型 / Base URL / API Key / 端口 / 环境变量），而简化版
                `InstalledAppsTab` **早就写好了、也有测试，却从未被 import** ——
                典型的「组件存在 ≠ 接上了」：组件单测全绿，UI 仍是旧内容。
                ⇒ 现在才真正切过去。老数据 `character.applications` 保留不删，
                只是不再展示那套表单（运行时零消费）。 */}
              {settingsTab === 'applications' && (
                <InstalledAppsTab
                  appLinks={settingsCharacter.appLinks || []}
                  onChange={(nextLinks) =>
                    setSettingsCharacter({ ...settingsCharacter, appLinks: nextLinks })
                  }
                />
              )}

            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default CharacterSettingsModal;
