/**
 * managed-issues/registration.ts —— 本机 `instanceId` 的**注册循环**（plan 178）
 *
 * ## 为什么单独一个模块
 *
 * 注册这件事只有一条规则：**终态错误不能重试**。把它和「定序 / 容量 / 执行」混在
 * 编排器里，结果是 ① 编排器超 800 行硬阈值（coding-standards §1）② 终态与可重试
 * 在一个 `catch` 里被一视同仁（真机 25,858 条 `register-failed` 的来源）。
 *
 * ## 三类结果，三种处置
 *
 * | 结果 | 状态 | 下一次注册 | 日志 |
 * |---|---|---|---|
 * | 成功 | `registered` | 60s 后（续注册，刷新 `last_seen_at`） | — |
 * | **409 / 等价文案**（`instanceId` 已绑别的设备/账号） | `blocked`（**终态**） | **不排** | `register-blocked`（**只一条**） |
 * | 网络 / 超时 / 5xx | `retrying` | 指数退避 30s→2×…封顶 10min | `register-failed`（带 attempt / retryInMs） |
 *
 * ⚠️ `blocked` 只有**用户动作**能解：`force` 重新配对（覆盖 `credentials.json`）后由命令面
 *   `stop → start` 重建编排器（新实例 ⇒ 状态重新从 `idle` 开始）。
 *
 * @module server/managed-issues/registration
 */
import { IssueAgentApiError, isInstanceConflictError } from '../issue-agent/client';

/** 注册状态（**终态与可重试必须分开**）。 */
export type RegistrationState = 'idle' | 'registered' | 'retrying' | 'blocked';

/** 定时器注入（默认 `globalThis`）—— 测试用假时钟**确定性**推进退避，不赌真实等待。 */
export interface RegistrationTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const defaultTimers: RegistrationTimers = {
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

/** 注册**成功**后的常规续注册间隔（刷新 `last_seen_at`，不改绑定）。 */
export const REGISTER_INTERVAL_MS = 60_000;
/** 可恢复错误的**首次**重试间隔。 */
export const REGISTER_RETRY_BASE_MS = 30_000;
/** 退避上限（10 分钟）—— 到底后不再变稀，但仍会重试（服务端恢复后自愈）。 */
export const REGISTER_RETRY_MAX_MS = 600_000;
/** 长轮询失败首次退避（旧实现是**固定 3s 无限打**）。 */
export const POLL_RETRY_BASE_MS = 3_000;
/** 长轮询失败退避上限。 */
export const POLL_RETRY_MAX_MS = 60_000;

/** 指数退避：`base × 2^(attempt-1)`，封顶 `max`（纯函数 —— 直接可测）。 */
export function backoffDelay(attempt: number, base: number, max: number): number {
  const safe = Math.max(1, Math.floor(attempt));
  return Math.min(max, base * 2 ** (safe - 1));
}

/** 注册循环对外的**事实快照**（编排器 `status()` 原样透出给命令面/UI）。 */
export interface RegistrationSnapshot {
  state: RegistrationState;
  /** `blocked` 的原因（服务端原文；否则 `null`）。 */
  blockedReason: string | null;
  /** 连续可恢复失败次数（成功即清零）。 */
  attempts: number;
  /** 下一次注册时刻（`null` = 没有排定，含 `blocked`）。 */
  nextRegistrationAt: string | null;
  lastRegisteredAt: string | null;
  lastError: string | null;
}

export interface InstanceRegistrationDeps {
  /** 真正打服务端（编排器注入 `client.registerInstance`）。 */
  register: () => Promise<unknown>;
  instanceId: string;
  now: () => Date;
  log: (event: string, payload?: Record<string, unknown>) => void;
  timers?: RegistrationTimers;
  /** 编排器是否还在跑（停了就不要再排程）。 */
  isRunning: () => boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class InstanceRegistrationLoop {
  private deps: InstanceRegistrationDeps;
  private timers: RegistrationTimers;
  private timer: unknown = null;
  private state: RegistrationState = 'idle';
  private blockedReason: string | null = null;
  private attempts = 0;
  private nextRegistrationAt: string | null = null;
  private lastRegisteredAt: string | null = null;
  private lastError: string | null = null;

  constructor(deps: InstanceRegistrationDeps) {
    this.deps = deps;
    this.timers = deps.timers || defaultTimers;
  }

  /**
   * 跑一次注册并排下一次。
   *
   * ⛔ `blocked` 之后**直接返回**：终端状态不自动重试（否则就是用户报的
   *    「每 30s 一条 409」，真机累计 25,855 条）。
   */
  async runOnce(): Promise<void> {
    if (!this.deps.isRunning()) return;
    if (this.state === 'blocked') return;
    this.clearTimer();
    try {
      await this.deps.register();
      this.attempts = 0;
      this.state = 'registered';
      this.blockedReason = null;
      this.lastRegisteredAt = this.nowIso();
      this.lastError = null;
      this.schedule(REGISTER_INTERVAL_MS);
    } catch (err) {
      const message = errorMessage(err).slice(0, 500);
      this.lastError = message;
      if (isInstanceConflictError(err)) {
        // ⚠️ **终态**：重试一万次结果一样。→ 一条日志 + 一个 UI 可读状态，
        //   把「该干什么」直接说清楚（用户在界面上点「重新连接」即可改绑）。
        this.state = 'blocked';
        this.blockedReason = message;
        this.deps.log('register-blocked', {
          error: message,
          httpStatus: err instanceof IssueAgentApiError ? err.status : null,
          instanceId: this.deps.instanceId,
          retriesStopped: true,
          hint: '这台机器已绑定到另一个账号（同一 DAO 内）—— 需要「重新连接」（force 重新配对）以改绑到当前账号；本机不再自动重试。',
        });
        return;
      }
      this.attempts += 1;
      this.state = 'retrying';
      const retryInMs = backoffDelay(this.attempts, REGISTER_RETRY_BASE_MS, REGISTER_RETRY_MAX_MS);
      this.deps.log('register-failed', { error: message, attempt: this.attempts, retryInMs });
      this.schedule(retryInMs);
    }
  }

  /** 停循环（编排器 `stop()` 调；**不**改状态 —— 快照仍可读）。 */
  stop(): void {
    this.clearTimer();
  }

  snapshot(): RegistrationSnapshot {
    return {
      state: this.state,
      blockedReason: this.blockedReason,
      attempts: this.attempts,
      nextRegistrationAt: this.nextRegistrationAt,
      lastRegisteredAt: this.lastRegisteredAt,
      lastError: this.lastError,
    };
  }

  private nowIso(): string {
    return this.deps.now().toISOString();
  }

  private schedule(delayMs: number): void {
    if (!this.deps.isRunning()) return;
    this.clearTimer();
    this.nextRegistrationAt = new Date(this.deps.now().getTime() + delayMs).toISOString();
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.runOnce();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.nextRegistrationAt = null;
  }
}
