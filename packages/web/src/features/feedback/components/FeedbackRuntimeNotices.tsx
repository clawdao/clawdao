/**
 * features/feedback/components/FeedbackRuntimeNotices.tsx —— 本机执行器 / 注册状态提示（plan 202 抽出）
 *
 * 两块：`feedback-daemon-status`（执行器在线状态条）与 `feedback-daemon-registration-error`
 * （本机实例注册问题，终态给出「重新连接」出口）。工作台与发现页双栏共用。
 *
 * @module features/feedback/components/FeedbackRuntimeNotices
 */
import React from 'react';

import type { InstanceRegistrationView } from '../dispatchState';
import type { DeviceConnectionState } from '../useAutoPair';
import { SecondaryButton } from './parts';

export interface FeedbackRuntimeNoticesProps {
  daemonInfo: { online: boolean; text: string };
  registrationProblem: InstanceRegistrationView | null;
  connection: DeviceConnectionState;
  onReconnect: () => void;
}

export function FeedbackRuntimeNotices({
  daemonInfo,
  registrationProblem,
  connection,
  onReconnect,
}: FeedbackRuntimeNoticesProps) {
  return (
    <>
      {/* ⭐ 本机执行器状态条（「立即执行」三态的事实来源） */}
      <div
        data-testid="feedback-daemon-status"
        data-online={daemonInfo.online ? 'true' : 'false'}
        className="flex items-center gap-2 rounded-lg border border-claude-border bg-claude-surface px-3 py-1.5 text-[11px] text-claude-textSecondary"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${daemonInfo.online ? 'bg-claude-accent' : 'bg-claude-textTertiary'}`} />
        {daemonInfo.text}
      </div>

      {/* ⭐⭐ 2026-12-09 —— 本机实例**注册**问题（终态 ⇒ 终态提示 + 重新连接出口）。
          旧实现只禅一行黄字、且 sidecar 每 30s 重试一次 409（日志里 25,855 条）。
          ⇒ 现在：`blocked`（instanceId 已绑别的账号）= 终态，明确提示 + 「重新连接」按钮；
                  可恢复错误 = 告知已改为指数退避重试（不需用户动手）。 */}
      {registrationProblem ? (
        <div
          data-testid="feedback-daemon-registration-error"
          data-terminal={registrationProblem.terminal ? 'true' : 'false'}
          className={`flex items-start gap-2 rounded-lg border px-3 py-1.5 text-[11px] ${
            registrationProblem.terminal
              ? 'border-claude-error/40 bg-claude-error/10 text-claude-error'
              : 'border-claude-warning/40 bg-claude-warning/10 text-claude-warning'
          }`}
        >
          <div className="flex-1 min-w-0">
            <div>{registrationProblem.label}</div>
            {registrationProblem.detail ? (
              <div
                data-testid="feedback-daemon-registration-detail"
                className="mt-0.5 text-claude-textSecondary break-all"
              >
                服务端原话：{registrationProblem.detail}
              </div>
            ) : null}
          </div>
          {registrationProblem.terminal ? (
            <SecondaryButton
              onClick={onReconnect}
              disabled={connection === 'connecting'}
              testId="feedback-instance-reconnect"
              title="用当前登录账号重新注册这台电脑：重新签发设备令牌；若本机仍属于旧账号，会自动换一个新的机器身份并重建本机执行器（旧账号上的托管不会迁移）"
            >
              {connection === 'connecting' ? '正在重新连接…' : '重新连接'}
            </SecondaryButton>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export default FeedbackRuntimeNotices;
