/**
 * services/llm/chat.ts — Sub-Plan G-U2
 *
 * High-level wrappers around LLM chat calls.
 * Now routes through llmClient → Pi Gateway → LLM API (replacing ai-sdk).
 *
 * Both non-streaming (`chat`) and streaming (`streamChat`) are supported.
 * The Pi Gateway runs as a Bun sidecar (port 5291) managed by Tauri.
 */
import { llmClient } from './client.js';
import type { ChatOptions, StreamChatOptions, ChatResult } from './types.js';

/**
 * Send a chat completion request and return the full response text.
 *
 * @example
 * ```ts
 * const result = await chat({
 *   provider: activeProvider,
 *   model: 'gpt-4o',
 *   messages: [{ role: 'user', content: 'Hello!' }],
 * });
 * console.log(result.text);
 * ```
 */
export async function chat(options: ChatOptions): Promise<ChatResult> {
  const model = normalizeModelName(options.provider.name, options.model);

  return llmClient.chat({
    ...options,
    model,
  });
}

/**
 * Send a streaming chat completion request.
 *
 * @example
 * ```ts
 * await streamChat({
 *   provider: activeProvider,
 *   model: 'gpt-4o',
 *   messages: [{ role: 'user', content: 'Hello!' }],
 *   onChunk: (text) => console.log(text),
 *   onFinish: (fullText) => console.log('Done:', fullText),
 * });
 * ```
 */
export async function streamChat(options: StreamChatOptions): Promise<ChatResult> {
  const model = normalizeModelName(options.provider.name, options.model);

  return llmClient.streamChat({
    ...options,
    model,
  });
}

/**
 * Map legacy model names to **pi-ai catalog ids**.
 *
 * ⭐ v1.0.36 —— pi-ai 1.3.0 的 `dist/providers/data/deepseek.json` 只有两个 id：
 *   `deepseek-flash` / `deepseek-v4-pro`（openai-completions @ https://api.deepseek.com）。
 *   旧映射目标 `deepseek-v4-flash` 是 pi-ai 0.75.5 的名字，1.3.0 已改名为
 *   `deepseek-flash` ⇒ 沿用它只会「把一个失效名换成另一个失效名」。
 *   历史持久化值 deepseek-chat / deepseek-reasoner 在此统一迁移。
 */
function normalizeModelName(providerName: string, model: string): string {
  const nameLower = providerName.toLowerCase();
  if (nameLower.includes('deepseek')) {
    const modelLower = model.toLowerCase();
    if (modelLower === 'deepseek-chat' || modelLower === 'deepseek-reasoner') {
      return 'deepseek-flash';
    }
    // DeepSeek V4 API only accepts lowercase model names
    return modelLower;
  }
  return model;
}