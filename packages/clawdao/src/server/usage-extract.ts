/**
 * 从 SDK 事件里提取**真实 token 用量**（plan 076 A18）。
 *
 * ⭐⭐⭐ **为什么单独一个模块**（2026-10-22 实测修的真缺陷）：
 *   `pi-runtime.ts` 原来写的是
 *   ```
 *   const usage = (finalEvent as {...})?.message?.usage;
 *   ```
 *   而 `finalEvent = interceptToolError(event, mapEvent(event))`
 *   ⇒ 它是**映射后**的事件（`{type:'text', timestamp, payload:{text}}`）
 *   ⇒ **usage 在 `mapEvent` 里被丢掉了** ⇒ `finalEvent.message?.usage` **恒 undefined**
 *   ⇒ `session.token_usage` **从来没被 publish 过**
 *   ⇒ CLI 打印「用量：（服务端未返回）」⇒ **验收 A18 实际不成立**
 *   ⇒ （前端也因此一直显示 5s 轮询的**估算**用量，而非真实用量）
 *
 *   ⭐ 真实位置：**原始** SDK 事件的 `message.usage`
 *   （vendor：`MessageEndEvent { type:'message_end'; message: AgentMessage }`，
 *    `AssistantMessage.usage: Usage = {input, output, totalTokens, cacheRead, cacheWrite, cost}`）。
 *
 * ⇒ 本模块把「从哪个对象取」这件事**收在一处**且**可单测**：
 *   优先读**原始**事件，再退回**映射后**的事件（兼容别的 vendor 版本）。
 */

export interface TokenUsage {
  input: number;
  output: number;
  total: number;
}

/** 从一个对象里读 `message.usage`（容忍 `usage` 直接挂在对象上的形态）。 */
function readUsage(container: unknown): TokenUsage | undefined {
  if (!container || typeof container !== 'object') return undefined;
  const obj = container as { message?: { usage?: unknown }; usage?: unknown };
  const raw = obj.message?.usage ?? obj.usage;
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as {
    input?: number;
    output?: number;
    totalTokens?: number;
    total?: number;
  };
  const input = typeof u.input === 'number' ? u.input : 0;
  const output = typeof u.output === 'number' ? u.output : 0;
  const total =
    typeof u.totalTokens === 'number'
      ? u.totalTokens
      : typeof u.total === 'number'
        ? u.total
        : input + output;
  return { input, output, total };
}

/**
 * 提取用量。
 *
 * @param raw    ⭐ **原始** SDK 事件（`message_end` 携带完整 `AgentMessage`）
 * @param mapped 映射后的事件（**兜底**：万一某个 vendor 版本把 usage 放进去了）
 */
export function extractTokenUsage(raw: unknown, mapped?: unknown): TokenUsage | undefined {
  return readUsage(raw) ?? (mapped === undefined ? undefined : readUsage(mapped));
}
