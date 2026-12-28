/**
 * imGatewayStart.ts — IM 渠道网关启动/扫码状态映射的**纯函数**。
 *
 * 从 `ImSettingsTab.tsx` 抽出来，目的有两个：
 *   1. 让「扫码 → 合并 channel → 生成网关配置 → 映射真实状态」可被单测覆盖；
 *   2. 手动「启动」与扫码「自动启动」共用**同一份**配置构造，不会漂移。
 */

import type { IMChannel, IMChannelType } from '@clawdao/shared-types';

/** 与 `imGatewaySlice.startGateway` 的入参结构一致（该接口未导出）。 */
export interface GatewayStartConfig {
  platform: string;
  enabled: boolean;
  credentials: Record<string, string>;
  dmPolicy: string;
  groupPolicy: string;
  allowFrom: string[];
  groupAllowFrom: string[];
  autoReply: boolean;
  mentionTrigger: boolean;
  advanced?: Record<string, unknown>;
  accountId?: string;
}

/** 把员工设置里的 IMChannel 映射成网关启动配置。 */
export function buildGatewayConfig(
  platform: IMChannelType,
  channel: IMChannel,
  employeeId?: string,
): GatewayStartConfig {
  const advanced = (channel.advanced as Record<string, string>) ?? {};
  const credentials: Record<string, string> = {
    ...(channel.token ? { token: channel.token } : {}),
    ...(channel.apiSecret ? { apiSecret: channel.apiSecret } : {}),
    ...(channel.appId ? { appId: channel.appId } : {}),
    ...(channel.webhookUrl ? { webhookUrl: channel.webhookUrl } : {}),
    ...(channel.channelId ? { channelId: channel.channelId } : {}),
    ...advanced,
  };
  // ⭐ plan 098 W4 — 钉钉适配器读的是 appKey/appSecret（不是 QR 面板写的
  //   token/clientSecret）。不补这层映射 ⇒ 扫码后自动启动必被判
  //   validate=false（用户会看到「自动启动失败」，明明刚扫码成功）。
  if (platform === 'dingtalk') {
    if (channel.token && !credentials.appKey) credentials.appKey = channel.token;
    const clientSecret = advanced.clientSecret || advanced.appSecret || channel.apiSecret;
    if (clientSecret) {
      credentials.appSecret = clientSecret;
      credentials.apiSecret = credentials.apiSecret || clientSecret;
    }
  }
  return {
    platform,
    enabled: channel.enabled,
    credentials,
    dmPolicy: 'open',
    groupPolicy: 'open',
    allowFrom: channel.groups ?? [],
    groupAllowFrom: [],
    autoReply: channel.autoReply ?? true,
    mentionTrigger: channel.mentionTrigger ?? false,
    advanced: channel.advanced ? (channel.advanced as Record<string, unknown>) : undefined,
    accountId: employeeId,
  };
}

/**
 * 扫码成功后合并 channel：
 *   - `enabled` 强制 true（扫码 = 明确想连）；
 *   - `status` 先置 `connecting`（真实状态由网关运行时回写，绝不预先说 connected）；
 *   - 清掉上一次失败留下的 `errorMessage`。
 */
export function applyQrLink(
  channels: IMChannel[] | undefined,
  type: IMChannelType,
  update: Partial<IMChannel>,
): { channels: IMChannel[]; channel: IMChannel } {
  const list = channels ?? [];
  const existing = list.find((c) => c.type === type);
  const channel: IMChannel = {
    ...(existing ?? { type, enabled: false }),
    ...update,
    type,
    enabled: true,
    status: 'connecting',
    errorMessage: undefined,
  };
  const next = existing
    ? list.map((c) => (c.type === type ? channel : c))
    : [...list, channel];
  return { channels: next, channel };
}

/** 网关运行时状态 → 渠道展示状态。 */
export function channelStatusFromRuntime(
  runtimeStatus: string | undefined,
): IMChannel['status'] | undefined {
  switch (runtimeStatus) {
    case 'running':
      return 'connected';
    case 'starting':
      return 'connecting';
    case 'error':
      return 'error';
    case 'stopped':
    case 'stopping':
      return 'disconnected';
    default:
      return undefined;
  }
}
