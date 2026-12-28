/**
 * `context-usage.ts` —— 安全读取「上下文占用」的**唯一入口**。
 *
 * ── 为什么需要它（2026-11-07 真机，plan 101）────────────────────────────
 *
 * 用户点员工会话的「确认压缩」，弹窗报 `Internal server error`。侧写日志：
 *
 *   TypeError: undefined is not an object (evaluating 'usage.totalTokens')
 *     at calculateContextTokens (pi-ai/utils/estimate.js)
 *     at getContextUsage (pi-coding-agent/core/agent-session.js)
 *     at compactSessionWithSummary (pi-runtime.ts:4344)
 *
 * ⭐ SDK 的 `getContextUsage()` 在「会话有过 compaction」时会走一个**没有
 * usage 守卫**的分支：
 *
 *   projection.entries.flatMap(entry => entry.messages.some(m =>
 *     m.role === 'assistant' &&
 *     m.stopReason !== 'aborted' && m.stopReason !== 'error' &&
 *     calculateContextTokens(m.usage) > 0))     // ← m.usage 可能是 undefined
 *
 * 而 `calculateContextTokens(usage) { return usage.totalTokens || … }`
 * 对 `undefined` 直接 TypeError。
 *
 * ⭐ 哪些 assistant 消息会没有 usage？**前端回写的那一份**：
 * `sessionSlice.persistMessage` → `/api/sessions/:key/message` →
 * `appendSessionMessage` 当年只写了 `{role:'assistant', content: string}`，
 * 既没有 `usage` 也没有 `stopReason`（真机会话里 `2bbae61b` 就是）。它还是
 * SDK 已写过那条助手消息的**重复副本**。
 *
 * ⭐ 为什么以前没炸：没有 compaction 时 `getContextUsage()` 根本不会进
 * 那个分支 ⇒ 第一次压缩**能成功**（但 `after = getContextUsage()` 在压缩
 * **之后**才炸 ⇒ 接口 500，会话其实已经压好了）。之后每次压缩都在
 * `before` 就炸 ⇒ **永久 500**。
 *
 * ── 本模块的职责 ──────────────────────────────────────────────────────
 *
 * 把「读占用」变成**永不抛**的操作：
 *   - SDK 正常返回 ⇒ 原样返回（口径不变）；
 *   - SDK 抛错或返回非法值 ⇒ 返回 `undefined`（= 占用未知），由调用方
 *     退回**文件估算**（`readTokenCount`）或跳过本轮裁剪 —— **绝不**用
 *     「上一次助手消息的陈旧 usage」猜（压缩后那个数还是压缩前的大数，
 *     会让自动压缩立刻二次触发）。
 *
 * ⚠️ 所有生产代码都必须走这里，不许再直接 `session.getContextUsage()`。
 *   守卫见 `__tests__/context-usage-safe.test.ts`（静态扫描，剥注释后只允许
 *   本文件出现该调用）。
 *
 * @module server/context-usage
 */

/** 与 SDK `ContextUsage` 结构一致（刻意不 import SDK 类型 ⇒ 单测零依赖）。 */
export interface ContextUsageSnapshot {
  /** 上下文占用；`null` = 未知（如刚压缩完、下一次 LLM 响应之前）。 */
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

/** 任何带 `getContextUsage()` 的对象（AgentSession / ExtensionContext …）。 */
export interface ContextUsageSource {
  getContextUsage?: () => ContextUsageSnapshot | undefined;
}

/** 进程级只警告一次：这是 SDK 的已知缺陷，不需要每个回合刷屏。 */
let warned = false;

/** 仅测试用：重置「只警告一次」的标记。 */
export function _resetContextUsageWarningForTests(): void {
  warned = false;
}

/**
 * 读取上下文占用；**永不抛异常**。
 *
 * @returns 合法快照；读取失败 / 非法值 / 未实现 ⇒ `undefined`（未知）。
 */
export function readContextUsageSafe(
  source: ContextUsageSource | null | undefined,
): ContextUsageSnapshot | undefined {
  if (!source || typeof source.getContextUsage !== 'function') return undefined;

  let raw: ContextUsageSnapshot | undefined;
  try {
    raw = source.getContextUsage();
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn(
        '[context-usage] SDK getContextUsage() threw (known SDK bug: assistant message without usage); ' +
          'treating context usage as unknown for this turn:',
        err instanceof Error ? err.message : err,
      );
    }
    return undefined;
  }

  if (!raw) return undefined;
  const contextWindow = typeof raw.contextWindow === 'number' ? raw.contextWindow : 0;
  if (!(contextWindow > 0) || !Number.isFinite(contextWindow)) return undefined;

  const tokens =
    typeof raw.tokens === 'number' && Number.isFinite(raw.tokens) ? raw.tokens : null;
  const percent =
    typeof raw.percent === 'number' && Number.isFinite(raw.percent)
      ? raw.percent
      : tokens === null
        ? null
        : (tokens / contextWindow) * 100;

  return { tokens, contextWindow, percent };
}
