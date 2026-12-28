/**
 * crash-signals.ts —— v1.0.34 / plan 083 · **sidecar 侧**崩溃信号的唯一写入口。
 *
 * ── 为什么要有这个模块 ──────────────────────────────────────────────────
 *   083 之前，sidecar 侧要落一条「异常信号」只能在**每个调用点**各写一遍
 *   `auditAppend({ kind:'server_error', target:'E6', … })` ——
 *   写法散开 ⇒ `kind` / `target` / `payload.signal` 三个字段很容易**各写各的**
 *   ⇒ 事后按 `payload.signal` 聚合时会出现「有的带、有的不带」。
 *   ⇒ 这里收敛成**一个函数**：字段形状只有这一处定义。
 *
 * ── 口径（plan 083 §2 W4 的 kind 收敛）────────────────────────────────────
 *   `kind`   = `server_error`（**谁崩了** —— 三个 kind 之一）
 *   `target` = 信号编号（`E6` / `E7`）
 *   `payload.signal` = 同一个编号（**细分维度**，与 web 侧 `client_error` 对齐）
 *
 * ⚠️ **不新建存储**：写的是**同一条**审计 JSONL
 *   （`<config home>/audit/YYYY-MM-DD.jsonl`）⇒ AuditLogTab 已经能看。
 *
 * ⚠️ **落盘失败绝不抛**：信号记录不该把熔断 / 看门狗搞挂。
 *
 * @module server/crash-signals
 */
import { auditAppend, rfc3339UtcNow } from './audit-store';

/** sidecar 侧目前会主动落盘的信号编号。 */
export type SidecarCrashSignal = 'E6' | 'E7';

/** 一条 sidecar 崩溃信号。 */
export interface SidecarCrashEvent {
  /** 信号编号。 */
  signal: SidecarCrashSignal;
  /** 状态（`timeout` / `stalled` …）。 */
  status: string;
  /** 附加字段（**不含**聊天正文 / 文件内容）。 */
  payload?: Record<string, unknown>;
}

/**
 * ⭐ **落一条崩溃信号**（唯一入口）。
 *
 * @returns 落盘是否成功（失败只 warn，不抛）。
 */
export function appendCrashSignal(event: SidecarCrashEvent): boolean {
  try {
    auditAppend({
      ts: rfc3339UtcNow(),
      actor: 'sidecar',
      kind: 'server_error',
      target: event.signal,
      status: event.status,
      payload: { signal: event.signal, ...(event.payload ?? {}) },
    });
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[crash-signal] ${event.signal} audit append failed:`, err);
    return false;
  }
}
