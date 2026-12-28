/**
 * src/stall-watchdog.ts — v1.0.33 / plan 074 W4：停滞看门狗
 *
 * ## 它解决什么
 *
 * 用户实测的「29 步后莫名停止」里有一类是**模型还在想、只是慢**：
 * 侧写这边回合还挂着，但**既没有输出、也没有报错** ⇒ 前端只有一个
 * 静止的「思考中」气泡 ⇒ 用户不知道是该等还是该点停止。
 *
 * ## ⭐ 铁律：**只告警，绝不 abort**
 *
 * 深度思考本来就慢（长上下文 + reasoning 模型动辄 3~10 分钟）。
 * 打断它会**毁掉整个长回合**（几十步的工具调用白跑）。
 * ⇒ 看门狗只发一个 `session.stalled` 事件，**不碰 abort**。
 *
 * ## 计时口径
 *
 * - **回合开始**（`beginTurn`）：重置计时。
 * - **任何输出**（`noteOutput`）：重置计时（模型还活着 ⇒ 不是停滞）。
 * - **超过阈值没有任何输出** ⇒ 停滞告警。
 * - 告警后**每 `reAlertEveryMs` 重复一次**（默认 = 阈值），
 *   方便用户看到「已经等了 3 分钟 / 6 分钟」。
 *
 * ## 为什么单独成模块
 *
 * 它是**纯状态机**（时间由外部注入）⇒ 可单测、可复现，
 * 不用起 sidecar、不用真等 3 分钟。
 */

/** 默认阈值：3 分钟无任何输出即告警。 */
export const DEFAULT_STALL_THRESHOLD_MS = 3 * 60 * 1000;

export interface StallAlert {
  sessionKey: string;
  /** 距「最后一次输出」过去了多少毫秒（**不含**系统休眠的时间）。 */
  waitedMs: number;
  /** 距「回合开始」过去了多少毫秒（**不含**系统休眠的时间）。 */
  turnElapsedMs: number;
  /** 这是第几次告警（1 起）。 */
  alertCount: number;
  /** 本回合内检测到的系统休眠累计时长。 */
  suspendedMs: number;
}

interface StallEntry {
  /** 回合开始时刻。 */
  turnStartedAt: number;
  /** 最后一次有输出的时刻。 */
  lastOutputAt: number;
  /** 上次告警时刻（没告警过 = null）。 */
  lastAlertAt: number | null;
  /** 已告警次数。 */
  alertCount: number;
  /** 本回合内被判定为「系统休眠」的累计时长。 */
  suspendedMs: number;
}

/** 两次检查之间的间隔超过这个值 ⇒ 判定进程被挂起过（机器睡了）。 */
export const DEFAULT_SUSPEND_JUMP_MS = 120_000;

export interface StallWatchdogOptions {
  /** 超过多少毫秒没有任何输出就算停滞（默认 3 分钟）。 */
  thresholdMs?: number;
  /** 告警后的重复间隔（默认 = thresholdMs）。 */
  reAlertEveryMs?: number;
  /** 两次检查间隔超过多少毫秒算「系统休眠」（默认 2 分钟）。 */
  suspendJumpMs?: number;
  /** 检测到系统休眠时的回调（日志 / 上报用）。 */
  onSuspend?: (info: { jumpMs: number; affectedTurns: number }) => void;
}

export class StallWatchdog {
  private readonly thresholdMs: number;
  private readonly reAlertEveryMs: number;
  private readonly suspendJumpMs: number;
  private readonly onSuspend?: StallWatchdogOptions['onSuspend'];
  private readonly entries = new Map<string, StallEntry>();

  constructor(options: StallWatchdogOptions = {}) {
    this.thresholdMs = options.thresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
    this.reAlertEveryMs = options.reAlertEveryMs ?? this.thresholdMs;
    this.suspendJumpMs = options.suspendJumpMs ?? DEFAULT_SUSPEND_JUMP_MS;
    this.onSuspend = options.onSuspend;
  }

  /** 回合开始（重置计时）。 */
  beginTurn(sessionKey: string, now: number): void {
    this.entries.set(sessionKey, {
      turnStartedAt: now,
      lastOutputAt: now,
      lastAlertAt: null,
      alertCount: 0,
      suspendedMs: 0,
    });
  }

  /** 有输出 ⇒ 重置计时（保留告警计数，让 UI 能显示「第 N 次提醒」）。 */
  noteOutput(sessionKey: string, now: number): void {
    const e = this.entries.get(sessionKey);
    if (!e) return;
    e.lastOutputAt = now;
    // 输出恢复 ⇒ 之前的「停滞」结论作废 ⇒ 下次停滞要重新告警
    e.lastAlertAt = null;
    e.alertCount = 0;
  }

  /** 回合结束 ⇒ 忘掉这个会话（避免泄漏 + 避免下回合沿用旧计时）。 */
  endTurn(sessionKey: string): void {
    this.entries.delete(sessionKey);
  }

  /** 这个会话当前是否处于「有进行中的回合」状态。 */
  isTracking(sessionKey: string): boolean {
    return this.entries.has(sessionKey);
  }

  /**
   * 这个会话此刻是否算「停滞」。
   *
   * @param now 当前时刻（外部注入 ⇒ 可测）
   */
  isStalled(sessionKey: string, now: number): boolean {
    const e = this.entries.get(sessionKey);
    if (!e) return false;
    return now - e.lastOutputAt >= this.thresholdMs;
  }

  /**
   * 收集「此刻应该告警」的会话。
   *
   * ⚠️ 告警后会把 `lastAlertAt` 推进 ⇒ **同一个停滞周期只告警一次**
   * （重复告警要等 `reAlertEveryMs`）。
   *
   * ⭐ v1.0.39 / plan 189 —— **排除系统休眠的时间**。
   *   调用方传入上一次检查的时刻 `previousTickAt`；若两次检查之间隔了远超
   *   定时间隔的时间（⇒ 进程被挂起 = 机器睡了），就把这段空档从「已等待」里
   *   扣掉：计时基点整体后移。否则机器一觉醒来，所有在跑的回合都会被立刻
   *   判成「停滞」并补发一串误报（真机 2026-12-13：一次 5 小时 45 分的任务
   *   报了 3 次「回合卡死」，实际全程都在睡）。
   */
  collectDueAlerts(now: number, previousTickAt?: number): StallAlert[] {
    if (previousTickAt !== undefined) {
      const jump = now - previousTickAt;
      if (jump >= this.suspendJumpMs) {
        for (const e of this.entries.values()) {
          // 只扣「发生在最后一次输出之后」的空档 ⇒ 回合开始前 / 已有输出之前的
          // 休眠不影响本回合的停滞判定基点。
          if (e.lastOutputAt <= previousTickAt) e.lastOutputAt += jump;
          if (e.turnStartedAt <= previousTickAt) e.turnStartedAt += jump;
          if (e.lastAlertAt !== null && e.lastAlertAt <= previousTickAt) e.lastAlertAt += jump;
          e.suspendedMs += jump;
        }
        this.onSuspend?.({ jumpMs: jump, affectedTurns: this.entries.size });
      }
    }
    const out: StallAlert[] = [];
    for (const [sessionKey, e] of this.entries) {
      const waited = now - e.lastOutputAt;
      if (waited < this.thresholdMs) continue;
      if (e.lastAlertAt !== null && now - e.lastAlertAt < this.reAlertEveryMs) continue;
      e.lastAlertAt = now;
      e.alertCount += 1;
      out.push({
        sessionKey,
        waitedMs: waited,
        turnElapsedMs: now - e.turnStartedAt,
        alertCount: e.alertCount,
        suspendedMs: e.suspendedMs,
      });
    }
    return out;
  }

  /** 测试用：清空全部状态。 */
  reset(): void {
    this.entries.clear();
  }
}

/**
 * 从环境变量读阈值（毫秒）。`CLAWDAO_STALL_THRESHOLD_MS=0` ⇒ 关闭看门狗。
 *
 * 之所以支持 0（关闭）：深度思考很慢的用户可以自己关掉这个提示。
 */
export function readStallThresholdFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CLAWDAO_STALL_THRESHOLD_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return DEFAULT_STALL_THRESHOLD_MS;
}
