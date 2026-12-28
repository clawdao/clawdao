/**
 * services/session-engine/engine.ts — v1.0.26
 *
 * SessionEngine — 独立的会话执行线程。
 *
 * 每个 Session 拥有一个 SessionEngine 实例，管理该会话的状态机、
 * 消息发送、流式输出管道。不依赖 Redux，通过 onEvent 回调
 * 与 UI 层通信。
 *
 * 状态机: idle → sending → streaming → idle (或 error)
 *         ↑___________________________|  abort/reset
 *
 * 设计原则:
 * - P2 会话即线程：每个引擎是一个独立的事件驱动执行线程
 * - 不引用 Tauri / Redux 等框架代码
 * - sendMessage 通过依赖注入（AgentRuntime 函数）实现
 * - pause/resume 支持用户切 tab 后保持引擎运行
 */

import type {
  EngineStatus,
  EngineEvent,
  EngineStatusChangePayload,
  MessageCompletePayload,
  SessionEngineConfig,
  SessionEngineState,
} from './types';

/** 消息发送函数类型 — 由外部注入，保持引擎与框架解耦 */
export type SendMessageFn = (
  sessionId: string,
  text: string,
  onEvent: (event: EngineEvent) => void,
  signal: AbortSignal,
) => Promise<void>;

export class SessionEngine {
  private readonly config: SessionEngineConfig;
  private _status: EngineStatus = 'idle';
  private _paused = false;
  private _messageCount = 0;
  private _currentMessageId: string | null = null;
  private abortController: AbortController | null = null;
  private readonly sendMessageFn: SendMessageFn;

  constructor(config: SessionEngineConfig, sendMessage: SendMessageFn) {
    this.config = config;
    this.sendMessageFn = sendMessage;
  }

  // ── 只读属性 ──

  get sessionId(): string {
    return this.config.sessionId;
  }

  get status(): EngineStatus {
    return this._status;
  }

  get paused(): boolean {
    return this._paused;
  }

  get state(): SessionEngineState {
    return {
      sessionId: this.config.sessionId,
      status: this._status,
      currentMessageId: this._currentMessageId,
      messageCount: this._messageCount,
      paused: this._paused,
    };
  }

  // ── 生命周期 ──

  /** 启动引擎（注册监听、恢复处理）。引擎创建后即处于 idle 状态 */
  start(): void {
    if (this._paused) {
      this._paused = false;
      this.emit('engine:status-change', {
        previous: 'idle',
        current: 'idle',
      } satisfies EngineStatusChangePayload);
    }
  }

  /** 永久停止引擎（释放资源） */
  stop(): void {
    this.abortCurrentMessage();
    this._status = 'idle';
    this._paused = false;
    this._currentMessageId = null;
  }

  /** 暂停引擎（用户切走 tab，仍保留处理能力，但暂不接收新输入） */
  pause(): void {
    this._paused = true;
  }

  /** 恢复引擎（用户切回 tab） */
  resume(): void {
    this._paused = false;
  }

  // ── 消息操作 ──

  /**
   * 发送用户消息。
   * 返回 promise，在消息处理完成时 resolve。
   * 如果被 abort 或出错，promise 会 reject。
   */
  async sendMessage(text: string): Promise<string> {
    if (this._paused) {
      throw new Error(`Session ${this.sessionId} is paused`);
    }
    if (this._status === 'sending' || this._status === 'streaming') {
      throw new Error(
        `Session ${this.sessionId} is already processing a message`,
      );
    }

    const messageId = this.generateMessageId();
    this._currentMessageId = messageId;
    this._messageCount++;
    this.abortController = new AbortController();

    // 通知 UI：用户消息已提交
    this.emit('message:user-sent', { messageId, text });

    this.setState('sending');

    try {
      await this.sendMessageFn(
        this.config.sessionId,
        text,
        (event) => {
          // 转发引擎内部事件到外部
          this.config.onEvent(event);

          // 如果收到流式事件，切到 streaming 状态
          if (event.type === 'message:delta') {
            this.setState('streaming');
          }
        },
        this.abortController.signal,
      );

      this.setState('idle');
      this.emit('message:complete', {
        messageId,
        content: text,
      } satisfies MessageCompletePayload);

      this._currentMessageId = null;
      return messageId;
    } catch (error: unknown) {
      if ((error as Error)?.name === 'AbortError') {
        this.setState('idle');
      } else {
        this._status = 'error';
        this.emit('engine:status-change', {
          previous: 'streaming',
          current: 'error',
        } satisfies EngineStatusChangePayload);
        this.emit('message:error', {
          messageId,
          error: (error as Error)?.message ?? String(error),
        });
      }
      this._currentMessageId = null;
      throw error;
    }
  }

  /** 取消当前消息处理 */
  abortCurrentMessage(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  // ── 内部 ──

  private setState(newStatus: EngineStatus): void {
    const previous = this._status;
    this._status = newStatus;
    this.emit('engine:status-change', {
      previous,
      current: newStatus,
    } satisfies EngineStatusChangePayload);
  }

  private emit(type: EngineEvent['type'], payload: unknown): void {
    this.config.onEvent({
      type,
      sessionId: this.config.sessionId,
      payload,
    } as EngineEvent);
  }

  private generateMessageId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }
}
