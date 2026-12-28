/**
 * src/server/compaction-events.ts — v1.0.33 / fix-30：
 * **SDK 的压缩事件 ⇒ 前端可见的提示**。
 *
 * ## 为什么需要这个模块（2026-10-25 真机取证）
 *
 * 用户反馈：「每次会话压缩，正常应该输出一行文字提醒，显示会话正在压缩，
 * 或已经压缩，让用户了解，但是目前没有从执行的步骤里看到任何关于会话压缩的步骤。」
 *
 * ⭐ 取证（真机 CEO 会话 `ceo-1792902787233-1.jsonl`，149 次 LLM 调用）：
 * · JSONL 里有 **6 个 `compaction` entry** ⇒ 压缩**确实发生了**；
 * · `~/.clawdao/logs/agent-server.log` 里 `auto-compact` **一行都没有**
 *   ⇒ 侧写自己那套 auto-compact **根本没跑**；
 * ⇒ 真机上的压缩是 **Pi SDK 自己贴窗时压的**
 *   （`session_before_compact` / `session_compact` 事件），
 *   而**侧写压根没监听这两个事件** ⇒ 事件被丢弃 ⇒
 *   前端的「已压缩」提示通道（`autoCompactNoticeBySession` ⇒ 药丸 8 秒 chip）
 *   **永远是空的** ⇒ 用户什么也看不到。
 *
 * ⭐ 前端侧**不需要改**：`tokenUsage.slice` 的 `applySessionCompactedEvent`
 *   已经会把事件写进 `autoCompactNoticeBySession` ⇒ 药丸立刻显示。
 *   缺的只是**事件本身**。
 *
 * ## 本模块做什么
 *
 * 把 SDK 的三个压缩事件翻译成**前端能懂**的会话级事件：
 *
 * | SDK 事件 | 翻译成 | 前端效果 |
 * |---|---|---|
 * | `session_before_compact` | `session.compacting` | 药丸显示「正在压缩…」 |
 * | `session_compact` | `session.compacted` | 药丸显示「已压缩 114k → 34k」（8 秒） |
 * | `session_compact_failed` | `session.compact_failed` | 药丸显示「压缩失败」 |
 *
 * ## 为什么单独一个模块
 *
 * ⭐ `pi-runtime.ts` **不能**在隔离单测里 import（它 → `db.ts` → `node:sqlite`，
 *   Bun 解析不了）⇒ 凡是「必须行为级覆盖」的逻辑都要住在独立模块里。
 *
 * 本模块**不依赖 Pi SDK**：只认事件的 `type` 字段 ⇒ 用普通对象就能测。
 */
import type { SessionRole } from './session-identity';

/** SDK 侧压缩事件的最小形状（只取我们要的字段）。 */
export interface SdkCompactionEventLike {
  type?: string;
  /**
   * ⭐ `compaction_end` 的结果（**权威口径**）：
   * · `tokensBefore` —— 压缩前的上下文占用；
   * · `estimatedTokensAfter` —— 压缩后的估算占用。
   */
  result?: {
    tokensBefore?: number;
    estimatedTokensAfter?: number;
  } | null;
  /** 扩展层事件（`session_before_compact`）的准备对象（带 `tokensBefore`）。 */
  preparation?: { tokensBefore?: number } | null;
  /** 压缩是否被中止（`compaction_end.aborted`）。 */
  aborted?: boolean;
  /** 失败原因（`compaction_end.errorMessage`）。 */
  errorMessage?: string;
  /** 触发原因：manual（手动 /compact）/ threshold（贴窗）/ overflow（超窗恢复）。 */
  reason?: 'manual' | 'threshold' | 'overflow' | string;
}

/** 翻译出来的前端事件。 */
export type CompactionFrontendEvent =
  | {
      type: 'session.compacting';
      sessionKey: string;
      tokensBefore: number;
      reason: string;
      at: string;
    }
  | {
      type: 'session.compacted';
      sessionKey: string;
      tokensBefore: number;
      tokensAfter: number;
      manual: boolean;
      via: 'sdk' | 'fallback';
      at: string;
    }
  | {
      type: 'session.compact_failed';
      sessionKey: string;
      reason: string;
      at: string;
    };

/** 桥接器的依赖（**注入** ⇒ 纯逻辑可测）。 */
export interface CompactionEventBridgeDeps {
  /** 把事件发到会话 topic（FE 订阅的就是它）。 */
  publish: (sessionKey: string, event: CompactionFrontendEvent) => void;
  /** 压缩**之后**的上下文占用（token）—— 拿不到时返回 null。 */
  estimateTokensAfter?: (sessionKey: string) => number | null;
  /** 时钟（便于测试）。 */
  now?: () => number;
}

/**
 * ⭐ 压缩事件桥接器。
 *
 * 用法（pi-runtime 的 `session.subscribe` 里）：
 * ```ts
 * const bridge = createCompactionEventBridge({
 *   publish: (key, evt) => busPublish(key, evt),
 *   estimateTokensAfter: (key) => estimateTokensAfterCompact(key),
 * });
 * // …
 * bridge.handle(sessionKey, event);
 * ```
 */
export interface CompactionEventBridge {
  /** 喂一个 SDK 事件；返回翻译出的前端事件（没匹配就 null）。 */
  handle: (sessionKey: string, event: SdkCompactionEventLike) => CompactionFrontendEvent | null;
  /** 最近一次「压缩前」的 token 数（跨事件配对用）。 */
  pendingTokensBefore: (sessionKey: string) => number | undefined;
}

export function createCompactionEventBridge(
  deps: CompactionEventBridgeDeps,
): CompactionEventBridge {
  const now = deps.now ?? (() => Date.now());
  /** `session_before_compact` → `session_compact` 之间要配对 token 数。 */
  const pending = new Map<string, number>();

  const handle = (
    sessionKey: string,
    event: SdkCompactionEventLike,
  ): CompactionFrontendEvent | null => {
    const at = new Date(now()).toISOString();
    const type = event?.type;

    // ⭐ SDK 的**会话层**事件（agent-session 发出）：`compaction_start` / `compaction_end`
    if (type === 'compaction_start') {
      const tokensBefore = pending.get(sessionKey) ?? 0;
      const out: CompactionFrontendEvent = {
        type: 'session.compacting',
        sessionKey,
        tokensBefore,
        reason: event.reason ?? 'threshold',
        at,
      };
      deps.publish(sessionKey, out);
      return out;
    }

    if (type === 'compaction_end') {
      const tokensBefore = event.result?.tokensBefore ?? pending.get(sessionKey) ?? 0;
      pending.delete(sessionKey);
      if (event.aborted) {
        const out: CompactionFrontendEvent = {
          type: 'session.compact_failed',
          sessionKey,
          reason: event.errorMessage ?? event.reason ?? 'unknown',
          at,
        };
        deps.publish(sessionKey, out);
        return out;
      }
      const out: CompactionFrontendEvent = {
        type: 'session.compacted',
        sessionKey,
        tokensBefore,
        tokensAfter: event.result?.estimatedTokensAfter ?? tokensBefore,
        manual: event.reason === 'manual',
        via: 'sdk',
        at,
      };
      deps.publish(sessionKey, out);
      return out;
    }

    // 扩展层事件（`session_before_compact` / `session_compact`）—— 兼容路径
    if (type === 'session_before_compact') {
      const tokensBefore = event.preparation?.tokensBefore ?? 0;
      pending.set(sessionKey, tokensBefore);
      const out: CompactionFrontendEvent = {
        type: 'session.compacting',
        sessionKey,
        tokensBefore,
        reason: event.reason ?? 'threshold',
        at,
      };
      deps.publish(sessionKey, out);
      return out;
    }

    if (type === 'session_compact') {
      const tokensBefore = event.result?.tokensBefore ?? pending.get(sessionKey) ?? 0;
      pending.delete(sessionKey);
      const estimated =
        event.result?.estimatedTokensAfter ?? deps.estimateTokensAfter?.(sessionKey) ?? null;
      const out: CompactionFrontendEvent = {
        type: 'session.compacted',
        sessionKey,
        tokensBefore,
        // ⚠️ 拿不到就退化成 0 ⇒ 前端会显示成「压缩到 0%」⇒ 宁可保守：
        //   用 tokensBefore 占位（前端药丸会随后被下一次 usage 事件纠正）。
        tokensAfter: estimated ?? tokensBefore,
        manual: event.reason === 'manual',
        via: 'sdk',
        at,
      };
      deps.publish(sessionKey, out);
      return out;
    }

    if (type === 'session_compact_failed') {
      pending.delete(sessionKey);
      const out: CompactionFrontendEvent = {
        type: 'session.compact_failed',
        sessionKey,
        reason: event.reason ?? 'unknown',
        at,
      };
      deps.publish(sessionKey, out);
      return out;
    }

    return null;
  };

  return {
    handle,
    pendingTokensBefore: (sessionKey) => pending.get(sessionKey),
  };
}

/** 会话角色（供上层在事件里附带；当前仅用于可读性）。 */
export type { SessionRole };
