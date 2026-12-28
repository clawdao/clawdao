/**
 * telemetry/settings.ts —— 遥测开关 + **同意记录**（plan 099 / Phase 1；v1.0.39 P0-3）
 *
 * ⭐⭐ v1.0.39 / P0-3 —— **默认值从「开启」改成「关闭」（opt-in）**。
 *
 * 改造前：`uxOptIn: true` / `crashOptIn: true` ⇒ 用户一装就被上报，而「首启披露」
 * 只有一条可忽略的横幅（plan 164）⇒ 合规上是**默认上报 + 事后告知**，
 * 属于《个人信息保护法》第 13/14 条里最容易被质疑的一种。
 *
 * 改造后（本文件）：
 *   1. **默认全关**（未同意 = 不上报）；
 *   2. 同意记录与开关**存在同一个文件里**（`~/.clawdao/telemetry/settings.json`）
 *      —— 不新造第二套存储（coding-standards §10 单一机制）；
 *   3. 同意**带版本号**（`consentVersion`）⇒ 隐私政策改版时只需把
 *      `TELEMETRY_CONSENT_VERSION` +1，下次启动就会重新征求同意。
 *
 * ## 三个字段的语义（别混）
 *
 * | 字段 | 含义 | 谁写 |
 * |---|---|---|
 * | `consentVersion` | 用户**已同意**的政策版本号；`0` = 未同意 / 已撤回 | 首启弹窗、设置页「同意并开启」 |
 * | `consentDecidedAt` | **上次做出决定**（同意或拒绝都写）的时间 | 同上 |
 * | `uxOptIn` / `crashOptIn` | 具体采集类别开关 | 设置页开关 |
 *
 * ⇒ 「已决定过」≠「已同意」：`consentDecidedAt` 非空而 `consentVersion === 0` 表示
 *   「用户明确拒绝过」⇒ 首启弹窗**不要**再弹（否则就是死循环骚扰）。
 *   重新同意只能由用户在设置页主动打开开关。
 *
 * @module server/telemetry/settings
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import { getClawdaoConfigHome } from '../paths';

/**
 * 当前隐私政策 / 用户协议版本号。
 *
 * ⚠️ 与 `docs/legal/privacy-policy.md` 的 frontmatter `policyVersion` **必须一致**；
 *   改法律文本 ⇒ 这里 +1 ⇒ 下次启动重新征求同意（见 `hasTelemetryConsent`）。
 */
export const TELEMETRY_CONSENT_VERSION = 1;

export interface TelemetrySettings {
  schemaVersion: 1;
  uxOptIn: boolean;
  crashOptIn: boolean;
  /** 是否已登录（只决定上报节奏，不影响服务端用户关联）。 */
  linked: boolean;
  /** 用户已同意的政策版本；`0` = 未同意 / 已撤回。 */
  consentVersion: number;
  /** 上次做出同意/拒绝决定的时间（ISO8601）；`null` = 从未决定过 ⇒ 该弹首启弹窗。 */
  consentDecidedAt: string | null;
}

/** ⭐ 默认值 = **全部关闭**（opt-in）。未同意时一条都不上报。 */
export const DEFAULT_TELEMETRY_SETTINGS: TelemetrySettings = Object.freeze({
  schemaVersion: 1 as const,
  uxOptIn: false,
  crashOptIn: false,
  linked: false,
  consentVersion: 0,
  consentDecidedAt: null,
});

export function settingsPath(): string {
  return join(getClawdaoConfigHome(), 'telemetry', 'settings.json');
}

function normalize(value: unknown): TelemetrySettings {
  const rec = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const consentVersion = Number(rec.consentVersion);
  const decidedAt = typeof rec.consentDecidedAt === 'string' && rec.consentDecidedAt
    ? rec.consentDecidedAt
    : null;
  return {
    schemaVersion: 1,
    // ⭐ 缺字段 ⇒ **false**（未开启）。老文件里显式的 `true` 仍然保留 ——
    //   但那种老文件**没有** `consentVersion` ⇒ 上传门禁照样拦（见 hasTelemetryConsent）。
    uxOptIn: rec.uxOptIn === undefined ? false : Boolean(rec.uxOptIn),
    crashOptIn: rec.crashOptIn === undefined ? false : Boolean(rec.crashOptIn),
    linked: Boolean(rec.linked),
    consentVersion: Number.isFinite(consentVersion) ? Math.max(0, Math.trunc(consentVersion)) : 0,
    consentDecidedAt: decidedAt,
  };
}

export function loadTelemetrySettings(): TelemetrySettings {
  try {
    const file = settingsPath();
    if (existsSync(file)) return normalize(JSON.parse(readFileSync(file, 'utf-8')));
  } catch {
    // 损坏 ⇒ 默认值
  }
  return { ...DEFAULT_TELEMETRY_SETTINGS };
}

export function saveTelemetrySettings(next: Partial<TelemetrySettings>): TelemetrySettings {
  const merged = normalize({ ...loadTelemetrySettings(), ...next });
  mkdirSync(join(getClawdaoConfigHome(), 'telemetry'), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(merged, null, 2), { mode: 0o600 });
  return merged;
}

/**
 * 是否具备**有效同意** —— 上传门禁的唯一判据。
 *
 * ⚠️ 只检查 `uxOptIn` 是不够的：老版本用户的 `settings.json` 里写着 `uxOptIn: true`
 *   （那时是默认值），但他们**从未被真正询问过**（只有一条可忽略的横幅）。
 *   ⇒ 必须同时要求 `consentVersion >= TELEMETRY_CONSENT_VERSION`。
 */
export function hasTelemetryConsent(settings: TelemetrySettings = loadTelemetrySettings()): boolean {
  return settings.consentVersion >= TELEMETRY_CONSENT_VERSION;
}

/**
 * 记录用户的同意/拒绝决定。
 *
 * - `accepted = true` ⇒ 记下政策版本 + 打开两个类别开关；
 * - `accepted = false` ⇒ 版本归零 + 关掉两个开关（**撤回即停止上报**），
 *   但保留 `consentDecidedAt` ⇒ 首启弹窗不再重复打扰。
 */
export function setTelemetryConsent(input: { accepted: boolean; decidedAt?: string }): TelemetrySettings {
  const decidedAt = input.decidedAt || new Date().toISOString();
  return saveTelemetrySettings(input.accepted
    ? {
      consentVersion: TELEMETRY_CONSENT_VERSION,
      consentDecidedAt: decidedAt,
      uxOptIn: true,
      crashOptIn: true,
    }
    : {
      consentVersion: 0,
      consentDecidedAt: decidedAt,
      uxOptIn: false,
      crashOptIn: false,
    });
}

/**
 * 设置页开关。
 *
 * ⭐ 打开「功能使用统计」本身就是一次**同意动作**（用户在看得到隐私说明的页面主动开启）
 *   ⇒ 同时把 `consentVersion` 补齐，否则会出现「开关是开的、但门禁拦着」这种
 *   自相矛盾的状态（用户会以为坏了）。
 * ⭐ 关掉「功能使用统计」= **撤回同意**。
 */
export function setTelemetryOptIn(input: { uxOptIn?: boolean; crashOptIn?: boolean }): TelemetrySettings {
  const patch: Partial<TelemetrySettings> = {
    ...(input.uxOptIn === undefined ? {} : { uxOptIn: Boolean(input.uxOptIn) }),
    ...(input.crashOptIn === undefined ? {} : { crashOptIn: Boolean(input.crashOptIn) }),
  };
  if (input.uxOptIn === true) {
    patch.consentVersion = TELEMETRY_CONSENT_VERSION;
    patch.consentDecidedAt = new Date().toISOString();
  } else if (input.uxOptIn === false) {
    patch.consentVersion = 0;
    patch.consentDecidedAt = new Date().toISOString();
  }
  return saveTelemetrySettings(patch);
}

export function setTelemetryAccount(linked: boolean): TelemetrySettings {
  return saveTelemetrySettings({ linked: Boolean(linked) });
}
