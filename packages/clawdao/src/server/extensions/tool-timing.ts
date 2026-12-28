/**
 * `extensions/tool-timing.ts` — v1.0.39 / plan 190 ④：
 * **工具耗时台账**（把「时间花在哪」变成可读的事实）。
 *
 * ## ⭐⭐⭐ 为什么需要（真机取证）
 *
 * 派工 `b66a95b4` 跑了 **83.1 分钟**，工具执行占 **89%**，
 * 头号黑洞是 **powershell 4290 秒**（两次全量 web 测试 2110s + 2020s）。
 * 派工 `be4b988f` 跑了 **105.7 分钟**，powershell **5430 秒**。
 *
 * ⇒ 用户看到的只是「它跑了 80 多分钟」⇒ **不知道为什么慢** ⇒
 *   只能靠人去翻会话 JSONL（`message.durationMs`）才能归因。
 *
 * ⇒ 这里把归因**做进产品**：每一单派工的回报里都带一段「耗时归因」，
 *   CEO（与用户）当场就能看到「时间花在哪个工具上、几次、最长多久」。
 *
 * ## 为什么单独一个模块（而不是塞进 slow-tool-guard）
 *
 * - `slow-tool-guard` 的职责是**判定**（该不该提示 / 拦）；
 * - 本模块的职责是**记账 + 呈现**（时间花在哪）。
 * ⇒ 两件事、两个生命周期 ⇒ 分开（coding-standards §1.1）。
 *
 * ## ⭐ 单一机制：耗时的人话格式只有一份
 *
 * `formatDurationMs` 的**实现**住在本模块，`slow-tool-guard.ts`
 * **import + re-export** 它 ⇒ 两处共用同一份格式，不会各写一份漂移。
 *
 * @module server/extensions/tool-timing
 */

/** 单个工具的耗时聚合。 */
export interface ToolTimingEntry {
  /** 工具名（如 `powershell` / `read` / `bash`）。 */
  tool: string;
  /** 调用次数。 */
  count: number;
  /** 累计耗时（毫秒）。 */
  totalMs: number;
  /** 单次最长耗时（毫秒）。 */
  maxMs: number;
}

/** 一个会话 / 一回合的耗时归因。 */
export interface ToolTimingSummary {
  /** 本回合工具执行**累计**耗时（毫秒）。 */
  totalMs: number;
  /** 按工具聚合（按 `totalMs` 降序 ⇒ 黑洞在前）。 */
  entries: ToolTimingEntry[];
}

/** 每个 key 最多记多少种工具（防「一单调了 500 种工具」把内存吃光）。 */
const MAX_TOOLS_PER_KEY = 50;

/** 台账最多保留多少个 key（超出按插入顺序淘汰最旧的）。 */
const MAX_KEYS = 200;

/** key → (工具名 → 聚合)。 */
const ledger = new Map<string, Map<string, ToolTimingEntry>>();

/**
 * 记一次工具调用的耗时。
 *
 * ⚠️ `ms <= 0` 不记（拿不到耗时不许当成 0 充数 ⇒ 否则归因会「看起来很干净」）。
 */
export function recordToolTiming(key: string, tool: string, ms: number): void {
  if (!key || !tool || !Number.isFinite(ms) || ms <= 0) return;
  let byTool = ledger.get(key);
  if (!byTool) {
    byTool = new Map<string, ToolTimingEntry>();
    ledger.set(key, byTool);
    // 淘汰最旧的 key（Map 保持插入顺序 ⇒ 第一条就是最旧的）。
    while (ledger.size > MAX_KEYS) {
      const oldest = ledger.keys().next();
      if (oldest.done) break;
      ledger.delete(oldest.value);
    }
  }
  const existing = byTool.get(tool);
  if (existing) {
    existing.count += 1;
    existing.totalMs += ms;
    if (ms > existing.maxMs) existing.maxMs = ms;
    return;
  }
  if (byTool.size >= MAX_TOOLS_PER_KEY) return; // 超出上限的**不记**（不猜、不截断）
  byTool.set(tool, { tool, count: 1, totalMs: ms, maxMs: ms });
}

/** 读一个 key 的耗时归因（没有 ⇒ `null`）。 */
export function getToolTimingSummary(key: string): ToolTimingSummary | null {
  const byTool = ledger.get(key);
  if (!byTool || byTool.size === 0) return null;
  const entries = [...byTool.values()].sort((a, b) => b.totalMs - a.totalMs);
  const totalMs = entries.reduce((sum, e) => sum + e.totalMs, 0);
  return { totalMs, entries };
}

/** 清掉一个 key 的台账（新回合开始时调用 ⇒ 归因是「本回合」的）。 */
export function clearToolTiming(key: string): void {
  ledger.delete(key);
}

/** 测试 seam：清空整本台账。 */
export function __resetToolTiming(): void {
  ledger.clear();
}

/**
 * 把毫秒说成人话（秒 / 分）。
 *
 * ⭐ **唯一实现**：`slow-tool-guard.ts` import + re-export 本函数。
 */
export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes}分${rest}秒`;
}

/**
 * ⭐ 耗时归因的**人话小节**（唯一渲染 ⇒ 实时事件与落库文本不会漂移）。
 *
 * ⚠️ 必须说清「**哪条工具最费时间**」——这正是用户问「为什么这么久」的答案。
 */
export function formatToolTimingSummary(summary: ToolTimingSummary | null | undefined): string {
  if (!summary || summary.entries.length === 0) return '';
  const top = summary.entries.slice(0, 5);
  const lines = top.map(
    (e) => `  · ${e.tool}：${formatDurationMs(e.totalMs)}（${e.count} 次，最长 ${formatDurationMs(e.maxMs)}）`,
  );
  const rest = summary.entries.length - top.length;
  return [
    `【耗时归因】工具执行累计 ${formatDurationMs(summary.totalMs)}`,
    ...lines,
    ...(rest > 0 ? [`  · …另有 ${rest} 种工具`] : []),
  ].join('\n');
}
