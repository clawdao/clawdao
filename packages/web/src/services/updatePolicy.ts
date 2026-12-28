/**
 * `services/updatePolicy.ts` —— **「这台设备现在该跑哪个版本？」的控制面查询**
 * （v1.0.37 / plan 161）。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 *
 * 现状（2026-11-29）：客户端只看 S3 的**根清单** ⇒ **官网还没发版，
 * 客户端就升级了**。
 *
 * ⇒ 新的链路是「**控制面 / 数据面分离**」：
 *
 * ```text
 * 客户端 ──问──▶ 控制面（ddn-hub）：「我这台设备现在该跑哪个版本？」
 *          ◀─答── action=update + 一个**已存在的 per-version 清单 URL**
 *          ──▶ 用这个 URL 查清单 ⇒ 插件原样下载 / 验签 / 安装
 * ```
 *
 * 控制面不可达 ⇒ 本模块返回 `null` ⇒ 客户端**回落根清单**
 * （= 上次全量推广的稳定版本）⇒ **稳定通道不受影响**。
 *
 * ── 铁律 ──────────────────────────────────────────────────────────────
 *
 * · **传输只走 `services/http/accountFetch`**（渲染层打官网的**唯一出口**，
 *   绕开 CORS 预检；守卫 `services/http/__tests__/noRawAccountFetch.test.ts` 盯着）。
 * · **永不抛错**：网络失败 / 非 2xx / body 解析失败 ⇒ 一律返回 `null`
 *   （含义 = 「拿不到控制面策略」⇒ 走根清单回落）。
 * · **版本号只从 `services/appVersion` 取**（唯一口径）。
 * · **CID 只从 `services/clientIdentity` 取**（唯一出口）。
 *
 * @module services/updatePolicy
 */

import { accountFetch } from './http/accountFetch';
import { getAccountBaseUrl } from './ddnHubConfig';
import { fetchAppVersion } from './appVersion';
import { getClientId } from './clientIdentity';
import { getUpdateSettings, type UpdateChannel } from './appUpdate';
import { invoke } from './tauri';

/** 产品键（控制面按产品分发策略）。 */
export const UPDATE_POLICY_PRODUCT_KEY = 'clawdao';

/**
 * 控制面给出的**更新策略**。
 *
 * ⚠️ `action = 'none'` 的含义是「**这台设备现在不用更新**」
 *   （官网没发版 / 灰度未命中 / 通道不匹配 / 平台被排除 / 版本太低）。
 *   ⚠️ **对用户不暴露灰度**：界面文案仍然是「已是最新版本」（plan 161 §5.4）。
 */
export interface UpdatePolicy {
  /** `update` = 有版本可升；`none` = 这台设备现在不用更新。 */
  action: 'update' | 'none';
  /** 裁决原因（`canary_hit` / `stable_hit` / `not_in_canary` / …）。 */
  reason: string;
  /** 目标版本（`action=update` 时有）。 */
  targetVersion?: string;
  /** ⭐ **已存在的 per-version 清单 URL**（`action=update` 时有）。 */
  manifestUrl?: string;
  /** 更新说明。 */
  notes?: string[];
  /** 发布时间（ISO 8601）。 */
  pubDate?: string;
  /** 裁决时使用的通道。 */
  channel: string;
  /** 灰度信息（放量比例 + 状态）。 */
  rollout?: { percent: number; state: string };
}

/** 平台 / 架构（`get_system_info` 的返回形状）。 */
interface SystemInfoLike {
  os?: string;
  arch?: string;
}

/**
 * ⭐ 一次更新检查该怎么走（**纯函数** ⇒ 可单测）。
 *
 * | 控制面说了什么 | 客户端怎么做 |
 * |---|---|
 * | `null`（拿不到策略 / 控制面不可达） | `check` —— **不传**清单 URL ⇒ Rust 走**根清单**回落 |
 * | `action = 'none'` | `gated` —— **不触发**插件检查，静默「已是最新版本」 |
 * | `action = 'update'` | `check` + **控制面给的**清单 URL |
 */
export type UpdateCheckPlan =
  | { kind: 'gated'; manifestUrl?: undefined }
  | { kind: 'check'; manifestUrl?: string };

/**
 * 由策略决定「这一轮检查怎么走」（**纯函数** ⇒ 可单测）。
 *
 * ⭐ 「拿不到策略 ⇒ 查根清单」是**回落**语义（稳定通道不受影响）；
 *   「策略说不用更新 ⇒ 不查」是**门**语义（官网没发版 / 灰度未命中）。
 */
export function planUpdateCheck(policy: UpdatePolicy | null): UpdateCheckPlan {
  if (policy && policy.action === 'none') {
    return { kind: 'gated' };
  }
  return { kind: 'check', manifestUrl: policy?.manifestUrl };
}

/**
 * 把 `get_system_info` 的 `{os, arch}` 归一成控制面要的
 * `platform=darwin|windows|linux` / `arch=aarch64|x86_64`。
 *
 * ⚠️ 渲染层**猜不出**真实架构（WKWebView 在 Apple Silicon 上也报
 *   `MacIntel`）⇒ 必须问 sidecar / Rust（它们知道真实架构，
 *   Rust 那条还考虑了 Rosetta）。
 */
export function normalizePlatformArch(info: SystemInfoLike | null | undefined): {
  platform: string;
  arch: string;
} {
  const os = String(info?.os ?? '').trim().toLowerCase();
  const arch = String(info?.arch ?? '').trim().toLowerCase();
  const platform = os === 'macos' || os === 'darwin' ? 'darwin' : os === 'windows' ? 'windows' : os === 'linux' ? 'linux' : '';
  const normalizedArch = arch === 'aarch64' || arch === 'arm64' ? 'aarch64' : arch === 'x86_64' || arch === 'x64' ? 'x86_64' : arch === 'x86' ? 'x86' : '';
  return { platform, arch: normalizedArch };
}

/** 拼控制面的查询 URL（**纯函数** ⇒ 可单测）。 */
export function buildResolveUrl(params: {
  baseUrl: string;
  clientId: string;
  currentVersion: string;
  channel: string;
  platform: string;
  arch: string;
}): string {
  const query = new URLSearchParams({
    productKey: UPDATE_POLICY_PRODUCT_KEY,
    clientId: params.clientId,
    currentVersion: params.currentVersion,
    channel: params.channel,
    platform: params.platform,
    arch: params.arch,
  });
  return `${params.baseUrl.replace(/\/+$/, '')}/api/v1/product/updates/resolve?${query.toString()}`;
}

/**
 * 从响应体里取出策略（**纯函数** ⇒ 可单测）。
 *
 * ⚠️ **两种形状都认**：
 *   · 裸对象（plan 161 §4.1 写的就是这个形状）；
 *   · ddn-hub 惯用的信封 `{ status: 0, data: {…} }`。
 *   ⇒ 服务端用哪种都不至于让客户端拿不到策略（拿不到 ⇒ 回落根清单，
 *     代价是「灰度对所有人生效」—— 能认两种就都别错）。
 */
export function parseUpdatePolicy(payload: unknown): UpdatePolicy | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const body = (
    root.action === undefined && root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root
  );
  const action = body.action === 'update' ? 'update' : body.action === 'none' ? 'none' : null;
  if (!action) return null;
  const rollout = body.rollout && typeof body.rollout === 'object'
    ? (body.rollout as Record<string, unknown>)
    : null;
  const policy: UpdatePolicy = {
    action,
    reason: String(body.reason ?? ''),
    channel: String(body.channel ?? ''),
  };
  if (typeof body.targetVersion === 'string' && body.targetVersion) {
    policy.targetVersion = body.targetVersion;
  }
  if (typeof body.manifestUrl === 'string' && body.manifestUrl) {
    policy.manifestUrl = body.manifestUrl;
  }
  if (Array.isArray(body.notes)) {
    policy.notes = body.notes.map((n) => String(n ?? '')).filter(Boolean);
  }
  if (typeof body.pubDate === 'string' && body.pubDate) {
    policy.pubDate = body.pubDate;
  }
  if (rollout && typeof rollout.percent === 'number' && typeof rollout.state === 'string') {
    policy.rollout = { percent: rollout.percent, state: rollout.state };
  }
  return policy;
}

/** 读当前通道（更新设置里的那一项；读不到 ⇒ `stable`）。 */
async function resolveChannel(): Promise<UpdateChannel> {
  try {
    const settings = await getUpdateSettings();
    return settings?.channel === 'beta' ? 'beta' : 'stable';
  } catch {
    return 'stable';
  }
}

/** 读平台 / 架构（问 sidecar / Rust；读不到 ⇒ 空串，交给服务端兜底）。 */
async function resolveSystemInfo(): Promise<SystemInfoLike | null> {
  try {
    return await invoke<SystemInfoLike>('get_system_info');
  } catch {
    return null;
  }
}

/**
 * ⭐ 问控制面：「这台设备现在该跑哪个版本？」
 *
 * @returns 策略；**拿不到就是 `null`**（网络失败 / 非 2xx / 解析失败 / 读不到版本号）
 */
export async function resolveUpdatePolicy(): Promise<UpdatePolicy | null> {
  try {
    const [clientId, versionResult, channel, systemInfo] = await Promise.all([
      getClientId(),
      fetchAppVersion(),
      resolveChannel(),
      resolveSystemInfo(),
    ]);

    // ⚠️ 拿不到 CID / 版本号 ⇒ **不发这次请求**（控制面也裁决不了）
    //   ⇒ 回落根清单（稳定通道）。
    if (!clientId) return null;
    const currentVersion = versionResult.version;
    if (!currentVersion) return null;

    const { platform, arch } = normalizePlatformArch(systemInfo);
    const url = buildResolveUrl({
      baseUrl: getAccountBaseUrl(),
      clientId,
      currentVersion,
      channel,
      platform,
      arch,
    });

    const res = await accountFetch({ url, method: 'GET' });
    if (!res.ok) return null;
    return parseUpdatePolicy(res.json);
  } catch (error) {
    // ⚠️ **永不抛错** —— 控制面不可达是**常态**（离线 / 服务端挂了）
    //   ⇒ 客户端必须能安静地回落根清单。
    console.warn('[updatePolicy] 拿不到控制面策略，回落根清单：', error);
    return null;
  }
}
