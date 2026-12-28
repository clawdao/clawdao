import { invoke } from './tauri';

/**
 * 记忆系统服务 — v0.8.0
 *
 * 提供短期记忆（上下文压缩）和长期记忆（向量检索）能力。
 * 短期记忆：当前会话内，消息超过阈值时自动摘要压缩
 * 长期记忆：跨会话的向量存储和相似度检索
 */

// ───────────────────────────────────────────────
// 短期记忆：上下文压缩
// ───────────────────────────────────────────────

export interface MemoryCompactionConfig {
  enabled: boolean;
  messageThreshold: number; // 触发压缩的消息数阈值
  keepRecentMessages: number; // 保留最近 N 条消息不压缩
  summaryModel: string; // 用于摘要的模型（可选，默认使用当前会话模型）
}

export const DEFAULT_COMPACTION_CONFIG: MemoryCompactionConfig = {
  enabled: true,
  messageThreshold: 20,
  keepRecentMessages: 6,
  summaryModel: '',
};

export interface CompactedMemory {
  id: string;
  sessionId: string;
  summary: string; // 摘要文本
  messageRange: { start: number; end: number }; // 覆盖的消息范围
  createdAt: string;
}

/**
 * 检查是否需要压缩上下文
 */
export function shouldCompact(
  messageCount: number,
  config: MemoryCompactionConfig = DEFAULT_COMPACTION_CONFIG
): boolean {
  return config.enabled && messageCount > config.messageThreshold;
}

/**
 * 生成消息摘要（简化版，实际可接入 LLM）
 */
export async function generateSummary(messages: Array<{ role: string; content: string }>): Promise<string> {
  // 简化实现：提取关键话题和结论
  const topics = new Set<string>();
  const userMessages = messages.filter((m) => m.role === 'user');

  for (const msg of userMessages) {
    const firstSentence = msg.content.split(/[。！？.!?]/)[0];
    if (firstSentence.length > 5) {
      topics.add(firstSentence.slice(0, 50));
    }
  }

  const topicList = Array.from(topics).slice(0, 3).join('、');
  return `对话主题：${topicList || '一般对话'}。共 ${messages.length} 条消息。`;
}

/**
 * 压缩会话消息
 * @returns 压缩后的消息数组（摘要 + 保留的近期消息）
 */
export async function compactSessionMessages(
  messages: Array<{ id: string; role: string; content: string; timestamp: string }>,
  config: MemoryCompactionConfig = DEFAULT_COMPACTION_CONFIG
): Promise<Array<{ id: string; role: string; content: string; timestamp: string }>> {
  if (!shouldCompact(messages.length, config)) {
    return messages;
  }

  const toCompact = messages.slice(0, -config.keepRecentMessages);
  const toKeep = messages.slice(-config.keepRecentMessages);

  const summary = await generateSummary(toCompact);
  const compactedMessage = {
    id: `summary-${Date.now()}`,
    role: 'system' as const,
    content: `[历史摘要] ${summary}`,
    timestamp: new Date().toISOString(),
  };

  return [compactedMessage, ...toKeep];
}

// ───────────────────────────────────────────────
// 长期记忆：向量存储与检索（基于 SQLite + 简单向量索引）
// ───────────────────────────────────────────────

export interface MemoryEntry {
  id: string;
  content: string;
  embedding?: number[]; // 向量嵌入（可选，未启用向量模型时为空）
  metadata: MemoryMetadata;
  createdAt: string;
}

export interface MemoryMetadata {
  type: 'conversation' | 'fact' | 'preference' | 'task';
  sessionId?: string;
  source?: string;
  importance: number; // 0-1
}

/**
 * 保存记忆到长期存储
 */
export async function saveMemory(entry: MemoryEntry): Promise<void> {
  await invoke('db_add_memory', {
    memory: {
      id: entry.id,
      content: entry.content,
      embedding_json: entry.embedding ? JSON.stringify(entry.embedding) : null,
      metadata_json: JSON.stringify(entry.metadata),
      created_at: entry.createdAt,
    },
  });
}

/**
 * 检索相关记忆（基于关键词匹配，待接入向量相似度）
 */
export async function retrieveMemories(query: string, limit: number = 5): Promise<MemoryEntry[]> {
  const records = await invoke<
    Array<{
      id: string;
      content: string;
      embedding_json: string | null;
      metadata_json: string;
      created_at: string;
    }>
  >('db_search_memories', { query, limit });

  return records.map((r) => ({
    id: r.id,
    content: r.content,
    embedding: r.embedding_json ? JSON.parse(r.embedding_json) : undefined,
    metadata: JSON.parse(r.metadata_json) as MemoryMetadata,
    createdAt: r.created_at,
  }));
}

/**
 * 将当前会话消息提取为长期记忆
 */
export async function extractMemoriesFromSession(
  sessionId: string,
  messages: Array<{ role: string; content: string }>
): Promise<MemoryEntry[]> {
  const memories: MemoryEntry[] = [];

  // 提取用户明确的事实性陈述（简化规则）
  for (const msg of messages) {
    if (msg.role === 'user' && msg.content.length > 20) {
      // 简单启发式：包含"我"、"喜欢"、"不喜欢"、"是"等词的消息可能是偏好/事实
      const isPreference = /我(喜欢|讨厌|不爱|想要|需要)/.test(msg.content);
      const isFact = /(是|在|有|叫|来自)/.test(msg.content) && msg.content.length < 200;

      if (isPreference || isFact) {
        memories.push({
          id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          content: msg.content,
          metadata: {
            type: isPreference ? 'preference' : 'fact',
            sessionId,
            importance: isPreference ? 0.8 : 0.5,
          },
          createdAt: new Date().toISOString(),
        });
      }
    }
  }

  return memories;
}
