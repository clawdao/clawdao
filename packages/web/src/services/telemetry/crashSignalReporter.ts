/**
 * services/telemetry/crashSignalReporter.ts —— v1.0.34 / plan 083 / W3
 *
 * 「采集 ⇒ 落盘 ⇒（该弹时）弹通知条」的**编排层**。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────
 *   `crashCollector` 负责「判据 + 落盘 + 去重」，
 *   但它**不该**知道 React / 通知条的存在（纯逻辑，好测）。
 *   ⇒ 这一层把两件事缝起来：**唯一**的缝 ⇒ 不会出现「有的路径弹、有的不弹」。
 *
 * ⭐ **落盘不受通知去重影响**：24h 指纹去重只压「弹」，不压「落」
 *   （plan 083 §2 W3 的原话：「落盘不去重」）。
 *
 * @module services/telemetry/crashSignalReporter
 */
import {
  collectCrash,
  type CrashReportMode,
} from './crashCollector';
import { showCrashNotice } from './crashNotice';
import { getCrashContext } from './crashContext';
import type { CrashBundleInput } from './crashBundle';
import type { CrashSignal } from './crashSignals';

/** 采集的附加信息（与 `collectCrash` 同款）。 */
export type CrashExtra = {
  busTypeCounts?: Record<string, number>;
  turn?: CrashBundleInput['turn'];
  approval?: CrashBundleInput['approval'];
  /**
   * ⭐ v1.0.35 / plan 131 —— 操作位置。
   * **不给就自动取** `getCrashContext()` ⇒ 调用方不必各写一遍。
   */
  context?: CrashBundleInput['context'];
};

/**
 * ⭐ **报告一个崩溃信号**（落盘 + 必要时弹通知条）。
 *
 * ⚠️ **绝不抛**：采集路径失败**不能**搞挂业务（plan 083 §3 B1「不打扰」）。
 */
export async function reportCrashSignal(
  signal: CrashSignal,
  error?: CrashBundleInput['error'],
  extra?: CrashExtra,
): Promise<void> {
  try {
    // ⭐ v1.0.35 —— 自动带上「操作位置」：视图 / 路由 / origin /
    //   最近操作 / 打开中的弹窗 / 最近日志 / bus 事件分布。
    //   ⚠️ 采集失败**不许**影响崩溃上报 ⇒ 整个取快照的动作包在 try 里。
    let context = extra?.context;
    if (!context) {
      try {
        context = getCrashContext();
      } catch {
        context = undefined;
      }
    }
    const result = await collectCrash(signal, error, {
      ...(extra ?? {}),
      ...(context ? { context } : {}),
    });
    if (result?.shouldNotify) {
      showCrashNotice(result.bundle);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[crash] 采集失败:', err);
  }
}

/** 重导出开关类型（供接线方单点引用，避免各处写字符串字面量）。 */
export type { CrashReportMode };
