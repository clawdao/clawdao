/**
 * src/tool-result-truncation.ts — Plan 047 W2: oversized tool-result guard
 *
 * Tool results that come back from `bash` / `read` / `grep` / MCP tools
 * can blow up the LLM context window: a `read` on a 5MB log file
 * produces a single string that gets copied into every subsequent
 * prompt until `/compact` or session end. The 26MB CEO session
 * investigation (2026-09-07) showed this is the dominant growth source
 * for long-running CEO tasks.
 *
 * Strategy:
 *   1. Detect oversized tool result strings (default: > 16 KB)
 *   2. Keep head (default: 8 KB), drop the middle, append a short
 *      marker that tells the LLM "this was truncated; do not act on
 *      the cut section as if it were complete."
 *   3. Default settings ship in `DEFAULT_TRUNCATION`; the FE override
 *      path is wired by plan 047 W3 (Tauri command → session-create
 *      → truncateToolResultIfNeeded before Pi SDK ingestion).
 *
 * The function is intentionally a PURE string transform so it can be
 * reused:
 *   - directly before writing into session JSONL (post-tool-execute)
 *   - on every reload from JSONL into the LLM context (defense-in-depth)
 *   - in tests with no I/O
 */

export interface ToolResultTruncationSettings {
  /** Skip truncation entirely when false (escape hatch for debugging). */
  enabled: boolean;
  /** Trigger truncation when content length > this many chars. */
  maxChars: number;
  /** Keep the first N chars; drop the middle; append marker. */
  keepHeadChars: number;
  /**
   * v1.0.33 / plan 074 W1-L1 —— 保留**尾部** N 字符。
   *
   * 为什么加：v1.0.32 的实现只留头（`keepHeadChars`），**尾部全丢** ——
   * 而命令输出 / 文件读取的**结论通常在尾部**（最后几行是 exit code、
   * 报错栈、生成的路径）。只留头等于让模型看到一半信息还看不出被截了。
   *
   * ⚠️ 0 = 不留尾部（退化成 v1.0.32 的行为）。
   */
  keepTailChars: number;
}

/**
 * v1.0.32 Plan 047 §7 D-2: 16 KB max / 8 KB keep head.
 *
 * v1.0.33 / plan 074 W1-L1 调整：**32 KB max / 8 KB 头 + 8 KB 尾**。
 *
 * 理由（依据 W0 实测，见 `074-baseline.md` §6）：
 *   - 6,657 条工具结果里，**超 16KB 的只占 1%**、**超 32KB 的 0%**
 *     （P99 = 11,978，最大 51,344）。
 *   - ⇒ 阈值提到 32KB **几乎不改变绝大多数结果**，却能把那 1% 里
 *     「结论在尾部」的结果救回来。
 *   - 更重要的是：抬高**写时**阈值 = 把裁剪**推迟**到请求时的水位裁剪
 *     （L2/L3），那时我们才知道上下文到底超没超（provider 权威 usage）。
 *
 * ⚠️ 16 KB 保留为可回退值（`maxChars` 可配）。
 */
export const DEFAULT_TRUNCATION: ToolResultTruncationSettings = Object.freeze({
  enabled: true,
  maxChars: 32_768,
  keepHeadChars: 8_192,
  keepTailChars: 8_192,
});

/**
 * marker 的硬预算（字符）。
 *
 * ⚠️ 不能随便放大：下游有代码按 `…(truncated;` 前缀做模式匹配（见 `context-guard` 与
 * `__tests__/tool-result-truncation.test.ts` 的 3 / 3b / 5 号用例），且测试钉住
 * 「头 + marker + 尾 ≤ 头 + 尾 + 300」。所以**账目与续取提示必须挤进 300 字符**，
 * 续取提示超预算时由 `buildMarker` 自己截断。
 */
const MARKER_MAX_CHARS = 300;

/**
 * 「怎么把缺的那段拿回来」的默认提示（调用方不知道工具细节时用它）。
 *
 * ⭐ plan 167 W2-3：原来只说「re-running with a more focused query」——
 * 对**支持分页**的工具（offset / limit / cursor）这句话是错的指引，模型会反复用
 * 同样的参数重跑、拿到同一段被截的结果。
 */
const DEFAULT_CONTINUATION_HINT =
  're-run this tool with a narrower query, or paginate (offset/limit/cursor) if it supports it';

/** 续取提示的字符上限 —— 超了会把 marker 撑破预算（`buildMarker` 会再按实际余量收一次）。 */
const HINT_MAX_CHARS = 110;

/** 尾部固定文案（测试 3b 钉住 `endsWith('complete.)')`，不许改）。 */
const MARKER_TAIL = 'Do NOT act on the missing section as if it were complete.)';

/** marker 前缀 —— **不许改**：下游按它做模式匹配。 */
const MARKER_PREFIX = '\n\n…(truncated; ';

export interface TruncateOptions {
  /**
   * ⭐ plan 167 W2-3 —— 「怎么把缺的那段拿回来」的**工具专属**提示。
   *
   * 调用方（如 `extensions/context-guard.ts` 的 `tool_result` 事件）知道 `toolName`，
   * 可以给比默认文案更具体的指引（例如某个 MCP 工具只支持 `cursor`）。
   * 不传 ⇒ 用 `DEFAULT_CONTINUATION_HINT`。
   */
  continuationHint?: string;
}

/**
 * 组装 marker：如实报账（原长 / 保留 / 丢弃）+ 给出续取方式。
 *
 * 硬约束：① 前缀 `…(truncated;` 不变；② 结尾 `complete.)` 不变；③ 总长 ≤ `MARKER_MAX_CHARS`
 * （超了就按实际余量截断续取提示，**不截账目数字** —— 账目是给模型判断「缺了多少」的依据）。
 */
function buildMarker(opts: { dropped: number; total: number; head: number; tail: number; hint: string }): string {
  const kept = opts.tail > 0 ? `kept first ${opts.head} + last ${opts.tail}` : `kept first ${opts.head}`;
  const where = opts.tail > 0 ? 'removed from the middle' : 'removed';
  const fixed =
    `${MARKER_PREFIX}${opts.dropped} of ${opts.total} chars ${where}; ${kept}. ` +
    `To get the missing part: ` +
    `. ${MARKER_TAIL}`;
  const budget = Math.max(0, Math.min(HINT_MAX_CHARS, MARKER_MAX_CHARS - fixed.length));
  const hint =
    opts.hint.length <= budget
      ? opts.hint
      : budget <= 1
        ? ''
        : `${opts.hint.slice(0, budget - 1)}…`;
  return `${MARKER_PREFIX}${opts.dropped} of ${opts.total} chars ${where}; ${kept}. To get the missing part: ${hint}. ${MARKER_TAIL}`;
}

/**
 * Truncate an oversized tool-result content string.
 *
 * Returns the input unchanged when:
 *   - settings.enabled === false
 *   - content.length <= maxChars
 *   - keepHeadChars <= 0 (defensive — caller misconfigured)
 *
 * Otherwise keeps the first `keepHeadChars` **and the last `keepTailChars`**,
 * dropping only the middle, and appends the marker.
 *
 * ⭐ plan 167 W2-3：marker 现在**如实报账**（`N of M chars removed` / `kept first A + last B`）
 * 并给出**怎么续取**（`continuationHint` 或默认文案）。原实现只说「original was larger」——
 * 模型既不知道缺多少，也没有分页类工具的正确续取方式。
 *
 * Pure function; tested by `__tests__/tool-result-truncation.test.ts`.
 */
export function truncateToolResultIfNeeded(
  content: string,
  settings: ToolResultTruncationSettings = DEFAULT_TRUNCATION,
  options: TruncateOptions = {},
): string {
  if (!settings.enabled) return content;
  if (settings.maxChars <= 0) return content;
  if (content.length <= settings.maxChars) return content;

  // keepHeadChars === 0 would drop everything; clamp to 1 so the
  // marker has something to attach to and the LLM knows data exists.
  const head = Math.max(1, Math.min(settings.keepHeadChars, settings.maxChars));
  const tailRoom = Math.max(0, settings.maxChars - head);
  const tail = Math.max(0, Math.min(settings.keepTailChars, tailRoom));
  const hint = options.continuationHint?.trim() || DEFAULT_CONTINUATION_HINT;

  if (tail === 0) {
    // 无尾部预算 ⇒ 退化成 v1.0.32 的「只留头」形态。
    const dropped = content.length - head;
    return content.slice(0, head) + buildMarker({ dropped, total: content.length, head, tail: 0, hint });
  }
  const dropped = content.length - head - tail;
  return (
    content.slice(0, head) +
    buildMarker({ dropped, total: content.length, head, tail, hint }) +
    content.slice(content.length - tail)
  );
}

/**
 * Convenience predicate — the FE settings UI sometimes needs to know
 * "would this string be truncated?" without doing the slice twice.
 */
export function isOversizedToolResult(
  content: string,
  settings: ToolResultTruncationSettings = DEFAULT_TRUNCATION,
): boolean {
  return settings.enabled && settings.maxChars > 0 && content.length > settings.maxChars;
}