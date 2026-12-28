/**
 * v1.0.26 — 审计日志（plan 32 §3.1 Layer 6 / Stage E E-1）。
 *
 * 记录所有：审批事件 / 危险操作 / 权限变更 / 密钥掩码命中。
 * 内存循环缓冲（默认 500 条）+ localStorage 持久化（append-only）。
 *
 * §10 单一机制：模块级单例 + 显式 `clear()` + 进程内 pub-sub。
 *
 * @module services/security/audit-log
 */
import type { AuditEvent, AuditEventType } from '@clawdao/shared-types';

const STORAGE_KEY = 'clawdao_security_audit_v1';
const DEFAULT_CAPACITY = 500;

type Listener = (event: AuditEvent) => void;

class AuditLog {
  private buffer: AuditEvent[] = [];
  private listeners = new Set<Listener>();
  private capacity = DEFAULT_CAPACITY;

  constructor() {
    this.loadFromStorage();
  }

  record(input: Omit<AuditEvent, 'id' | 'timestamp'> & { timestamp?: number }): AuditEvent {
    const event: AuditEvent = {
      id: `ae-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: input.timestamp ?? Date.now(),
      ...input,
    };
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) {
      this.buffer = this.buffer.slice(-this.capacity);
    }
    this.persist();
    for (const l of this.listeners) l(event);
    return event;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(filter?: { type?: AuditEventType; since?: number; limit?: number; sessionId?: string }): AuditEvent[] {
    let arr = this.buffer;
    if (filter?.type) arr = arr.filter((e) => e.type === filter.type);
    if (filter?.since) arr = arr.filter((e) => e.timestamp >= filter.since!);
    if (filter?.sessionId) arr = arr.filter((e) => (e as any).sessionId === filter.sessionId);
    arr = [...arr].reverse();
    if (filter?.limit) arr = arr.slice(0, filter.limit);
    return arr;
  }

  clear(): void {
    this.buffer = [];
    this.persist();
  }

  size(): number {
    return this.buffer.length;
  }

  private persist(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.buffer));
    } catch {
      // 容量超限或无存储：静默降级（内存态仍生效）
    }
  }

  private loadFromStorage(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as AuditEvent[];
      if (Array.isArray(parsed)) this.buffer = parsed.slice(-this.capacity);
    } catch {
      // 损坏 JSON 忽略
    }
  }
}

export const auditLog = new AuditLog();
