/**
 * features/feedback/components/DeviceStatusCard.tsx —— 修复终端**连接状态**（plan 113）
 *
 * ⭐ 计划 113 之前这里是一张「设备档案」卡（设备 ID / 域 / 角色 / 能力 / 仓库 / 令牌掩码
 *   + 配对码输入表单）⇒ 用户批注：「设备令牌的好处是啥？登录之后，还要配对？」
 *
 * ⇒ 现在只回答一个问题：**这台机器能不能开工**。
 *   - 设备档案（ID / 能力 / 仓库范围）是**运维信息**，属于后台，不进用户界面；
 *   - 配对码是**后台给别人机器配**用的，客户端不再暴露输入框。
 *
 * @module features/feedback/components/DeviceStatusCard
 */
import React from 'react';

import type { FeedbackDeviceStatus } from '../types';
import type { DeviceConnectionState } from '../useAutoPair';
import { SecondaryButton } from './parts';

export interface DeviceStatusCardProps {
  status: FeedbackDeviceStatus | null;
  connection: DeviceConnectionState;
  error: string | null;
  onRetry: () => void;
  onReconnect: () => void;
  onLogin: () => void;
}

export function DeviceStatusCard({
  status,
  connection,
  error,
  onRetry,
  onReconnect,
  onLogin,
}: DeviceStatusCardProps) {
  const connected = connection === 'connected' && Boolean(status?.paired);

  return (
    <section className="rounded-lg border border-claude-border bg-claude-surface p-3" data-testid="device-status-card">
      <div className="flex items-center gap-2 text-[12px] font-semibold text-claude-text">
        <span
          className={`w-1.5 h-1.5 rounded-full ${
            connected ? 'bg-claude-accent' : connection === 'error' ? 'bg-claude-error' : 'bg-claude-textTertiary'
          }`}
        />
        修复终端
        <span className="ml-auto text-[11px] font-normal text-claude-textTertiary">
          {connected ? '已连接' : connection === 'connecting' ? '连接中' : connection === 'error' ? '连接失败' : '未连接'}
        </span>
      </div>

      <div className="mt-2 text-[11.5px] text-claude-textSecondary leading-relaxed">
        {connected ? (
          <div className="space-y-2">
            <div>
              {status?.deviceName ? `本机「${status.deviceName}」` : '本机'}
              已连接修复终端。
            </div>
            {/* ⭐⭐ plan 175 —— 不再承诺「可直接认领」：
                「已连接」只说明**设备令牌就位**，能不能领**仍由服务端按等级判定**
                ⇒ 说死「可直接认领」就是骗人（用户批注①的现场就有这种错位）。 */}
            <div className="text-claude-textTertiary">
              能不能认领由服务端按你的贡献者等级判定；这里连接失败不影响浏览反馈。
            </div>
            <SecondaryButton onClick={onReconnect} testId="device-reconnect">
              重新连接
            </SecondaryButton>
          </div>
        ) : connection === 'connecting' ? (
          <div>正在连接修复终端…</div>
        ) : connection === 'error' ? (
          <div className="space-y-2">
            <div className="text-claude-error break-words">{error || '连接失败'}</div>
            <SecondaryButton onClick={onRetry} testId="device-retry">
              重试
            </SecondaryButton>
          </div>
        ) : (
          <div className="space-y-2">
            <div>登录亿检链账号后自动连接修复终端。</div>
            <SecondaryButton onClick={onLogin} testId="device-login">
              去登录
            </SecondaryButton>
          </div>
        )}
      </div>
    </section>
  );
}
