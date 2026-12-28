/**
 * src/context-trim.ts — v1.0.33 / plan 074 W1：分级上下文裁剪（纯函数）
 *
 * ## 它解决什么
 *
 * 2026-10-20 实测（`074-baseline.md`）：CEO 每轮 prompt 的上下文
 * P50 = 87,273 tokens、P95 = 145,992；`MiniMax-M3.1-Flash`（窗口 128k）
 * 的 P95 = 122,778、最大 126,308 ⇒ **贴到 97–99%**，provider 直接回
 * `finish_reason=length` + 空 body ⇒ 回合静默死掉。
 *
 * ## 与「整轮丢弃」的区别
 *
 * plan 072 的 `context-guard.ts` 在**超预算时整轮丢弃老消息** —— 有效，但
 * 丢的是**对话结构**（模型看不到自己之前问过什么、答过什么）。
 * ⭐ 本模块做的是**更细粒度**的裁剪：
 *
 *   - **L2 远期巨量工具输出裁剪**：把「几千行命令输出 / 超长文件读取」的
 *     **中段**换成占位，**保留首尾**（结论通常在尾部）。
 *   - **L2b 远期长思考折叠**：把已完成步骤里的**长 thinking 块**折成占位，
 *     **保留最终结论**（结论已经被 assistant 正文固化）。
 *
 * 两级都只作用于**远期**（最近 N 个 user 消息之外）⇒ 近期工作记忆不受影响。
 *
 * ## 设计来源
 *
 * 借鉴 `pi-web-ui`（MIT）的 `dist/server/context-budget.js` 的
 * `pruneContextHierarchically` 阶梯（70% → 85% → LLM 压缩）。
 * ⭐ **我们比它多一级**：它的一级/二级**都只裁远期** ⇒
 * 「一个回合内 29 步」这种 agentic 长回合（我们的致命场景）它保护不到，
 * 只能直接跳到昂贵的 LLM 全量压缩。
 * ⇒ 我们的 L3 把 `keepRecentTurns` 做成 **2 → 1 → 0** 的降级阶梯，
 * 降级到 0 就等于「当前回合的旧输出也裁」—— **补的正是它缺的那一级**。
 *
 * ## 不变式
 *
 * - **不产生孤儿 toolResult**：只改 toolResult 的 `content` 文本，
 *   **不动**消息结构、不动 `toolCallId` ⇒ toolCall/toolResult 的配对天然不破。
 * - **不写回文件**：本模块的产物只用于**这一次请求**的 payload。
 */

export interface TrimOptions {
  /** 保留最近几个 user 消息及其后内容不裁（默认 2）。0 = 连当前回合也裁。 */
  keepRecentTurns?: number;
  /** 超过这么多行才算「巨量输出」（默认 20）。 */
  minLines?: number;
  /** 超过这么多字节才算「巨量输出」（默认 1000）。 */
  minBytes?: number;
  /** 裁剪时保留的头部行数（默认 3）。 */
  headLines?: number;
  /** 裁剪时保留的尾部行数（默认 3）。 */
  tailLines?: number;
  /** thinking 块超过多少字符才折叠（默认 500）。 */
  maxThinkingChars?: number;
}

export const DEFAULT_TRIM_OPTIONS: Required<TrimOptions> = Object.freeze({
  keepRecentTurns: 2,
  minLines: 20,
  minBytes: 1000,
  headLines: 3,
  tailLines: 3,
  maxThinkingChars: 500,
});

/**
 * ⭐ 本模块的字符→token 系数（与 `estimateMessageTokens` 的口径一致）。
 */
export const CHARS_PER_TOKEN = 4;

/** 粗略估算一条消息的 token 数（chars / 4，与 pi-web-ui 同口径）。 */
export function estimateMessageTokens(message: unknown): number {
  if (!message) return 0;
  const m = message as { role?: string; content?: unknown; output?: string };
  let total = 0;
  const add = (text: string | undefined) => {
    if (typeof text === 'string') total += Math.ceil(text.length / 4);
  };
  if (typeof m.content === 'string') {
    add(m.content);
  } else if (Array.isArray(m.content)) {
    for (const block of m.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as { type?: string; text?: string; thinking?: string; arguments?: unknown };
      if (b.type === 'text') add(b.text);
      else if (b.type === 'thinking') add(b.thinking);
      else if (b.type === 'toolCall' && b.arguments) {
        add(JSON.stringify(b.arguments));
      }
    }
  }
  if (m.role === 'bashExecution') add(m.output);
  return Math.max(1, total);
}

/**
 * ⭐ v1.0.39 / plan 171 D2 —— **tools schema 占多少 token**。
 *
 * ## 为什么必须算
 *
 * provider 的超窗判定是按 **`prompt + tools`** 算的，而 `tools`（工具的
 * JSON Schema）每一次请求都要**整份重发**。
 *
 * 取证（plan 171 §1 E2，本机实测）：
 *
 * - SDK 16 个内置工具定义 = **15,171 字符 ≈ 3,793 tokens**；
 * - ClawDao 自注册的 13 个工具 = **7,183 字符 ≈ 1,796 tokens**；
 * - 另有 4~6 个 per-session 工厂未量到 + MCP 工具动态注入
 *   ⇒ **合计 ≥ 5,600 tokens，加 MCP 轻易上万**。
 *
 * ⇒ 不算 tools ⇒ 「裁完仍然超」⇒ 用户看到的还是 400。
 *
 * ## 口径
 *
 * 默认与本模块其它估算一致（chars / 4）⇒ 与 §1 E2 的实测基线同口径。
 * ⚠️ **不引 SDK 依赖**（`pi-ai` 会拉进整条 provider 依赖链）。
 *
 * @param charsPerToken 字符→token 系数。`sdk-context-budget.ts`（SDK 口径，
 *        3.5 chars/token）传它自己的系数 ⇒ **只有这一个实现**（§10）。
 */
export function estimateToolsTokens(tools: unknown, charsPerToken: number = CHARS_PER_TOKEN): number {
  if (tools === undefined || tools === null) return 0;
  const list = Array.isArray(tools) ? tools : [tools];
  let chars = 0;
  for (const t of list) {
    if (t === undefined || t === null) continue;
    try {
      chars += JSON.stringify(t)?.length ?? 0;
    } catch {
      // 循环引用 / 不可序列化的工具定义 ⇒ 这一条不算（宁可低估也不抛）。
    }
  }
  if (chars <= 0) return 0;
  return Math.ceil(chars / charsPerToken);
}

/**
 * 估算一组消息的总 token 数。
 *
 * ⭐ v1.0.39 / plan 171 D2 —— `tools` 是**可选**的额外项：
 * provider 按 `prompt + tools` 判超窗 ⇒ 估算必须把它算进去。
 * `tools` 为空 / 缺省 ⇒ 与今天**逐字一致**（零回归）。
 */
export function estimateMessagesTotalTokens(messages: unknown[], tools?: unknown): number {
  let sum = 0;
  for (const m of messages) sum += estimateMessageTokens(m);
  return sum + estimateToolsTokens(tools);
}

/**
 * 找到「近期工作记忆」的起始下标。
 *
 * 从后往前数 `keepRecentTurns` 个 **user** 消息；该下标之后的内容视为近期，
 * **不参与裁剪**。
 *
 * ⚠️ **与 pi-web-ui 的语义差异（有意为之）**：他们的 `keepRecentTurns <= 0`
 * 返回 **0** ⇒ 下标 0 之后全是「近期」⇒ **等于什么都不裁**。
 * 我们这里 `keepRecentTurns <= 0` 返回 **`messages.length`** ⇒
 * **没有任何内容受保护** ⇒ 连当前回合也裁。
 * ⭐ 因为 L3 的降级阶梯要用 0 表示「压力最大 ⇒ 全部可裁」，
 * 沿用他们的语义会让最高一级变成**空操作**。
 */
export function findRecentCutoffIndex(messages: unknown[], keepRecentTurns: number): number {
  if (!messages || messages.length === 0) return 0;
  if (keepRecentTurns <= 0) return messages.length; // 无受保护区域
  let userTurnsSeen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string };
    if (m.role === 'user') {
      userTurnsSeen++;
      if (userTurnsSeen >= keepRecentTurns) return i;
    }
  }
  return 0;
}

export interface TrimOutcome {
  messages: unknown[];
  /** 被裁剪的工具输出条数。 */
  trimmedCount: number;
  /** 被折叠的 thinking 块个数（`foldDistantThinkingBlocks` 用）。 */
  foldedCount: number;
  savedBytes: number;
  savedTokens: number;
}

/**
 * **L2 —— 远期巨量工具输出裁剪**。
 *
 * 把远期 toolResult / bashExecution 的**中段**换成
 * `[Tool output trimmed: N lines / M bytes]` 占位，**保留首尾各若干行**。
 */
export function trimDistantToolOutputs<T = unknown>(
  messages: T[],
  options: TrimOptions = {},
): { messages: T[]; trimmedCount: number; foldedCount: number; savedBytes: number; savedTokens: number } {
  const opt = { ...DEFAULT_TRIM_OPTIONS, ...options };
  const cutoff = findRecentCutoffIndex(messages, opt.keepRecentTurns);
  let trimmedCount = 0;
  let savedBytes = 0;
  let savedTokens = 0;

  const trimText = (text: string): { text: string; changed: boolean } => {
    if (text.includes('[Tool output trimmed:')) return { text, changed: false };
    const byteLen = Buffer.byteLength(text, 'utf8');
    const lines = text.split('\n');
    if (lines.length < opt.minLines && byteLen < opt.minBytes) return { text, changed: false };
    if (lines.length <= opt.headLines + opt.tailLines) return { text, changed: false };
    const head = lines.slice(0, opt.headLines).join('\n');
    const tail = lines.slice(lines.length - opt.tailLines).join('\n');
    const middle = lines.slice(opt.headLines, lines.length - opt.tailLines).join('\n');
    const middleBytes = Buffer.byteLength(middle, 'utf8');
    const placeholder = `[Tool output trimmed: ${lines.length - opt.headLines - opt.tailLines} lines / ${middleBytes} bytes]`;
    const out = `${head}\n... ${placeholder} ...\n${tail}`;
    if (byteLen - Buffer.byteLength(out, 'utf8') <= 0) return { text, changed: false };
    savedBytes += byteLen - Buffer.byteLength(out, 'utf8');
    savedTokens += Math.ceil(text.length / 4) - Math.ceil(out.length / 4);
    trimmedCount++;
    return { text: out, changed: true };
  };

  const out = messages.map((raw, index) => {
    if (index >= cutoff) return raw;
    const m = raw as { role?: string; content?: unknown; output?: string };
    if (m.role === 'toolResult' && Array.isArray(m.content)) {
      let changed = false;
      const content = m.content.map((block) => {
        if (!block || typeof block !== 'object') return block;
        const b = block as { type?: string; text?: string };
        if (b.type !== 'text' || typeof b.text !== 'string') return block;
        const r = trimText(b.text);
        if (!r.changed) return block;
        changed = true;
        return { ...b, text: r.text };
      });
      return changed ? { ...m, content } : raw;
    }
    if (m.role === 'bashExecution' && typeof m.output === 'string') {
      const r = trimText(m.output);
      if (!r.changed) return raw;
      return { ...m, output: r.text };
    }
    return raw;
  });

  // 元素可能是「原样」也可能是「改了 content 的副本」⇒ 运行时形状一致，
  // 但 TS 推不出 T[]（map 的返回值被并成了联合类型）⇒ 显式断言回去。
  return { messages: out as T[], trimmedCount, foldedCount: 0, savedBytes, savedTokens };
}

/**
 * **L2b —— 远期长思考折叠**。
 *
 * 已完成步骤里的 thinking 块（推理草稿）对当前决策几乎无用 —— 结论已经
 * 被 assistant 的正文固化 ⇒ 折成占位是**纯赚**。
 *
 * ⭐ 我们的 thinking 是 token 大户：实测被截断的那一回合
 * `usage.reasoning = 16203`（一轮思考吃掉 16k token）。
 */
export function foldDistantThinkingBlocks<T = unknown>(
  messages: T[],
  options: TrimOptions = {},
): { messages: T[]; trimmedCount: number; foldedCount: number; savedBytes: number; savedTokens: number } {
  const opt = { ...DEFAULT_TRIM_OPTIONS, ...options };
  const cutoff = findRecentCutoffIndex(messages, opt.keepRecentTurns);
  let foldedCount = 0;
  let savedBytes = 0;
  let savedTokens = 0;

  const out = messages.map((raw, index) => {
    if (index >= cutoff) return raw;
    const m = raw as { role?: string; content?: unknown };
    if (m.role !== 'assistant' || !Array.isArray(m.content)) return raw;
    let changed = false;
    const content = m.content.map((block) => {
      if (!block || typeof block !== 'object') return block;
      const b = block as { type?: string; thinking?: string };
      if (b.type !== 'thinking' || typeof b.thinking !== 'string') return block;
      const t = b.thinking;
      if (t.length <= opt.maxThinkingChars) return block;
      if (t.includes('[Completed step debug logs folded:')) return block;
      const lines = t.split('\n').length;
      const placeholder = `[Completed step debug logs folded: 1 entry / ${lines} lines]`;
      const originalBytes = Buffer.byteLength(t, 'utf8');
      const newBytes = Buffer.byteLength(placeholder, 'utf8');
      if (originalBytes - newBytes <= 0) return block;
      savedBytes += originalBytes - newBytes;
      savedTokens += Math.ceil(t.length / 4) - Math.ceil(placeholder.length / 4);
      foldedCount++;
      changed = true;
      return { ...b, thinking: placeholder };
    });
    return changed ? { ...m, content } : raw;
  });

  return { messages: out as T[], trimmedCount: 0, foldedCount, savedBytes, savedTokens };
}

/**
 * **L3 —— 降级阶梯**。
 *
 * 上下文压力越大，`keepRecentTurns` 越小（2 → 1 → 0）⇒ 最终连**当前回合**
 * 里的旧输出也裁。
 *
 * ⭐ 这一级是 pi-web-ui 没有的（它的两级都只裁远期）⇒ 补的正是我们
 * 「一个回合 29 步」的致命场景。
 *
 * @param pressure 上下文压力 = 已用 tokens / 窗口
 */
export function keepRecentTurnsForPressure(pressure: number): number {
  if (pressure >= 0.95) return 0;
  if (pressure >= 0.85) return 1;
  return 2;
}
