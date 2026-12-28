/**
 * src/auto-compact.ts — Plan 047 W3: context-window-aware auto compaction
 *
 * The Pi SDK loads the entire session JSONL into the LLM context for
 * every prompt. Long-running sessions (CEO task = 100+ turns) grow
 * monotonically until the user runs `/compact` manually; until then
 * the LLM is paying token tax on dead history. The 2026-09-07 CEO
 * investigation showed a 26MB session that the LLM could no longer
 * reason through coherently.
 *
 * ## v1.0.33 重构（2026-10-20 用户实测「29 步后莫名停止 / token 从 0 开始」）
 *
 * 这个模块原来同时干两件事：**判断要不要压** + **自己写折叠标记**。第二件
 * 是错的，而且实测有害：
 *
 *   - 写标记用的是**占位摘要**（`[auto-compact] …`），没有任何信息量；
 *   - 折叠边界 `findSafeCompactBoundary()` 一路回退到**最后一条 assistant
 *     消息**，实测 12 次压缩的 `firstKeptEntryId` **全部指向标记前 1 行**
 *     —— 上下文被压到只剩最后一条。
 *   - 而 Pi SDK 自己**已经在压缩**（`core/agent-session.js:864-869`，每次
 *     prompt 前 + 每个回合结束时），用的是 **LLM 生成的摘要** + 保留最近
 *     2 万 token 原文 + 安全切点。
 *
 * 两套机制叠在一起 = ClawDao 那次把 SDK 刚整理好的内容又清空一遍 ⇒ 用户
 * 看到的「压缩后 token 从 0 开始」。
 *
 * ⇒ 现在**只有一套实现** = Pi SDK 的 `session.compact()`（见
 * `pi-runtime.ts:compactSessionWithSummary`）。本模块退化为**纯判断 +
 * 降级折叠**：
 *
 *   1. `shouldAutoCompactTokens()` —— 纯函数决策，**按 token 口径**。
 *      之前的 `chars/4` 文件估算在本项目实测低估 ~27%（provider 报的
 *      124,026 tokens vs 我们的 90,612），而且完全没算 system prompt
 *      （CEO 的 system prompt 有 58K 字符 ≈ 1.5 万 token，不在 JSONL 里）。
 *      ⇒ 决策必须用 provider 权威口径（`usage.totalTokens`）。
 *   2. `findSafeCompactBoundary()` —— 只在 **SDK 压缩失败**时作为降级路径
 *      使用（保证会话还能用），且改成**预算式**：保留最近 N token 的
 *      完整回合，而不是只留最后一条。
 *
 * @see ./pi-runtime.ts:compactSessionWithSummary —— 真正的压缩执行者
 */

const CHARS_PER_TOKEN = 4;

/** v1.0.32 — Plan 049 user request (2026-09-08): auto-compact at
 *  80% of context window by default. Plan 047 §7 D-1 originally
 *  landed at 70% to leave headroom for the compaction summary itself,
 *  but with modern 128k+ context windows the user can afford a wider
 *  buffer — and the pill 80% warning gives them a clearer "compress
 *  now or it auto-triggers next turn" mental model than 70%. */
export const DEFAULT_AUTO_COMPACT_THRESHOLD = 0.8;

export interface AutoCompactSettings {
  /** Master switch; respects Settings → CEO → "Auto compact" toggle. */
  enabled: boolean;
  /** Fraction (0..1) of model.contextWindow that triggers compaction. */
  threshold: number;
}

/** Defaults used when the FE has not pushed settings yet (cold start). */
export const DEFAULT_AUTO_COMPACT_SETTINGS: AutoCompactSettings = Object.freeze({
  enabled: true,
  threshold: DEFAULT_AUTO_COMPACT_THRESHOLD,
});

export interface CompactTriggerReport {
  triggered: boolean;
  tokensBefore: number;
  tokensAfter: number;
  threshold: number;
  reason: 'over-threshold' | 'under-threshold' | 'disabled' | 'no-entries' | 'no-compact-id';
}

/**
 * v1.0.33 — **决策函数（token 口径，纯函数）**。
 *
 * `contextTokens` 应当是 **provider 权威口径**的上下文占用，即上一次
 * 响应的 `usage.totalTokens`（SDK 的 `session.getContextUsage()` 就是这么
 * 算的：优先取最后一次有效 usage，没有才回退到估算）。
 *
 * 不要再用 `chars/4` 的文件估算来驱动这个决策 —— 实测低估 27%，且漏掉
 * system prompt，会导致「上下文已经贴到窗口上限但判定说还没到」⇒
 * 不压缩 ⇒ provider 无空间生成 ⇒ 静默空回复。
 */
export function shouldAutoCompactTokens(
  contextTokens: number,
  contextWindow: number | undefined,
  settings: AutoCompactSettings = DEFAULT_AUTO_COMPACT_SETTINGS,
): { trigger: boolean; estimatedTokens: number; thresholdTokens: number } {
  if (!settings.enabled) return { trigger: false, estimatedTokens: 0, thresholdTokens: 0 };
  if (!contextWindow || contextWindow <= 0) {
    return { trigger: false, estimatedTokens: 0, thresholdTokens: 0 };
  }
  const estimatedTokens = Math.max(0, Math.ceil(contextTokens));
  const thresholdTokens = Math.ceil(contextWindow * settings.threshold);
  return { trigger: estimatedTokens > thresholdTokens, estimatedTokens, thresholdTokens };
}

/**
 * 兼容入口：按**字符数**决策（内部换算成 token）。
 *
 * ⚠️ 只在拿不到 provider 权威口径时用（例如冷启动、还没有任何响应）。
 * 有权威口径时一律走 {@link shouldAutoCompactTokens}。
 */
export function shouldAutoCompact(
  totalEntryChars: number,
  contextWindow: number | undefined,
  settings: AutoCompactSettings = DEFAULT_AUTO_COMPACT_SETTINGS,
): { trigger: boolean; estimatedTokens: number; thresholdTokens: number } {
  return shouldAutoCompactTokens(
    Math.ceil((totalEntryChars || 0) / CHARS_PER_TOKEN),
    contextWindow,
    settings,
  );
}

/**
 * Default compact summary text. Plan 047 §2.1.1 step 4: placeholder
 * is acceptable for v1; LLM-generated summary is Plan 048.
 *
 * Format intentionally mirrors what `/compact` produces so the FE
 * renderer doesn't need a new branch — same text shape, different
 * origin (manual vs auto).
 */
export function defaultCompactSummary(
  tokensBefore: number,
  tokensAfter: number,
  sessionKey: string,
): string {
  return `[auto-compact] ${sessionKey}: ${tokensBefore}→${tokensAfter} tokens ` +
    `(entries compressed by automatic context-window guard; original entries preserved above the kept boundary).`;
}

/**
 * v1.0.33 — **降级折叠**（fallback）的边界计算。
 *
 * 只在 **Pi SDK 的 `session.compact()` 失败**时用（例如摘要用的 LLM 调用
 * 没有鉴权 / 网络失败 / 会话太短）。这时仍然需要一个「别把会话炸掉」的
 * 兜底：折叠掉老历史，保留最近一段。
 *
 * ## 与 v1.0.32 的差别 —— 这就是「token 从 0 开始」的根因
 *
 * v1.0.32 的 `findSafeCompactBoundary()` 一路回退到**最后一条 assistant
 * 消息**。实测（CEO 会话 39.8 MB / 709 行 / 23 条 compaction 条目）：
 * **12 次 `[auto-compact]` 的 `firstKeptEntryId` 全部指向标记前 1 行** ——
 * 也就是说每次压缩都把上下文压到只剩最后一条，SDK 刚整理好的「## Goal
 * 摘要 + 最近 2 万 token 原文」全部被清掉。
 *
 * v1.0.33 改成**预算式**：保留最近 `keepRecentTokens` token 的内容，
 * 并且保证不把 toolCall / toolResult 切开（plan 066 的性质由 SDK 兜住，
 * 降级路径这里也要保住）。
 */

/** 保留多少 token 的最近内容。默认与 SDK 的 `keepRecentTokens` 对齐。 */
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

/**
 * ⭐ v1.0.33 / fix-25 —— 「当前回合」的**绝对下限**（tokens）。
 *
 * 「当前回合永不裁」是条真规则（v1.0.33 修的「压缩后 token 从 0 开始」就是
 * 它被违反的后果）⇒ 但当前回合**大到离谱**时（实测 357,810 tokens），
 * 整回合保留等于「压完反而更大」。
 *
 * ⇒ 折中：当前回合 ≤ `max(keepRecentTokens, 本下限)` 时整回合保留；
 *   超过 ⇒ 才允许在它内部切（切点由配对修复兜住，不留孤儿 toolResult）。
 */
export const MIN_CURRENT_TURN_TOKENS = 4_096;

export interface CompactBoundaryOptions {
  /** 保留多少 token 的最近内容（默认 20000）。 */
  keepRecentTokens?: number;
  /** 每条 entry 的字符数（用于估算 token）。缺省时按 0 处理。 */
  entryChars?: (entry: ParsedEntry, index: number) => number;
}

/** Parse JSONL into entries; each line is one entry. Lines that fail
 *  JSON.parse are silently skipped — Pi SDK writes valid lines only,
 *  but partial writes during a crash could leave a trailing fragment. */
/** v1.0.32 (plan 066) — the subset of a JSONL entry that the
 *  compaction-boundary logic needs. `role` / `toolCallId` /
 *  `toolCallIds` are what let us avoid cutting between a toolCall and
 *  its toolResult. */
export interface ParsedEntry {
  id?: string;
  type?: string;
  role?: string;
  toolCallId?: string;
  toolCallIds?: string[];
}

export function defaultParseEntries(
  raw: string,
): ParsedEntry[] {
  const out: ParsedEntry[] = [];
  const lines = raw.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        id?: string;
        type?: string;
        message?: { role?: string; toolCallId?: string; content?: unknown };
      };
      out.push({
        id: obj.id,
        type: obj.type,
        role: obj.message?.role,
        toolCallId: obj.message?.toolCallId,
        toolCallIds: collectToolCallIds(obj.message?.content),
      });
    } catch {
      // skip malformed line (partial write / truncation)
    }
  }
  return out;
}

/**
 * v1.0.32 (plan 066) — pull every `toolCall` id out of an assistant
 * message's content blocks. The Pi SDK stores these as
 * `{type:'toolCall', id, name, arguments}` inside `message.content`.
 */
function collectToolCallIds(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const ids: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: string }).type === 'toolCall'
    ) {
      const id = (block as { id?: string }).id;
      if (id) ids.push(id);
    }
  }
  return ids;
}

/**
 * v1.0.32 (plan 066) + v1.0.33 — pick a `firstKeptEntryId` that (a) keeps
 * every `toolResult` paired with the `toolCall` it answers, and (b) keeps a
 * **budget of recent context** instead of collapsing to a single entry.
 *
 * ## Why (a) — plan 066
 *
 * Compaction semantics: the Pi SDK drops every entry *before*
 * `firstKeptEntryId` and keeps that entry onward. The v1.0.29 implementation
 * just took the last entry's id:
 *
 *     const firstKeptEntryId = entries[entries.length - 1]?.id;
 *
 * But a session's last entry is frequently a `toolResult` (the turn
 * ended right after a tool ran). Keeping from there keeps the
 * `toolResult` and **drops the assistant `toolCall` it references**,
 * so the next request is rejected by the provider:
 *
 *     400 invalid_request_error
 *     invalid params, tool result's tool id(call_01a0e89b…) not found
 *
 * Observed 2026-09-29 on `ceo-1790589091999-1` — the session became
 * permanently unusable (every retry appended another error entry, and
 * the FE showed a blank bubble because the SDK returned
 * `success:true, reply:''`).
 *
 * ## Why (b) — v1.0.33
 *
 * The v1.0.32 fix went too far the other way: it walked the cut back to the
 * **last assistant message**, which in an agentic turn is the message that
 * issued the last tool call. Measured on the 2026-10-20 CEO session
 * (39.8 MB / 709 lines / 23 compaction entries): **all 12 `[auto-compact]`
 * markers pointed at the line immediately before themselves** — i.e. every
 * auto-compaction reduced the context to a single entry, wiping the SDK's
 * freshly-written "## Goal" summary and its 20k-token recent window. That is
 * the "压缩后 token 从 0 开始" the user reported.
 *
 * ## The rule (v1.0.33)
 *
 * Keep the most recent `keepRecentTokens` worth of content, then repair the
 * boundary so that no `toolResult` in the kept range references a
 * `toolCall` that was dropped, and the kept range does not end with an
 * assistant message whose tool results are missing.
 *
 * Returns -1 when no safe boundary exists (e.g. the file is nothing
 * but `toolResult`s) — callers must then skip compaction rather than
 * write a boundary that would produce an invalid context.
 */
export function findSafeCompactBoundary(
  entries: ParsedEntry[],
  opts: CompactBoundaryOptions = {},
): number {
  if (!entries || entries.length === 0) return -1;
  const keepRecentTokens = opts.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS;
  const charOf = opts.entryChars ?? (() => 0);
  const end = entries.length;

  // ── 1. 从尾部往前累计，定位「最近 keepRecentTokens token」的起点 ──────
  //    v1.0.32 的实现是「回退到最后一条 assistant 消息」⇒ 实测每次只保留
  //    1 行。这里改成预算式：保留最近一段，而不是保留最后一条。
  let accumulated = 0;
  let start = end - 1;
  for (let i = end - 1; i >= 0; i--) {
    accumulated += Math.ceil(charOf(entries[i], i) / CHARS_PER_TOKEN);
    start = i;
    if (accumulated >= keepRecentTokens) break;
  }
  // 全部内容都算「最近」⇒ 没有可折叠的老历史。
  if (start <= 0) return 0;

  /** 从 `from` 到末尾的 token 估算（`charOf` 的口径）。 */
  const tokensFrom = (from: number): number => {
    let sum = 0;
    for (let i = from; i < end; i++) sum += Math.ceil(charOf(entries[i], i) / CHARS_PER_TOKEN);
    return sum;
  };

  // ── 1b. 切点落到**回合起点**（user 消息）─────────────────────────
  //    保留范围从一条 user 消息开始 ⇒ 上下文连贯（模型看到的是一段完整
  //    对话，而不是半截 assistant），而且天然不会出现孤儿 toolResult
  //    （同一回合的 assistant + toolResult 都在这条 user 之后）。
  let turnStart = -1;
  for (let i = start; i >= 0; i--) {
    if (entries[i]?.role === 'user') {
      turnStart = i;
      break;
    }
  }
  if (turnStart >= 0) {
    // ⭐ v1.0.33 / fix-25：**回退到回合起点必须复核预算**。
    //
    // 之前这里是**无条件 return** ⇒ 跳过预算复核 ⇒ 一个回合里塞了 40~50 个
    // toolResult 时，20k 预算被撑成 **190,032 / 357,810 tokens**
    // （2026-10-23 用户实测 `~/ClawDao/sessions/ceo/ceo-1792748184382-3.jsonl`
    // 的 5 条 `[auto-compact]` 记录）⇒ effective context 长期 > 窗口
    // ⇒ provider **静默截断输入** ⇒ SDK 把 `max_output_tokens` 钳到 16
    // ⇒ 回合空转（连打 6 次「继续」每次都空手）。
    //
    // ⭐ 但「**当前回合永不裁**」是条真规则（v1.0.33 修的「压缩后 token
    // 从 0 开始」就是它被违反的后果）⇒ 不能为了守预算就把当前回合切碎。
    // ⇒ 折中：**当前回合大到离谱时**（> 预算且 > 绝对下限）才允许切，
    //   切点仍由 §2 的配对修复兜住（不会留下孤儿 toolResult）。
    const currentTurnTokens = tokensFrom(turnStart);
    if (currentTurnTokens <= Math.max(keepRecentTokens, MIN_CURRENT_TURN_TOKENS)) {
      return turnStart;
    }
  }

  // ── 2. 起点修正：保留范围不能从一个 toolResult 开始 ─────────────────
  //    它的 toolCall 在被丢弃段 ⇒ provider 报
  //    "tool result's tool id(...) not found"（plan 066 的坑）。
  //    （上面没找到 user 起点时才会走到这里 —— 例如整段 transcript 都是
  //    assistant / toolResult，没有 user 消息。）
  let boundary = start;
  while (boundary < end && isToolResult(entries[boundary])) {
    const owner = findToolCallOwner(entries, boundary, entries[boundary].toolCallId);
    if (owner >= 0) {
      boundary = owner; // 把拥有它的 assistant 一起纳入保留范围
      break;
    }
    boundary++; // 找不到拥有者 ⇒ 跳过这个 toolResult
  }
  if (boundary >= end) return -1;

  // ── 3. 尾部修正：保留范围的最后一条不能是「有 toolCall 却没有结果」的
  //    assistant（provider 会报 tool_calls without tool_results）。 ─────
  let last = end - 1;
  while (last >= boundary && (entries[last].toolCallIds ?? []).length > 0) {
    last--;
  }
  if (last < boundary) return -1;

  // ── 4. 复核：保留段里每个 toolResult 的 toolCall 都必须在保留段内 ────
  for (let j = boundary + 1; j <= last; j++) {
    const tid = entries[j].toolCallId;
    if (!tid) continue;
    let found = false;
    for (let k = boundary; k <= last; k++) {
      if ((entries[k].toolCallIds ?? []).includes(tid)) {
        found = true;
        break;
      }
    }
    if (found) continue;
    const owner = findToolCallOwner(entries, j, tid);
    if (owner < 0) return -1; // 修不了 ⇒ 不压（宁可不动也不要写坏边界）
    boundary = owner; // 往前扩，把拥有者纳入保留范围
    break;
  }

  return boundary;
}

/**
 * 往前找「拥有这个 toolCall 的 assistant 消息」的下标。
 * 找不到返回 -1。
 */
function findToolCallOwner(
  entries: ParsedEntry[],
  fromIndex: number,
  toolCallId: string | undefined,
): number {
  if (!toolCallId) return -1;
  for (let k = fromIndex - 1; k >= 0; k--) {
    if ((entries[k].toolCallIds ?? []).includes(toolCallId)) return k;
  }
  return -1;
}

function isToolResult(entry: ParsedEntry): boolean {
  return entry.role === 'toolResult' || entry.type === 'toolResult';
}

/**
 * Compaction-aware effective char count of a session JSONL — v1.0.32.
 *
 * The Pi SDK folds the transcript at the LATEST `compaction` entry when
 * it builds LLM context (`buildContextEntries` in session-manager.js):
 * everything before the compaction's `firstKeptEntryId` drops out, the
 * kept tail stays. `appendCompaction` itself only appends a marker —
 * the file never shrinks. Counting the whole file (v1.0.29.47) made a
 * manual / auto compact look like a no-op on the token pill (2026-09-07
 * user report: 压缩后 tokens 纹丝不动,「点击压缩没有任何响应」).
 *
 * Approximation for our linear append-only per-session files: scan the
 * lines; if the last `compaction` entry carries a `firstKeptEntryId`
 * that resolves to an earlier line, the effective context is that line
 * and everything after it (EOF). No fold / unresolvable target → whole
 * file (unchanged legacy behavior).
 */
/**
 * ⭐ v1.0.33 / fix-25 —— **纯函数**：规划一次「降级折叠」。
 *
 * ## 为什么抽出来
 *
 * 折叠要写文件、要过 `SessionManager`（`pi-runtime.ts` 会拉进 `db.ts` →
 * `node:sqlite`，Bun 的隔离单测解析不了 —— 见 `token-count.ts` 的同类备注）
 * ⇒ 决策逻辑必须**纯**，才能被单测钉住。
 *
 * ## 它做什么
 *
 * 按「预算阶梯」找一个**既安全（toolCall/toolResult 配对不破）又够小**的
 * 折叠边界：
 *
 * - 预算从 `min(keepRecentTokens, targetTokens)` 起；
 * - 落点不够小 ⇒ 预算减半重试（最多 4 档）；
 * - 目标 = 窗口的 60%（留 40% 给生成 —— provider 侧一旦贴窗，SDK 就会把
 *   `max_output_tokens` 钳到 16 ⇒ 回合空转）。
 */
export interface FoldPlan {
  /** 折叠边界（保留范围的第一条 entry 下标）。 */
  boundary: number;
  /** 保留范围的 token 估算。 */
  tokensAfter: number;
  /** 折叠后要写入的 `firstKeptEntryId`。 */
  firstKeptEntryId: string;
  /** 是否落到了目标以内。 */
  withinTarget: boolean;
  /** 最终采纳的那一档预算。 */
  budget: number;
}

export function planFold(
  entries: ParsedEntry[],
  charLens: number[],
  opts: { targetTokens: number; keepRecentTokens?: number },
): FoldPlan | null {
  if (!entries || entries.length === 0) return null;
  const keepRecentTokens = opts.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS;
  const targetTokens = Math.max(opts.targetTokens, 1_024);
  const entryChars = (_e: ParsedEntry, i: number) => charLens[i] ?? 0;

  const baseBudget = Math.min(keepRecentTokens, targetTokens);
  const budgets = [
    baseBudget,
    Math.floor(baseBudget / 2),
    Math.floor(baseBudget / 4),
    Math.floor(baseBudget / 8),
  ];

  let chosen: { boundary: number; tokensAfter: number; budget: number } | null = null;
  for (const budget of budgets) {
    if (budget < 1_024) break;
    const boundary = findSafeCompactBoundary(entries, {
      keepRecentTokens: budget,
      entryChars,
    });
    if (boundary < 0) continue;
    const keptChars = charLens.slice(boundary).reduce((a, b) => a + b, 0);
    const tokensAfter = Math.ceil(keptChars / CHARS_PER_TOKEN);
    chosen = { boundary, tokensAfter, budget };
    if (tokensAfter <= targetTokens) break;
  }
  if (!chosen) return null;

  const firstKeptEntryId = entries[chosen.boundary]?.id;
  if (!firstKeptEntryId) return null;

  return {
    boundary: chosen.boundary,
    tokensAfter: chosen.tokensAfter,
    firstKeptEntryId,
    withinTarget: chosen.tokensAfter <= targetTokens,
    budget: chosen.budget,
  };
}

export function effectiveContextChars(raw: string): number {
  const startById = new Map<string, number>();
  let lastCompFirstKept: string | null = null;
  let cursor = 0;
  for (const line of raw.split('\n')) {
    const start = cursor;
    cursor += line.length + 1; // + the '\n' the split consumed
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as {
        id?: string;
        type?: string;
        firstKeptEntryId?: string;
      };
      if (o.id) startById.set(o.id, start);
      if (o.type === 'compaction' && o.firstKeptEntryId) {
        lastCompFirstKept = o.firstKeptEntryId;
      }
    } catch {
      // partial write / malformed tail — same tolerance as defaultParseEntries
    }
  }
  if (!lastCompFirstKept) return raw.length;
  const foldStart = startById.get(lastCompFirstKept);
  if (foldStart === undefined) return raw.length; // fold target gone → no fold
  return raw.length - foldStart;
}

/** Same 4-chars-per-token estimate as {@link estimateTokens}, but over
 *  the compaction-folded context instead of the raw file. */
export function estimateEffectiveContext(raw: string): { chars: number; tokens: number } {
  const chars = effectiveContextChars(raw);
  return { chars, tokens: Math.ceil(chars / CHARS_PER_TOKEN) };
}