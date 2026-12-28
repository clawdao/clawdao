/**
 * Character Card system
 * Based on Airi Card format, adapted for ClawDao v1.0.
 *
 * Each character is a self-contained "digital employee" configuration
 * that includes: character card, body modules, avatar model, memory,
 * service providers, data, scene and stage settings.
 */

import type { IMChannel, ApplicationConfig, PersistedAvatarType } from '@clawdao/shared-types';

export interface CharacterModuleConfig {
  // 核心感知
  consciousness?: boolean;  // 大脑 — 人格设定、使用的模型等配置
  voice?: boolean;          // 嘴巴 — 语音合成
  hearing?: boolean;        // 耳朵 — 语音识别
  vision?: boolean;         // 眼睛 — 视觉识别

  // 视觉模型配置（引用统一模型管理）
  visionEngineId?: string;  // 引用的视觉引擎 ID（modelSlice）
  visionModel?: string;     // 选中的视觉模型（保留向后兼容）

  // 创作与交互
  artistry?: boolean;       // Artistry — 图像生成、场景背景、绘画
  mcp?: boolean;            // MCP 服务器 — 连接和管理 MCP 服务器及工具
  rhythm?: boolean;         // 动作 — 随音源节拍律动

  // ❌ 以下字段已迁移到独立 Tab，保留用于向后兼容
  // discord?: boolean;     // → IMChannel (channels)
  // twitter?: boolean;     // → IMChannel (channels)
  // minecraft?: boolean;   // → ApplicationConfig (applications)
  // factorio?: boolean;    // → ApplicationConfig (applications)
}

export interface CharacterMemoryConfig {
  shortTermEnabled: boolean;
  shortTermThreshold: number;
  longTermEnabled: boolean;
}

export interface CharacterVoiceConfig {
  /** Use global voice settings from Settings > Voice instead of character-specific config */
  useGlobalVoice?: boolean;
  sttProvider?: string;
  sttApiKey?: string;
  sttBaseUrl?: string;
  sttModel?: string;
  sttLanguage?: string;
  sttLocalModelPath?: string;
  sttLocalUrl?: string;
  sttEngineId?: string;
  vadThreshold?: number;
  ttsProvider?: string;
  ttsApiKey?: string;
  ttsBaseUrl?: string;
  ttsModel?: string;
  ttsVoice?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  ttsEngineId?: string;
  ttsLocalUrl?: string;
  autoTTS?: boolean;
}

export interface CharacterProviderConfig {
  /** Reference to a model entry in the unified model management (modelSlice) */
  engineId?: string;
  /** Selected model from the engine's available models */
  model?: string;
  /**
   * Sampling temperature (0-2). Kept for backwards compatibility — new
   * code should prefer `chatParams.temperature` (allows the data-driven
   * 3-layer merge in llmClient to take model defaults + adaptive retry
   * into account). resolveChatParams() merges both; explicit values
   * here always win over `chatParams` of the same key.
   * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
   */
  temperature?: number;
  /**
   * Maximum tokens to generate. Same backwards-compat story as
   * `temperature` — prefer `chatParams.max_tokens` in new code.
   */
  maxTokens?: number;
  /**
   * v1.0.25 fix-llm-chat-params — Per-character chatParams override
   * (top_p, reasoning.effort, thinking.budget_tokens, vendor-private
   * fields, etc.). This is the user-setting layer (middle priority) in
   * resolveChatParams's 3-layer merge: per-call > these > model
   * defaults. Editing happens in CharacterSettingsModal (the
   * "使用参数的页面" — where this character is configured, NOT in
   * global model settings).
   */
  chatParams?: Record<string, unknown>;
}

export interface CharacterDataConfig {
  exportEnabled?: boolean;
  resetEnabled?: boolean;
}

export interface SceneItem {
  id: string;
  name: string;
  imageUrl: string;
  filePath?: string;
  isDefault?: boolean;
}

export interface CharacterSceneConfig {
  activeScene?: string;
  stageBackground?: string;
  sceneGallery?: SceneItem[];
}

export interface AvatarParams {
  /** 缩放比例 */
  scale?: number;
  /** X 轴偏移（像素） */
  positionX?: number;
  /** Y 轴偏移（像素） */
  positionY?: number;
  /** 渲染精度（Live2D） */
  renderPrecision?: number;
  /** 禁用鼠标追踪（Live2D） */
  disableMouseTrack?: boolean;
  /** 自动眨眼 */
  autoBlink?: boolean;
  /** 强制自动眨眼（降级定时器） */
  forceAutoBlink?: boolean;
  /** 阴影 */
  shadow?: boolean;
}

/** 真人形象模型 */
export interface RealAvatarModel {
  id: string;
  name: string;
  sourceType: 'photo' | 'video';
  sourceFilePath: string;
  thumbnailPath: string;
  duixModelId: string;
  voiceId?: string;
  createdAt: string;
  updatedAt: string;
}

/** 真人形象配置（挂在 CharacterCard 上） */
export interface RealAvatarConfig {
  modelId?: string;
  autoSynthesis?: boolean;
}

/**
 * 员工 ↔ 本机已安装应用的**引用**（v1.0.33 / plan 052 D-4）。
 *
 * ⚠️ 刻意**只存引用不存连接配置** —— 端点/凭据/端口由应用自己管，
 * 员工侧重复存一份必然漂移（改地址要挨个员工改）。
 */
export interface AppLink {
  /** 对应 project.id */
  projectId: string;
  /** 冗余存一份便于渲染（改名时不至于显示旧名） */
  name: string;
  /** 冗余存一份路径，便于用户确认关联的是哪个 */
  path?: string;
}

export interface CharacterCard {
  id: string;
  name: string;
  description?: string;
  systemPrompt: string;
  avatarUrl?: string;
  voiceId?: string;
  personality?: string;
  tags?: string[];

  // 员工基础字段（与 Employee 模型对齐）
  title?: string;           // 职位
  role?: 'member' | 'manager' | 'director';  // 角色
  department?: string;      // 部门
  capabilities?: string[];  // 能力标签

  // ── v1.0.33：分类 / 图标 / 颜色 ──────────────────────────────────
  //
  // ⚠️ 这三个字段**必须在这里显式声明**，否则 CharacterCard 这一侧无处承载：
  // Employee 侧它们是**顶层字段**（`Employee extends EmployeeProfile`，
  // `EmployeeProfile` 有 category/icon/color），Rust `employees` 表也有这三列
  // （`employee_repo.rs` 的 insert/update 列表）。
  // 此前 CharacterCard **没声明、转换层也没映射** ⇒ 弹窗里的「类别」下拉
  // 在 `@ts-nocheck` 下照常渲染、照常写入 setSettingsCharacter，
  // 但保存时**静默丢弃** —— 典型的「保存成功 ≠ 闭环」。
  category?: string;        // 分类（市场检索用）
  icon?: string;            // 图标
  color?: string;           // 颜色

  // 角色卡扩展字段
  bio?: string;             // 角色简介 / 背景故事
  greeting?: string;        // 欢迎语 / 开场白
  exampleDialogs?: string;  // 示例对话
  firstMessage?: string;    // 首次见面时的消息
  creatorNotes?: string;    // 创作者备注

  createdAt: string;
  updatedAt: string;

  // 五官
  modules?: CharacterModuleConfig;

  // IM 平台配置
  channels?: IMChannel[];

  // 应用配置
  applications?: ApplicationConfig[];

  /**
   * v1.0.33 / plan 052 D-4：关联**本机已安装的应用**（project）。
   *
   * ⚠️ 与上面的 `applications` 是**两回事**，不要合并：
   * · `applications: ApplicationConfig[]` = 企业应用（LIMS/DDN…）+ 连接配置
   *   （baseUrl / apiKey）。**枚举是封闭的**，且运行时零消费。
   * · `appLinks` = 关联本地已装项目（InfiniteTalk、公众号自动发布…），
   *   只存**引用**（projectId），连接信息由应用自己管。
   *
   * 用户要求：「应用改成已安装应用下拉选择进行关联即可，
   * 不需要对应用进行复杂的配置」—— 10 个员工填 10 份 baseUrl/apiKey
   * 是纯重复劳动，改应用地址还要挨个员工去改。
   *
   * 老数据里的 `applications` **保留不动**（不迁、不删），
   * 只是 UI 不再展示那套复杂配置表单。
   *
   * @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2
   */
  appLinks?: AppLink[];

  // 形象（v1.0.39 起只剩 B2 真实视频 / 无形象；老数据可能是已废弃的 'vrm' / 'live2d'）
  avatarType?: PersistedAvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: AvatarParams;

  // 真人形象
  realAvatar?: RealAvatarConfig;

  // 记忆
  memory?: CharacterMemoryConfig;

  // 服务商 (语音 + LLM)
  voice?: CharacterVoiceConfig;
  provider?: CharacterProviderConfig;

  // Agent binding — maps to an AgentRuntime adapter
  agentId?: string;

  // Data
  data?: CharacterDataConfig;

  // 场景和舞台
  scene?: CharacterSceneConfig;

  // ── v1.0.33 / plan 052 B-6：兜底员工结构化标记 ──
  //
  // ⚠️ 这两个字段**必须在这里显式声明**。CharacterCard 是「角色卡」，
  // 而它们是**员工实体**的路由/权限属性（plan 053 三层兜底的 L2 判据）。
  // 不声明的话：
  //   1. TS 在 `settingsCharacter && (...)` 守卫内不做属性存在性检查
  //      ⇒ 写错名字也编译通过（实测：写 `__NOPE__` tsc 零报错）
  //   2. 转换层无从映射，值永远传不到 Employee
  isFallback?: boolean;
  /** 'none' | 'read' | 'readwrite'；默认 'readwrite'（新员工开箱即用）。 */
  toolAccess?: 'none' | 'read' | 'readwrite';
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'char-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
}

export function createCharacterCard(partial: Partial<CharacterCard> = {}): CharacterCard {
  const now = new Date().toISOString();
  return {
    id: generateId(),
    name: 'New Character',
    systemPrompt: 'You are a helpful assistant.',
    createdAt: now,
    updatedAt: now,
    modules: {
      consciousness: true,
      voice: true,
      hearing: false,
      vision: false,
      artistry: false,
      mcp: false,
      rhythm: false,
    },
    channels: [],
    applications: [],
    memory: {
      shortTermEnabled: true,
      shortTermThreshold: 20,
      longTermEnabled: false,
    },
    voice: {
      sttProvider: 'web-speech-api',
      ttsProvider: 'edge-tts',
      autoTTS: false,
      ttsSpeed: 1,
      ttsPitch: 0,
    },
    provider: {
      engineId: '',
      model: '',
    },
    data: {
      exportEnabled: true,
      resetEnabled: true,
    },
    scene: {
      activeScene: '',
      stageBackground: '',
      sceneGallery: [],
    },
    avatarParams: {
      scale: 1,
      positionX: 0,
      positionY: 0,
      renderPrecision: 2,
      disableMouseTrack: false,
      autoBlink: false,
      forceAutoBlink: true,
      shadow: true,
      ...partial?.avatarParams,
    },
    ...partial,
  };
}

export function exportCharacterCard(card: CharacterCard): string {
  return JSON.stringify(card, null, 2);
}

export function importCharacterCard(json: string): CharacterCard | null {
  try {
    const data = JSON.parse(json);
    if (!data.name || !data.systemPrompt) return null;
    return {
      ...createCharacterCard(),
      ...data,
      id: data.id || generateId(),
    };
  } catch {
    return null;
  }
}
