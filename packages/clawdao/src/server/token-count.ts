/**
 * src/token-count.ts — Plan 048 W4 (token usage strip + manual compact)
 *
 * Cheap on-demand estimator for the live "xxx tokens / yy%" pill in the
 * renderer. v1.0.32 measures the **compaction-folded effective context**
 * (what the next prompt would actually send), NOT the raw file — the
 * file is append-only (manual/auto compact only appends a `compaction`
 * marker; the Pi SDK folds old entries out at context-build time), so
 * counting the file made compact look like a no-op on the pill.
 *
 * Same 4-chars-per-token heuristic the bundled Pi SDK uses
 * (see launcher.js:8120), so renderer / sidecar agree on the number.
 *
 * The route returns raw `{chars, tokens}` only — the FE applies
 * contextWindow from its modelRegistry. This keeps the route minimal
 * (no models.json lookup, no Pi runtime import → no `node:sqlite`
 * transitive pull).
 */
import { existsSync, readFileSync, statSync } from 'fs';
import { resolve } from 'path';
import { defaultParseEntries, estimateEffectiveContext } from './auto-compact';
// v1.0.32 / plan 070 —— 会话 key ⇄ 文件路径的**唯一**映射来源（消除手抄副本）。
import { legacySessionFileFor } from './session-identity';

const CHARS_PER_TOKEN = 4;

export interface TokenCount {
  chars: number;
  tokens: number;
  /** `null` when the session file doesn't exist yet (cold start). */
  lastEntryId: string | null;
}

/**
 * v1.0.33 — 一次扫描产出的完整 token 统计。
 *
 * ## 为什么要有这个结构（2026-10-20 用户实测）
 *
 * 用户反馈「token 达到 100% 也没看到自动压缩，停止之后再发消息从 0 开始，
 * 总消耗的 token 也没有记录」。取证发现三件事：
 *
 *   1. **口径分叉**：侧写用的是 `chars/4` 的文件估算（provider 报
 *      124,026 tokens，我们估 90,612，低估 ~27%），而且完全没算
 *      system prompt（CEO 的 system prompt 58K 字符 ≈ 1.5 万 token，
 *      根本不在会话 JSONL 里）。前端却拿 1,000,000 当分母（兜底值）。
 *      ⇒ 显示的百分比和引擎的判断对不上。
 *   2. **轮询覆盖权威值**：侧写其实**已经**通过 `session.token_usage`
 *      事件把 provider 的真实 `usage.totalTokens` 推给前端了，但前端
 *      5 秒一次的轮询又用文件估算把它覆盖掉 ⇒ 药丸显示的永远是低估值。
 *   3. **没有累计口径**：药丸只显示「当前上下文占用」，从没记录过
 *      「这个会话一共烧了多少 token」。
 *
 * 所以这里一次性把三样都给出来：
 *   - `contextTokens`  = provider 权威口径的当前上下文占用；
 *   - `estimatedTokens`= 文件估算（provider 还没回过话时的冷启动值）；
 *   - `cumulative*`    = 会话累计消耗（所有 assistant 响应的 usage 之和）。
 */
export interface SessionTokenStats {
  /** provider 权威口径的当前上下文占用；没有任何响应时为 `null`。 */
  contextTokens: number | null;
  /** 文件估算（折叠后 chars/4）。 */
  estimatedTokens: number;
  chars: number;
  /** 累计送入模型的 prompt 侧 token（input + cacheRead + cacheWrite）。 */
  cumulativeInputTokens: number;
  /** 累计产出的 completion token。 */
  cumulativeOutputTokens: number;
  /**
   * ⭐ v1.0.33 / plan 075 —— 累计**缓存命中**的 token 数。
   *
   * ## 为什么必须单独拆出来
   *
   * 「累计消耗」= Σ(input + cacheRead + cacheWrite + output)，但其中
   * **90% 以上是 cacheRead**（实测：48 次调用的会话，累计 4,183,022 里
   * cacheRead 占 3,757,798）—— agentic 循环里**每次调用都重发整个上下文**，
   * 而 provider 的**前缀缓存**命中后只按「读缓存」的**折扣价**计费
   * （通常远低于普通 input，有时免费）。
   *
   * ⇒ 把 cacheRead 按 1:1 全价累加 ⇒ **高估真实花费约一个数量级**。
   * ⇒ 这个字段让 UI 能如实写「累计 203k（含缓存命中 189k）」，
   *   而不是一个看起来像账单的数字。
   *
   * ⚠️ 为什么不用 pi-ai 的 `usage.cost.total`：它在 **MiniMax provider 上恒为 0**
   *   （实测真实会话：cost 全 0）⇒ 不能作为口径。
   */
  cumulativeCacheReadTokens: number;
  /** 累计消耗总量（= 上面两项之和）。 */
  cumulativeTotalTokens: number;
  lastEntryId: string | null;
}

/** 纯函数：把一条 usage 累加进统计。导出便于单测。 */
export function accumulateUsage(
  usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } | undefined,
  acc: { input: number; output: number; cacheRead?: number },
): void {
  if (!usage) return;
  const cacheRead = usage.cacheRead ?? 0;
  acc.input += (usage.input ?? 0) + cacheRead + (usage.cacheWrite ?? 0);
  acc.output += usage.output ?? 0;
  // ⭐ 缓存命中单独记账（见 `cumulativeCacheReadTokens` 的说明）
  if (acc.cacheRead !== undefined) acc.cacheRead += cacheRead;
}

/** Pure estimator — used by both the route handler and tests. */
export function estimateTokens(raw: string): { chars: number; tokens: number } {
  const chars = raw.length;
  return { chars, tokens: Math.ceil(chars / CHARS_PER_TOKEN) };
}

/** v1.0.30 runtime-stability fix — per-file result cache.
 *
 *  `TokenUsageStrip` polls `/api/token-count` every 5 s. Pre-fix every
 *  poll re-read AND re-parsed the whole session JSONL: the real dev
 *  session dir held ~135 files / ~114 MB with a single 25 MB file, so
 *  a 5 s poll burned hundreds of ms of CPU and churned hundreds of MB
 *  of transient strings per minute — a meaningful slice of the
 *  "越用越卡" picture. The session file is append-only, so `(mtimeMs,
 *  size)` fully identifies a revision: unchanged → return the cached
 *  result, changed → re-read once. */
interface TokenCountCacheEntry {
  mtimeMs: number;
  size: number;
  result: TokenCount;
  /** v1.0.33 — 完整统计（权威占用 + 累计消耗），避免轮询时再扫一遍文件。 */
  stats?: SessionTokenStats;
}
const tokenCountCache = new Map<string, TokenCountCacheEntry>();

/** Read the session JSONL and return `{chars, tokens, lastEntryId}` —
 *  chars/tokens are the effective (folded) context; lastEntryId is the
 *  raw file's last entry (the next fold target).
 *
 *  Cached on `(mtimeMs, size)` — see `tokenCountCache` above. */
export function readTokenCount(sessionFile: string): TokenCount | null {
  if (!existsSync(sessionFile)) return null;
  const stat = statSync(sessionFile);
  const cached = tokenCountCache.get(sessionFile);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.result;
  }
  const raw = readFileSync(sessionFile, 'utf-8');
  const entries = defaultParseEntries(raw);
  const result: TokenCount = {
    ...estimateEffectiveContext(raw),
    lastEntryId: entries[entries.length - 1]?.id ?? null,
  };
  tokenCountCache.set(sessionFile, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return result;
}

/**
 * v1.0.33 — 读会话 JSONL，**一次扫描**产出全部 token 统计。
 *
 * 与 `readTokenCount` 共用同一个 `(mtimeMs, size)` 缓存：40 MB 的会话文件
 * 在 5 秒轮询下不该被反复重读 + 重解析。
 */
export function readSessionTokenStats(sessionFile: string): SessionTokenStats | null {
  if (!existsSync(sessionFile)) return null;
  const stat = statSync(sessionFile);
  const cached = tokenCountCache.get(sessionFile);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    if (cached.stats) return cached.stats;
  }
  const raw = readFileSync(sessionFile, 'utf-8');
  const entries = defaultParseEntries(raw);
  const effective = estimateEffectiveContext(raw);

  // 扫描所有 assistant 消息的 usage：最后一个有效 totalTokens = 当前
  // 上下文占用（provider 权威口径）；所有 usage 之和 = 累计消耗。
  let contextTokens: number | null = null;
  const acc = { input: 0, output: 0, cacheRead: 0 };
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: {
      message?: {
        role?: string;
        usage?: {
          input?: number;
          output?: number;
          cacheRead?: number;
          cacheWrite?: number;
          totalTokens?: number;
        };
      };
    };
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const msg = obj?.message;
    if (!msg || msg.role !== 'assistant' || !msg.usage) continue;
    accumulateUsage(msg.usage, acc);
    const total = msg.usage.totalTokens;
    if (typeof total === 'number' && total > 0) contextTokens = total;
  }

  const stats: SessionTokenStats = {
    contextTokens,
    estimatedTokens: effective.tokens,
    chars: effective.chars,
    cumulativeInputTokens: acc.input,
    cumulativeOutputTokens: acc.output,
    cumulativeCacheReadTokens: acc.cacheRead,
    cumulativeTotalTokens: acc.input + acc.output,
    lastEntryId: entries[entries.length - 1]?.id ?? null,
  };
  tokenCountCache.set(sessionFile, {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    result: { chars: stats.chars, tokens: stats.estimatedTokens, lastEntryId: stats.lastEntryId },
    stats,
  });
  return stats;
}

/** Test-only: drop the `(mtime, size)` result cache so each case starts
 *  from a cold read. Production never needs this — the cache self-heals
 *  on any file change. */
export function _resetTokenCountCacheForTests(): void {
  tokenCountCache.clear();
}

/** Resolve a session JSONL file path. Mirrors `getSessionFile` in
 *  pi-runtime.ts (deliberately inlined to avoid the transitive
 *  `node:sqlite` import pulled in by the runtime module). The two
 *  implementations must stay in sync — `__tests__/token-count.test.ts`
 *  pins the behavior. */
export function resolveSessionFile(sessionKey: string, sessionDir: string): string {
  // ⭐ v1.0.32 / plan 070 W0 —— 映射的**唯一来源**在 `session-identity.ts`。
  //
  // 此前这里是 `pi-runtime.getSessionFile` 的**手抄副本**（注释原文：
  // 「If the runtime's mapping changes, update here」）⇒ 改一处忘一处就 404。
  // ⇒ 现在两边都委托 `legacySessionFileFor` ⇒ **不可能再分叉**。
  //
  // ⚠️ 仍不能直接 import pi-runtime.ts → db.ts → node:sqlite，
  //    Bun 在隔离单测里解析不了 ⇒ 共享逻辑下沉到 identity 模块即可。
  return legacySessionFileFor(sessionKey, sessionDir);
}