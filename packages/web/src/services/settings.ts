import { localStore } from './store';
import type { CharacterCard } from './character';
import type { DreamingSettings } from './memory/dreaming/types';
import {
  DEFAULT_FILE_PREVIEW_PREFS,
  normalizeFilePreviewPrefs,
  type FilePreviewPrefs,
} from './filePreview/previewTabs';

/**
 * 设置 Schema 版本化 — v0.9.0
 */

export const SETTINGS_SCHEMA_VERSION = 1;
export const SETTINGS_KEY = 'app_settings';

// ─── 子类型 ───

export interface ServerRuntimeConfig {
  port: number;
  hostname: string;
  authToken?: string;
  heartbeatIntervalMs: number;
  reconnectMaxDelayMs: number;
}

export interface AgentConfigEntry {
  enabled: boolean;
  busEnabled: boolean;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  useGlobalModel?: boolean;
}

export interface PipelineStage {
  id: string;
  agentId: string;
  inputEvent: string;
  outputEvent: string;
}

export interface PipelineConfig {
  id: string;
  name: string;
  enabled: boolean;
  stages: PipelineStage[];
}

export interface PermissionsConfig {
  allowPlugins: string[];
  denyPlugins: string[];
}

/**
 * Task queue execution knobs (P0 follow-up to "一次只能运行 1 个任务" complaint).
 *
 *  - maxParallel: how many tasks can be in 'running' state at the same time.
 *    Default 3 — matches the user's suggestion. 1 = legacy strict-serial.
 *  - timeoutSecs: per-task hard timeout. If a task exceeds this, it is
 *    auto-failed. Default 600s (10 min). 0 = no timeout.
 *  - preventSleep: keep the machine awake while a turn / dispatch / scheduled
 *    task is running (v1.0.39 / plan 189). Optional because older persisted
 *    settings predate it; absent means off.
 */
export interface TaskExecutionConfig {
  maxParallel: number;
  timeoutSecs: number;
  preventSleep?: boolean;
}

// ─── 主设置接口 ───

export interface AppSettings {
  schemaVersion: number;
  language: string;
  theme: 'light' | 'dark' | 'system';
  shortcuts: {
    voiceInput: string;
    screenshot: string;
    toggleOverlay: string;
    quickChat: string;
  };
  memory: {
    shortTermEnabled: boolean;
    shortTermThreshold: number;
    longTermEnabled: boolean;
  };
  audio: {
    inputDevice: string;
    outputDevice: string;
  };
  // 新版 SettingsPanel 所需字段
  serverRuntime: ServerRuntimeConfig;
  agents: Record<string, AgentConfigEntry>;
  pipelines: PipelineConfig[];
  permissions: PermissionsConfig;
  /**
   * Task queue execution knobs. Optional so older persisted settings
   * (no taskExecution field) keep loading — falls back to defaults.
   */
  taskExecution?: TaskExecutionConfig;
  autoEvolve: boolean;
  learningMode: string;
  // 角色/语音相关
  useCharacterSystem?: boolean;
  /** @deprecated Use employee.slice (v2) instead. Kept for one-time migration only. */
  characters?: CharacterCard[];
  /** @deprecated Use employee.slice (v2) instead. Kept for one-time migration only. */
  activeCharacterId?: string;
  voice?: Record<string, unknown>;
  // 主题色
  accentColor?: string;
  /**
   * v1.0.27 — 内置运行时开关。
   * - bun: 允许使用随包提供的 Bun 运行时
   * - python: 允许使用随包提供的 Python 运行时
   * 关闭后 agent-server 仍会拉取 manifest，但 agent 调用对应 runtime 时会失败并给出明确错误。
   */
  embeddedRuntimes?: {
    bun: boolean;
    python: boolean;
  };
  /** v1.0.26 — clawdao-live-studio 服务地址（ADR-028 薄壳） */
  liveStudioUrl?: string;
  /**
   * v1.0.28 — 梦境（Dreaming）后台记忆巩固开关 + 频率预设。
   * Optional：旧持久化设置无此字段，读取侧回落 DEFAULT_DREAMING_SETTINGS。
   */
  dreaming?: DreamingSettings;
  /**
   * v1.0.33 / fix-51 —— 右侧栏文件预览的多标签页偏好。
   * Optional：旧持久化数据没有这个字段，`loadSettings()` 会用
   * `normalizeFilePreviewPrefs()` 补齐（默认开启、上限 10）。
   */
  filePreview?: FilePreviewPrefs;
  /**
   * ⭐ v1.0.34 / plan 083 —— **崩溃报告三档开关**（不是布尔）。
   *
   * | 值 | 行为 |
   * |---|---|
   * | `off` | 不采集、不落盘、不弹（**连本地都不留**） |
   * | `local` | 采集 + 落盘审计 JSONL + 弹通知条；**不自动上报**（默认） |
   * | `auto` | 在 `local` 基础上，high/critical 自动上报 |
   *
   * ⚠️ Optional：旧持久化设置没有这个字段 ⇒ 读取侧回落 `local`
   *   （plan 083 §5 P-1 的建议值）。
   */
  telemetry?: {
    crashReport?: CrashReportMode;
  };
  /**
   * ⭐ v1.0.37 / plan 157 —— **应用内**快捷键绑定（id → 组合键字符串）。
   *
   * - 键名与格式见 `features/keyboard/definitions.ts`（唯一真值表）；
   * - 组合键格式 = `CmdOrCtrl+Shift+A`（与原生全局键同一套语法）；
   * - ⚠️ **Optional**：旧持久化数据没有这个字段 ⇒ 读取侧回落默认值
   *   （见 `withDefaults`）。
   *
   * ℹ️ 原生全局键（语音 / 截图 / 悬浮窗 / 快速对话）**不走这里** ——
   *   它们落在既有的 `shortcuts` 字段里（那四个字段此前没有消费者，
   *   本 plan 把它们接上了真链路）。
   */
  keyboardShortcuts?: Record<string, string>;
}

/** ⭐ plan 083 的三档开关（与 `services/telemetry/crashCollector.ts` 同名同义）。 */
export type CrashReportMode = 'off' | 'local' | 'auto';

/** 兼容旧版导入名 */
export type ClawDaoSettings = AppSettings;

export const defaultSettings: AppSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  language: 'zh-CN',
  theme: 'system',
  accentColor: '#6366f1',
  shortcuts: {
    voiceInput: 'CmdOrCtrl+Shift+A',
    screenshot: 'CmdOrCtrl+Shift+S',
    toggleOverlay: 'CmdOrCtrl+Shift+O',
    quickChat: 'CmdOrCtrl+Shift+C',
  },
  memory: {
    shortTermEnabled: true,
    shortTermThreshold: 20,
    longTermEnabled: false,
  },
  audio: {
    inputDevice: 'default',
    outputDevice: 'default',
  },
  serverRuntime: {
    port: 18790,
    hostname: '127.0.0.1',
    heartbeatIntervalMs: 3000,
    reconnectMaxDelayMs: 30000,
  },
  agents: {},
  pipelines: [],
  permissions: {
    allowPlugins: [],
    denyPlugins: [],
  },
  taskExecution: {
    maxParallel: 3,
    timeoutSecs: 600,
    preventSleep: false,
  },
  autoEvolve: false,
  learningMode: 'disabled',
  useCharacterSystem: false,
  /** @deprecated Migrated to employee.slice. Kept for backward compat during transition. */
  characters: [] as CharacterCard[],
  /** @deprecated Migrated to employee.slice. Kept for backward compat during transition. */
  activeCharacterId: '',
  voice: {} as Record<string, unknown>,
  embeddedRuntimes: {
    bun: true,
    python: true,
  },
  dreaming: {
    enabled: true,
    frequency: 'nightly-3am',
  },
  filePreview: { ...DEFAULT_FILE_PREVIEW_PREFS },
  // ⭐ v1.0.34 / plan 083 —— 崩溃报告默认档：`local`
  //   （收集 + 落盘，但**不自动上报** —— plan 083 §5 P-1 的建议值）。
  telemetry: { crashReport: 'local' },
  // ⭐ v1.0.37 / plan 157 —— 应用内快捷键的**默认值**。
  //   ⚠️ 这份默认值必须与 `features/keyboard/definitions.ts` 一致 ——
  //   那张表是唯一真值；这里只是**落盘侧的兜底**（读不到表时也不至于空）。
  keyboardShortcuts: {
    'nav.toggleSidebar': 'CmdOrCtrl+B',
    'nav.settings': 'CmdOrCtrl+,',
    'nav.shortcutGuide': 'CmdOrCtrl+/',
    'nav.view.stage': 'CmdOrCtrl+1',
    'nav.view.sessions': 'CmdOrCtrl+2',
    'nav.view.taskCenter': 'CmdOrCtrl+3',
    'nav.view.files': 'CmdOrCtrl+4',
    'nav.view.capabilities': 'CmdOrCtrl+5',
    'nav.view.apps': 'CmdOrCtrl+6',
    'nav.view.discover': 'CmdOrCtrl+7',
    'session.new': 'CmdOrCtrl+N',
    'session.rename': 'CmdOrCtrl+R',
    'session.delete': 'CmdOrCtrl+D',
    'space.quickSwitcher': 'CmdOrCtrl+P',
    'space.quickOpen': 'CmdOrCtrl+O',
  },
};

// ─── 加载/保存 ───

/**
 * 合并默认值 + 归一化。
 *
 * ⭐ 不能只做 `{...defaultSettings, ...stored}` 的浅合并：
 *   老版本持久化数据里没有 `filePreview`（⇒ 用默认值），
 *   而从「只写过 tabsEnabled 的中途版本」升级上来时 `maxTabs` 会是
 *   `undefined` ⇒ 标签上限变成 `NaN` 比较 ⇒ 永不淘汰。
 *   统一走 `normalizeFilePreviewPrefs()` 补齐。
 */
function withDefaults(stored: Partial<AppSettings>): AppSettings {
  const merged: AppSettings = { ...defaultSettings, ...stored };
  merged.filePreview = normalizeFilePreviewPrefs(merged.filePreview);
  // ⭐ v1.0.34 / plan 083 —— 旧持久化数据没有 `telemetry` 字段
  //   ⇒ 补齐默认档（`local`）；已存的值**不动**（用户可能主动关过）。
  merged.telemetry = {
    crashReport: merged.telemetry?.crashReport ?? 'local',
  };
  // ⭐ v1.0.37 / plan 157 —— 应用内快捷键绑定：旧数据没有 ⇒ 补齐默认值。
  //   只补**缺**的键 ⇒ 用户改过的键不会被默认值盖掉。
  merged.keyboardShortcuts = {
    ...defaultSettings.keyboardShortcuts,
    ...(merged.keyboardShortcuts ?? {}),
  };
  return merged;
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const stored = await localStore.getItem<Partial<AppSettings>>(SETTINGS_KEY);
    if (!stored) return withDefaults({});

    const version = stored.schemaVersion || 0;
    if (version < SETTINGS_SCHEMA_VERSION) {
      return migrateSettings(stored, version);
    }

    return withDefaults(stored);
  } catch (error) {
    console.error('[Settings] Failed to load:', error);
    return withDefaults({});
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await localStore.setItem(SETTINGS_KEY, {
    ...settings,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  });
}

function migrateSettings(
  stored: Partial<AppSettings>,
  fromVersion: number
): AppSettings {
  console.log(`[Settings] Migrating from v${fromVersion} to v${SETTINGS_SCHEMA_VERSION}`);
  return { ...withDefaults(stored), schemaVersion: SETTINGS_SCHEMA_VERSION };
}
