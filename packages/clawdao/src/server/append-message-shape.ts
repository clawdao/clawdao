/**
 * `append-message-shape.ts` —— 前端回写 JSONL 时的**消息形状**与**去重**规则。
 *
 * ── 背景（2026-11-07 真机，plan 101）──────────────────────────────────
 *
 * 前端 `persistMessage` 会把最终回复再 POST 一次 `/api/sessions/:key/message`
 * ⇒ 侧写 `appendSessionMessage()` 往 Pi SDK 的 JSONL 里追加一条 assistant。
 *
 * 老实现只写 `{ role:'assistant', content: <string> }`：
 *
 *   ① **缺 `usage` / `stopReason`** ⇒ SDK 的 `getContextUsage()` 在会话
 *      有过 compaction 后会调 `calculateContextTokens(message.usage)`
 *      ⇒ `undefined.totalTokens` ⇒ TypeError ⇒ 手动压缩永久 500。
 *   ② **与 SDK 自己写的那条重复**（真机会话里 `9380424e` 是 SDK 写的，
 *      `2bbae61b` 是前端复制的一份，正文逐字相同）。
 *
 * ⇒ 这里把这套规则抽成纯函数（可单测、不 import SDK / 不碰文件）：
 *   - `toAppendableSessionMessage`：assistant 一律写成**合法**的
 *     `AssistantMessage` 形状（content blocks + 零 usage + stopReason）；
 *   - `isDuplicateAssistantAppend`：分支末端已经是**同文 assistant** ⇒ 跳过，
 *     不再制造副本。
 *
 * ⚠️ 为什么零 usage 而不是真实 usage：前端根本不知道 provider 的用量；
 *   写 0 会被 SDK 的 `calculateContextTokens(...) > 0` 判为「无效 usage」而
 *   忽略（正确），写假数则会污染上下文估算。
 *
 * @module server/append-message-shape
 */

export interface AppendSessionMessageInput {
  id?: string;
  role: 'user' | 'agent' | 'system';
  content: string;
  timestamp: string;
  agentId?: string | null;
  agentName?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function zeroUsage(): Record<string, unknown> {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * 前端消息 ⇒ 可以安全交给 `SessionManager.appendMessage()` 的形状。
 *
 * user / system 保持字符串 content（SDK 类型允许）；
 * agent（= assistant）必须补全 SDK 的 `AssistantMessage` 必填字段。
 */
export function toAppendableSessionMessage(
  message: AppendSessionMessageInput,
): Record<string, unknown> {
  const timestamp = Date.parse(message.timestamp) || Date.now();
  if (message.role !== 'agent') {
    return { role: message.role, content: message.content, timestamp };
  }
  return {
    role: 'assistant',
    // ⚠️ 必须是 block 数组：SDK 的 `estimateMessageTokens` 会对 assistant
    //    content 做 `for (const block of content)`；字符串会被逐字符迭代。
    content: [{ type: 'text', text: message.content }],
    api: 'openai-completions',
    provider: 'unknown',
    model: '',
    usage: zeroUsage(),
    stopReason: 'stop',
    timestamp,
  };
}

/** 把一条消息的可见正文拍平成字符串（assistant 的 content 可能是 block 数组）。 */
export function assistantTextOf(message: unknown): string {
  if (!isRecord(message)) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is Record<string, unknown> => isRecord(block))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('');
}

/**
 * 分支末端是不是「同文的 assistant」⇒ 这条前端回写就是 SDK 那条的副本。
 *
 * ⚠️ 只在**末端是 assistant** 时才判：正常对话里 assistant 之后一定跟着
 *   user / toolResult；连续两条 assistant 才是「SDK 写完、前端又写一遍」。
 */
export function isDuplicateAssistantAppend(
  lastEntry: unknown,
  message: AppendSessionMessageInput,
): boolean {
  if (message.role !== 'agent') return false;
  if (!isRecord(lastEntry) || lastEntry.type !== 'message') return false;
  const lastMessage = lastEntry.message;
  if (!isRecord(lastMessage) || lastMessage.role !== 'assistant') return false;
  return assistantTextOf(lastMessage) === message.content;
}
