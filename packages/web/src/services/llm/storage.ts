/**
 * LLM Model Storage Service
 * Persists model entries and active model selections to Tauri Store.
 *
 * 037-C — store.bin key 命名收敛（与 `clawdao.projects.v1` 风格统一）：
 *   app_model_entries                  → clawdao.models.v1
 *   app_active_models                  → clawdao.activeModels.v1
 *   app_active_entry_by_capability_v1  → clawdao.activeModelByCapability.v1
 *
 * 迁移策略（幂等）：load 时先读新 key；miss 则读旧 key 并把值写入新 key
 * （旧 key 保留不删，下次启动新 key 命中即走快路径）。save 只写新 key。
 */

import { localStore } from '../store';
import type { ModelEntry, ModelType } from './catalog';

const ENTRIES_KEY = 'clawdao.models.v1';
const ACTIVE_MODELS_KEY = 'clawdao.activeModels.v1';
const ACTIVE_MODEL_BY_CAPABILITY_KEY = 'clawdao.activeModelByCapability.v1';
// v1.0.32 / plan 065 Δ9 — 「全部使用官方算力」开关的回退快照。
// 必须落盘：只放在 Redux action payload 里的话，用户开着开关重启一次应用，
// 原来每个 AI 员工的模型绑定就永久丢失了（关回去也没法还原）。
const OFFICIAL_GATEWAY_SNAPSHOT_KEY = 'clawdao.officialGatewaySnapshot.v1';

/** Pre-037-C keys — read-only fallback, migrated to the new keys on load. */
const LEGACY_ENTRIES_KEY = 'app_model_entries';
const LEGACY_ACTIVE_MODELS_KEY = 'app_active_models';
const LEGACY_ACTIVE_MODEL_BY_CAPABILITY_KEY = 'app_active_entry_by_capability_v1';

/**
 * Read `newKey`; on a miss, fall back to `legacyKey` and migrate the value
 * forward (write-through to `newKey`). Idempotent — once the new key is
 * populated the legacy key is never read again.
 */
async function getWithLegacyMigration<T>(newKey: string, legacyKey: string): Promise<T | null> {
  const current = await localStore.getItem<T>(newKey);
  if (current !== null && current !== undefined) return current;

  const legacy = await localStore.getItem<T>(legacyKey);
  if (legacy === null || legacy === undefined) return null;

  await localStore.setItem(newKey, legacy);
  console.log('[ModelStorage] Migrated store key', legacyKey, '→', newKey);
  return legacy;
}

export interface PersistedModels {
  entries: ModelEntry[];
  activeModelIds: Record<ModelType, string | null>;
}

export async function loadModels(): Promise<PersistedModels> {
  try {
    const entries = await getWithLegacyMigration<ModelEntry[]>(ENTRIES_KEY, LEGACY_ENTRIES_KEY);
    const activeModelIds = await getWithLegacyMigration<Record<ModelType, string | null>>(
      ACTIVE_MODELS_KEY,
      LEGACY_ACTIVE_MODELS_KEY,
    );
    const result = {
      entries: entries || [],
      activeModelIds: activeModelIds || { llm: null, stt: null, tts: null, vision: null, image: null },
    };
    console.log('[ModelStorage] Loaded:', result.entries.length, 'entries');
    return result;
  } catch (error) {
    console.error('[ModelStorage] Failed to load models:', error);
    return {
      entries: [],
      activeModelIds: { llm: null, stt: null, tts: null, vision: null, image: null },
    };
  }
}

export async function saveModels(entries: ModelEntry[]): Promise<void> {
  try {
    await localStore.setItem(ENTRIES_KEY, entries);
  } catch (error) {
    console.error('[ModelStorage] Failed to save models:', error);
    throw error;
  }
}

export async function saveActiveModels(activeModelIds: Record<ModelType, string | null>): Promise<void> {
  try {
    await localStore.setItem(ACTIVE_MODELS_KEY, activeModelIds);
  } catch (error) {
    console.error('[ModelStorage] Failed to save active models:', error);
    throw error;
  }
}

/**
 * Persist the capability-keyed active model record.
 * Separate from saveActiveModels to avoid changing that function's type signature.
 */
export async function saveActiveModelByCapability(
  activeModelByCapability: Record<string, string | null>
): Promise<void> {
  try {
    await localStore.setItem(ACTIVE_MODEL_BY_CAPABILITY_KEY, activeModelByCapability);
  } catch (error) {
    console.error('[ModelStorage] Failed to save activeModelByCapability:', error);
    throw error;
  }
}

/**
 * Load the capability-keyed active model record.
 * Returns an empty object if no persisted record exists.
 */
export async function loadActiveModelByCapability(): Promise<Record<string, string | null>> {
  try {
    const record = await getWithLegacyMigration<Record<string, string | null>>(
      ACTIVE_MODEL_BY_CAPABILITY_KEY,
      LEGACY_ACTIVE_MODEL_BY_CAPABILITY_KEY,
    );
    return record || {};
  } catch (error) {
    console.error('[ModelStorage] Failed to load activeModelByCapability:', error);
    return {};
  }
}

/**
 * Per-employee model binding captured before the master switch was turned on.
 *
 * plan 065 Δ220 —— **本文件是 `EmployeeModelSnapshot` 的唯一定义处。**
 *  redux action payload（`store/officialGatewayMode.ts` 的
 *  `OfficialGatewayModePayload.previousEmployees`）引用它，而不是各自复制一份：
 *  两份结构相同的 interface 之间没有类型关联，加字段时编译器不会报错，
 *  只会让另一侧静默丢字段。
 */
export interface EmployeeModelSnapshot {
  modelProvider?: string;
  modelName?: string;
}

export interface OfficialGatewaySnapshot {
  /** The LLM entry that was active before enabling. */
  previousLlmEntryId: string | null;
  /** Per-employee bindings, keyed by employee id. */
  previousEmployees: Record<string, EmployeeModelSnapshot>;
  /** Epoch ms — only this snapshot's switch session may be rolled back. */
  savedAt: number;
}

export async function loadOfficialGatewaySnapshot(): Promise<OfficialGatewaySnapshot | null> {
  try {
    return await localStore.getItem<OfficialGatewaySnapshot>(OFFICIAL_GATEWAY_SNAPSHOT_KEY);
  } catch (error) {
    console.error('[ModelStorage] Failed to load official gateway snapshot:', error);
    return null;
  }
}

export async function saveOfficialGatewaySnapshot(
  snapshot: OfficialGatewaySnapshot
): Promise<void> {
  try {
    await localStore.setItem(OFFICIAL_GATEWAY_SNAPSHOT_KEY, snapshot);
  } catch (error) {
    // 快照写失败不阻断开关本身：本次切换在内存里依然生效且可回退，
    // 只是跨重启后无法还原。宁可降级也不要让用户开不了官方算力。
    console.error('[ModelStorage] Failed to save official gateway snapshot:', error);
  }
}

export async function clearOfficialGatewaySnapshot(): Promise<void> {
  try {
    await localStore.removeItem(OFFICIAL_GATEWAY_SNAPSHOT_KEY);
  } catch (error) {
    console.error('[ModelStorage] Failed to clear official gateway snapshot:', error);
  }
}
