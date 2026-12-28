/**
 * 记忆类型定义
 * 描述 ClawDao 记忆（Memory）模块的数据结构与枚举。
 *
 * Phase 0 — M0.1 of 2026-06-13-001-feat-memory-system-redesign.md
 *
 * 在保留原有形状（MemoryType, MemoryPriority, MemoryScope, SemanticMemory,
 * Episode, Scratchpad, MemoryStats）的基础上：
 *   - 新增 PERSONA / ORG / SESSION_META 三个类型
 *   - SemanticMemory 增加 scopeOwner / source / kbSourceIds / kbSourceSummaries
 *     / expiresAt / supersededBy 字段（旧字段保持可选，向后兼容）
 *   - 新增 MemoryKBLink — 记忆与知识库的双向桥接记录
 *   - 新增 PRIORITY_TTL_DAYS / MEMORY_TYPE_LABELS 中文标签
 *
 * 参考: 上游记忆系统的层次化设计（三层 semantic / episodic / scratchpad）
 */

// ── enums ───────────────────────────────────────────────────────────────────
//
// Review fix #28: declare the enum members ONCE as const tuples and derive
// the union type + downstream Records from them. Adding a new member updates
// the type, the iteration order in stats(), the label map, and the parameter
// schema in memory_add — in one place.

export const MEMORY_TYPES = [
  'fact',         // 事实
  'preference',   // 偏好
  'skill',        // 技能
  'context',      // 上下文
  'rule',         // 规则
  'error',        // 错误
  'experience',   // 经验
  'persona',      // 角色特征 (e.g. CEO/某员工 的性格风格)
  'org',          // 组织信息 (e.g. "Alice 是前台")
  'session_meta', // 会话元信息 (e.g. "上周讨论了架构")
] as const;
export type MemoryType = typeof MEMORY_TYPES[number];

export const MEMORY_PRIORITIES = [
  'transient',  // 临时 (1d)
  'short_term', // 短期 (3d)
  'long_term',  // 长期 (30d)
  'permanent',  // 永久 (never expires)
] as const;
export type MemoryPriority = typeof MEMORY_PRIORITIES[number];

/** 记忆可见范围 — 见 2026-06-13-001 GLOBAL/AGENT/SESSION 三层模型 */
export const MEMORY_SCOPES = ['global', 'agent', 'session'] as const;
export type MemoryScope = typeof MEMORY_SCOPES[number];

/** 记忆的写入来源 — 用于审计与去重策略 */
export const MEMORY_SOURCES = [
  'extraction',  // 从对话中 LLM 提取
  'quick_rule',  // 从对话中规则提取（无 LLM）
  'auto_sync',   // 组织/员工/会话数据自动同步
  'tool_write',  // LLM 通过 memory_add 工具显式写入
  'user_manual', // 用户在 UI 里手动写入
  'kb_bridge',   // KB 文档元数据派生的轻量级记忆
  'dev_seed',    // 开发种子数据（devSeed.ts），供 taint 门排除
] as const;
export type MemorySource = typeof MEMORY_SOURCES[number];

// ── core entities ───────────────────────────────────────────────────────────

/**
 * 语义记忆
 *
 * 兼容性说明：
 *   - `agentId` / `sessionId` 字段保留（旧 store 在用）。新代码应统一用
 *     `scopeOwner` —— `scope=agent` 时它是 agentId，`scope=session` 时它
 *     是 sessionId，`scope=global` 时为 null。两者会被 storage 层互相同步。
 *   - 旧记忆没有 `source/kbSourceIds/expiresAt/supersededBy`，读出来时
 *     按默认值兜底（source='user_manual', kbSourceIds=[], expiresAt=null,
 *     supersededBy=null）。
 */
export interface SemanticMemory {
  id: string;
  type: MemoryType;
  priority: MemoryPriority;
  scope: MemoryScope;
  /** scope=agent → agentId, scope=session → sessionId, scope=global → null */
  scopeOwner: string | null;
  content: string;
  subject?: string;
  predicate?: string;
  tags: string[];
  source: MemorySource;

  /** 关联 KB 文档 ID（链接到向量库） */
  kbSourceIds: string[];
  /** 摘要 — 当前记忆是对哪些 KB 内容的索引 */
  kbSourceSummaries: string[];

  confidence: number;            // 0-1, 提取置信度
  importanceScore: number;       // 0-1, 自动/手动重要性评分
  accessCount: number;
  lastAccessedAt: string | null;

  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;      // TTL based on priority
  supersededBy: string | null;   // 更新链 (去重)
  /**
   * v1.0.28 Dreaming：被梦境晋升的时间戳（ISO）。null/undefined = 从未晋升。
   * 旧数据兜底 null；摄入边界（已晋升且无新召回信号不重复入梦）依赖它。
   */
  promotedAt?: string | null;

  // ── deprecated/legacy fields (保留以做读兼容) ────────────────────────────
  /** @deprecated use `scopeOwner` (agent 范围) */
  agentId?: string;
  /** @deprecated use `scopeOwner` (session 范围) */
  sessionId?: string;
}

export interface ActionNode {
  toolName: string;
  keyParams: Record<string, unknown>;
  resultSummary: string;
  success: boolean;
  errorMessage?: string;
  decision?: string;
  timestamp: string;
}

/** 情节记忆 — 一段会话的故事化压缩 */
export interface Episode {
  id: string;
  sessionId: string;
  summary: string;
  goal: string;
  outcome: 'success' | 'partial' | 'failed' | 'ongoing' | 'unknown';
  startedAt: string;
  endedAt: string;
  actionNodes: ActionNode[];
  toolsUsed: string[];
  entities: string[];
  /** 本会话提取出的记忆 ID */
  linkedMemoryIds: string[];
  /** 本会话引用过的 KB 文档 ID */
  linkedKbIds: string[];
  tags: string[];
  importanceScore: number;
  accessCount: number;
}

/** 草稿本（工作记忆）— 跨会话保留的"当前正在做什么" */
export interface Scratchpad {
  id: string;
  scope: MemoryScope;
  scopeOwner: string | null;     // 同 SemanticMemory.scopeOwner
  content: string;
  activeProjects: string[];
  currentFocus: string;
  openQuestions: string[];
  nextSteps: string[];
  updatedAt: string;
}

/**
 * 记忆与知识库的双向引用记录
 *
 *   - source     : 记忆来源于该 KB 文档（KB→Memory 桥）
 *   - reference  : 记忆引用了该 KB 文档（Memory→KB 桥）
 *   - promotion  : 记忆已被提升为 KB 文档（Memory→KB Promotion）
 */
export type MemoryKBRelationship = 'source' | 'reference' | 'promotion';

export interface MemoryKBLink {
  memoryId: string;
  kbId: string;                  // knowledgeBaseId
  docId: string;                 // 文档/chunk 来源 ID（kb_search_similar 返回的 metadata.sourceDoc）
  chunkIds: string[];            // 具体引用的 chunk id 列表
  relationship: MemoryKBRelationship;
  summary: string;               // 记忆对 KB 文档的一句话摘要
  lastVerifiedAt: string;
}

// ── stats / labels ──────────────────────────────────────────────────────────

export interface MemoryStats {
  totalMemories: number;
  totalEpisodes: number;
  byType: Record<MemoryType, number>;
  byPriority: Record<MemoryPriority, number>;
}

export const MEMORY_TYPE_LABELS: Record<MemoryType, string> = {
  fact: '事实',
  preference: '偏好',
  skill: '技能',
  context: '上下文',
  rule: '规则',
  error: '错误',
  experience: '经验',
  persona: '角色',
  org: '组织',
  session_meta: '会话',
};

export const MEMORY_PRIORITY_LABELS: Record<MemoryPriority, string> = {
  transient: '临时',
  short_term: '短期',
  long_term: '长期',
  permanent: '永久',
};

export const MEMORY_SCOPE_LABELS: Record<MemoryScope, string> = {
  global: '全局',
  agent: '员工',
  session: '会话',
};

/**
 * TTL 映射 — `retention.ts` 用它把 priority 翻译成 expiresAt
 *
 * `null` 表示不过期。
 */
export const PRIORITY_TTL_DAYS: Record<MemoryPriority, number | null> = {
  transient: 1,
  short_term: 3,
  long_term: 30,
  permanent: null,
};

// ── factory / helpers ──────────────────────────────────────────────────────

/** scope=agent ↔ agentId, scope=session ↔ sessionId 的双向规范化 */
export function normalizeScopeOwner(
  memory: Pick<SemanticMemory, 'scope' | 'scopeOwner' | 'agentId' | 'sessionId'>,
): string | null {
  if (memory.scopeOwner != null) return memory.scopeOwner;
  if (memory.scope === 'agent') return memory.agentId ?? null;
  if (memory.scope === 'session') return memory.sessionId ?? null;
  return null;
}

/** 默认重要性 — 旧记忆没有这个字段时的兜底值 */
export const DEFAULT_IMPORTANCE_SCORE = 0.5;

/** 默认置信度 */
export const DEFAULT_CONFIDENCE = 0.7;
