/**
 * commands/telemetry.ts —— 遥测相关 sidecar 命令（plan 099 / Phase 1）
 *
 * 前端设置页用：状态、立即上报、开关、登录态、重置匿名身份。
 *
 * ⚠️ 命令参数 camelCase（与 Tauri v2 规则一致）。
 *
 * @module server/commands/telemetry
 */
import { loadIdentity, resetIdentity } from '../telemetry/identity';
import {
  TELEMETRY_CONSENT_VERSION,
  hasTelemetryConsent,
  loadTelemetrySettings,
  setTelemetryAccount,
  setTelemetryConsent,
  setTelemetryOptIn,
} from '../telemetry/settings';
import { flushTelemetryNow, getTelemetryUploader } from '../telemetry/uploader';

/** `telemetry_status` —— 给设置页展示。 */
export async function telemetryStatus(): Promise<Record<string, unknown>> {
  const uploader = getTelemetryUploader();
  if (uploader) return uploader.status();
  const identity = loadIdentity();
  const settings = loadTelemetrySettings();
  return {
    clientId: identity.clientId,
    alias: identity.alias,
    hasToken: Boolean(identity.ingestToken),
    uxOptIn: settings.uxOptIn,
    crashOptIn: settings.crashOptIn,
    linked: settings.linked,
    ...consentFields(settings),
    lastFlushAt: null,
    lastError: null,
  };
}

/**
 * 同意状态字段（`telemetry_status` 返回给前端）。
 *
 * ⭐ 2026-12-13 十五次批注：前端**不再有首启同意弹窗**（协议全文在「关于」里，
 *   安装使用即视为同意协议）⇒ `consentRequired` 只剩「信息性」含义
 *   （从未决定 / 政策版本落后），前端不再据此弹窗。
 *   遥测的放行仍只看 `hasConsent`（= `consentVersion >= 当前版本`）。
 *   ⚠️ 设置页开关打开时会顺手把 `consentVersion` 补齐（见 `settings.ts#setTelemetryOptIn`）
 *   ⇒ 用户主动 opt-in 本身就是一次「对当时版本同意」。
 */
function consentFields(settings: ReturnType<typeof loadTelemetrySettings>) {
  return {
    consentVersion: settings.consentVersion,
    consentDecidedAt: settings.consentDecidedAt,
    consentVersionRequired: TELEMETRY_CONSENT_VERSION,
    hasConsent: hasTelemetryConsent(settings),
    consentRequired: settings.consentDecidedAt === null
      || settings.consentVersion < TELEMETRY_CONSENT_VERSION,
  };
}

/**
 * `telemetry_set_consent` —— **对政策文本的同意与否**（带版本号；一次写入即同时打开两类开关）。
 *
 * ⚠️ 2026-12-13 十五次批注后，**前端界面已不再调用它**（没有首启弹窗了）；
 *   保留是为了：① 设置页/未来「政策改版要求重新确认」的流程；② 自动化与技术支持脚本。
 *   与 `telemetry_set_opt_in` 不是重复机制：那条是**类别开关**，这条是**政策同意**。
 */
export async function telemetrySetConsent(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (typeof args.accepted !== 'boolean') {
    throw new Error('telemetry_set_consent: `accepted` 必须是 boolean');
  }
  const next = setTelemetryConsent({ accepted: args.accepted });
  return { ...next, ...consentFields(next) };
}

/** `telemetry_flush` —— 立即上报一次。 */
export async function telemetryFlush(): Promise<Record<string, unknown>> {
  return { ...(await flushTelemetryNow()) };
}

/** `telemetry_set_opt_in` —— 开关（关掉后不再采集/上传）。 */
export async function telemetrySetOptIn(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const next = setTelemetryOptIn({
    ...(typeof args.uxOptIn === 'boolean' ? { uxOptIn: args.uxOptIn } : {}),
    ...(typeof args.crashOptIn === 'boolean' ? { crashOptIn: args.crashOptIn } : {}),
  });
  return next as unknown as Record<string, unknown>;
}

/** `telemetry_set_account` —— 登录态（决定 10/30 分钟节奏）。 */
export async function telemetrySetAccountCmd(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return setTelemetryAccount(Boolean(args.linked)) as unknown as Record<string, unknown>;
}

/** `telemetry_reset_identity` —— 生成新 clientId（旧数据不再关联）。 */
export async function telemetryResetIdentity(): Promise<Record<string, unknown>> {
  const next = resetIdentity();
  return { clientId: next.clientId, alias: next.alias, createdAt: next.createdAt };
}
