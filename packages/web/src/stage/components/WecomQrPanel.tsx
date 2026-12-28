/**
 * WeChat Work (企业微信) Smart Bot QR Login Panel
 *
 * 流程：
 * 1. 生成二维码：POST https://work.weixin.qq.com/ai/qc/generate
 * 2. 轮询结果：GET https://work.weixin.qq.com/ai/qc/query_result?scode=xxx
 */

import { QRCodeSVG } from 'qrcode.react';
import React, { useEffect, useRef, useState } from 'react';
import {
  wecomQrLoginStart,
  wecomQrLoginPoll,
  type WecomQrPollResult,
} from '../../services/imChannel/port';
import type { IMChannel } from '@clawdao/shared-types';

interface WecomQrPanelProps {
  channel: IMChannel;
  onConfigChange: (update: Partial<IMChannel>) => void;
  /** plan 098 W4 — 扫码成功后自动保存 + 自动启动（父组件负责）。 */
  onLinked?: (update: Partial<IMChannel>) => void;
}

type QrStatus = 'idle' | 'loading' | 'showing' | 'success' | 'error';

export const WecomQrPanel: React.FC<WecomQrPanelProps> = ({
  channel,
  onConfigChange,
  onLinked,
}) => {
  const [qrStatus, setQrStatus] = useState<QrStatus>('idle');
  const [qrUrl, setQrUrl] = useState('');
  const [qrTimeLeft, setQrTimeLeft] = useState(300); // 5 min default
  const [qrError, setQrError] = useState('');
  const [showSecret, setShowSecret] = useState(false);

  const qrScodeRef = useRef('');
  const qrPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const qrCountdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (qrPollTimerRef.current) clearInterval(qrPollTimerRef.current);
      if (qrCountdownTimerRef.current) clearInterval(qrCountdownTimerRef.current);
    };
  }, []);

  const clearTimers = () => {
    if (qrPollTimerRef.current) {
      clearInterval(qrPollTimerRef.current);
      qrPollTimerRef.current = null;
    }
    if (qrCountdownTimerRef.current) {
      clearInterval(qrCountdownTimerRef.current);
      qrCountdownTimerRef.current = null;
    }
  };

  const handleStartQr = async () => {
    clearTimers();
    setQrStatus('loading');
    setQrError('');

    try {
      const result = await wecomQrLoginStart();
      if (!isMountedRef.current) return;

      setQrUrl(result.auth_url);
      qrScodeRef.current = result.scode;
      setQrTimeLeft(300); // 5 minutes
      setQrStatus('showing');

      // Countdown timer
      qrCountdownTimerRef.current = setInterval(() => {
        setQrTimeLeft((prev) => {
          if (prev <= 1) {
            clearTimers();
            setQrStatus('error');
            setQrError('二维码已过期，请重新获取');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);

      // Poll timer (every 3 seconds)
      qrPollTimerRef.current = setInterval(async () => {
        try {
          const pollResult: WecomQrPollResult = await wecomQrLoginPoll(
            qrScodeRef.current
          );
          if (!isMountedRef.current) return;

          if (pollResult.status === 'success' && pollResult.bot_id && pollResult.secret) {
            clearTimers();
            const update: Partial<IMChannel> = {
              token: pollResult.bot_id,
              advanced: {
                ...(channel.advanced || {}),
                secret: pollResult.secret,
              },
              enabled: true,
            };
            if (onLinked) onLinked(update);
            else onConfigChange(update);
            setQrStatus('success');
          } else if (pollResult.status === 'expired' || pollResult.status === 'error') {
            clearTimers();
            setQrStatus('error');
            setQrError(pollResult.error || '扫码失败');
          }
          // else: keep polling
        } catch {
          // keep retrying on network errors
        }
      }, 3000);
    } catch (err: unknown) {
      if (!isMountedRef.current) return;
      setQrStatus('error');
      setQrError(err instanceof Error ? err.message : '获取二维码失败');
    }
  };

  const secret = (channel.advanced?.secret as string) || '';

  return (
    <div className="space-y-4">
      {/* QR Code Section */}
      <div className="rounded-lg border border-dashed border-claude-border p-4 text-center space-y-3">
        {(qrStatus === 'idle' || qrStatus === 'error') && (
          <>
            <button
              type="button"
              onClick={() => void handleStartQr()}
              className="px-4 py-2.5 rounded-lg text-sm font-medium bg-claude-accent text-white hover:bg-claude-accentHover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              扫码配置企业微信
            </button>
            <p className="text-xs text-claude-textSecondary">
              使用企业微信扫描二维码，自动获取 Bot ID 和 Secret
            </p>
            {qrStatus === 'error' && qrError && (
              <div className="flex items-center justify-center gap-1.5 text-xs text-red-500 bg-red-500/10 px-3 py-2 rounded-lg">
                <span>❌</span>
                {qrError}
              </div>
            )}
          </>
        )}

        {qrStatus === 'loading' && (
          <div className="flex flex-col items-center gap-2 py-2">
            <div className="w-7 h-7 border-2 border-claude-accent border-t-transparent rounded-full animate-spin" />
            <span className="text-xs text-claude-textSecondary">正在生成二维码...</span>
          </div>
        )}

        {qrStatus === 'showing' && qrUrl && (
          <div className="flex flex-col items-center gap-2">
            <div className="p-2 bg-white rounded-lg inline-block">
              <QRCodeSVG value={qrUrl} size={160} />
            </div>
            <p className="text-xs text-claude-textSecondary max-w-[240px]">
              请使用企业微信扫描上方二维码完成授权
            </p>
            <p className="text-xs text-claude-textSecondary font-mono">
              {qrTimeLeft}s 后过期
            </p>
          </div>
        )}

        {qrStatus === 'success' && (
          <div className="flex items-center justify-center gap-1.5 text-xs text-green-600 bg-green-500/10 px-3 py-2 rounded-lg">
            <span>✅</span>
            扫码成功！凭证已保存，正在自动启动连接（状态见下方「连接状态」）
          </div>
        )}
      </div>

      {/* Divider */}
      <div className="relative flex items-center">
        <div className="flex-1 border-t border-claude-border" />
        <span className="px-3 text-xs text-claude-textSecondary whitespace-nowrap">
          或手动配置
        </span>
        <div className="flex-1 border-t border-claude-border" />
      </div>

      {/* Manual Config */}
      <div className="space-y-3">
        {/* Bot ID */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-claude-textSecondary">
            Bot ID
          </label>
          <input
            type="text"
            value={channel.token || ''}
            onChange={(e) =>
              onConfigChange({
                token: e.target.value,
              })
            }
            className="block w-full rounded-lg bg-claude-surfaceInset border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 text-claude-text px-3 py-2 text-sm transition-colors"
            placeholder="输入 Bot ID"
          />
        </div>

        {/* Secret */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-claude-textSecondary">
            Secret
          </label>
          <div className="relative">
            <input
              type={showSecret ? 'text' : 'password'}
              value={secret}
              onChange={(e) =>
                onConfigChange({
                  advanced: {
                    ...(channel.advanced || {}),
                    secret: e.target.value,
                  },
                })
              }
              className="block w-full rounded-lg bg-claude-surfaceInset border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 text-claude-text px-3 py-2 pr-16 text-sm transition-colors"
              placeholder="••••••••••••"
            />
            <div className="absolute right-2 inset-y-0 flex items-center">
              <button
                type="button"
                onClick={() => setShowSecret((prev) => !prev)}
                className="p-0.5 rounded text-claude-textSecondary hover:text-claude-text transition-colors text-xs"
              >
                {showSecret ? '隐藏' : '显示'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
