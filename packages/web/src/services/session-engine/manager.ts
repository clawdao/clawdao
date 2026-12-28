/**
 * services/session-engine/manager.ts — v1.0.26
 *
 * ThreadManager — 管理所有 SessionEngine 生命周期。
 *
 * 职责:
 * - 创建/获取/移除 SessionEngine 实例
 * - 控制并行会话数量上限（默认 4）
 * - 提供全局暂停/恢复能力
 * - 统计活跃引擎数
 */

import { SessionEngine } from './engine';
import type { SendMessageFn } from './engine';
import type { SessionEngineConfig } from './types';

export class ThreadManager {
  private readonly engines = new Map<string, SessionEngine>();
  private readonly maxConcurrent: number;

  constructor(maxConcurrent = 4) {
    this.maxConcurrent = maxConcurrent;
  }

  // ── 查询 ──

  /** 当前活跃（非 idle）引擎数量 */
  get activeCount(): number {
    let count = 0;
    for (const engine of this.engines.values()) {
      if (engine.status !== 'idle') count++;
    }
    return count;
  }

  /** 注册的引擎总数 */
  get totalCount(): number {
    return this.engines.size;
  }

  /** 是否达到并发上限 */
  get isAtCapacity(): boolean {
    return this.activeCount >= this.maxConcurrent;
  }

  /** 获取指定会话的引擎，不存在返回 undefined */
  get(sessionId: string): SessionEngine | undefined {
    return this.engines.get(sessionId);
  }

  // ── 生命周期 ──

  /**
   * 获取或创建引擎。
   * 如果引擎已存在则返回现有实例；否则创建新引擎。
   * 创建后自动调用 start()。
   */
  getOrCreate(
    config: SessionEngineConfig,
    sendMessage: (typeof SessionEngine.prototype) extends { sendMessage: infer F }
      ? never
      : never,
  ): SessionEngine {
    const existing = this.engines.get(config.sessionId);
    if (existing) return existing;

    const engine = new SessionEngine(config, (sessionId, text, onEvent, signal) => {
      // 默认 sendMessageFn — 由外部集成时替换
      console.warn(
        `[ThreadManager] Session ${sessionId}: no sendMessageFn configured, using stub`,
      );
      return Promise.resolve();
    });
    engine.start();
    this.engines.set(config.sessionId, engine);
    return engine;
  }

  /**
   * 注册一个引擎（由外部创建时使用）。
   * 返回 this 以支持链式调用。
   */
  register(config: SessionEngineConfig, sendMessageFn: unknown): SessionEngine {
    const engine = new SessionEngine(
      config,
      sendMessageFn as SendMessageFn,
    );
    engine.start();
    this.engines.set(config.sessionId, engine);
    return engine;
  }

  /** 移除引擎并停止 */
  remove(sessionId: string): void {
    const engine = this.engines.get(sessionId);
    if (engine) {
      engine.stop();
      this.engines.delete(sessionId);
    }
  }

  /** 暂停所有引擎 */
  pauseAll(): void {
    for (const engine of this.engines.values()) {
      engine.pause();
    }
  }

  /** 恢复所有引擎 */
  resumeAll(): void {
    for (const engine of this.engines.values()) {
      engine.resume();
    }
  }

  /** 停止并清空所有引擎 */
  clear(): void {
    for (const engine of this.engines.values()) {
      engine.stop();
    }
    this.engines.clear();
  }

  /** 获取所有引擎的快照 */
  getAllStates(): Array<{
    sessionId: string;
    status: string;
    paused: boolean;
  }> {
    const states: Array<{
      sessionId: string;
      status: string;
      paused: boolean;
    }> = [];
    for (const engine of this.engines.values()) {
      states.push({
        sessionId: engine.sessionId,
        status: engine.status,
        paused: engine.paused,
      });
    }
    return states;
  }
}
