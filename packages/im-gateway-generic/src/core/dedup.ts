/**
 * v1.0.29 — Outbound dedup. The runtime is the only place that
 * decides "have I just sent this same content to this same
 * conversation in the last N seconds?", so v1.0.29's "3
 * duplicate bubbles" bug can't happen.
 *
 * Key shape: `conversationId + content-fingerprint`. The
 * fingerprint is a 32-bit hash of the first 200 chars of the
 * content — short replies have unique fingerprints, long replies
 * are unlikely to collide on a re-send.
 *
 * Window: 30 s (matches the previous v1.0.29 dedup constant).
 * Wide enough to swallow in-flight retries / re-dispatches from
 * the module bus; narrow enough that a user typing a near-identical
 * follow-up 30+ s later still goes through.
 *
 * Stream frames are NOT deduped: a stream naturally generates N
 * frames in a few seconds, and the fingerprinting is per-frame
 * content which would falsely skip later updates if the content
 * repeats a prefix. Stream dedup is the caller's job (use the
 * same `streamId`).
 */

import type { NormalizedReply } from './types.js';

/** Width of the dedup window in ms. */
export const DEDUP_WINDOW_MS = 30_000;

/** A short non-cryptographic fingerprint used in the dedup key.
 *  NOT for security — for human-readable dedup keys in logs. */
export function contentFingerprint(content: string): string {
  let h = 5381;
  const sample = content.slice(0, 200);
  for (let i = 0; i < sample.length; i++) {
    h = ((h << 5) + h + sample.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/** Key shape: conversationId + content fingerprint, joined with
 *  a NUL byte that can't appear in user content. */
export function dedupKey(conv: string, content: string): string {
  return `${conv}\u0000${contentFingerprint(content)}`;
}

/**
 * Outbound dedup state. Single instance per IMGatewayCore; the
 * runtime is the only writer.
 *
 * The map is bounded — on every `consider` call, if the map is
 * over `MAX_SIZE` entries, we sweep entries older than
 * `DEDUP_WINDOW_MS`. This prevents unbounded growth from
 * pathological workloads (e.g. an LLM that emits 1000 unique
 * replies / minute).
 */
export class OutboundDedup {
  /** conversationId+content → ms-since-epoch of the last send. */
  private readonly sent = new Map<string, number>();

  constructor(
    /** Override for tests. */
    private readonly windowMs: number = DEDUP_WINDOW_MS,
    /** Sweep at this size threshold. */
    private readonly maxSize: number = 512,
  ) {}

  /**
   * Returns `true` if `reply` was *not* sent recently (i.e. caller
   * SHOULD send it), `false` if it WAS sent recently (caller
   * should skip). Side effect: marks this content as sent.
   */
  consider(reply: NormalizedReply, now: number = Date.now()): boolean {
    const key = dedupKey(reply.conversationId, reply.content);
    const lastAt = this.sent.get(key);
    if (lastAt && now - lastAt < this.windowMs) {
      return false;
    }
    this.sent.set(key, now);
    this.sweepIfNeeded(now);
    return true;
  }

  /** Test helper — return the last-sent timestamp for a key, or
   *  undefined. */
  lastSent(conv: string, content: string): number | undefined {
    return this.sent.get(dedupKey(conv, content));
  }

  /** Test helper — current size of the map. */
  size(): number {
    return this.sent.size;
  }

  /** Periodic sweep — drop entries older than `windowMs`. */
  private sweepIfNeeded(now: number) {
    if (this.sent.size <= this.maxSize) return;
    const cutoff = now - this.windowMs;
    for (const [k, ts] of this.sent) {
      if (ts < cutoff) this.sent.delete(k);
    }
  }

  /** Reset — used by tests, not by the runtime. */
  clear() {
    this.sent.clear();
  }
}
