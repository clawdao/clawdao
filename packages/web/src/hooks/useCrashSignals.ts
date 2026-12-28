/**
 * `useCrashSignals` —— v1.0.34 / plan 083 / W6-1 的**接线**。
 *
 * ⭐ 这个 hook 只做三件事：
 *   ① 装**全局**异常监听（E3：`window.onerror` / `window.onunhandledrejection`）
 *   ② 轮询**本地服务状态**（E5：sidecar 异常退出）
 *   ③ 刷新 bundle 里的**应用信息**（版本 / 平台 / 端口）
 *
 * ⚠️ **不阻塞主流程**：所有采集都是 `void`（fire-and-forget），
 *   且采集器内部失败只 `console.warn`。
 *
 * ⚠️ **不在渲染热路径调用**：本 hook 只在**挂载时**装监听 + 起定时器。
 *
 * @module hooks/useCrashSignals
 */
import { useEffect } from 'react';

import { setCrashAppInfo, setCrashReportMode } from '../services/telemetry/crashCollector';
import { reportCrashSignal } from '../services/telemetry/crashSignalReporter';
import { installCrashContextTracker } from '../services/telemetry/crashContext';
import { invoke, isNativeUnavailableResult } from '../services/tauri';
import { useAppSelector } from '../store/hooks';

/** E5 轮询间隔（30s）。 */
export const CRASH_STATUS_POLL_MS = 30_000;
/** 连续几次「不是 running」才算异常（避免一次瞬时抖动就报）。 */
export const CRASH_STATUS_STRIKES = 3;

/**
 * E5 判据（**纯函数**，plan 090 W3）—— 输入一次轮询结果 + 当前 strikes，
 * 输出「新的 strikes」与「要不要上报（及文案）」。
 *
 * ⭐⭐⭐ **503 契约形状 ≠ sidecar 挂了**。
 *
 * `gateway_get_status` 是 native-only 命令（`commands/native-only.ts`）⇒
 * 浏览器形态下 gateway 必然回 **503**，而 `webInvoke()` 会把它变成
 * `{webMode:true, available:false, error:…}`（仓内**契约**，由
 * `webModeNoSentinel.test.ts` 的 G3 逐字钉死 —— 不是内部控制流哨兵）。
 *
 * 旧实现把它当业务数据读 ⇒ `status.status` 恒 `undefined` ⇒ 每 30s 记一个
 * strike ⇒ **每 90 秒报一条「sidecar 异常退出」假警报**。
 * 2026-11-05 实测时间戳：页面 `00:46:30` 挂载，E5 在 `00:48:00` 到
 * —— 正好 3 × 30s。⭐ 而那条 503 **就是 sidecar 自己回的**：用它判
 * 「sidecar 死了」必假。
 *
 * ⇒ 契约形状 ⇒ **跳过且不动 strikes**（它既不是 running，也不是故障）。
 */
export function classifyGatewayStatus(
  status: unknown,
  strikes: number,
): { strikes: number; report: string | null } {
  if (isNativeUnavailableResult(status)) return { strikes, report: null };

  const rec = (status && typeof status === 'object' ? status : {}) as {
    status?: unknown;
    error?: unknown;
  };
  const state = String(rec.status ?? '');
  if (state === 'running') return { strikes: 0, report: null };

  const next = strikes + 1;
  // ⭐ 判据：连续 3 次不是 running ⇒ 记一条 E5。
  //   ⚠️ `status === 'error'` 时**立刻**记（那是真崩了，不用等 3 次）。
  if (state === 'error' || next >= CRASH_STATUS_STRIKES) {
    const message =
      typeof rec.error === 'string' && rec.error
        ? rec.error
        : `sidecar 状态异常：${state || 'unknown'}`;
    return { strikes: 0, report: message };
  }
  return { strikes: next, report: null };
}

/**
 * ⭐ 真实架构（`arm64` / `x86_64` / `unknown`）。
 *
 * ⚠️ v1.0.35 / plan 131 —— 旧实现把 **整条 userAgent** 塞进了 `app.arch`
 *   （报告里能看到 `"arch": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) …"`）
 *   ⇒ 字段名与内容对不上 ⇒ 排查时以为拿到的是架构，其实是 UA。
 *   ⇒ UA 归位到 `app.userAgent`，`app.arch` 只放架构。
 */
export function detectRuntimeArch(userAgent: string): string {
  const ua = String(userAgent ?? '').toLowerCase();
  if (!ua) return 'unknown';
  if (/arm64|aarch64|armv8/.test(ua)) return 'arm64';
  if (/wow64/.test(ua) && /arm64|aarch64/.test(ua)) return 'arm64';
  if (/x86_64|x64|amd64|win64|wow64/.test(ua)) return 'x86_64';
  if (/intel/.test(ua)) return 'x86_64';
  if (/arm/.test(ua)) return 'arm';
  return 'unknown';
}

/** 读应用信息（版本走**原生 IPC** —— 见 `services/tauri.ts` 的注释）。 */
async function refreshAppInfo(): Promise<void> {
  const platform = typeof navigator !== 'undefined' ? navigator.platform : 'unknown';
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const isDev = Boolean(import.meta.env?.DEV);
  setCrashAppInfo({
    platform: String(platform ?? 'unknown'),
    // ⭐ v1.0.35 —— `arch` 归位；UA 单独放 `userAgent`。
    arch: detectRuntimeArch(userAgent),
    userAgent: String(userAgent ?? 'unknown').slice(0, 200),
    locale: typeof navigator !== 'undefined' ? String(navigator.language ?? '') : '',
    timezone: (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
      } catch {
        return '';
      }
    })(),
    screen:
      typeof screen !== 'undefined' && screen.width
        ? { width: screen.width, height: screen.height }
        : undefined,
    viewport:
      typeof window !== 'undefined' && window.innerWidth
        ? { width: window.innerWidth, height: window.innerHeight }
        : undefined,
    isDev,
  });
  try {
    const { invokeNative } = await import('../services/tauri');
    const version = await invokeNative<string>('get_app_version');
    setCrashAppInfo({ version: String(version ?? 'unknown') });
  } catch {
    // 拿不到版本**不是**故障（老桌面端可能没这条命令）⇒ 保持 unknown。
  }
  try {
    const { invoke } = await import('../services/tauri');
    const status = await invoke<{ port?: number }>('gateway_status');
    setCrashAppInfo({ gatewayPort: Number(status?.port ?? 0) });
  } catch {
    // sidecar 没起来 ⇒ 端口保持 0（这本身就是 E5 要报的信号）。
  }
}

/**
 * 装上崩溃信号监听。
 *
 * @param enabled 是否启用（默认 true）—— 开关是 `off` 时采集器自己会短路。
 */
export function useCrashSignals(enabled = true): void {
  // ⭐ 三档开关（plan 083 §2 W5）：`off` ⇒ 采集器自己短路（连 bundle 都不构建）。
  const crashMode = useAppSelector(
    (state) => state.settings?.settings?.telemetry?.crashReport ?? 'local',
  );

  useEffect(() => {
    setCrashReportMode(crashMode);
  }, [crashMode]);

  useEffect(() => {
    if (!enabled) return undefined;
    void refreshAppInfo();

    // ⭐ v1.0.35 / plan 131 —— 装「操作位置」采集器（视图 / origin /
    //   最近操作 / 打开中的弹窗 / 最近日志）。**幂等**，重复挂载只装一次。
    const uninstallContext = installCrashContextTracker();

    // ── E3：未捕获异常 / Promise 拒绝 ────────────────────────────────
    const onError = (event: ErrorEvent) => {
      const error = event.error as Error | undefined;
      void reportCrashSignal('E3', {
        name: error?.name ?? 'Error',
        message: error?.message ?? event.message ?? 'unknown',
        stack: error?.stack ?? '',
        // ⭐ v1.0.35 —— 来源 + 行列号（`window.onerror` 独有 ⇒ 常常是**唯一**的位置线索）。
        source: 'window.onerror',
        ...(event.filename ? { filename: event.filename } : {}),
        ...(typeof event.lineno === 'number' ? { lineno: event.lineno } : {}),
        ...(typeof event.colno === 'number' ? { colno: event.colno } : {}),
      });
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason as unknown;
      const error = reason instanceof Error ? reason : undefined;
      // ⭐ v1.0.35 —— **拒绝原因的形态**（第一手证据）。
      //   Tauri 的 ACL 拒绝抛的是**字符串** ⇒ 没有栈 ⇒ 旧报告里
      //   `stackTop` 是空的 ⇒ 只能看到一句 message，看不出「这是个字符串拒绝」。
      const reasonKind =
        error !== undefined
          ? 'Error'
          : reason === null
            ? 'null'
            : reason === undefined
              ? 'undefined'
              : typeof reason === 'object'
                ? 'object'
                : typeof reason;
      void reportCrashSignal('E3', {
        name: error?.name ?? 'UnhandledRejection',
        message: error?.message ?? String(reason ?? 'unknown'),
        stack: error?.stack ?? '',
        source: 'unhandledrejection',
        reasonKind,
        // ⭐ 非 Error 时把原因原文带上（脱敏 + 截断在 bundle 层做）。
        ...(error === undefined && reason !== undefined
          ? { rawReason: typeof reason === 'string' ? reason : safeStringify(reason) }
          : {}),
      });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);

    // ── E5：本地服务异常退出 ─────────────────────────────────────────
    let strikes = 0;
    let timer: ReturnType<typeof setInterval> | null = null;
    const poll = async () => {
      try {
        const status = await invoke<unknown>('gateway_get_status');
        // ⭐ 判据抽成**纯函数**（`classifyGatewayStatus`）—— 这样「契约形状
        //   不算故障」这条能被单测直接钉住，不用靠 90 秒的假定时器去碰运气。
        const verdict = classifyGatewayStatus(status, strikes);
        strikes = verdict.strikes;
        if (verdict.report) {
          void reportCrashSignal('E5', {
            name: 'GatewayStatusError',
            message: verdict.report,
            stack: '',
            source: 'gateway-status-poll',
          });
        }
      } catch {
        // 问不到状态**不等于**服务挂了（可能是命令不存在）⇒ 不记。
      }
    };
    timer = setInterval(() => { void poll(); }, CRASH_STATUS_POLL_MS);

    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      if (timer) clearInterval(timer);
      uninstallContext();
    };
  }, [enabled]);
}

/** ⭐ 安全序列化（对象拒绝原因 ⇒ 字符串，绝不抛）。 */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return '[unserializable]';
  }
}

export default useCrashSignals;
