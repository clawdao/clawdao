/**
 * src/extensions/context-guard.ts — v1.0.33 轮内上下文护栏
 *
 * ## 为什么需要这个扩展（2026-10-20 用户实测）
 *
 * 用户反馈：「经常在运行了一段时间之后就莫名奇妙的停止……先后执行了 29 次调用、
 * 16 次调用，停止两会，还要输出继续才能往下执行」。
 *
 * 取证（`~/ClawDao/sessions/ceo/ceo-1792458656569-15.jsonl`，39.8 MB / 709 行）：
 *
 *   - 683 条 assistant 消息里，`stopReason` 分布为
 *     `toolUse 310 / length 11 / stop 6 / aborted 1`。
 *   - 11 条 `length` 中有 9 条的 `content` 是**空数组**、`usage.output` 只有
 *     **1** token —— provider 根本没吐出任何内容就结束了这一轮。
 *   - 这 9 条的 `usage.totalTokens` 落在 **123,977 ~ 126,308**：
 *     上下文已经贴到窗口上限，provider 没有剩余空间生成。
 *   - 侧写 `usage.reasoning` 更直白：line 705 那条
 *     `output=16238 / reasoning=16203 / content=[thinking 块]` ——
 *     模型把整轮输出预算全烧在思考里，正文一个字没吐就被切断。
 *
 * 根因不是「模型不行」，是**两道护栏都只在回合边界看窗口**：
 *
 *   1. Pi SDK 自己的 `_checkCompaction()` 只在 `agent_end`（整个回合跑完）
 *      和「下一次 prompt 提交前」调用（agent-session.js:782 / :868）。
 *      ⇒ 一个 29 步的回合里，上下文从 5 万涨到 12.4 万 token，**中途没有任何检查**。
 *   2. ClawDao 自己的 `maybeAutoCompact()` 只在 `session.prompt()` **之前**跑一次。
 *
 * 于是长回合必然撞墙。撞墙时 provider 返回的是 `finish_reason=length` +
 * 空 body（不是 error），而 `extractAssistantError()` 只认 `stopReason === 'error'`
 * ⇒ 侧写认为「成功但没有内容」⇒ 前端渲染「（CEO 没有返回内容）」⇒
 * 用户只能自己再打一句「继续」把回合续上。
 *
 * ## 这个扩展做什么
 *
 * Pi 的 `transformContext` 钩子（`core/sdk.js:215` → `runner.emitContext`）
 * 在**每一次 LLM 调用之前**都会触发，`context` 事件的返回值可以替换
 * 即将发出去的消息列表。配合 `tool_result` 事件（执行后、可改写结果），
 * 我们有两个原生、零侵入的接入点：
 *
 *   - `tool_result` → 截断超大的工具结果（16KB），**从源头压住轮内膨胀**。
 *     `tool-result-truncation.ts` 早就写好了（v1.0.29 plan 047 W2），但一直
 *     是**死代码**：全仓只有它自己和单测引用它，运行时从没调用过。
 *     v1.0.29 的 release notes 宣称「单条 bash 输出 30MB+ 卡死 LLM」已修 ——
 *     实际没接上。
 *   - `context` → 发请求前检查剩余空间，不够就把**最老的完整回合**裁掉，
 *     保证 `prompt + maxTokens ≤ contextWindow`，provider 就不会再吐空 body。
 *
 * ## 为什么裁剪是安全的
 *
 * 只按「回合组」裁：一个 user 消息 + 其后所有 assistant / toolResult 直到
 * 下一个 user 消息。组内一起丢 ⇒ toolCall 与它的 toolResult 永远同进同出，
 * 不会出现 provider 的 `tool result's tool id(...) not found`。
 * 最后一个组（当前回合）永不裁。
 */

import type {
  ExtensionAPI,
  ExtensionContext,
  ContextEvent,
  ToolResultEvent,
  BeforeProviderRequestEvent,
} from '@earendil-works/pi-coding-agent';
import { truncateToolResultIfNeeded, DEFAULT_TRUNCATION } from '../tool-result-truncation';
// ⭐ v1.0.34 / plan 101 —— SDK 的 getContextUsage() 会抛（assistant 缺 usage）⇒ 统一走安全入口。
import { readContextUsageSafe } from '../context-usage';
import {
  trimDistantToolOutputs,
  foldDistantThinkingBlocks,
  keepRecentTurnsForPressure,
  estimateMessagesTotalTokens,
  estimateToolsTokens,
} from '../context-trim';
import {
  pickContextForHeadroom,
  MIN_OUTPUT_BUDGET_TOKENS,
} from '../sdk-context-budget';
// ⭐ v1.0.39 / plan 171 D2 —— 按会话缓存的 tools 清单（单一职责：缓存）。
import {
  readSessionToolsForContext,
  rememberSessionTools,
} from '../context-tools-cache';

/**
 * v1.0.33 / plan 074 W1 —— 细粒度裁剪的水位。
 *
 * 70% 起手（对齐 pi-web-ui 的 `DEFAULT_PRUNE_WATERMARK`）——
 * 低于这个水位说明上下文还宽裕，不该动模型看到的东西。
 */
const TRIM_WATERMARK = 0.7;

/**
 * SDK 没有从包根导出 `AgentMessage` / `ContextEventResult`，所以用索引类型
 * 从 `ContextEvent` 里取（等价于 SDK 内部的 `AgentMessage`）。
 */
type ContextMessages = ContextEvent['messages'];
type ContextMessage = ContextMessages[number];

/**
 * 预留空间（token）。
 *
 * provider 侧要有 `max_tokens` 的额度才能生成：请求里的
 * `prompt_tokens + max_tokens > context_window` 时，MiniMax 这类 provider
 * 会**静默截断输入**并回 `finish_reason=length` + 空 body
 * （见 pi-ai `utils/overflow.js` 里 Xiaomi MiMo 的同款描述）。
 * 所以预留量必须按「本次请求要的最大输出」算，而不是拍一个常数。
 *
 * 兜底：拿不到模型定义时用 16KB（= SDK `provider-composer.js` 的
 * `maxTokens` 默认值，也是本项目所有自定义模型的当前实际值）。
 */
const DEFAULT_RESERVE_TOKENS = 16_384;

/**
 * 硬上限：预留量不允许超过窗口的 40%。窗口越小的模型（128k）留 16k 就已经
 * 是 12.8%；但如果某个模型定义了 `maxTokens = 512000`（网关目录里 MiniMax-M3
 * 就是这个值），照搬会让预留量吃掉整个窗口 ⇒ 永远裁不动。
 */
const MAX_RESERVE_RATIO = 0.4;

/** 裁剪后至少要留下的 token 数（低于这个值就别裁了，裁了也没用）。 */
const MIN_KEPT_TOKENS = 4_096;

/** 单条消息的字符→token 粗估（与 SDK `estimateTokens` 同口径：4 chars/token）。 */
const CHARS_PER_TOKEN = 4;

/**
 * ⭐ v1.0.39 / plan 171 D2 —— 取当前会话缓存的 tools 清单。
 *
 * 缓存本体在 `server/context-tools-cache.ts`（单一职责：缓存）。
 */

/** 估算单条消息的 token 数。刻意不引 SDK 的 `estimateTokens`：
 * 那会拉进 pi-coding-agent 的整条依赖链，本扩展要能被独立单测。 */
export function estimateMessageTokens(message: unknown): number {
  if (!message) return 0;
  try {
    const text = JSON.stringify(message) ?? '';
    return Math.ceil(text.length / CHARS_PER_TOKEN);
  } catch {
    return 0;
  }
}

/**
 * 把消息序列切成「回合组」：一个 user 消息 + 其后所有 assistant /
 * toolResult，直到下一个 user 消息为止。
 *
 * 返回每组的 [startIndex, endIndex) 半开区间。最后一组（当前回合）不参与
 * 裁剪候选。
 */
export function groupMessagesByTurn(messages: ContextMessages): Array<{ start: number; end: number }> {
  const groups: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as { role?: string };
    if (m?.role === 'user' && i > start) {
      groups.push({ start, end: i });
      start = i;
    }
  }
  if (start < messages.length) {
    groups.push({ start, end: messages.length });
  }
  return groups;
}

/**
 * 裁剪消息列表：保留**最近的一段**，直到占用降到 `maxTokens` 以内。
 *
 * ## 规则
 *
 * 1. 切点必须落在一条 **user 消息**上 ⇒ 保留范围是一段完整对话，
 *    不会出现「有 toolResult 但它的 toolCall 被裁掉」的孤儿
 *    （provider 会报 `tool result's tool id(...) not found`）。
 * 2. **最后一个回合（当前回合）永不裁**。
 * 3. **首条 user 消息之前的内容永不裁** —— 那是 Pi 的压缩摘要
 *    （`## Goal …`），里面是 CEO 的 Goal / Constraints / Progress。
 * 4. 在满足 1~3 的候选里，取**最早**的那个（尽量少丢东西）。
 *
 * 纯函数，便于单测。
 *
 * @param maxTokens 保留范围的上限（tokens）。
 * @returns 裁剪后的消息数组；无需裁剪时返回原数组引用。
 */
export function trimMessagesToBudget(
  messages: ContextMessages,
  maxTokens: number,
): { messages: ContextMessages; dropped: number; freedTokens: number } {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { messages, dropped: 0, freedTokens: 0 };
  }
  const perMessage = messages.map(estimateMessageTokens);
  const total = perMessage.reduce((a, b) => a + b, 0);
  if (total <= maxTokens) {
    return { messages, dropped: 0, freedTokens: 0 };
  }

  const end = messages.length;
  const groups = groupMessagesByTurn(messages);

  // 候选切点 = 各回合组的起点（= user 消息的位置），但排除：
  //   - 最后一组（当前回合）；
  //   - 首条 user 之前的那一组（压缩摘要所在的前缀）。
  const lastGroup = groups[groups.length - 1];
  const firstUserIndex = (() => {
    for (let i = 0; i < end; i++) {
      const m = messages[i] as { role?: string };
      if (m?.role === 'user') return i;
    }
    return -1;
  })();
  if (firstUserIndex < 0) {
    // 整段都没有 user 消息（只有摘要 / 工具结果）⇒ 没有可裁的回合边界。
    return { messages, dropped: 0, freedTokens: 0 };
  }

  const candidates = groups
    .filter((g) => g.start >= firstUserIndex)
    .filter((g) => g.start < lastGroup.start)
    .map((g) => g.start);
  if (candidates.length === 0) {
    // 只有「摘要 + 当前回合」两段 ⇒ 裁不动（裁了就只剩当前回合）。
    return { messages, dropped: 0, freedTokens: 0 };
  }

  const keptFrom = (cut: number) => perMessage.slice(cut).reduce((a, b) => a + b, 0);
  let cut = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (keptFrom(c) <= maxTokens) {
      cut = c;
      break;
    }
  }

  if (cut <= 0) {
    return { messages, dropped: 0, freedTokens: 0 };
  }
  // 受保护前缀（压缩摘要）**保留**，顶替被裁掉的中间历史。
  const protectedPrefix = messages.slice(0, firstUserIndex);
  const kept = protectedPrefix.concat(messages.slice(cut));
  return {
    messages: kept,
    dropped: cut - firstUserIndex,
    freedTokens: total - keptFrom(cut) - perMessage.slice(0, firstUserIndex).reduce((a, b) => a + b, 0),
  };
}

/**
 * 工具结果里有多少字符超限（用于诊断 / 单测断言）。
 */
function countTruncatedChars(event: ToolResultEvent): number {
  let chars = 0;
  for (const block of event.content ?? []) {
    if (block && (block as { type?: string }).type === 'text') {
      const t = (block as { text?: string }).text ?? '';
      if (t.length > DEFAULT_TRUNCATION.maxChars) chars += t.length - DEFAULT_TRUNCATION.maxChars;
    }
  }
  return chars;
}

export default function contextGuardExtension(pi: ExtensionAPI) {
  // ── ① 工具结果截断：把 16KB 上限真正接进运行时 ─────────────────────
  //
  // Pi 的 `tool_result` 事件在工具执行后触发，返回值可以替换 `content`。
  // 这里只动 text block：图片 / 二进制内容不碰（截了就没意义了）。
  pi.on('tool_result', async (event: ToolResultEvent) => {
    if (!event?.content || event.content.length === 0) return;
    const over = countTruncatedChars(event);
    if (over <= 0) return;

    const next = event.content.map((block) => {
      if (!block || (block as { type?: string }).type !== 'text') return block;
      const text = (block as { text?: string }).text ?? '';
      // ⭐ plan 167 W2-3：这里知道 toolName ⇒ 把「怎么续取」写具体。
      //    不知道工具细节时 `truncateToolResultIfNeeded` 会用默认文案（窄化查询 / 分页）。
      return {
        ...block,
        text: truncateToolResultIfNeeded(text, DEFAULT_TRUNCATION, {
          continuationHint: `re-run \`${event.toolName}\` with a narrower query / smaller limit, or paginate it (offset/limit/cursor) if it supports pagination`,
        }),
      };
    });
    console.log(
      `[context-guard] truncated oversized ${event.toolName} result by ${over} chars (max ${DEFAULT_TRUNCATION.maxChars})`,
    );
    return { content: next };
  });

  // ── ② 轮内剩余空间护栏：每次 LLM 调用前检查 ───────────────────────
  //
  // `context` 事件在每次 provider 请求前触发（sdk.js `transformContext`）。
  // 这里用 SDK 自己的 `getContextUsage()`（优先取上一次响应的
  // `usage.totalTokens`，即 provider 权威口径）判断还剩多少空间。
  //
  // ⭐ v1.0.33 / plan 074 W1：**分级**裁剪，顺序很重要 ——
  //   ① **细粒度**（L2/L2b/L3）：裁「远期巨量工具输出」与「远期长思考」，
  //      **保住对话结构**（模型仍看得到自己问过什么、答过什么）。
  //   ② **粗粒度**：① 之后仍超预算，才**整轮丢弃**老消息。
  //
  // 反过来做（先丢整轮）会白丢：整轮丢掉的是「结论 + 提问」，
  // 而巨量工具输出往往是可以再生的中间物。
  pi.on('context', async (event: ContextEvent, ctx: ExtensionContext) => {
    const usage = readContextUsageSafe(ctx);
    if (!usage || typeof usage.contextWindow !== 'number' || usage.contextWindow <= 0) {
      return;
    }
    if (typeof usage.tokens !== 'number' || !Number.isFinite(usage.tokens)) {
      return;
    }
    const model = ctx.model;
    const maxTokens =
      model && typeof (model as { maxTokens?: number }).maxTokens === 'number'
        ? (model as { maxTokens: number }).maxTokens
        : DEFAULT_RESERVE_TOKENS;
    const reserve = Math.min(
      Math.max(maxTokens, DEFAULT_RESERVE_TOKENS),
      Math.floor(usage.contextWindow * MAX_RESERVE_RATIO),
    );

    // ── 早退判据用「水位」而不是「headroom vs reserve」──────────────
    // ⭐ v1.0.33 修正：早退原本是 `headroom >= reserve`（≈87% 才不触发），
    // 与分级裁剪的 70% 水位**对不上** ⇒ 70~87% 这段压力区间里，
    // 分级裁剪永远不会触发（测试实测捕获）。
    // ⇒ 统一用**水位**：70% 起手做细粒度裁剪。
    const pressure = usage.tokens / usage.contextWindow;
    if (pressure < TRIM_WATERMARK) return; // 上下文还宽裕，不动模型看到的东西

    let messages = event.messages ?? [];

    // ⭐ v1.0.39 / plan 171 D2 —— 本会话的 tools 清单（按会话缓存）。
    //
    //   来源 = `before_provider_request` 钩子量到的**请求载荷**（provider
    //   真正收到的 `tools` schema）⇒ 扩展的 `context` 钩子自己拿不到。
    const tools = readSessionToolsForContext(ctx);
    const toolsTokens = estimateToolsTokens(tools);

    // ⭐ fix-25：**裁剪前**的估算（用来算「provider 口径 / 我们的估算」的比例）。
    // 必须在任何裁剪之前取 —— 裁剪后 estimate 变小，而 `usage.tokens` 描述的是
    // **上一轮**的 prompt ⇒ 裁剪后再算比例会把「陈旧」当成「比例」。
    //
    // ⭐ v1.0.39 / plan 171 D2 —— **比例只用消息估**（不含 tools）。
    //
    //   原因：`usage.tokens`（provider 权威口径）**含** tools，而 tools 的体积
    //   我们是**知道确切值**的 ⇒ 把它折进比例里会「稀释」消息估算的修正系数
    //   ⇒ tools 那一项的扣减被抵消掉（实测：带 tools 时反而裁得更少）。
    //   ⇒ 正确做法：比例 = (usage − tools) / 消息估算；tools 单独扣。
    const messageEstimate = estimateMessagesTotalTokens(messages);

    // ── ① 细粒度：水位分级裁剪 ──────────────────────────────────────
    // 压力越大「近期」保留越少（2 → 1 → 0）。
    const keep = keepRecentTurnsForPressure(pressure);
    const t1 = trimDistantToolOutputs(messages, { keepRecentTurns: keep });
    const t2 = foldDistantThinkingBlocks(t1.messages, { keepRecentTurns: keep });
    const saved = t1.savedTokens + t2.savedTokens;
    if (t1.trimmedCount > 0 || t2.foldedCount > 0) {
      console.warn(
        `[context-guard] trimmed ${t1.trimmedCount} distant tool output(s) + ` +
          `${t2.foldedCount} distant thinking block(s): ` +
          `usage=${usage.tokens}/${usage.contextWindow} pressure=${(pressure * 100).toFixed(0)}% ` +
          `keepRecentTurns=${keep} freed≈${saved} tokens`,
      );
      messages = t2.messages;
    }

    // ── ② ⭐ fix-25：输出预算闸门（**按 SDK 口径**，不是按 prompt 大小）──
    //
    // ## 为什么这道闸门必须放在这里
    //
    // SDK 钳 `max_output_tokens` 的那个数（`pi-ai/api/simple-options.js`
    // `clampMaxTokensToContext`）= `contextWindow − estimateContextTokens(context) − 4096`，
    // 而 `estimateContextTokens` 的基线是**上一条 assistant 的 provider 权威用量**
    // （`pi-ai/utils/estimate.js` `getLastAssistantUsageInfo`）。
    //
    // ⇒ **裁掉老消息并不会抬高这个基线** ⇒ 只按「prompt 大小」裁剪，
    //   裁完 headroom 仍然是负的 ⇒ provider 侧把 `max_output_tokens` 兜底到
    //   `OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16` ⇒ 模型只够思考 16 个 token
    //   ⇒ `finish_reason=length` + 无正文 + 无工具调用 ⇒ **回合空转**。
    //
    // 2026-10-24 用户实测（`~/ClawDao/sessions/ceo/ceo-1792748184382-3.jsonl`）：
    // 3 次「继续」全部空转，逐条重放的头寸是
    // `estimate 126,445 / 129,002 / 131,561` ⇒ `available −2,541 / −5,098 / −7,657`
    // ⇒ 三次的 `max_output_tokens` 全是 **16**。
    //
    // ## 真正有效的动作
    //
    // 把「带着陈旧用量」的 assistant 一起裁掉 ⇒ SDK 的基线退到更早的一条
    // （用量更小）或退化成全量求和（此时裁剪真的有用）⇒ headroom 抬起来。
    // `pickContextForHeadroom()` 就是干这件事的：它**逐个候选切点重算 estimate**，
    // 取第一个 headroom 达标的切点。
    const picked = pickContextForHeadroom(
      messages,
      usage.contextWindow,
      MIN_OUTPUT_BUDGET_TOKENS,
      tools,
    );
    if (picked.messages !== messages) {
      console.warn(
        `[context-guard] dropped ${picked.droppedGroups} turn group(s) to restore output headroom: ` +
          `estimate ${picked.before.tokens}→${picked.estimate.tokens} ` +
          `(${picked.before.mode}→${picked.estimate.mode}) headroom→${picked.headroom} ` +
          `usage=${usage.tokens}/${usage.contextWindow}`,
      );
      messages = picked.messages;
    }

    // ── ③ 粗粒度：仍超预算才整轮丢弃 ────────────────────────────────
    // 目标 = 窗口 - 预留（给模型输出留位置）- **tools 估算**（plan 171 D2）。
    //
    // ⚠️ 少了 tools 这一项 ⇒ 裁到的水位仍然**超过** provider 的真实上限
    //   （provider 是按 `prompt + tools` 判的）⇒ 「裁完仍然超」。
    const target = Math.max(
      MIN_KEPT_TOKENS,
      usage.contextWindow - reserve - toolsTokens,
    );
    // ⭐ fix-25：**比例必须在裁剪前算一次**。
    // 之前是在细粒度裁剪之后算 `usage.tokens / estimate` —— 裁剪后 estimate 变小，
    // 而 `usage.tokens`（provider 权威）描述的是**上一轮** ⇒ 把「陈旧」当成了
    // 「比例」⇒ scaledTarget 算得过小 ⇒ 过度裁剪。
    // 现在固定用**裁剪前**的比例做换算，语义稳定。
    //
    // ⚠️ v1.0.39 / plan 171 D2 —— 分子**扣掉 tools**（tools 体积已知 ⇒ 不该折进比例）。
    const providerUsageWithoutTools = Math.max(0, usage.tokens - toolsTokens);
    const ratio = messageEstimate > 0 ? providerUsageWithoutTools / messageEstimate : 1;
    const scaledTarget = ratio > 1 ? Math.floor(target / ratio) : target;
    // provider 眼里的这次请求 = 消息（按比例放大）+ **tools**。
    const providerScale = Math.round(messageEstimate * ratio + toolsTokens);
    if (providerScale <= target) {
      // 已经把它压到预算内了 ⇒ 不必再丢整轮（保住对话结构）。
      if (messages !== event.messages) return { messages };
      return;
    }
    const trimmed = trimMessagesToBudget(messages, scaledTarget);
    if (trimmed.dropped <= 0) {
      // 已经裁不动了（当前回合自己就超了）——记一笔，交给上层报错。
      console.warn(
        `[context-guard] no room to trim: usage=${usage.tokens}/${usage.contextWindow} ` +
          `reserve=${reserve} messages=${event.messages?.length ?? 0}`,
      );
      if (messages !== event.messages) return { messages };
      return;
    }
    console.warn(
      `[context-guard] trimming ${trimmed.dropped} old message(s) to fit the window: ` +
        `usage=${usage.tokens}/${usage.contextWindow} reserve=${reserve} ` +
        `freed≈${trimmed.freedTokens} tokens`,
    );
    messages = trimmed.messages;
    return { messages };
  });

  // ── ③ 输出地板：`max_output_tokens` 不许塌到 16（fix-25）──────────
  //
  // SDK 的 `clampMaxTokensToContext` 在上下文贴窗时把 maxTokens 压到 **1**，
  // provider 侧再兜底到 `OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16`
  // ⇒ 模型只够思考 16 个 token ⇒ `finish_reason=length` + 空回复 + 无工具调用
  // ⇒ **回合空转**（2026-10-24 用户实测：连打 6 次「继续」每次都空手）。
  //
  // 这里在**请求发出的最后一刻**把地板抬起来：
  //   - prompt 还宽裕 ⇒ 模型真的能写、能调工具；
  //   - prompt 已经贴窗 ⇒ provider 会**明确报错**（而不是静默空转）
  //     ⇒ 由上层报成「上下文已满」，用户看得见原因。
  //
  // ⚠️ 钩子的返回值语义是「**替换**整个 payload」（runner.js `emitBeforeProviderRequest`）
  // ⇒ 这里**原地改**并返回 `undefined`（返回 undefined 时 runner 保留原对象）。
  pi.on('before_provider_request', async (event: BeforeProviderRequestEvent, ctx: ExtensionContext) => {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== 'object') return;

    // ── ⭐ v1.0.39 / plan 171 D2 —— 量出 tools 体积并**按会话缓存** ─────
    //
    //   `context` 钩子拿不到工具清单 ⇒ 这里（provider 真正收到的请求载荷）
    //   是唯一可靠的来源 ⇒ 量完缓存起来，供 `context` 钩子算目标水位。
    //
    //   ⚠️ 必须在下面的 `max_output_tokens` 处理**之前** —— 那个分支会提前
    //   `return`（钩子的返回值语义是「替换整个 payload」）。
    try {
      const sessionId = ctx?.sessionManager?.getSessionId?.();
      if (sessionId) rememberSessionTools(sessionId, payload.tools);
    } catch (err) {
      console.warn('[context-guard] failed to cache tools schema:', err);
    }

    for (const key of ['max_output_tokens', 'max_tokens'] as const) {
      const value = payload[key];
      if (typeof value !== 'number' || value <= 0) continue;
      if (value >= MIN_OUTPUT_BUDGET_TOKENS) continue;
      payload[key] = MIN_OUTPUT_BUDGET_TOKENS;
      console.warn(
        `[context-guard] raised ${key} floor ${value} → ${MIN_OUTPUT_BUDGET_TOKENS} ` +
          `(SDK clamp collapsed it; at ${value} the model can only think ${value} tokens ` +
          `and the turn dies with finish_reason=length)`,
      );
      return;
    }
    return;
  });
}
