export type EmployeeRole = 'director' | 'manager' | 'member';
export type EmployeeStatus = 'created' | 'ready' | 'working' | 'idle' | 'busy' | 'waiting' | 'error' | 'offline' | 'frozen';
export type SkillsMode = 'inclusive' | 'exclusive' | 'all';
export type IdentityMode = 'shared' | 'custom';
export type MemoryMode = 'shared' | 'isolated';
export type EndpointPolicy = 'prefer' | 'require';
export type RuntimeEnvMode = 'shared' | 'agent' | 'custom';
/**
 * 形象类型 —— **只列出当前版本真的能渲染的类型**。
 *
 * v1.0.27 起 VRM / Live2D 渲染器已删除（ADR-023），v1.0.39 起随包分发的
 * Live2D Cubism Core（专有许可）也一并清零 ⇒ 舞台唯一路径是 B2 真实视频输出
 * （StagePanel + liveact-server）。
 *
 * v1.0.40 —— 新增 `'image'`：**一张照片当 2D 数字人形象**（纯前端，不依赖
 * liveact-server）。图片路径复用 `avatarModelFilePath`（与 real 同字段，
 * 按 avatarType 区分语义：real = 视频，image = 图片）。
 */
export type AvatarType = 'real' | 'none' | 'image';
/** v1.0.22 及更早版本写进 SQLite / localStorage / 员工包的形象类型（已废弃）。 */
export type LegacyAvatarType = 'vrm' | 'live2d';
/** 从持久化存储读到的形象类型 —— 老数据里可能仍是历史值。 */
export type PersistedAvatarType = AvatarType | LegacyAvatarType;

/** 可选的形象类型（UI 渲染顺序：先「无形象」→「真人形象」→「图片形象」）。 */
export const AVATAR_TYPES: readonly AvatarType[] = ['none', 'real', 'image'] as const;
/** 未知 / 历史形象类型的降级目标 —— 「无形象」不会白屏，也不需要 liveact 配置。 */
export const DEFAULT_AVATAR_TYPE: AvatarType = 'none';

/**
 * 把任意来源（SQLite / localStorage / 员工包 / Tauri 事件）的形象类型
 * 收敛到当前可渲染的 `AvatarType`。
 *
 * 历史值 `'vrm'` / `'live2d'`、`null` 与任何未知字符串 ⇒ 安全降级为
 * `'none'`，不会因枚举值消失而崩溃或白屏。
 */
export function normalizeAvatarType(raw: unknown): AvatarType {
  if (raw === 'real') return 'real';
  if (raw === 'image') return 'image';
  return DEFAULT_AVATAR_TYPE;
}

export type EmployeeAvatarType = AvatarType;

export interface EmployeeVoice {
  voiceProvider?: string;
  voiceId?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  sttProvider?: string;
}

export interface EmployeeModel {
  modelProvider?: string;
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
}

// ── IM 平台类型 ──
export type IMChannelType =
  // 国内平台
  | 'wechat'
  | 'dingtalk'
  | 'feishu'
  | 'wechat-work'
  | 'qq'
  | 'yunxin'
  | 'xiaomifeng'
  | 'popo'
  | 'imap-mail'
  // 国际平台
  | 'telegram'
  | 'discord'
  | 'twitter';

export interface IMChannel {
  type: IMChannelType;
  enabled: boolean;

  // ── 运行时状态 ──
  status?: 'disconnected' | 'connecting' | 'connected' | 'error';
  accountId?: string;
  errorMessage?: string;

  // ── 认证凭证 ──
  token?: string;
  apiSecret?: string;
  appId?: string;

  // ── 连接配置 ──
  webhookUrl?: string;
  baseUrl?: string;

  // ── 频道/群组 ──
  channelId?: string;
  groups?: string[];

  // ── 身份标识 ──
  username?: string;

  // ── 行为开关 ──
  autoReply?: boolean;
  autoPost?: boolean;
  mentionTrigger?: boolean;

  // ── 高级配置 ──
  advanced?: Record<string, unknown>;
}

// ── 应用类型 ──
export type ApplicationCategory = 'game' | 'education' | 'enterprise' | 'productivity';
export type ApplicationType = 'minecraft' | 'factorio' | 'lims' | 'ddn';

export interface ApplicationConfig {
  type: ApplicationType;
  category: ApplicationCategory;
  enabled: boolean;

  // 显示信息
  name?: string;
  description?: string;
  icon?: string;

  // 连接配置
  server?: string;
  username?: string;
  apiKey?: string;
  apiSecret?: string;
  baseUrl?: string;

  // 运行时状态
  status?: 'disconnected' | 'connecting' | 'connected' | 'error';
  errorMessage?: string;

  // 高级配置
  advanced?: Record<string, unknown>;
}

export interface EmployeeAvatar {
  avatarType: AvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: Record<string, unknown>;
}

// ── 组织编排角色字段 ──
export type AgentIdentityMode = 'basic' | 'roleplay' | 'professional' | IdentityMode;
export type AgentMemoryMode = 'short-term' | 'long-term' | 'hybrid' | MemoryMode;

export interface EmployeeProfile {
  roleTitle?: string;
  roleGoal?: string;
  roleBackstory?: string;
  icon?: string;
  color?: string;
  category?: string;
  skills?: string[];
  skillsMode?: SkillsMode;
  tools?: string[];
  toolsMode?: SkillsMode;
  mcpServers?: string[];
  mcpMode?: SkillsMode;
  identityMode?: AgentIdentityMode;
  memoryMode?: AgentMemoryMode;
  maxConcurrentTasks?: number;
  timeoutSeconds?: number;
  background?: boolean;
  preferredEndpoint?: string;
  endpointPolicy?: EndpointPolicy;
  canDelegate?: boolean;
  canEscalate?: boolean;
  canRequestScaling?: boolean;
  autoCloneEnabled?: boolean;
  autoCloneThreshold?: number;
  autoCloneMax?: number;
  customPrompt?: string;
  runtimeEnvMode?: RuntimeEnvMode;
  position?: { x: number; y: number };
  level?: number;

  // ── v1.0.33 / plan 052 B-6：兜底员工结构化标记 ──────────────────
  //
  // ⚠️ 这两个字段**刻意不走 system_prompt** —— 它们不是「语义」，
  // 是**权限与路由**，给 LLM 看没用也拦不住（可忽略 / 越狱 / 上下文污染）。
  //
  //   isFallback  → plan 053 三层兜底的 **L2 判据**：
  //                  无精确匹配能力员工时，由它接单。
  //   toolAccess  → Pi session 运行时 `setActiveToolsByName` 的**真实裁剪**：
  //                  兜底员工要「真的能执行命令」才能装环境，不能靠提示词求它听话。
  //
  // @see docs/plans/v1/v1.0.32/53-ceo-orchestration-real.md §0.2（C-7）
  // @see docs/plans/v1/v1.0.32/52-employee-template-publish.md §0.2.8（D-8）
  isFallback?: boolean;
  /** 默认 `'readwrite'`（最大权限）—— 新员工开箱即用，不让配置成为门槛。 */
  toolAccess?: ToolAccess;

  /**
   * v1.0.33 / plan 052 D-4：关联**本机已安装的应用**（project）。
   *
   * ⚠️ 只存**引用**（projectId），不存连接配置 ——
   * 端点/凭据/端口由应用自己管；员工侧重复存一份必然漂移
   * （改一次应用地址要挨个员工去改）。
   *
   * ⚠️ 与老的 `applications`（LIMS/DDN 企业应用 + baseUrl/apiKey）是两回事，
   *   不要合并。老字段保留不动（运行时零消费），这里只是新增一条轻量引用。
   */
  appLinks?: Array<{
    projectId: string;
    name: string;
    path?: string;
  }>;
}

/**
 * 工具权限档位。
 * - `none`：不授予任何工具（纯对话）
 * - `read`：只读（read / grep / find / ls）
 * - `readwrite`：可读写 + 可执行命令（bash）
 *
 * ⚠️ `readwrite` 是**默认值**：让「新建即能用」，而不是「先配权限才能用」。
 * 但它必须**显式存在**且 UI 可见 —— 收进折叠区会让用户不知道自己开了什么。
 */
export type ToolAccess = 'none' | 'read' | 'readwrite';

export interface Employee extends EmployeeProfile {
  id: string;
  name: string;
  title?: string;
  role: EmployeeRole;
  department?: string;
  orgId: string;
  status: EmployeeStatus;

  // Avatar (merged from CharacterCard)
  // ⚠️ 老数据里可能仍是已废弃的 'vrm' / 'live2d' ⇒ 渲染前必须走 normalizeAvatarType()。
  avatarType: PersistedAvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: Record<string, unknown>;

  // Voice
  voiceProvider?: string;
  voiceId?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  sttProvider?: string;

  // Brain
  modelProvider?: string;
  modelName?: string;
  systemPrompt?: string;
  personality?: string;

  // Agent binding — maps to an AgentRuntime adapter (e.g. "opencode", "openclaw")
  agentId?: string;

  // Capabilities
  capabilities: string[];
  knowledgeBaseIds: string[];

  // Stage binding
  stageId?: string;

  // IM Channels
  channels: IMChannel[];

  // Metadata
  bio?: string;
  greeting?: string;

  // Extended CharacterCard fields (v1 compatibility)
  description?: string;
  tags?: string[];
  exampleDialogs?: string;
  firstMessage?: string;
  creatorNotes?: string;
  temperature?: number;
  maxTokens?: number;
  /**
   * v1.0.25 fix-llm-chat-params — Per-employee chatParams override
   * (top_p, reasoning.effort, thinking.budget_tokens, vendor-private
   * fields). User-setting layer (middle priority) in resolveChatParams's
   * 3-layer merge. Editing happens at the call site (cron / IM session
   * config / CEO chat config), not in global model settings.
   * Backwards compat: `temperature` / `maxTokens` legacy fields keep
   * working via the same merge (explicit values still win over
   * `chatParams` of the same key).
   * @see docs/plans/v1/v1.0.25/fix-llm-chat-params.md
   */
  chatParams?: Record<string, unknown>;

  /** JSON blob for v1 CharacterCard fields not covered above (modules, memory,
   *  detailed voice config, scene gallery, realAvatar, data config, etc.)
   *  Stored as TEXT in database, parsed on read. */
  extensions?: Record<string, unknown>;

  // ── 组织编排扩展字段 (v2.4) ──

  createdAt: string;
  updatedAt: string;
}

export interface CreateEmployeeInput extends EmployeeProfile {
  name: string;
  title?: string;
  role: EmployeeRole;
  department?: string;
  orgId: string;

  avatarType: AvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: Record<string, unknown>;

  voiceProvider?: string;
  voiceId?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  sttProvider?: string;

  modelProvider?: string;
  modelName?: string;
  systemPrompt?: string;
  personality?: string;

  capabilities?: string[];
  knowledgeBaseIds?: string[];
  agentId?: string;

  stageId?: string;

  channels?: IMChannel[];

  bio?: string;
  greeting?: string;
  description?: string;
  tags?: string[];
  exampleDialogs?: string;
  firstMessage?: string;
  creatorNotes?: string;
  temperature?: number;
  maxTokens?: number;
  extensions?: Record<string, unknown>;

  // ── 组织编排扩展字段 (v2.4) ──
}

export interface UpdateEmployeeInput extends Partial<EmployeeProfile> {
  id: string;
  name?: string;
  title?: string;
  role?: EmployeeRole;
  department?: string;
  status?: EmployeeStatus;

  avatarType?: PersistedAvatarType;
  avatarModelUrl?: string;
  avatarModelFilePath?: string;
  avatarParams?: Record<string, unknown>;

  voiceProvider?: string;
  voiceId?: string;
  ttsSpeed?: number;
  ttsPitch?: number;
  sttProvider?: string;

  modelProvider?: string;
  modelName?: string;
  systemPrompt?: string;
  personality?: string;

  capabilities?: string[];
  knowledgeBaseIds?: string[];
  agentId?: string;

  stageId?: string;

  channels?: IMChannel[];

  bio?: string;
  greeting?: string;
  description?: string;
  tags?: string[];
  exampleDialogs?: string;
  firstMessage?: string;
  creatorNotes?: string;
  temperature?: number;
  maxTokens?: number;
  extensions?: Record<string, unknown>;

  // ── 组织编排扩展字段 (v2.4) ──
}
