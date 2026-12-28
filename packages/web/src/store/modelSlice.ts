import { createSlice, createAsyncThunk, PayloadAction } from '@reduxjs/toolkit';
import type { ModelEntry, ModelType } from '../services/llm';
import {
  validateModel,
  typeToDefaultCapability,
  loadModels,
  saveModels,
  saveActiveModels,
  saveActiveModelByCapability,
  loadActiveModelByCapability,
  providerIdFromDisplayName,
} from '../services/llm';
import { isKnownCapability } from '../services/capabilities';
// v1.0.34 —— Ollama 每模型能力探测（把「图像生成 / 嵌入模型」从对话模型里剔除）
import {
  mergeCapabilitiesIntoEntry,
  probeOllamaCapabilities,
  type OllamaEntryCapabilityProbe,
} from '../services/llm/ollamaCapabilities';
// v1.0.32 / plan 065 Δ9 — master switch action, shared with employee.slice.
import { setOfficialGatewayMode } from './officialGatewayMode';

import { localStore } from '../services/store';
// Plan 037.2 — use providerIdFromDisplayName for dedup so displayName
// variants like "MiniMax (CN)" collapse to canonical Pi ids
// "minimax-cn". normalizeModelName preserves parens and would
// never match the Pi-side id, allowing duplicate rows.

/**
 * Normalize a model entry's name for cross-source deduplication.
 *
 * The Pi sidecar normalizes provider ids as `lowercase + strip whitespace`
 * (see `providerAuth.normalizeId`). When ModelTab auto-syncs Pi providers
 * back into Redux, a user-entered display name like "Kimi k3" must match
 * the Pi-side id "kimik3" — otherwise the dedupe check misses and we end up
 * with duplicate entries in the UI.
 *
 * Keep this in sync with `services/llm/providerAuth.ts → normalizeId`.
 */
export function normalizeModelName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '');
}

export interface ModelState {
  entries: ModelEntry[];
  /** Per-type active model entry ID */
  activeModelIds: Record<ModelType, string | null>;
  /** Capability-keyed active entry ID (parallel record, not a replacement) */
  activeModelByCapability: Record<string, string | null>;
  validationStatus: Record<string, { valid: boolean; error?: string; models?: string[]; checking: boolean }>;
  /**
   * v1.0.33 / fix-13 —— 模型条目**是否已经从持久化加载完毕**。
   *
   * 为什么需要它：冷启动时 sidecar 往往比 `loadModelsThunk` 先就绪，
   * 那一次 provider 同步读到的是**空** entries ⇒ 推空集 ⇒ sidecar 把
   * models.json 里已同步的 provider 全删了 ⇒ 用户配的端点/协议从目录消失
   * ⇒ 老板窗口 404（本机日志 2026-10-21 15:23:26 / 15:37:52 / 15:38:06）。
   *
   * ⇒ 「空集」有两种含义：**还没加载完** 与 **用户真的清空了**。
   * 只有 `entries.length` 分不出来 ⇒ 必须有一个「加载完了」的显式标志。
   */
  loaded: boolean;
}

const initialState: ModelState = {
  entries: [],
  activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
  activeModelByCapability: {},
  validationStatus: {},
  loaded: false,
};



/**
 * v1.0.23 Provider 4 能力抽象：set active entry by capability (e.g. 'speech-synthesis' → entryId)
 */
export const persistActiveModelByCapability = createAsyncThunk(
  'model/setActiveByCapability',
  async (input: { capability: string; entryId: string | null }) => {
    await saveActiveModelByCapability({ [input.capability]: input.entryId });
    return input;
  }
);

/**
 * v1.0.23 Provider 4 能力抽象：read active entry id by capability.
 * Returns entryId or null.
 */
export const selectActiveModelByCapability = (
  state: { model: ModelState },
  capability: string
): string | null => {
  return state.model.activeModelByCapability[capability] ?? null;
};

export const checkModel = createAsyncThunk(
  'model/check',
  async (entry: ModelEntry, { dispatch }) => {
    const result = await validateModel(entry);
    // ⭐ v1.0.34 —— 校验通过（= 端点刚刚被确认为可用）后异步补齐 Ollama
    // 每模型能力，让「刚添加 / 刚改端点」的条目**立刻**参与选择器过滤，
    // 不用等下次启动加载。
    // 不 await：校验弹窗不该被每模型 5s 的 /api/show 拖住；失败也无需报错
    // （未知能力 fail-open，不会隐藏模型）。
    if (result.valid) {
      void dispatch(refreshModelCapabilities({ entries: [entry] }));
    }
    return { entryId: entry.id, ...result };
  }
);

/** Migration marker key — prevents repeated migration on restart */
const MIGRATION_V2_KEY = 'app_model_migration_v2_done';
/** Capability backfill migration marker — distinct from v2 migration */
const MIGRATION_CAPABILITY_V1_KEY = 'app_capability_v1_done';
/** Legacy provider storage key */
const LEGACY_PROVIDERS_KEY = 'app_providers';
/** Legacy model entries storage key */
const LEGACY_MODEL_ENTRIES_KEY = 'app_model_entries';

export const loadModelsThunk = createAsyncThunk(
  'model/load',
  async (_, { dispatch }) => {
    const current = await loadModels();
    const activeModelByCapability = await loadActiveModelByCapability();

    // === V2 migration: old provider + model entry formats ===
    let resultEntries = current.entries;
    let resultActiveModelIds = current.activeModelIds;

    const migrationDone = await localStore.getItem<boolean>(MIGRATION_V2_KEY);
    if (!migrationDone) {
      // Step 1: Migrate old providerSlice data → category: 'api' ModelEntry
      const migratedFromProviders: ModelEntry[] = [];
      const oldProviders = await localStore.getItem<any[]>(LEGACY_PROVIDERS_KEY);
      if (oldProviders && oldProviders.length > 0) {
        for (const p of oldProviders) {
          migratedFromProviders.push({
            id: `migrated-provider-${p.id}`,
            name: p.name,
            type: 'llm',
            category: 'api',
            baseUrl: p.baseUrl,
            apiKey: p.apiKey,
            models: p.models || [],
            defaultModel: p.defaultModel,
            enabled: p.enabled ?? true,
            capabilities: typeToDefaultCapability('llm'),
          });
        }
      }

      // Step 2: Migrate old modelSlice data → map source to category
      const migratedFromModels: ModelEntry[] = [];
      const providerNames = new Set(migratedFromProviders.map((p) => p.name));

      for (const e of current.entries) {
        const entryAny = e as any;
        if ('source' in entryAny) {
          if (providerNames.has(e.name)) continue;

          const { source, ...rest } = entryAny;
          migratedFromModels.push({
            ...rest,
            category: source === 'local' ? 'local' : 'api',
            capabilities: (rest as any).capabilities || typeToDefaultCapability(rest.type || 'llm'),
          });
        } else if ('category' in entryAny) {
          migratedFromModels.push({
            ...e,
            capabilities: e.capabilities || typeToDefaultCapability(e.type),
          });
        }
      }

      // Also check legacy model entries key
      const legacyEntries = await localStore.getItem<any[]>(LEGACY_MODEL_ENTRIES_KEY);
      if (legacyEntries && legacyEntries.length > 0) {
        for (const e of legacyEntries) {
          if (providerNames.has(e.name)) continue;
          if (migratedFromModels.some((m) => m.id === e.id)) continue;

          const { source, ...rest } = e;
          migratedFromModels.push({
            ...rest,
            category: source === 'local' ? 'local' : 'api',
            capabilities: (rest as any).capabilities || typeToDefaultCapability(rest.type || 'llm'),
          });
        }
      }

      const allEntries = [...migratedFromProviders, ...migratedFromModels];

      if (allEntries.length > 0) {
        resultEntries = allEntries;
        await saveModels(allEntries);
        console.log('[Migration v2] Migrated', migratedFromProviders.length, 'providers +', migratedFromModels.length, 'model entries');
      }

      await localStore.setItem(MIGRATION_V2_KEY, true);
    }

    // === Capability v1 migration (backfill capabilities field) ===
    const capMigrationDone = await localStore.getItem<boolean>(MIGRATION_CAPABILITY_V1_KEY);
    if (!capMigrationDone) {
      let backfillCount = 0;
      const updatedEntries = resultEntries.map((e) => {
        if (e.capabilities && e.capabilities.length > 0) {
          return e;
        }
        const defaultCaps = typeToDefaultCapability(e.type);
        if (!defaultCaps || defaultCaps.length === 0) {
          return e;
        }
        backfillCount++;
        return { ...e, capabilities: defaultCaps };
      });

      if (backfillCount > 0) {
        resultEntries = updatedEntries;
        await saveModels(updatedEntries);
      }

      await localStore.setItem(MIGRATION_CAPABILITY_V1_KEY, true);
      console.log('[Migration capability_v1] Backfilled', backfillCount, 'entries');
    }

    // === D-1 apiKey migration (Plan 037 v3 §3.2): store.bin → auth.json ===
    //
    // auth.json (sidecar /api/auth/*) is the single persistent source for
    // apiKeys. Legacy entries may still carry a plaintext `apiKey` field
    // from before the deprecation — push each one into auth.json via
    // setProviderAuth() (keyed by the pi-normalized provider id, the same id
    // every form save path uses), then strip the field and re-persist.
    //
    // Idempotent: after the first successful run no entry carries an
    // apiKey, so the loop is a no-op on subsequent starts. Failures
    // never block startup — setProviderAuth() itself never throws (it warns
    // and still updates the renderer cache, so the key remains usable
    // this session and a later save re-attempts the sidecar write).
    let strippedCount = 0;
    const strippedEntries: ModelEntry[] = [];
    for (const e of resultEntries) {
      if (!e.apiKey || !e.apiKey.trim()) {
        strippedEntries.push(e);
        continue;
      }
      try {
        const { initProviderAuth, setProviderAuth } = await import('../services/llm');
        await initProviderAuth();
        await setProviderAuth(providerIdFromDisplayName(e.name), e.apiKey);
      } catch (err) {
        console.warn('[Migration D-1] Failed to migrate apiKey for', e.name, err);
      }
      const { apiKey: _dropped, ...rest } = e;
      strippedEntries.push(rest);
      strippedCount++;
    }
    if (strippedCount > 0) {
      resultEntries = strippedEntries;
      await saveModels(strippedEntries);
      console.log('[Migration D-1] Moved', strippedCount, 'apiKeys to auth.json and stripped them from store.bin');
    }

    // ⭐ v1.0.34 —— 历史条目（store.bin 里 models 已含 flux2、没有能力元数据）
    // 必须在**加载后自动补齐**，用户不需要手动改。
    //
    // ⚠️ 为什么用 `setTimeout(0)` 而不是立刻 dispatch：本 thunk 的返回值要到
    //   下一拍才由 `loadModelsThunk.fulfilled` reducer 写进 state，而
    //   `refreshModelCapabilities()` 读的是 **state 里的 entries** —— 立刻
    //   dispatch 的话它读到的还是加载前的空目录。`setTimeout(0)` 是宏任务，
    //   一定排在 fulfilled reducer（微任务链）之后。
    //
    // ⚠️ 这里**不 await**：探测每个模型最多 5s，绝不能卡住启动的模型加载。
    setTimeout(() => {
      void dispatch(refreshModelCapabilities(undefined));
    }, 0);

    return {
      entries: resultEntries,
      activeModelIds: resultActiveModelIds,
      activeModelByCapability,
    };
  }
);

export const persistModels = createAsyncThunk(
  'model/persist',
  async (_, { getState }) => {
    const state = (getState() as { model: ModelState }).model;
    // Plan 037 v3 §3.2 (D-1) — never persist apiKeys to store.bin.
    // auth.json is the single persistent source (written via setProviderAuth
    // on every form save path); the in-memory Redux entry may still
    // carry a key typed into a form, so strip it at this choke point.
    // Single choke point — every UI save/edit/delete path dispatches
    // persistModels.
    const entriesForDisk: ModelEntry[] = state.entries.map((e) => {
      if (e.apiKey === undefined) return e;
      const { apiKey: _dropped, ...rest } = e;
      return rest;
    });
    await saveModels(entriesForDisk);
    await saveActiveModels(state.activeModelIds);
    await saveActiveModelByCapability(state.activeModelByCapability);
    // Plan 037-B §3.1 — project the entry list into the sidecar's
    // models.json so custom model ids resolve server-side. Fire-and-
    // forget: syncProvidersToSidecar never throws and skips silently
    // when the sidecar is down. Single choke point — every UI
    // save/edit/delete path dispatches persistModels.
    //
    // ⚠️ v1.0.33 / fix-13：把 `loaded` 一起传下去 —— 「条目还没加载完」
    // 与「用户真的清空了」在 `entries.length` 上分不出来，而前者推空集
    // 会把 sidecar 的模型目录清掉（详见 providerSync.syncProvidersToSidecar）。
    const { syncProvidersToSidecar } = await import('../services/llm');
    void syncProvidersToSidecar(state.entries, { loaded: state.loaded });
    return true;
  }
);

/**
 * ⭐ v1.0.34 —— 探测 Ollama 每模型能力（`/api/show`）并**落盘**。
 *
 * ## 为什么要有这个 thunk
 *
 * 历史 `store.bin` 里的 Ollama 条目形如：
 *
 * ```json
 * { "name": "Ollama", "type": "llm", "models": ["llama3", "x/flux2-klein:latest"] }
 * ```
 *
 * 没有任何「能力」信息 ⇒ 选择器无从判断 `x/flux2-klein:latest` 是图像生成
 * 模型（`/api/show` ⇒ `capabilities:["image"]`）⇒ 用户选中后收到裸 400
 * `does not support chat`。
 *
 * 这个 thunk 在**模型加载完成后**异步补齐 `modelMeta[modelId].capabilities`
 * 并持久化，用户不需要手动改任何东西；下一次渲染选择器就能过滤掉它。
 *
 * ## 口径
 *
 *   - 只探测 Ollama 系条目（`isOllamaFamilyEntry`），别的 provider 一律不碰；
 *   - 已有 capabilities 的模型跳过（幂等），探测失败的模型**不写**任何东西
 *     （`isChatCapableModel` 对未知能力 fail-open ⇒ 不会把模型藏掉）；
 *   - 结果变化时落盘 + 同步 sidecar（同步时 `providerSync` 会用同一判据把
 *     非对话模型从 `models.json` 剔除 —— 历史条目因此也自动生效）。
 *
 * 触发点（两个，都是「目录刚刚变得更可信」的时刻）：
 *   1. `loadModelsThunk` 成功落地之后（历史条目自动补齐）；
 *   2. `checkModel` 校验通过之后（用户刚添加 / 改了 Ollama 端点）。
 */
export const refreshModelCapabilities = createAsyncThunk<
  { probed: number; updated: number },
  { entries?: ModelEntry[] } | undefined
>('model/refreshCapabilities', async (arg, { dispatch, getState }) => {
  const entries = arg?.entries ?? (getState() as { model: ModelState }).model.entries;
  const probes = await probeOllamaCapabilities(entries);
  if (probes.length === 0) return { probed: 0, updated: 0 };

  dispatch(applyModelCapabilities(probes));

  // 只有**当前 state 里真的存在**的条目才算「写入成功」（checkModel 可能传入
  // 一个还没入库的临时条目）；没有一条落进 state 就不必落盘。
  const state = (getState() as { model: ModelState }).model;
  const updated = probes.filter((probe) =>
    state.entries.some((entry) => entry.id === probe.entryId)
  ).length;
  if (updated === 0) return { probed: probes.length, updated: 0 };

  // 复用 persistModels 的单一落盘口径（apiKey 剥离 + sidecar 同步都在那里）。
  await dispatch(persistModels());
  return { probed: probes.length, updated };
});

export const modelSlice = createSlice({
  name: 'model',
  initialState,
  reducers: {
    setEntries: (state, action: PayloadAction<ModelEntry[]>) => {
      state.entries = action.payload;
    },
    addModel: (state, action: PayloadAction<ModelEntry>) => {
      const entry = action.payload;
      // Validate capabilities against controlled vocabulary
      if (entry.capabilities) {
        for (const cap of entry.capabilities) {
          if (!isKnownCapability(cap)) {
            throw new Error(`Capability '${cap}' is not in catalog. Please request new capabilities via the project issue tracker.`);
          }
        }
      }

      // Final-line dedup. Auto-sync paths (e.g. ModelTab ↔ Pi registry) and
      // the user-facing "add" form can both reach this reducer with an entry
      // that's already represented. Without this guard, a 1-click add turns
      // into 2-3 rows in the UI. Match on either:
      //   1. exact id (deterministic), or
      //   2. (category, providerIdFromDisplayName(name)) — covers the case where
      //      Pi-side "minimax-cn" races with the user-entered "MiniMax (CN)".
      //
      // Plan 037.2 — replaced `normalizeModelName` with `providerIdFromDisplayName`
      // because normalizeModelName preserves parens ("minimax(cn)" !=
      // "minimax-cn"), letting the dedup miss. See plan 037 §4.2.
      const incomingKey = providerIdFromDisplayName(entry.name);
      const existingIdx = state.entries.findIndex(
        (e) =>
          e.id === entry.id ||
          (e.category === entry.category && providerIdFromDisplayName(e.name) === incomingKey)
      );
      const isNewEntry = existingIdx < 0;
      if (existingIdx >= 0) {
        state.entries[existingIdx] = entry;
      } else {
        state.entries.push(entry);
      }

      // v1.0.27-pi D — auto-activate the new entry. User feedback
      // ("我设置的只有 MiniMax，结果系统返回的却说是 DeepSeek") was
      // rooted in this: the user added MiniMax but the system never
      // promoted it to active, so the resolver kept falling back to a
      // stale modelProvider. On any *new* LLM-type entry we set
      // activeModelIds[entry.type] to the new id (only if it was null —
      // we never silently replace an existing active selection).
      if (isNewEntry && entry.enabled) {
        if (state.activeModelIds[entry.type] == null) {
          state.activeModelIds[entry.type] = entry.id;
        }
        // Promote to capability-keyed active for its primary capability,
        // if no active is set yet for that capability.
        if (entry.capabilities && entry.capabilities.length > 0) {
          const primaryCap = entry.capabilities[0];
          if (state.activeModelByCapability[primaryCap] == null) {
            state.activeModelByCapability[primaryCap] = entry.id;
          }
        }
      }
    },
    updateModel: (state, action: PayloadAction<ModelEntry>) => {
      const entry = action.payload;
      // Validate capabilities against controlled vocabulary
      if (entry.capabilities) {
        for (const cap of entry.capabilities) {
          if (!isKnownCapability(cap)) {
            throw new Error(`Capability '${cap}' is not in catalog. Please request new capabilities via the project issue tracker.`);
          }
        }
      }
      const idx = state.entries.findIndex((e) => e.id === entry.id);
      if (idx >= 0) {
        state.entries[idx] = entry;
      }
    },
    removeModel: (state, action: PayloadAction<string>) => {
      const entry = state.entries.find((e) => e.id === action.payload);
      state.entries = state.entries.filter((e) => e.id !== action.payload);
      // Clear active if this was the active one
      if (entry) {
        const type = entry.type;
        if (state.activeModelIds[type] === action.payload) {
          state.activeModelIds[type] = null;
        }
        // Also clear capability-keyed record if this entry was the active one for its primary capability
        if (entry.capabilities && entry.capabilities.length > 0) {
          const primaryCap = entry.capabilities[0];
          if (state.activeModelByCapability[primaryCap] === action.payload) {
            state.activeModelByCapability[primaryCap] = null;
          }
        }
      }
    },
    setActiveModel: (state, action: PayloadAction<{ type: ModelType; entryId: string | null }>) => {
      state.activeModelIds[action.payload.type] = action.payload.entryId;
    },
    setActiveModelByCapability: (state, action: PayloadAction<{ capability: string; entryId: string | null }>) => {
      state.activeModelByCapability[action.payload.capability] = action.payload.entryId;
    },
    setInstallStatus: (
      state,
      action: PayloadAction<{ entryId: string; status: ModelEntry['installStatus'] }>
    ) => {
      const entry = state.entries.find((e) => e.id === action.payload.entryId);
      if (entry) {
        entry.installStatus = action.payload.status;
      }
    },
    /**
     * ⭐ v1.0.34 —— 把 Ollama 能力探测结果并进 `modelMeta`（唯一写入点）。
     *
     * 只改 `state.entries` 里**已存在**的条目（临时条目 / 已被删的条目直接跳过）：
     * 探测是异步的，期间用户可能已经删掉条目 —— 不能把它「复活」。
     */
    applyModelCapabilities: (state, action: PayloadAction<OllamaEntryCapabilityProbe[]>) => {
      for (const probe of action.payload) {
        const index = state.entries.findIndex((entry) => entry.id === probe.entryId);
        if (index < 0) continue;
        const merged = mergeCapabilitiesIntoEntry(state.entries[index], probe.capabilities);
        if (merged) state.entries[index] = merged;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      // v1.0.32 / plan 065 Δ9 — master switch, half 1 of 2.
      // `employee.slice` handles the same action for the per-employee
      // bindings, so one dispatch moves both atomically.
      .addCase(setOfficialGatewayMode, (state, action) => {
        const { entryId, enabled, previousLlmEntryId } = action.payload;
        // Only the LLM type moves — the gateway serves text models.
        state.activeModelIds.llm = enabled ? entryId : previousLlmEntryId;
      })
      .addCase(loadModelsThunk.fulfilled, (state, action) => {
        state.entries = action.payload.entries;
        state.activeModelIds = action.payload.activeModelIds;
        state.activeModelByCapability = action.payload.activeModelByCapability;
        // v1.0.33 / fix-13 —— 落地即「加载完了」。
        // provider 同步据此区分「还没加载完（不能推空集）」与
        // 「用户真的清空了（该推空集）」。
        state.loaded = true;
      })
      .addCase(checkModel.pending, (state, action) => {
        state.validationStatus[action.meta.arg.id] = {
          valid: false,
          checking: true,
        };
      })
      .addCase(checkModel.fulfilled, (state, action) => {
        state.validationStatus[action.payload.entryId] = {
          valid: action.payload.valid,
          error: action.payload.error,
          models: action.payload.models,
          checking: false,
        };
      })
      .addCase(checkModel.rejected, (state, action) => {
        const entryId = action.meta.arg.id;
        state.validationStatus[entryId] = {
          valid: false,
          error: action.error.message || 'Validation failed',
          checking: false,
        };
      });
  },
});

export const {
  setEntries,
  addModel,
  updateModel,
  removeModel,
  setActiveModel,
  setActiveModelByCapability,
  setInstallStatus,
  applyModelCapabilities,
} = modelSlice.actions;

export default modelSlice.reducer;
