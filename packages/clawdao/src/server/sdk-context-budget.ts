/**
 * src/sdk-context-budget.ts — v1.0.33 / fix-25：**复刻 SDK 的上下文口径**
 *
 * ## 为什么需要这个模块（2026-10-24 用户实测取证）
 *
 * 桌面端 CEO 一个「重构 + 修画布 bug」任务跑了 3h35m / 356 次调用 /
 * 累计 32,557,612 tokens，**最后 3 次「继续」全部空转**
 * （`output=16 / reasoning=16 / stopReason=length`）。
 *
 * 取证结论（`~/ClawDao/sessions/ceo/ceo-1792748184382-3.jsonl`，三次死局逐条重放）：
 *
 * | 死局时刻 | SDK estimate | available | max_output_tokens | provider 实收 |
 * |---|---|---|---|---|
 * | 21:09:13 | 126,445 | **−2,541** | **16** | prompt 108,712 / output 16 |
 * | 21:31:43 | 129,002 | **−5,098** | **16** | prompt 112,978 / output 16 |
 * | 10:44:56 | 131,561 | **−7,657** | **16** | prompt 117,248 / output 16 |
 *
 * ⭐ **16 的来源**（`@earendil-works/pi-ai/dist/`）：
 *
 * ```js
 * // api/simple-options.js
 * export function clampMaxTokensToContext(model, context, maxTokens) {
 *     const available = model.contextWindow - estimateContextTokens(context).tokens - 4096;
 *     return Math.min(maxTokens, Math.max(1, available));   // ← 下限 1
 * }
 * // api/openai-responses.js
 * const OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16;
 * params.max_output_tokens = Math.max(options.maxTokens, 16);  // ← 地板 16
 * ```
 *
 * ⇒ **上下文一贴窗口，`max_output_tokens` 就塌到 16** ⇒ 模型只够思考 16 个
 * token ⇒ `finish_reason=length` + 没有工具调用 + 没有正文 ⇒ **回合空转**。
 *
 * ⭐⭐ **更致命的一层：clamp 的基线是「上一轮」的用量，不是本次要发的 prompt。**
 *
 * `utils/estimate.js` 的 `estimateContextTokens()`：
 *
 * ```js
 * const usageInfo = getLastAssistantUsageInfo(messages);  // 最后一条【有效】assistant 的 provider 权威用量
 * if (usageInfo) return { tokens: usageTokens + trailingTokens, ... };
 * // 拿不到就 fallback：全量 messages 求和
 * ```
 *
 * 而 ClawDao 的 `context-guard` **恰恰把 prompt 裁小了**（实收 108k~117k，
 * 而基线仍是上一轮的 123,888）⇒ `available` 更负 ⇒ **裁剪反而让 clamp 更糟**。
 *
 * ⇒ **口径三分**（同一个请求，三个数）：
 *
 * | 口径 | 值 | 谁在用 |
 * |---|---|---|
 * | ClawDao 认为要发的（effective context） | 190,032 | 压缩器 / 护栏 |
 * | SDK 估算（用来钳 max_output_tokens） | ~124k（**上一轮**的用量） | provider 请求构造 |
 * | provider 实际收到 | 108k~117k（被静默截断） | usage 回报 |
 *
 * ## 这个模块做什么
 *
 * **只做一件事：把 SDK 的口径原样复刻出来，让 ClawDao 用同一个数做判定。**
 *
 * - `estimateSdkContextTokens()` — 复刻 `pi-ai/utils/estimate.js`；
 * - `computeOutputHeadroom()` — 复刻 `clampMaxTokensToContext` 的 available；
 * - `pickContextForHeadroom()` — **按 headroom 而不是按 prompt 大小**选裁剪点
 *   （裁掉「带陈旧用量的 assistant」才能真正抬高 headroom）。
 *
 * ⭐ **不引 pi-ai 的依赖**：本模块要能被 sidecar 的隔离单测直接 import
 * （`pi-ai` 会拉进整条 provider 依赖链，见 `token-count.ts` 的同类备注）。
 * ⇒ 口径常量与算法在这里**逐字对齐** SDK，改 SDK 时必须同步改这里，
 * `__tests__/fix25-sdk-context-budget.test.ts` 会钉住对齐点。
 */

// ⭐ v1.0.39 / plan 171 D2 —— tools 估算的**唯一实现**在 `context-trim.ts`
// （本模块只传自己的字符→token 系数 ⇒ §10 单一机制）。
import { estimateToolsTokens } from './context-trim';

/** `pi-ai/utils/estimate.js` 的 `CHARS_PER_TOKEN`。 */
export const SDK_CHARS_PER_TOKEN = 3.5;

/** `pi-ai/api/simple-options.js` 的 `CONTEXT_SAFETY_TOKENS`。 */
export const SDK_CONTEXT_SAFETY_TOKENS = 4096;

/** `pi-ai/api/openai-responses.js` 的 `OPENAI_RESPONSES_MIN_OUTPUT_TOKENS`。 */
export const PROVIDER_MIN_OUTPUT_TOKENS = 16;

/**
 * ClawDao 自己要求的**最小可用输出预算**（tokens）。
 *
 * ⭐ 为什么不是 16：16 是「模型只够思考 16 个 token」的地板 ⇒ 必然空转。
 * 我们要的是「模型至少能写出一个像样的回答」的下限。
 * 2048 = 一段话 + 一次工具调用的参数，够用且不会挤占上下文太多。
 */
export const MIN_OUTPUT_BUDGET_TOKENS = 2048;

/** 估算口径的两种模式。 */
export type SdkEstimateMode = 'usage-base' | 'fallback-sum';

export interface SdkContextEstimate {
  /** SDK 口径下的上下文占用（tokens）—— 决定 `available` 的那个数。 */
  tokens: number;
  /**
   * ⭐ v1.0.39 / plan 171 D2 —— **tools schema** 的 token 估算（ClawDao 侧额外项）。
   *
   * ⚠️ SDK 的 `estimateContextTokens` **不含** tools（它逐字复刻的就是 SDK 的口径）
   *    ⇒ 但 provider 是按 `prompt + tools` 判超窗的 ⇒ 这两项必须分开记。
   *
   * `tools` 为空 ⇒ **0** ⇒ `effectiveTokens === tokens`（零回归）。
   */
  toolsTokens: number;
  /**
   * ⭐ v1.0.39 / plan 171 D2 —— provider 真正用来判超窗的数 = `tokens + toolsTokens`。
   */
  effectiveTokens: number;
  /**
   * `usage-base` = 基线取自「最后一条有效 assistant 的 provider 权威用量」；
   * `fallback-sum` = 没有可用基线，退化成全量 messages 求和。
   */
  mode: SdkEstimateMode;
  /** 基线 token 数（`usage-base` 时 = 最后一条 assistant 的 `usage.totalTokens`）。 */
  usageTokens: number;
  /** 基线之后（trailing）的估算 token 数。 */
  trailingTokens: number;
  /** 基线所在的 assistant 下标；`fallback-sum` 时为 `null`。 */
  lastUsageIndex: number | null;
}

type LooseMessage = {
  role?: string;
  content?: unknown;
  sections?: Record<string, string | null> | undefined;
  usage?: {
    totalTokens?: number;
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  stopReason?: string;
  timestamp?: number;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** 复刻 `pi-ai/utils/text.js` 的 `contentText`。 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text?: string } => isRecord(b) && b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
}

/** 复刻 `pi-ai/utils/text.js` 的 `getSystemMessageText`。 */
export function getSystemMessageText(message: LooseMessage): string {
  const parts = [contentText(message.content)];
  for (const text of Object.values(message.sections ?? {})) {
    if (text !== null && text !== undefined) parts.push(text);
  }
  return parts.filter((p) => p.length > 0).join('\n\n');
}

function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / SDK_CHARS_PER_TOKEN);
}

function estimateContentChars(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text') chars += typeof block.text === 'string' ? block.text.length : 0;
    else chars += 4800; // ESTIMATED_IMAGE_CHARS
  }
  return chars;
}

/**
 * 复刻 `pi-ai/utils/estimate.js` 的 `estimateMessageTokens`。
 *
 * ⚠️ 注意 SDK 用的是 **3.5 chars/token**，而 ClawDao 自己的估算器
 * （`context-trim.ts`）用 **4** ⇒ SDK 的估算值天然比我们的**大约 14%**。
 * 这个差异历史上被当成「估算偏低」，其实是**两个口径**。
 */
export function estimateSdkMessageTokens(message: unknown): number {
  if (!isRecord(message)) return 0;
  const m = message as LooseMessage;
  if (m.role === 'system') {
    return estimateTextTokens(getSystemMessageText(m));
  }
  if (m.role === 'user' || m.role === 'toolResult') {
    return Math.ceil(estimateContentChars(m.content) / SDK_CHARS_PER_TOKEN);
  }
  // assistant
  if (!Array.isArray(m.content)) return 0;
  let chars = 0;
  for (const block of m.content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text') {
      chars += typeof block.text === 'string' ? block.text.length : 0;
    } else if (block.type === 'thinking') {
      chars += typeof block.thinking === 'string' ? block.thinking.length : 0;
    } else {
      const name = typeof block.name === 'string' ? block.name : '';
      const args = JSON.stringify(block.arguments ?? '');
      chars += name.length + args.length;
    }
  }
  return Math.ceil(chars / SDK_CHARS_PER_TOKEN);
}

/** 复刻 `pi-ai/utils/estimate.js` 的 `calculateContextTokens`。 */
export function calculateContextTokens(usage: LooseMessage['usage']): number {
  if (!usage) return 0;
  if (typeof usage.totalTokens === 'number' && usage.totalTokens > 0) return usage.totalTokens;
  return (
    (usage.input ?? 0) +
    (usage.output ?? 0) +
    (usage.cacheRead ?? 0) +
    (usage.cacheWrite ?? 0)
  );
}

/**
 * ⭐ v1.0.39 / plan 171 D2 —— **纯消息体积**（**不含**任何 usage 基线）。
 *
 * ## 它回答什么
 *
 * 「**这一次到底要发多少 token**」—— 与「上一轮报了多少」无关。
 *
 * `estimateSdkContextTokens` 的 `usage-base` 模式拿的是**上一条 assistant 的
 * provider 权威用量** ⇒ 它描述的是「上一轮」，不是「本次要发的」。
 * ⇒ 判「**这次有没有真的变短了**」必须用这个纯体积口径
 * （plan 171 D3 的「重试前必须真的缩短了请求」）。
 */
export function estimateSdkMessagesPureSize(messages: unknown): number {
  const list = Array.isArray(messages) ? (messages as LooseMessage[]) : [];
  let tokens = 0;
  for (const m of list) tokens += estimateSdkMessageTokens(m);
  return tokens;
}

/**
 * ⭐ v1.0.39 / plan 171 D2 —— 复刻 `pi-ai/utils/estimate.js` 的
 * `estimateContextTokens`（**不含** tools —— 这是 SDK 的口径，逐字复刻）。
 *
 * ⚠️ **tools 是 ClawDao 侧额外加的一项**（provider 按 `prompt + tools` 判超窗）
 *    ⇒ 记在 `toolsTokens` / `effectiveTokens` 里，**不改** `tokens`（复刻的那部分）。
 *    `tools` 为空 ⇒ `effectiveTokens === tokens` ⇒ 与今天**逐字一致**。
 *
 * ⭐ **这条函数的输出就是 SDK 用来钳 `max_output_tokens` 的那个数。**
 */
export function estimateSdkContextTokens(messages: unknown, tools?: unknown): SdkContextEstimate {
  const list = Array.isArray(messages) ? (messages as LooseMessage[]) : [];
  const toolsTokens = estimateToolsTokens(tools, SDK_CHARS_PER_TOKEN);
  let latestPrefixTimestamp = Number.NEGATIVE_INFINITY;
  let usageInfo: { usage: NonNullable<LooseMessage['usage']>; index: number } | null = null;

  for (let i = 0; i < list.length; i++) {
    const message = list[i];
    if (!isRecord(message)) continue;
    const m = message as LooseMessage;
    if (m.role === 'assistant') {
      const usageAppliesToPrefix = (m.timestamp ?? 0) >= latestPrefixTimestamp;
      const ctx = calculateContextTokens(m.usage);
      if (
        usageAppliesToPrefix &&
        m.stopReason !== 'aborted' &&
        m.stopReason !== 'error' &&
        ctx > 0
      ) {
        usageInfo = { usage: m.usage as NonNullable<LooseMessage['usage']>, index: i };
      }
    }
    latestPrefixTimestamp = Math.max(latestPrefixTimestamp, m.timestamp ?? 0);
  }

  if (usageInfo) {
    const usageTokens = calculateContextTokens(usageInfo.usage);
    let trailingTokens = 0;
    for (let i = usageInfo.index + 1; i < list.length; i++) {
      trailingTokens += estimateSdkMessageTokens(list[i]);
    }
    const tokens = usageTokens + trailingTokens;
    return {
      tokens,
      toolsTokens,
      effectiveTokens: tokens + toolsTokens,
      mode: 'usage-base',
      usageTokens,
      trailingTokens,
      lastUsageIndex: usageInfo.index,
    };
  }

  let tokens = estimateSdkMessagesPureSize(list);
  return {
    tokens,
    toolsTokens,
    effectiveTokens: tokens + toolsTokens,
    mode: 'fallback-sum',
    usageTokens: 0,
    trailingTokens: tokens,
    lastUsageIndex: null,
  };
}

/**
 * 复刻 `pi-ai/api/simple-options.js` 的 `clampMaxTokensToContext` 里
 * 那个 `available`。
 *
 * ⚠️ **这是 SDK 的口径（不含 tools）** —— 与 `clampMaxTokensToContext` 逐字一致
 *    ⇒ fix-25 的对齐守卫（`fix-25-long-turn-token-burn.test.ts`）继续成立。
 *    需要「provider 真正看到的那个数」时用 {@link computeEffectiveHeadroom}。
 *
 * ⭐ **available ≤ 0 ⇒ SDK 会把 maxTokens 压到 1 ⇒ provider 侧再兜底到 16
 * ⇒ 回合必然空转。** 这就是 fix-25 要消灭的状态。
 */
export function computeOutputHeadroom(contextWindow: number, estimate: SdkContextEstimate): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return Number.POSITIVE_INFINITY;
  return contextWindow - estimate.tokens - SDK_CONTEXT_SAFETY_TOKENS;
}

/**
 * ⭐ v1.0.39 / plan 171 D2 —— **provider 真正用来判超窗的 headroom**。
 *
 * provider 按 `prompt + tools` 判超窗 ⇒ 只算 prompt 的 headroom 会**偏乐观**
 * ⇒ 裁剪目标水位会算错（裁完仍然超）。
 *
 * ⚠️ `tools` 为空 ⇒ `effectiveTokens === tokens` ⇒ 与
 *   {@link computeOutputHeadroom} **逐字一致**（零回归）。
 */
export function computeEffectiveHeadroom(
  contextWindow: number,
  estimate: SdkContextEstimate,
): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return Number.POSITIVE_INFINITY;
  return contextWindow - estimate.effectiveTokens - SDK_CONTEXT_SAFETY_TOKENS;
}

/** SDK 最终会发给 provider 的 `max_output_tokens`（含 16 的地板）。 */
export function sdkEffectiveMaxOutputTokens(
  contextWindow: number,
  estimate: SdkContextEstimate,
  desiredMaxOutput: number,
): number {
  const available = computeOutputHeadroom(contextWindow, estimate);
  const clamped = Math.max(1, Math.min(desiredMaxOutput, available));
  return Math.max(clamped, PROVIDER_MIN_OUTPUT_TOKENS);
}

/**
 * 按「回合组」把消息切段：一个 user 消息 + 其后所有 assistant / toolResult，
 * 直到下一个 user 消息。
 *
 * 与 `context-guard.ts` 的同名函数保持一致（那边是它自己的副本）。
 */
export function groupMessagesByTurn(messages: unknown[]): Array<{ start: number; end: number }> {
  const groups: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as { role?: string } | undefined;
    if (m?.role === 'user' && i > start) {
      groups.push({ start, end: i });
      start = i;
    }
  }
  if (start < messages.length) groups.push({ start, end: messages.length });
  return groups;
}

export interface HeadroomPick<T = unknown> {
  /**
   * 裁剪后的消息列表；**原样返回**表示不需要裁。
   */
  messages: T[];
  /** 丢弃的回合组数。 */
  droppedGroups: number;
  /** 裁剪后的 headroom（tokens）。 */
  headroom: number;
  /** 裁剪后的 SDK 口径估算。 */
  estimate: SdkContextEstimate;
  /** 裁剪前后的估算对比（诊断用）。 */
  before: SdkContextEstimate;
}

/**
 * ⭐ **按 headroom 选裁剪点**（而不是按 prompt 大小）。
 *
 * ## 为什么不能只看 prompt 大小
 *
 * ClawDao 现有的护栏按「prompt 估算 vs 预算」裁 —— 但 SDK 的 clamp 基线是
 * **上一条 assistant 的 provider 权威用量**。⇒ 裁掉老消息**不会**抬高
 * headroom（基线不动）⇒ 裁了也白裁，甚至更糟（真实 prompt 变小、基线不变
 * ⇒ available 仍为负）。
 *
 * ## 真正有效的动作
 *
 * **把「带着陈旧用量」的 assistant 一起裁掉** ⇒ SDK 的
 * `getLastAssistantUsageInfo` 会退到更早的一条 assistant（用量更小），
 * 或者退到 `fallback-sum`（全量求和，此时裁剪是真的有用）。
 *
 * ⇒ 本函数**逐个候选切点重算 estimate**，取第一个 headroom 达标的切点。
 *
 * ## 切点约束
 *
 * - 切点必须落在 **user 消息**上 ⇒ 不会出现孤儿 toolResult；
 * - **最后一个回合（当前回合）永不裁**；
 * - 首条 user 之前的内容（压缩摘要）永远保留。
 */
export function pickContextForHeadroom<T = unknown>(
  messages: T[],
  contextWindow: number,
  minOutputTokens: number = MIN_OUTPUT_BUDGET_TOKENS,
  tools?: unknown,
): HeadroomPick<T> {
  const before = estimateSdkContextTokens(messages, tools);
  const headroom = computeEffectiveHeadroom(contextWindow, before);
  if (headroom >= minOutputTokens) {
    return { messages, droppedGroups: 0, headroom, estimate: before, before };
  }

  const groups = groupMessagesByTurn(messages);
  if (groups.length === 0) {
    return { messages, droppedGroups: 0, headroom, estimate: before, before };
  }
  const lastGroup = groups[groups.length - 1];
  const firstUserIndex = (() => {
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i] as { role?: string } | undefined;
      if (m?.role === 'user') return i;
    }
    return -1;
  })();
  if (firstUserIndex < 0) {
    return { messages, droppedGroups: 0, headroom, estimate: before, before };
  }

  // 候选切点 = 各回合组的起点（= user 消息的位置）。
  //
  // ⭐ fix-25：**必须包含「最后一个回合（当前回合）的起点」**。
  //
  // 原因：陈旧基线（带 provider 权威用量的那条 assistant）**住在某个回合组
  // 内部**（user 消息之后）⇒ 切在「它所在回合的起点」会**把它一起留下**
  // ⇒ 基线不变 ⇒ headroom 不变 ⇒ 裁了也白裁。
  // ⇒ 真正能摆脱它的切点是**它后面那个 user 消息**（= 下一回合的起点）
  // ⇒ 而「下一回合」往往就是当前回合 ⇒ 切在**当前回合的起点**正好满足：
  // **当前回合整体保留（不裁它），前面的老回合（含陈旧基线）整体丢掉。**
  const candidates = groups
    .filter((g) => g.start > firstUserIndex)
    .map((g) => g.start);
  if (candidates.length === 0) {
    return { messages, droppedGroups: 0, headroom, estimate: before, before };
  }

  const protectedPrefix = messages.slice(0, firstUserIndex);
  // 从**最新**的候选往回试：先丢最少的。
  for (let i = candidates.length - 1; i >= 0; i--) {
    const cut = candidates[i];
    const kept = protectedPrefix.concat(messages.slice(cut));
    const est = estimateSdkContextTokens(kept, tools);
    const hr = computeEffectiveHeadroom(contextWindow, est);
    if (hr >= minOutputTokens) {
      return {
        messages: kept,
        droppedGroups: groups.filter((g) => g.end <= cut).length,
        headroom: hr,
        estimate: est,
        before,
      };
    }
  }

  // 最狠也做不到（当前回合自己就超了）⇒ 交给上层处理。
  const last = protectedPrefix.concat(messages.slice(candidates[0]));
  const est = estimateSdkContextTokens(last, tools);
  return {
    messages: last,
    droppedGroups: groups.filter((g) => g.end <= candidates[0]).length,
    headroom: computeEffectiveHeadroom(contextWindow, est),
    estimate: est,
    before,
  };
}
