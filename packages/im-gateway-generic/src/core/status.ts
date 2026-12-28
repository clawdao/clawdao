/**
 * v1.0.29 — Status event emitter. The runtime is the only thing
 * that emits `im:reply:status` events to stdout (which the Rust
 * gateway parses and forwards to the frontend `imGatewaySlice`).
 *
 * Adapters that try to emit their own status events will end up
 * with duplicates. See plan 041 §3.3.
 */

import type { ImReplyStatus } from './types.js';

/** Minimal interface the runtime needs from a status sink. The
 *  sidecar's main loop implements this with `console.log(JSON.stringify(event))`
 *  so the Rust stdout parser can read it; tests pass a no-op or
 *  in-memory array. */
export interface StatusSink {
  emit(event: ImReplyStatus): void;
}

/** Production sink: writes a single-line JSON to stdout. The Rust
 *  gateway's stdout parser recognizes this shape and re-emits
 *  it as a Tauri event to the frontend. */
export class StdoutStatusSink implements StatusSink {
  emit(event: ImReplyStatus): void {
    // The structured event has `{ type, data }` shape — the
    // existing parser (see sidecar's `emitEvent`) wraps it.
    console.log(JSON.stringify({ type: 'im:reply:status', data: event }));
  }
}

/** Test sink: records every event in memory so tests can assert
 *  on the sequence. */
export class MemoryStatusSink implements StatusSink {
  readonly events: ImReplyStatus[] = [];
  emit(event: ImReplyStatus): void {
    this.events.push(event);
  }
  clear(): void {
    this.events.length = 0;
  }
}

/** Build a `sending` event for a 1-shot reply. */
export function sendingStatus(
  platform: string,
  conversationId: string,
  contentLength: number,
  attempt?: number,
  maxRetries?: number,
): ImReplyStatus {
  return {
    platform,
    conversationId,
    status: 'sending',
    contentLength,
    ...(attempt !== undefined ? { attempt } : {}),
    ...(maxRetries !== undefined ? { maxRetries } : {}),
  };
}

/** Build a `sent` event. */
export function sentStatus(
  platform: string,
  conversationId: string,
  contentLength: number,
): ImReplyStatus {
  return { platform, conversationId, status: 'sent', contentLength };
}

/** Build a `failed` event with reason + optional errcode. */
export function failedStatus(
  platform: string,
  conversationId: string,
  contentLength: number,
  reason: string,
  errcode?: number,
): ImReplyStatus {
  return {
    platform,
    conversationId,
    status: 'failed',
    reason,
    contentLength,
    ...(errcode !== undefined ? { errcode } : {}),
  };
}

/** Build a `skipped` event (dedup hit, missing conversation, etc). */
export function skippedStatus(
  platform: string,
  conversationId: string,
  reason: string,
  contentLength = 0,
): ImReplyStatus {
  return {
    platform,
    conversationId,
    status: 'skipped',
    reason,
    contentLength,
  };
}
