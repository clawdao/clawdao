// file-length-exempt: ModelTab.tsx: v1.0.3 计划拆为 5 子文件 + hooks；含 4 个 Tab (ApiModels/LocalModels/CustomProvider) 全部表单逻辑；需要先做表单状态机抽象，留 v1.0.3 后续批

// ⭐ v1.0.35 / plan 131 —— 确认弹窗（桌面端 `window.confirm` 不弹面板 ⇒ 统一走这一条）。
import { safeConfirm } from '../../services/confirmService';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import {
  addModel,
  updateModel,
  removeModel,
  setActiveModel,
  checkModel,
  persistModels,
} from '../../store/modelSlice';
import {
  createModelEntry,
  typeToDefaultCapability,
  type ModelEntry,
  type ModelCategory,
  BUILTIN_PROVIDERS_BY_ID,
  providerIdFromDisplayName,
  initProviderAuth,
  getProviderAuth,
  listProviderIds,
  deleteProviderAuth,
  OFFICIAL_GATEWAY_ENTRY_ID,
} from '../../services/llm';
// v1.0.32 / plan 065 Δ166 — 官方算力的「设为默认」必须与总开关走同一机制，
// 所以这里要的是 thunk 而不是那个被 re-export 出来的裸 `setActiveModel`。
import { setOfficialGatewayEnabled } from '../../store/officialGatewayThunks';

// Plan 037.2 — sync dedup uses providerIdFromDisplayName so "MiniMax (CN)"
// (displayName with parens) collapses to "minimax-cn" (Pi-side id) —
// normalizeModelName() preserves parens and would never match, causing
// the renderer to add a duplicate entry every time initRegistry runs.

import { capabilityToLabel, CAPABILITY_CATALOG } from '../../services/capabilities';
import {
  parseLocalModelConfig,
  validateLocalModelConfig,
  getFunctionLabels,
  getPlatformDisplayName,
  mapFunctionsToModelType,
  functionsToCapabilities,
  type LocalModelConfig,
} from '../../services/localModelConfig';
import { launchModel, killModel, refreshModelStatus, fetchModelLogs } from '../../store/aigcSlice';
// ⭐ v1.0.37 / plan 150 F5 —— 「条目 → 模型包」的**唯一**转换口（共享模块）。
import { toModelPackage } from '../../services/modelPackage';
import { open } from '@tauri-apps/plugin-dialog';
import { pickDirectory } from '../../services/fs/directoryPicker';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@/services/tauri';
// Pi SDK integration for model registry

// v1.0.25 Plan 29 — extracted from renderApiAddModal(). Used by both
// the "添加大模型" modal here and OnboardingWizard Step 3.
import { ApiProviderConfigForm } from '../model-management/ApiProviderConfigForm';
// ⭐ 2026-12-27 —— 按模型选择上下文窗口（自动 / 档位 / 自定义），
//   本地模型沿用 plan 171 D1③ + D4 的窗口来源标注。
import { ModelContextWindowSelector } from '../model-management/ModelContextWindowSelector';
// v1.0.32 / plan 065 Δ9 (E-3) — 「全部使用官方算力」总开关
import { OfficialGatewaySwitch } from '../model-management/OfficialGatewaySwitch';
// 「使用自定义算力」选项 + 自定义区显隐。
// ⭐ v1.0.33 / fix-13：它不再是「零 store 副作用的纯显隐开关」——
// 选它会**真正**关掉官方算力（`setOfficialGatewayEnabled(false)`），
// 因为「两个开关并存」本来就是本次要消灭的缺陷。
import { CustomModelsSection } from '../model-management/CustomModelsSection';
// v1.0.25 fix-llm-chat-params — advanced gateway settings (auto-retry toggle).

interface SystemInfo {
  os: string;
  arch: string;
}

/**
 * Get real system platform and architecture from Rust backend.
 * On macOS, uses sysctl to detect actual hardware even under Rosetta 2.
 */
async function getSystemInfo(): Promise<{ platform: string; arch: string }> {
  try {
    const info = await invoke<SystemInfo>('get_system_info');
    const platform = info.os === 'macos' ? 'osx' : info.os === 'windows' ? 'win' : info.os;
    const arch = info.arch === 'aarch64' ? 'arm64' : info.arch;
    return { platform, arch };
  } catch (e) {
    console.error('[ModelTab] Failed to get system info from Rust:', e);
    const platform = navigator.platform.toLowerCase();
    const os = platform.includes('win') ? 'win' : platform.includes('mac') ? 'osx' : 'linux';
    const ua = navigator.userAgent.toLowerCase();
    const arch = ua.includes('arm64') || ua.includes('aarch64') ? 'arm64' : 'x64';
    return { platform: os, arch };
  }
}

const CATEGORY_LABELS: Record<ModelCategory, string> = {
  api: '大模型',
  cloud: '云端模型',
  remote: '远程模型',
  local: '本地模型',
};

const CATEGORY_BADGE_CLASS: Record<ModelCategory, string> = {
  api: 'bg-blue-50 text-blue-600',
  cloud: 'bg-purple-50 text-purple-600',
  remote: 'bg-orange-50 text-orange-600',
  local: 'bg-green-50 text-green-600',
};

export const ModelTab: React.FC = () => {
  const { t: translate } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const entries = useSelector((state: RootState) => state.model.entries);
  const validationStatus = useSelector((state: RootState) => state.model.validationStatus);
  const activeModelIds = useSelector((state: RootState) => state.model.activeModelIds);

  const [categoryTab, setCategoryTab] = useState<ModelCategory>('api');
  const [editingEntry, setEditingEntry] = useState<ModelEntry | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);

  // Log viewer state
  const [logViewerEntryId, setLogViewerEntryId] = useState<string | null>(null);

  // Local model config.json selection state
  const [selectedConfig, setSelectedConfig] = useState<LocalModelConfig | null>(null);
  const [configPath, setConfigPath] = useState<string>('');
  const [configErrors, setConfigErrors] = useState<string[]>([]);
  const [configWarnings, setConfigWarnings] = useState<string[]>([]);
  const [isParsing, setIsParsing] = useState(false);

  // v1.0.25 Plan 29 — API provider add form state was extracted into
  // `<ApiProviderConfigForm />` (see `../model-management/`). ModelTab
  // no longer owns selectedProviderTemplate / addFormApiKey / etc.

  // Cloud tab state
  const [cloudModels, setCloudModels] = useState<Array<{ id: string; name: string; provider: string; context: number }>>([]);
  const [cloudLoading, setCloudLoading] = useState(false);

  // Remote tab state
  const [remoteTestStatus, setRemoteTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [remoteDiscoveredModels, setRemoteDiscoveredModels] = useState<string[]>([]);

  const apiEntries = useMemo(() => entries.filter((e) => e.category === 'api'), [entries]);
  const cloudEntries = useMemo(() => entries.filter((e) => e.category === 'cloud'), [entries]);
  const remoteEntries = useMemo(() => entries.filter((e) => e.category === 'remote'), [entries]);
  const localEntries = useMemo(() => entries.filter((e) => e.category === 'local'), [entries]);

  /**
   * 「有没有**用户自己的**模型条目」—— 只用于「使用自定义算力」开关的**初值**。
   *
   * ⚠️ 必须把系统条目排除掉：官方算力那条（`isSystem: true`，category=remote）
   *   由 `ensureOfficialGatewayEntry` 在启动时补上，**全新安装也会有一条** ——
   *   而它不是用户配的。把它算进来 ⇒ 新装机器一进来就默认展开自定义区，
   *   「默认隐藏」这件事当场失效。
   */
  const hasCustomEntries = useMemo(
    () => entries.some((e) => e.id !== OFFICIAL_GATEWAY_ENTRY_ID && !e.isSystem),
    [entries],
  );

  // Plan 037 v3 §3.2 (D-1) — apiKey 回显源从 entry.apiKey（store.bin，
  // 已废弃）改为 auth.json（经 providerAuth cache）。编辑 cloud/remote
  // 条目的弹窗打开时，从 sidecar 拉取该 provider 的 key 填进表单。
  const editingEntryId = editingEntry?.id;
  const editingEntryCategory = editingEntry?.category;
  const editingEntryName = editingEntry?.name;
  useEffect(() => {
    if (!editingEntryId) return;
    if (editingEntryCategory !== 'cloud' && editingEntryCategory !== 'remote') return;
    let cancelled = false;
    (async () => {
      try {
        const { initProviderAuth, fetchProviderAuth } = await import('../../services/llm');
        await initProviderAuth();
        const cfg = await fetchProviderAuth(providerIdFromDisplayName(editingEntryName ?? ''));
        if (!cancelled && cfg?.apiKey) {
          setEditingEntry((cur) =>
            cur && cur.id === editingEntryId ? { ...cur, apiKey: cfg.apiKey } : cur
          );
        }
      } catch {
        // Registry unavailable (sidecar down) — leave the field empty;
        // the user can still type a key and save (write-through).
      }
    })();
    return () => {
      cancelled = true;
    };
    // Run once per edited entry — not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingEntryId]);

  const aigcInstances = useSelector((state: RootState) => state.aigc.instances);

  // Listen to Rust model:service:status events and refresh Redux state
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      // ⭐ plan 090：事件面走集中抽象（浏览器形态 = 同页总线，不再抛
      //   `transformCallback` 那个 TypeError）。
      const { listen } = await import('@/services/tauri');
      unlisten = await listen('model:service:status', (event) => {
        const payload = event.payload as { modelKey: string; status: string };
        dispatch(refreshModelStatus(payload.modelKey));
      });
    };
    setup();
    return () => unlisten?.();
  }, [dispatch]);

  // Initialize Pi model registry and sync with Redux.
  //
  // v1.0.x bug fix: this used to depend on `entries`/`apiEntries`, so any
  // addModel() dispatch re-triggered the Pi→Redux sync loop, repeatedly
  // dispatching addModel for the same provider and turning a 1-click add
  // into 2–3 duplicate rows in the UI.
  //
  // The dedup key also used to be `name.toLowerCase() === id.toLowerCase()`,
  // which never matches the Pi-side id (Pi normalizes whitespace away),
  // so the loop would not even recognize an already-present entry.
  //
  // Fix: run the sync once, when entries first arrive from disk. After that
  // it's a no-op — user-driven addModel/updateModel own the slice.
  const providerSyncOnceRef = useRef(false);
  useEffect(() => {
    // Need entries loaded before we can decide what to backfill.
    if (providerSyncOnceRef.current) return;
    if (entries.length === 0) return;

    // Snapshot the entries at sync time. We must not re-read `entries`
    // from the closure after we start dispatching — addModel inside the
    // loop would mutate the slice and a stale snapshot is what we want.
    const snapshot = entries;

    providerSyncOnceRef.current = true;
    const initRegistry = async () => {
      try {
        await initProviderAuth();

        // Sync Redux API entries → Pi providers (via dynamic import to avoid circular deps)
        for (const entry of snapshot) {
          if (entry.apiKey && entry.category === 'api') {
            try {
              const { setProviderAuth } = await import('../../services/llm');
              // pi-ai keys providers by lowercase id (e.g. "deepseek"),
              // not the display name from the curated table ("DeepSeek").
              // Plan 037.2 — use providerIdFromDisplayName so the (CN) / (Grok)
              // displayName variants collapse to their canonical Pi ids
              // (minimax-cn / xai). normalizeModelName preserves parens
              // and would write the wrong auth.json key.
              const providerId = providerIdFromDisplayName(entry.name);
              setProviderAuth(providerId, entry.apiKey);
            } catch {
              // setProviderAuth might not be exported yet
            }
          }
        }

        // Sync Pi providers → Redux (migrate providers from Pi to Redux if not present)
        const providerIds = listProviderIds();
        for (const id of providerIds) {
          const provider = getProviderAuth(id);
          if (!provider) continue;

          // Match on the same canonical id Pi uses (Plan 037.2).
          // Without providerIdFromDisplayName, "MiniMax (CN)" (display) vs
          // "minimax-cn" (Pi id) never match — normalizeModelName
          // preserves parens → "minimax(cn)" — so the previous
          // "MiniMax (CN)" entry does not stop a new "minimax-cn"
          // row from being added (the bug from screenshot 1).
          const existing = snapshot.find(
            (e) => e.category === 'api' && providerIdFromDisplayName(e.name) === id
          );
          if (!existing && provider.apiKey) {
            // 2026-08-20 — Plan 36 deep refactor. Lookup the canonical
            // baseUrl / models in BUILTIN_PROVIDERS (mirrors pi-ai's
            // catalog with 30+ providers), not the gutted
            // BUILTIN_MODEL_TEMPLATES table.
            //
            // Plan 037 v3 §3.2 — getProviderAuth no longer returns
            // baseUrl/model (D-2: they were volatile cache-only fields),
            // so the builtin catalog is the only source here. The apiKey
            // is NOT copied into the entry (D-1): it already lives in
            // auth.json — that's where this sync read it from.
            const builtin = BUILTIN_PROVIDERS_BY_ID[id];
            const entry = createModelEntry({
              name: id,
              type: 'llm',
              category: 'api',
              baseUrl: builtin?.baseUrl,
              models: builtin?.models || [],
              defaultModel: builtin?.models?.[0] || '',
              enabled: true,
            });
            dispatch(addModel(entry));
          }
        }
        dispatch(persistModels());
      } catch (err) {
        // Allow a retry on the next entries update if the sync blew up.
        providerSyncOnceRef.current = false;
        console.warn('[ModelTab] Failed to init model registry:', err);
      }
    };
    initRegistry();
  }, [dispatch, entries]);

  // v1.0.25 Plan 29 — fetchDynamicProviders / mergedApiProviders moved
  // into `<ApiProviderConfigForm />`. ModelTab no longer fetches the
  // Pi Gateway provider catalog directly.

  const resetConfigSelection = useCallback(() => {
    setSelectedConfig(null);
    setConfigPath('');
    setConfigErrors([]);
    setConfigWarnings([]);
  }, []);

  const handleOpenAddModal = useCallback(
    (tab: ModelCategory) => {
      setCategoryTab(tab);
      resetConfigSelection();
      // v1.0.25 — the API form now handles its own provider fetch and
      // auto-select-first-item on mount; ModelTab just opens the modal.
      setShowAddModal(true);
    },
    [resetConfigSelection]
  );

  // v1.0.25 Plan 29 — handleSaveApiProvider / handleSelectProviderTemplate /
  // providerListItemToTemplate moved into <ApiProviderConfigForm />.
  // See `../model-management/ApiProviderConfigForm.tsx`.

  const handleAddRemote = (baseUrl: string, name: string, modelName: string) => {
    const entry = createModelEntry({
      name,
      type: 'llm',
      category: 'remote',
      baseUrl,
      models: [modelName],
      defaultModel: modelName,
    });
    dispatch(addModel(entry));
    dispatch(persistModels());
    setShowAddModal(false);
  };

  const handleSave = () => {
    if (editingEntry) {
      // Plan 037 v3 §3.2 (D-1) — write the key through to auth.json, but
      // never keep it on the entry (store.bin is no longer a key store;
      // persistModels strips it too, this keeps Redux clean as well).
      const { apiKey, ...entryWithoutKey } = editingEntry;
      dispatch(updateModel(entryWithoutKey));
      dispatch(persistModels());

      // Sync API key to sidecar auth.json if it changed
      if (apiKey) {
        import('../../services/llm').then(({ setProviderAuth }) =>
          setProviderAuth(editingEntry.name, apiKey)
        ).catch((err) =>
          console.warn('[ModelTab] Failed to sync API key to sidecar:', err)
        );
      }

      setEditingEntry(null);
    }
  };

  const handleTest = (entry: ModelEntry) => {
    dispatch(checkModel(entry));
  };

  // ⭐ v1.0.37 / plan 150 F5 —— `toModelPackage()` 已抽到
  //   `services/modelPackage.ts`（语音设置页也要用同一份转换 ⇒ 单一机制）。
  //   桥接脚本名由模型条目声明（`configJson.bridgeScript`），不再写死
  //   `funasr_http_bridge.py`（SenseVoice 有自己的桥接脚本）。

  const handleStartModel = (entry: ModelEntry) => {
    const pkg = toModelPackage(entry);
    if (pkg) {
      dispatch(launchModel(pkg));
    }
  };

  const handleStopModel = (entryId: string) => {
    dispatch(killModel(entryId));
  };

  const handlePickLocalPath = async (entryId: string) => {
    // ⭐ v1.0.33 fix-15 —— 走**单一出口** `pickDirectory()`：
    //   浏览器形态没有原生 dialog ⇒ 以前这里必然抛错（且没被接住）
    //   ⇒ 「选择本地模型目录」点了没反应。
    const selected = await pickDirectory({ title: '选择本地模型目录' });
    if (selected) {
      dispatch(
        updateModel({
          ...entries.find((e) => e.id === entryId)!,
          localPath: selected,
          installStatus: 'installed',
        })
      );
      dispatch(persistModels());
    }
  };

  const handleSelectConfigJson = async () => {
    const selected = await open({
      directory: false,
      multiple: false,
      title: '选择本地模型 config.json',
      filters: [
        { name: 'JSON Config', extensions: ['json'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    if (!selected || typeof selected !== 'string') return;

    resetConfigSelection();
    setIsParsing(true);

    try {
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      const content = await readTextFile(selected);
      const parseResult = parseLocalModelConfig(content);

      if (!parseResult.success || !parseResult.config) {
        setConfigErrors([parseResult.error || '解析失败']);
        setIsParsing(false);
        return;
      }

      const config = parseResult.config;
      setSelectedConfig(config);
      setConfigPath(selected.replace(/[\\/]config\.json$/, ''));

      const appVersion = await getVersion();
      const { platform, arch } = await getSystemInfo();

      const validation = validateLocalModelConfig(config, platform, arch, appVersion);
      setConfigErrors(validation.errors);
      setConfigWarnings(validation.warnings);
    } catch (e) {
      setConfigErrors([`读取文件失败: ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      setIsParsing(false);
    }
  };

  const handleConfirmAddLocal = () => {
    if (!selectedConfig) return;

    const existing = entries.find(
      (e) =>
        e.category === 'local' &&
        e.name === (selectedConfig.title || selectedConfig.name) &&
        e.version === selectedConfig.version
    );
    if (existing) {
      setConfigErrors((prev) => [
        ...prev,
        `模型 ${selectedConfig.title || selectedConfig.name} v${selectedConfig.version} 已存在`,
      ]);
      return;
    }

    const capabilities = functionsToCapabilities(selectedConfig.functions);
    const modelType: ModelEntry['type'] = capabilities.length > 0
      ? (capabilities[0] === 'speech-recognition' ? 'stt'
        : capabilities[0] === 'speech-synthesis' ? 'tts'
        : capabilities[0] === 'image-generation' ? 'image'
        : capabilities[0] === 'image-understanding' ? 'vision'
        : capabilities[0] === 'text-generation' ? 'llm'
        : capabilities[0] === 'video-generation' ? 'image'
        : mapFunctionsToModelType(selectedConfig.functions) as ModelEntry['type'])
      : mapFunctionsToModelType(selectedConfig.functions) as ModelEntry['type'];

    const entry = createModelEntry({
      name: selectedConfig.title || selectedConfig.name,
      type: modelType,
      category: 'local',
      localPath: configPath,
      models: selectedConfig.functions || [],
      defaultModel: selectedConfig.functions?.[0] || '',
      installStatus: 'installed',
      title: selectedConfig.title,
      description: selectedConfig.description,
      deviceDescription: selectedConfig.deviceDescription,
      platformName: selectedConfig.platformName,
      platformArch: selectedConfig.platformArch,
      serverRequire: selectedConfig.serverRequire,
      entry: selectedConfig.entry,
      functions: selectedConfig.functions,
      configJson: selectedConfig,
      capabilities,
    });

    dispatch(addModel(entry));
    dispatch(persistModels());
    setShowAddModal(false);
    resetConfigSelection();
  };

  const renderEntryCard = (entry: ModelEntry) => {
    const status = validationStatus[entry.id];
    const isActive = activeModelIds[entry.type] === entry.id;

    return (
      <div
        key={entry.id}
        className={`bg-claude-surface rounded-lg border p-4 transition-all ${
          isActive ? 'border-claude-accent ring-1 ring-claude-accent/20' : 'border-claude-border'
        }`}
      >
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-3 flex-wrap">
            <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${CATEGORY_BADGE_CLASS[entry.category]}`}>
              {CATEGORY_LABELS[entry.category]}
            </span>
            {entry.capabilities && entry.capabilities.length > 0 ? (
              entry.capabilities.map((cap) => (
                <span
                  key={cap}
                  className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-600"
                  aria-label={`Capability: ${capabilityToLabel(cap, translate)}`}
                >
                  {capabilityToLabel(cap, translate)}
                </span>
              ))
            ) : (
              <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-600">
                {entry.type.toUpperCase()}
              </span>
            )}
            <h4 className="font-medium text-claude-text">{entry.title || entry.name}</h4>
            {entry.version && (
              <span className="text-xs bg-gray-100 px-2 py-0.5 rounded-full text-gray-600">
                v{entry.version}
              </span>
            )}
            {entry.configJson && (
              (() => {
                const instance = aigcInstances.find((i) => i.id === entry.id);
                if (instance?.status === 'running') {
                  return (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-green-50 text-green-600">
                      运行中
                    </span>
                  );
                }
                if (instance?.status === 'ready') {
                  return (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-green-50 text-green-600">
                      已启用
                    </span>
                  );
                }
                if (instance?.status === 'starting' || instance?.status === 'activating') {
                  return (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-yellow-50 text-yellow-600">
                      {instance.status === 'activating' ? '初始化中' : '启动中'}
                    </span>
                  );
                }
                if (instance?.status === 'running-task') {
                  return (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-600">
                      执行任务中
                    </span>
                  );
                }
                if (instance?.status === 'error') {
                  return (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-red-50 text-red-600">
                      错误
                    </span>
                  );
                }
                return (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-gray-50 text-gray-500">
                    已停止
                  </span>
                );
              })()
            )}
            {!entry.configJson && status && (
              <span
                className={`text-xs px-2 py-0.5 rounded-full ${
                  status.checking
                    ? 'bg-yellow-50 text-yellow-600'
                    : status.valid
                      ? 'bg-green-50 text-green-600'
                      : 'bg-red-50 text-red-600'
                }`}
              >
                {status.checking ? '检测中' : status.valid ? '可用' : '不可用'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleTest(entry)}
              disabled={status?.checking || (entry.configJson ? !(aigcInstances.find((i) => i.id === entry.id)?.status === 'running' || aigcInstances.find((i) => i.id === entry.id)?.status === 'ready') : false)}
              className="px-2 py-1 text-xs bg-claude-surfaceInset text-claude-textSecondary rounded hover:bg-claude-border transition-colors disabled:opacity-50"
            >
              {status?.checking
                ? '检测中...'
                : entry.configJson && !(aigcInstances.find((i) => i.id === entry.id)?.status === 'running' || aigcInstances.find((i) => i.id === entry.id)?.status === 'ready')
                  ? '未运行'
                  : '测试'}
            </button>
            {entry.configJson && (
              <button
                onClick={() => {
                  setLogViewerEntryId(entry.id);
                  dispatch(fetchModelLogs({ id: entry.id, lines: 100 }));
                }}
                className="px-2 py-1 text-xs bg-gray-100 text-gray-600 rounded hover:bg-gray-200 transition-colors"
              >
                日志
              </button>
            )}
            <button
              onClick={() => setEditingEntry(entry)}
              className="px-2 py-1 text-xs bg-claude-accent/10 text-claude-accent rounded hover:bg-claude-accent/20 transition-colors"
            >
              编辑
            </button>
            <button
              onClick={async () => {
                // ⭐ v1.0.35 —— 先确认（应用内弹窗：桌面端 `window.confirm` 不弹面板）
                if (!await safeConfirm(`确定要删除 ${entry.name} 吗？`, { title: '删除确认', kind: 'danger' })) return;
                try {
                  // 1. 先清理 sidecar 中的 API Key——防止下方的 sync effect 重新创建条目
                  try {
                    await deleteProviderAuth(entry.name);
                  } catch (e) {
                    console.warn('[ModelTab] Failed to delete provider auth:', e);
                  }
                  // 2. 再从 Redux 和本地存储移除条目
                  dispatch(removeModel(entry.id));
                  dispatch(persistModels());
                } catch (err) {
                  console.error('[ModelTab] Delete failed:', err);
                }
              }}
              className="px-2 py-1 text-xs bg-red-50 text-red-500 rounded hover:bg-red-100 transition-colors"
            >
              删除
            </button>
          </div>
        </div>

        <div className="text-sm text-claude-textSecondary space-y-1">
          {(entry.category === 'api' || entry.category === 'remote' || entry.category === 'cloud') && entry.baseUrl && (
            <div>API: {entry.baseUrl}</div>
          )}
          {entry.category === 'local' && (
            <div className="space-y-1">
              <div>
                状态:
                <span
                  className={`ml-1 font-medium ${
                    entry.installStatus === 'installed'
                      ? 'text-green-600'
                      : entry.installStatus === 'not_installed'
                        ? 'text-gray-500'
                        : 'text-red-500'
                  }`}
                >
                  {entry.installStatus === 'installed'
                    ? '已安装'
                    : entry.installStatus === 'not_installed'
                      ? '未安装'
                      : entry.installStatus === 'installing'
                        ? '安装中'
                        : '安装失败'}
                </span>
              </div>
              {entry.localPath && (
                <div className="text-xs text-gray-400 truncate" title={entry.localPath}>
                  路径: {entry.localPath}
                </div>
              )}
              {entry.deviceDescription && (
                <div className="text-xs text-gray-400">硬件要求: {entry.deviceDescription}</div>
              )}
            </div>
          )}
          {entry.description && <div className="text-claude-textSecondary">{entry.description}</div>}
          {entry.functions && entry.functions.length > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              <span>功能:</span>
              {getFunctionLabels(entry.functions).map((label) => (
                <span key={label} className="text-xs bg-gray-100 px-2 py-0.5 rounded-full text-gray-600">
                  {label}
                </span>
              ))}
            </div>
          )}
          {!entry.functions && <div>模型: {entry.models.join(', ')}</div>}
          {/* ⭐ 2026-12-27 —— 每个模型独立选择上下文窗口（自动 / 档位 / 自定义）。
              走 updateModel + persistModels 单一落盘/同步链路。 */}
          {(entry.models ?? []).length > 0 && (
            <div className="space-y-1 pt-1">
              {(entry.models ?? []).map((modelId) => (
                <ModelContextWindowSelector
                  key={`ctx-window-${entry.id}-${modelId}`}
                  entry={entry}
                  modelId={modelId}
                  onCommit={(modelMeta) => {
                    dispatch(updateModel({ ...entry, modelMeta }));
                    dispatch(persistModels());
                  }}
                />
              ))}
            </div>
          )}
        </div>

        <div className="mt-3 flex items-center gap-2 flex-wrap">
          <button
            onClick={() => {
              // ⚠️ plan 065 Δ166：官方算力的「设为默认」**就是那个总开关**。
              //
              //   裸派 `setActiveModel` 只改 `activeModelIds.llm`，而总开关的
              //   「已开启」判定读的就是它（`OfficialGatewaySwitch.tsx:67`）
              //   ⇒ 用户点这一下之后开关会显示「已开启」，它下面的说明写着
              //   「聊天和所有 AI 员工都改用亿检链官方提供的模型额度」，
              //   而**一个员工都没动**、磁盘上**也没有快照**，
              //   之后关掉开关还会把用户原本的 LLM 选择丢掉。
              //
              //   走同一个 thunk ⇒ 一次扇出、一份快照、同一套回滚。
              //   ⭐ 刻意**不**把这条按钮整个换成 thunk：别的条目仍然走裸
              //   `setActiveModel`——「所有条目都走扇出」会把用户自己配的
              //   模型一起改写。与 Δ163「只收拾 entryId 这一个条目」同一条纪律。
              if (entry.id === OFFICIAL_GATEWAY_ENTRY_ID) {
                void dispatch(setOfficialGatewayEnabled(!isActive));
                return;
              }
              dispatch(setActiveModel({ type: entry.type, entryId: isActive ? null : entry.id }));
              dispatch(persistModels());
            }}
            className={`px-3 py-1.5 text-xs rounded font-medium transition-colors ${
              isActive
                ? 'bg-claude-accent text-white'
                : 'bg-claude-surfaceInset text-claude-textSecondary hover:bg-claude-border'
            }`}
          >
            {isActive ? '当前默认' : '设为默认'}
          </button>

          {entry.category === 'local' && entry.configJson && (
            (() => {
              const instance = aigcInstances.find((i) => i.id === entry.id);
              const isRunning = instance?.status === 'running' || instance?.status === 'starting' || instance?.status === 'ready' || instance?.status === 'activating' || instance?.status === 'running-task';
              return isRunning ? (
                <button
                  onClick={() => handleStopModel(entry.id)}
                  className="px-3 py-1.5 text-xs bg-red-50 text-red-600 rounded font-medium hover:bg-red-100 transition-colors"
                >
                  停止
                </button>
              ) : (
                <button
                  onClick={() => handleStartModel(entry)}
                  className="px-3 py-1.5 text-xs bg-blue-50 text-blue-600 rounded font-medium hover:bg-blue-100 transition-colors"
                >
                  启动
                </button>
              );
            })()
          )}

          {entry.category === 'local' && entry.installStatus !== 'installed' && !entry.configJson && (
            <button
              onClick={() => handlePickLocalPath(entry.id)}
              className="px-3 py-1.5 text-xs bg-green-50 text-green-600 rounded font-medium hover:bg-green-100 transition-colors"
            >
              选择模型目录
            </button>
          )}
        </div>
      </div>
    );
  };

  // v1.0.25 Plan 29 — renderApiAddModal() (~470 lines) moved into
  // `<ApiProviderConfigForm />`. ModelTab just renders the form now.


  const fetchCloudModels = async () => {
    setCloudLoading(true);
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const models = (data.data || []).map((m: any) => ({
        id: m.id,
        name: m.name || m.id,
        provider: m.id.split('/')[0] || 'unknown',
        context: m.context_length || 0,
      })).slice(0, 100);
      setCloudModels(models);
    } catch (e) {
      console.error('Failed to fetch cloud models:', e);
      setCloudModels([]);
    } finally {
      setCloudLoading(false);
    }
  };

  const renderCloudTab = () => {
    if (cloudEntries.length > 0) {
      return <div className="space-y-3">{cloudEntries.map(renderEntryCard)}</div>;
    }
    return (
      <div className="space-y-4">
        <div className="bg-claude-surface rounded-lg border border-claude-border p-8 text-center">
          <div className="text-4xl mb-3">☁️</div>
          <p className="text-claude-text font-medium mb-2">云端模型</p>
          <p className="text-claude-textSecondary text-sm max-w-md mx-auto mb-4">
            通过 OpenRouter 等聚合平台浏览和添加云端模型。点击下方按钮获取可用模型列表。
          </p>
          <button
            onClick={fetchCloudModels}
            disabled={cloudLoading}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
          >
            {cloudLoading ? '加载中...' : '浏览云端模型'}
          </button>
        </div>

        {cloudModels.length > 0 && (
          <div className="border border-claude-border rounded-lg overflow-hidden">
            <div className="bg-claude-surface px-4 py-3 border-b border-claude-border flex items-center justify-between">
              <span className="text-sm font-medium text-claude-text">OpenRouter 模型列表</span>
              <span className="text-xs text-claude-textSecondary">{cloudModels.length} 个模型</span>
            </div>
            <div className="max-h-[400px] overflow-y-auto">
              {cloudModels.map((model) => (
                <div key={model.id} className="flex items-center justify-between px-4 py-3 border-b border-claude-border last:border-0 hover:bg-gray-50">
                  <div>
                    <div className="text-sm font-medium text-claude-text">{model.name}</div>
                    <div className="text-xs text-claude-textSecondary">{model.id} · {model.provider}</div>
                  </div>
                  <button
                    onClick={() => {
                      const entry = createModelEntry({
                        name: `${model.provider} — ${model.name}`,
                        type: 'llm',
                        category: 'cloud',
                        baseUrl: 'https://openrouter.ai/api/v1',
                        models: [model.id],
                        defaultModel: model.id,
                      });
                      dispatch(addModel(entry));
                      dispatch(persistModels());
                    }}
                    className="px-3 py-1.5 text-xs bg-blue-50 text-blue-600 rounded hover:bg-blue-100 transition-colors"
                  >
                    添加
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const [remoteUrl, setRemoteUrl] = useState('');
  const [remoteName, setRemoteName] = useState('');
  const [remoteModel, setRemoteModel] = useState('');

  const testRemoteConnection = async () => {
    if (!remoteUrl) return;
    setRemoteTestStatus('testing');
    setRemoteDiscoveredModels([]);
    try {
      // Try OpenAI-compatible /v1/models endpoint
      const res = await fetch(`${remoteUrl.replace(/\/$/, '')}/models`, {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json();
        const models = data.data?.map((m: any) => m.id || m.name).filter(Boolean) || [];
        setRemoteDiscoveredModels(models);
        setRemoteTestStatus('success');
        if (models.length > 0 && !remoteModel) {
          setRemoteModel(models[0]);
        }
      } else {
        setRemoteTestStatus('error');
      }
    } catch (e) {
      console.error('Remote connection test failed:', e);
      setRemoteTestStatus('error');
    }
  };

  const renderRemoteAddModal = () => (
    <div className="space-y-4">
      {/* Plan 038 P1.2.1 — 远程模型使用说明。P1.2 选了「仅 label hint」，
          但 remote 表单完全没有 apiKey 字段 + 没有任何提示，用户（截图）
          不知道何时该用这个分类 vs 「大模型」。补一段引导：
            - 远程模型 = 内网 / 跨网段 / 公司自建的 OpenAI 兼容端点
              （vLLM / Ollama / Xinference / LM Studio / 内网 AI 网关等）
            - 无需 API Key 场景：纯内网裸 HTTP / 共享 LAN
            - 需要 API Key 场景：走「大模型」分类用 ApiProviderConfigForm，
              凭证经 auth.json 统一管理（plan 037 v3 §3.2） */}
      <div className="bg-claude-surfaceInset rounded-lg p-3 text-xs text-claude-textSecondary leading-relaxed space-y-1.5">
        <p className="font-medium text-claude-text">什么是远程模型？</p>
        <p>· 自建 / 公司内 / 跨网段搭建的 <b>OpenAI 兼容端点</b>（vLLM / Ollama / Xinference / LM Studio 等）</p>
        <p>· 适用：内网部署、对公司 AI 网关、跨网段访问</p>
        <p>· <b>本表单不收集 API Key</b>，假定你的端点是无鉴权或鉴权由网关处理</p>
        <p>· 如需 API Key，请改用 <b>大模型</b> 分类（凭证经 设置 → auth.json 统一管理）</p>
      </div>

      <div>
        <label className="block text-sm font-medium text-claude-text mb-1">服务名称</label>
        <input
          type="text"
          value={remoteName}
          onChange={(e) => setRemoteName(e.target.value)}
          placeholder="例如：自建 DeepSeek"
          className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-claude-text mb-1">服务地址（URL）</label>
        <div className="flex gap-2">
          <input
            type="text"
            value={remoteUrl}
            onChange={(e) => {
              setRemoteUrl(e.target.value);
              setRemoteTestStatus('idle');
              setRemoteDiscoveredModels([]);
            }}
            placeholder="例如：http://192.168.1.100:8000/v1"
            className="flex-1 px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
          />
          <button
            onClick={testRemoteConnection}
            disabled={!remoteUrl || remoteTestStatus === 'testing'}
            className="px-3 py-2 text-sm bg-claude-surfaceInset text-claude-textSecondary rounded-lg hover:bg-claude-border transition-colors disabled:opacity-50"
          >
            {remoteTestStatus === 'testing' ? '测试中...' : '测试连接'}
          </button>
        </div>
        {remoteTestStatus === 'success' && (
          <p className="text-xs text-green-600 mt-1">✓ 连接成功</p>
        )}
        {remoteTestStatus === 'error' && (
          <p className="text-xs text-red-500 mt-1">✗ 连接失败，请检查地址是否正确</p>
        )}
      </div>

      {remoteDiscoveredModels.length > 0 && (
        <div>
          <label className="block text-sm font-medium text-claude-text mb-1">发现模型（{remoteDiscoveredModels.length} 个）</label>
          <div className="max-h-32 overflow-y-auto border border-claude-border rounded-lg p-2 space-y-1">
            {remoteDiscoveredModels.map((m) => (
              <button
                key={m}
                onClick={() => setRemoteModel(m)}
                className={`w-full text-left px-2 py-1.5 text-sm rounded transition-colors ${
                  remoteModel === m ? 'bg-blue-50 text-blue-600' : 'hover:bg-gray-50 text-claude-text'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}

      <div>
        <label className="block text-sm font-medium text-claude-text mb-1">模型名称</label>
        <input
          type="text"
          value={remoteModel}
          onChange={(e) => setRemoteModel(e.target.value)}
          placeholder="例如：deepseek-flash"
          className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
        />
      </div>
      <div className="flex justify-end">
        <button
          onClick={() => {
            if (remoteUrl && remoteName && remoteModel) {
              handleAddRemote(remoteUrl, remoteName, remoteModel);
              setRemoteUrl('');
              setRemoteName('');
              setRemoteModel('');
              setRemoteTestStatus('idle');
              setRemoteDiscoveredModels([]);
            }
          }}
          disabled={!remoteUrl || !remoteName || !remoteModel}
          className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
        >
          保存
        </button>
      </div>
    </div>
  );

  const renderLocalAddModal = () => {
    if (!selectedConfig) {
      return (
        <div className="select-none">
          {configErrors.length > 0 && (
            <div className="mb-6 bg-red-50 border border-red-200 rounded-lg p-4">
              <div className="flex items-start gap-2">
                <span className="text-red-500 mt-0.5">⚠️</span>
                <div className="space-y-1">
                  {configErrors.map((err, i) => (
                    <p key={i} className="text-sm text-red-600">{err}</p>
                  ))}
                </div>
              </div>
              <button
                onClick={() => { resetConfigSelection(); }}
                className="mt-3 text-sm text-red-600 hover:text-red-700 underline"
              >
                清除错误，重新选择
              </button>
            </div>
          )}
          {configWarnings.length > 0 && (
            <div className="mb-6 bg-yellow-50 border border-yellow-200 rounded-lg p-4">
              <div className="flex items-start gap-2">
                <span className="text-yellow-600 mt-0.5">ℹ️</span>
                <div className="space-y-1">
                  {configWarnings.map((warn, i) => (
                    <p key={i} className="text-sm text-yellow-700">{warn}</p>
                  ))}
                </div>
              </div>
            </div>
          )}
          <div className="flex justify-center mb-6">
            <div className="w-48 h-48 flex items-center justify-center text-6xl opacity-50">📁</div>
          </div>
          <div className="flex gap-4">
            <button
              onClick={handleSelectConfigJson}
              disabled={isParsing}
              className="flex-1 px-4 py-3 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm font-medium hover:bg-claude-border transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <span>📂</span>
              {isParsing ? '读取中...' : '选择本地模型 config.json'}
            </button>
            <a
              href="/download"
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 px-4 py-3 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm font-medium hover:bg-claude-border transition-colors flex items-center justify-center gap-2 text-claude-text"
            >
              <span>☁️</span>
              下载模型
            </a>
          </div>
          <div className="mt-4 bg-claude-surfaceInset rounded-lg p-5 text-sm text-claude-textSecondary space-y-2 leading-relaxed">
            <p>模型运行在本地，对电脑性能有要求</p>
            <p>① 访问模型市场，下载模型到本地</p>
            <p>② 解压模型压缩包，选择目录中的 config.json 文件</p>
          </div>
        </div>
      );
    }

    return (
      <div>
        <div className="border border-claude-border rounded-lg py-4 px-5 space-y-3">
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">名称</div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-claude-text">{selectedConfig.title}</span>
              <span className="text-xs bg-gray-100 px-2 py-0.5 rounded-full text-gray-600">v{selectedConfig.version}</span>
              <span className="text-xs bg-gray-100 px-2 py-0.5 rounded-full text-gray-500">{selectedConfig.name}</span>
            </div>
          </div>
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">说明</div>
            <div className="text-sm text-claude-text">{selectedConfig.description}</div>
          </div>
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">适配</div>
            <div className="text-sm text-claude-text">
              {getPlatformDisplayName(selectedConfig.platformName, selectedConfig.platformArch)}
            </div>
          </div>
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">功能</div>
            <div className="flex flex-wrap gap-1">
              {getFunctionLabels(selectedConfig.functions).map((label) => (
                <span key={label} className="text-xs bg-gray-100 px-2 py-0.5 rounded-full text-gray-600">
                  {label}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">硬件要求</div>
            <div className="text-sm text-claude-text">{selectedConfig.deviceDescription}</div>
          </div>
          <div className="flex items-start">
            <div className="w-20 text-right pr-3 text-sm text-claude-textSecondary flex-shrink-0 pt-0.5">版本要求</div>
            <div className="text-sm text-claude-text">
              {selectedConfig.serverRequire === '*' ? '无' : selectedConfig.serverRequire}
            </div>
          </div>
        </div>

        {configErrors.length > 0 && (
          <div className="mt-4 bg-red-50 border border-red-200 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <span className="text-red-500 mt-0.5">⚠️</span>
              <div className="space-y-1">
                {configErrors.map((err, i) => (
                  <p key={i} className="text-sm text-red-600">{err}</p>
                ))}
              </div>
            </div>
          </div>
        )}

        {configWarnings.length > 0 && (
          <div className="mt-4 bg-yellow-50 border border-yellow-200 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <span className="text-yellow-600 mt-0.5">ℹ️</span>
              <div className="space-y-1">
                {configWarnings.map((warn, i) => (
                  <p key={i} className="text-sm text-yellow-700">{warn}</p>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 flex items-center gap-3">
          <button
            onClick={handleConfirmAddLocal}
            disabled={configErrors.length > 0}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
          >
            <span>✓</span> 确认提交
          </button>
          <button
            onClick={resetConfigSelection}
            className="px-4 py-2 border border-claude-border rounded-lg text-sm text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors flex items-center gap-1"
          >
            <span>↺</span> 重新选择
          </button>
          {configErrors.length > 0 && (
            <span className="text-sm text-red-500 flex-grow text-right">请解决上述错误后提交</span>
          )}
        </div>
      </div>
    );
  };

  const currentEntries = useMemo(() => {
    switch (categoryTab) {
      case 'api': return apiEntries;
      case 'cloud': return cloudEntries;
      case 'remote': return remoteEntries;
      case 'local': return localEntries;
    }
  }, [categoryTab, apiEntries, cloudEntries, remoteEntries, localEntries]);

  return (
    <div className="space-y-4">
      {/* v1.0.32 / plan 065 Δ9 (E-3) — 「全部使用官方算力」总开关。
          放在分类 Tab 之上：它管的是所有分类，不属于任何单个分类。
          ⭐ v1.0.33 / fix-13：设置页上它是 **radio**，与下面的
          「使用自定义算力」同属一个 radio group ⇒ 两个开关不能并存。 */}
      <OfficialGatewaySwitch />

      {/* 「使用自定义算力」选项 + 它下面的整块自定义区（4 个 Tab / 添加按钮 /
          条目列表 / 各弹窗）。
          ⭐ v1.0.33 / fix-13：它现在是**单选组里的另一项**（不是独立开关）：
          官方算力在用时整块自定义 UI **完全不进渲染树**；选它会**真正**把
          官方算力关掉（走 `setOfficialGatewayEnabled(false)` 的既有回滚路径），
          而不只是把界面切回来。
          ⚠️ 它的位置正是要求里的「总开关正下方、自定义区正上方」——
          开关与被它控制的内容相邻，用户不需要在两屏之间找因果关系。 */}
      <CustomModelsSection hasCustomEntries={hasCustomEntries}>
      <div className="flex items-center justify-end">
        <button
          onClick={() => handleOpenAddModal(categoryTab)}
          className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
        >
          + 添加模型
        </button>
      </div>

      {/* Category Tabs */}
      <div className="flex border-b border-claude-border">
        {(['api', 'cloud', 'remote', 'local'] as ModelCategory[]).map((cat) => (
          <button
            key={cat}
            onClick={() => setCategoryTab(cat)}
            className={`px-4 py-2 text-sm font-medium transition-colors ${
              categoryTab === cat
                ? 'text-claude-accent border-b-2 border-claude-accent'
                : 'text-claude-textSecondary hover:text-claude-text'
            }`}
          >
            {CATEGORY_LABELS[cat]}
          </button>
        ))}
      </div>

      {/* Empty states */}
      {categoryTab === 'cloud' && renderCloudTab()}

      {categoryTab === 'local' && localEntries.length === 0 && (
        <div className="bg-claude-surface rounded-lg border border-claude-border p-8 text-center">
          <div className="text-4xl mb-3">📦</div>
          <p className="text-claude-textSecondary mb-4">暂时还没有本地模型，请添加模型~</p>
          <div className="flex justify-center gap-3">
            <button
              onClick={() => handleOpenAddModal('local')}
              className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
            >
              + 本地模型
            </button>
          </div>
          <div className="mt-6 bg-claude-surfaceInset rounded-lg p-4 text-left text-sm text-claude-textSecondary space-y-2">
            <p className="font-medium text-claude-text">如何添加本地模型？</p>
            <p>① 访问模型市场，下载模型到本地</p>
            <p>② 解压模型压缩包，选择目录中的 config.json 文件</p>
            <p>
              更多内容，请查看
              <a href="https://limschain.com/helps" target="_blank" rel="noopener noreferrer" className="text-claude-accent hover:underline">
                在线文档
              </a>
            </p>
          </div>
        </div>
      )}

      {/* Plan 038 P1.2.1 — 远程模型空状态（之前完全空白，截图里用户找不到任何引导）。
          与 local 空状态对齐风格：图标 + 提示 + 主按钮 + 「如何添加」步骤说明。 */}
      {categoryTab === 'remote' && remoteEntries.length === 0 && (
        <div className="bg-claude-surface rounded-lg border border-claude-border p-8 text-center">
          <div className="text-4xl mb-3">🌐</div>
          <p className="text-claude-textSecondary mb-4">暂时还没有远程模型，请添加模型~</p>
          <div className="flex justify-center gap-3">
            <button
              onClick={() => handleOpenAddModal('remote')}
              className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
            >
              + 远程模型
            </button>
          </div>
          <div className="mt-6 bg-claude-surfaceInset rounded-lg p-4 text-left text-sm text-claude-textSecondary space-y-2">
            <p className="font-medium text-claude-text">什么场景用「远程」？</p>
            <p>· 公司内自建的 <b>OpenAI 兼容</b> 端点（vLLM / Ollama / Xinference / LM Studio 等）</p>
            <p>· 跨网段访问内网 LLM 服务</p>
            <p>· 接到公司统一 AI 网关（无鉴权 / 由网关鉴权）</p>
            <p className="pt-1.5 border-t border-claude-border/50">
              <b>需要 API Key？</b> 请改用 <b>大模型</b> 分类 — 凭证由 auth.json 统一管理（支持轮换 / 清除）。
            </p>
          </div>
        </div>
      )}

      {/* Entry List */}
      <div className="space-y-3">
        {currentEntries.map(renderEntryCard)}
      </div>

      {/* Add Modal */}
      {showAddModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl shadow-xl w-[800px] max-h-[80vh] overflow-auto">
            <div className="flex items-center justify-between p-6 border-b border-claude-border">
              <h3 className="text-lg font-medium">
                {categoryTab === 'api' && '添加大模型'}
                {categoryTab === 'cloud' && '添加云端模型'}
                {categoryTab === 'remote' && '添加远程模型'}
                {categoryTab === 'local' && '添加本地模型'}
              </h3>
              <button
                onClick={() => {
                  setShowAddModal(false);
                  resetConfigSelection();
                  // v1.0.25 — API form state is owned by <ApiProviderConfigForm />;
                  // the form unmounts when showAddModal flips to false, so its
                  // internal state resets automatically.
                }}
                className="text-claude-textSecondary hover:text-claude-text"
              >
                ✕
              </button>
            </div>
            <div className="p-6">
              {categoryTab === 'api' && (
                <ApiProviderConfigForm
                  onSaved={() => {
                    setShowAddModal(false);
                    resetConfigSelection();
                  }}
                />
              )}
              {categoryTab === 'cloud' && renderCloudTab()}
              {categoryTab === 'remote' && renderRemoteAddModal()}
              {categoryTab === 'local' && renderLocalAddModal()}
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal — branches on category.
          - `api`: reuses <ApiProviderConfigForm initialEntry={...}/> so the
            field set, 协议→地址联动, logo fallback, and protocol
            dropdowns all match the add modal 1:1 (user feedback:
            "应该与添加模型窗口保持一致").
          - `cloud` / `remote` / `local`: keep the legacy compact form
            below (their add modal is renderCloudTab / renderRemoteAddModal
            / renderLocalAddModal — different shape, no shared form). */}
      {editingEntry && editingEntry.category === 'api' && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl shadow-xl w-[800px] max-h-[80vh] overflow-auto">
            <div className="flex items-center justify-between p-6 border-b border-claude-border">
              <h3 className="text-lg font-medium">编辑大模型</h3>
              <button
                onClick={() => setEditingEntry(null)}
                className="text-claude-textSecondary hover:text-claude-text"
              >
                ✕
              </button>
            </div>
            <div className="p-6">
              <ApiProviderConfigForm
                initialEntry={editingEntry}
                onSaved={() => setEditingEntry(null)}
              />
            </div>
          </div>
        </div>
      )}

      {editingEntry && editingEntry.category !== 'api' && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-xl shadow-xl w-[500px] max-h-[80vh] overflow-auto p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-medium">编辑模型</h3>
              <button onClick={() => setEditingEntry(null)} className="text-claude-textSecondary hover:text-claude-text">
                ✕
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">名称</label>
                <input
                  type="text"
                  value={editingEntry.name}
                  onChange={(e) => setEditingEntry({ ...editingEntry, name: e.target.value })}
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
              </div>
              {(editingEntry.category === 'cloud' || editingEntry.category === 'remote') && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-claude-text mb-1">API Base URL</label>
                    <input
                      type="text"
                      value={editingEntry.baseUrl || ''}
                      onChange={(e) => setEditingEntry({ ...editingEntry, baseUrl: e.target.value })}
                      className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-claude-text mb-1">API Key</label>
                    <input
                      type="password"
                      value={editingEntry.apiKey || ''}
                      onChange={(e) => setEditingEntry({ ...editingEntry, apiKey: e.target.value })}
                      className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                    />
                  </div>
                </>
              )}
              {editingEntry.category === 'local' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-claude-text mb-1">本地服务 URL</label>
                    <input
                      type="text"
                      value={editingEntry.localUrl || ''}
                      onChange={(e) => setEditingEntry({ ...editingEntry, localUrl: e.target.value })}
                      className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-claude-text mb-1">本地路径</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={editingEntry.localPath || '未选择'}
                        className="flex-1 px-3 py-2 border border-claude-border rounded-lg text-sm bg-gray-50"
                      />
                      <button
                        onClick={() => handlePickLocalPath(editingEntry.id)}
                        className="px-3 py-2 bg-claude-surfaceInset text-claude-textSecondary rounded-lg text-sm hover:bg-claude-border transition-colors"
                      >
                        选择目录
                      </button>
                    </div>
                  </div>
                </>
              )}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">模型列表（逗号分隔）</label>
                <input
                  type="text"
                  value={editingEntry.models.join(', ')}
                  onChange={(e) =>
                    setEditingEntry({
                      ...editingEntry,
                      models: e.target.value.split(',').map((m) => m.trim()),
                    })
                  }
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1">默认模型</label>
                <input
                  type="text"
                  value={editingEntry.defaultModel || ''}
                  onChange={(e) => setEditingEntry({ ...editingEntry, defaultModel: e.target.value })}
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
              </div>
              {/* Capabilities */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">Capabilities</label>
                <div className="flex flex-wrap gap-2">
                  {CAPABILITY_CATALOG.map((cap) => {
                    const currentCaps = editingEntry.capabilities ?? typeToDefaultCapability(editingEntry.type);
                    const selected = currentCaps.includes(cap.value);
                    return (
                      <button
                        key={cap.value}
                        type="button"
                        onClick={() => {
                          const base = editingEntry.capabilities ?? typeToDefaultCapability(editingEntry.type);
                          let next: string[];
                          if (selected) {
                            next = base.filter((v) => v !== cap.value);
                          } else {
                            next = [...base, cap.value];
                          }
                          setEditingEntry({ ...editingEntry, capabilities: next });
                        }}
                        className={`text-xs px-2.5 py-1 rounded-full font-medium border transition-colors ${
                          selected
                            ? 'bg-claude-accent/10 text-claude-accent border-claude-accent/30'
                            : 'bg-white text-gray-500 border-gray-200 hover:border-claude-accent/50 hover:text-claude-text'
                        }`}
                      >
                        {capabilityToLabel(cap.value, translate)}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-claude-textSecondary mt-1.5">
                  选择模型支持的能力类型
                </p>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setEditingEntry(null)}
                className="px-4 py-2 border border-claude-border rounded-lg text-sm text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
              >
                取消
              </button>
              <button
                onClick={handleSave}
                className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Log Viewer Modal */}
      {logViewerEntryId && (
        <LogViewerModal entryId={logViewerEntryId} onClose={() => setLogViewerEntryId(null)} />
      )}
      </CustomModelsSection>
    </div>
  );
};

interface LogViewerModalProps {
  entryId: string;
  onClose: () => void;
}

const LogViewerModal: React.FC<LogViewerModalProps> = ({ entryId, onClose }) => {
  const dispatch = useDispatch<AppDispatch>();
  const logs = useSelector((state: RootState) => state.aigc.logs[entryId] || []);
  const [lineCount, setLineCount] = useState(100);

  useEffect(() => {
    dispatch(fetchModelLogs({ id: entryId, lines: lineCount }));
    const interval = setInterval(() => {
      dispatch(fetchModelLogs({ id: entryId, lines: lineCount }));
    }, 2000);
    return () => clearInterval(interval);
  }, [entryId, lineCount, dispatch]);

  const logText = logs.map((l) => l.msg || JSON.stringify(l)).join('\n');

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
      <div className="bg-white rounded-xl shadow-xl w-[800px] max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-claude-border">
          <h3 className="text-lg font-medium">模型日志</h3>
          <div className="flex items-center gap-3">
            <select
              value={lineCount}
              onChange={(e) => setLineCount(Number(e.target.value))}
              className="text-sm border border-claude-border rounded px-2 py-1"
            >
              <option value={100}>100 行</option>
              <option value={500}>500 行</option>
              <option value={1000}>1000 行</option>
            </select>
            <button onClick={onClose} className="text-claude-textSecondary hover:text-claude-text">
              ✕
            </button>
          </div>
        </div>
        <div className="flex-1 p-4 overflow-auto">
          <pre className="text-xs font-mono text-claude-textSecondary whitespace-pre-wrap">
            {logText || '暂无日志...'}
          </pre>
        </div>
      </div>
    </div>
  );
};
