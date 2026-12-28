/**
 * services/telemetry/crashCollector.ts —— v1.0.34 / plan 083 / W4
 *
 * 采集器：**判据 → bundle → 落盘**（不新建存储）。
 *
 * ── 落盘口径（plan 083 §2 W4）──────────────────────────────────────────
 *   采集 ⇒ `audit_record`（sidecar 的**唯一**审计写入口）
 *        ⇒ `~/.clawdao/audit/YYYY-MM-DD.jsonl`（已有轮转 / 30 天保留）
 *        ⇒ AuditLogTab **已经能看**（零新增 UI）
 *   ⚠️ **不许**新增第 5 个存储（不许再写 localStorage、不许新 JSONL、不许新表）。
 *
 * ── 三档开关（plan 083 §2 W5）──────────────────────────────────────────
 *   `off`   ⇒ **真的什么都不做**（连 bundle 都不构建 ⇒ 不是「采集了但不上报」）
 *   `local` ⇒ 采集 + 落盘 + （未来的）通知条；**不自动上报**（默认）
 *   `auto`  ⇒ 在 local 之上，high/critical 允许自动上报（出口见 crashReporter）
 *
 * @module services/telemetry/crashCollector
 */
import {
  buildCrashBundle,
  type CrashAppInfo,
  type CrashBundle,
  type CrashBundleInput,
} from './crashBundle';
import type { CrashSignal } from './crashSignals';

/** 三档开关。 */
export type CrashReportMode = 'off' | 'local' | 'auto';

/** 默认档：`local`（收集但不上报 —— plan 083 §5 P-1 的建议值）。 */
export const DEFAULT_CRASH_REPORT_MODE: CrashReportMode = 'local';

/** 同一指纹的**通知**去重窗口（24 小时）。 */
export const CRASH_TOAST_DEDUP_MS = 24 * 60 * 60 * 1000;
/** 同一信号每小时的落盘上限（超过就只记一条 suppressed）。 */
export const CRASH_SIGNAL_HOURLY_CAP = 20;

/** 送到底层的写入口（测试可注入 ⇒ 不用 mock 整个 tauri 模块）。 */
export type CrashSender = (bundle: CrashBundle) => Promise<void>;

/** bundle 构建器（测试可注入 ⇒ 可以断言「压根没采集」）。 */
export type CrashBundleBuilder = (input: CrashBundleInput) => CrashBundle;

/**
 * 默认送出口：走 sidecar 的 `audit_record` 命令。
 *
 * ⭐ 与 061 的 `behavior.ts` **同款**（写穿、失败不抛、绝不搞挂业务）。
 */
const defaultSender: CrashSender = async (bundle) => {
  const { invoke } = await import('../tauri');
  await invoke('audit_record', {
    kind: 'client_error',
    target: bundle.signal,
    status: 'crashed',
    actor: 'webview',
    payload: bundle,
  });
};

let sender: CrashSender = defaultSender;
let builder: CrashBundleBuilder = buildCrashBundle;

/** 测试钩子：替换送出口（传 `null` 恢复默认）。 */
export function _setCrashSenderForTests(next: CrashSender | null): void {
  sender = next ?? defaultSender;
}

/** 测试钩子：替换 bundle 构建器（传 `null` 恢复默认）。 */
export function _setCrashBundleBuilderForTests(next: CrashBundleBuilder | null): void {
  builder = next ?? buildCrashBundle;
}

let mode: CrashReportMode = DEFAULT_CRASH_REPORT_MODE;

/** 设置开关档位。 */
export function setCrashReportMode(next: CrashReportMode): void {
  mode = next;
}

/** 当前开关档位。 */
export function getCrashReportMode(): CrashReportMode {
  return mode;
}

/** 应用信息缓存（由接线方刷新；拿不到就用 `unknown`）。 */
let appInfo: CrashAppInfo = {
  version: 'unknown',
  platform: 'unknown',
  arch: 'unknown',
  isDev: false,
  gatewayPort: 0,
};

/** 刷新应用信息（接线方在启动时调一次）。 */
export function setCrashAppInfo(next: Partial<CrashAppInfo>): void {
  appInfo = { ...appInfo, ...next };
}

/** 当前应用信息（只读拷贝）。 */
export function getCrashAppInfo(): CrashAppInfo {
  return { ...appInfo };
}

/** 指纹 ⇒ 上次通知时刻（24h 去重）。 */
const lastNotifiedAt = new Map<string, number>();
/** 信号 ⇒ { 小时桶, 条数 }（每小时封顶）。 */
const hourlyCounters = new Map<string, { hour: number; count: number }>();

/** 一次采集的结果。 */
export interface CrashCollectResult {
  bundle: CrashBundle;
  /**
   * ⭐ 是不是该**弹通知条**（同一指纹 24h 内只有第一次为 true）。
   *
   * ⚠️ 落盘**不**受它影响（每次都落）—— 这是 plan 083 §2 W3 的原话：
   *   「同一 `fingerprint` ⇒ 24 小时内只弹一次；但**每天仍然落盘**」。
   */
  shouldNotify: boolean;
  /** 被封顶压掉了多少条。 */
  suppressed: number;
}

/**
 * ⭐ **采集入口**。
 *
 * @returns `null` ⇒ 开关是 `off`（**什么都没做**：没构建 bundle、没落盘）。
 */
export async function collectCrash(
  signal: CrashSignal,
  error?: CrashBundleInput['error'],
  extra?: {
    busTypeCounts?: Record<string, number>;
    turn?: CrashBundleInput['turn'];
    approval?: CrashBundleInput['approval'];
    /** v1.0.35 —— 操作位置（由 `crashSignalReporter` 自动注入）。 */
    context?: CrashBundleInput['context'];
  },
): Promise<CrashCollectResult | null> {
  // ⭐ G5：`off` 必须在**构建 bundle 之前**就返回
  //   ⇒ 「采集」这件事压根没发生（不是「采集了但没落盘」）。
  if (mode === 'off') return null;

  const bundle = builder({
    signal,
    app: appInfo,
    ...(error ? { error } : {}),
    ...(extra?.busTypeCounts ? { busTypeCounts: extra.busTypeCounts } : {}),
    ...(extra?.turn ? { turn: extra.turn } : {}),
    ...(extra?.approval ? { approval: extra.approval } : {}),
    ...(extra?.context ? { context: extra.context } : {}),
  });

  // ⭐ 每小时封顶（plan 083 §4 R-6）：超了只记一条 suppressed，不刷屏。
  const hour = Math.floor(Date.now() / 3_600_000);
  const counter = hourlyCounters.get(signal);
  const count = counter && counter.hour === hour ? counter.count + 1 : 1;
  hourlyCounters.set(signal, { hour, count });
  if (count > CRASH_SIGNAL_HOURLY_CAP) {
    return { bundle, shouldNotify: false, suppressed: count - CRASH_SIGNAL_HOURLY_CAP };
  }

  // ⭐ 24h 指纹去重（**只影响通知**，不影响落盘）。
  const now = Date.now();
  const last = lastNotifiedAt.get(bundle.fingerprint) ?? 0;
  const shouldNotify = now - last >= CRASH_TOAST_DEDUP_MS;
  if (shouldNotify) lastNotifiedAt.set(bundle.fingerprint, now);

  try {
    await sender(bundle);
  } catch (err) {
    // ⭐ 失败**不抛**（采集不该搞挂业务）—— 只留一行 warn。
    // eslint-disable-next-line no-console
    console.warn('[crash] audit_record failed:', err);
  }

  return { bundle, shouldNotify, suppressed: 0 };
}

/** 测试 seam：清空去重表与计数器。 */
export function _resetCrashCollectorForTests(): void {
  lastNotifiedAt.clear();
  hourlyCounters.clear();
  mode = DEFAULT_CRASH_REPORT_MODE;
  appInfo = { version: 'unknown', platform: 'unknown', arch: 'unknown', isDev: false, gatewayPort: 0 };
  _setCrashSenderForTests(null);
  _setCrashBundleBuilderForTests(null);
}
