/**
 * WeChat iLink QR Panel — ClawDao v2.6
 *
 * 基于腾讯 iLink Bot API 实现的微信集成。
 * 流程：
 * 1. 点击「扫码登录」→ 调用 Rust `wechat_qr_login_start` → 获取 qrcode_url
 * 2. 使用 QRCodeSVG 渲染 qrcode_url
 * 3. 每 2s 轮询 Rust `wechat_qr_login_poll(qrcode)`
 * 4. 确认后 → token 自动填入 channel config
 */

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { IMChannel } from '@clawdao/shared-types';
import { wechatQrLoginStart, wechatQrLoginPoll } from '../../services/imChannel/port';

type OnboardState = 'idle' | 'loading' | 'scanning' | 'scaned' | 'success' | 'expired' | 'error';

interface WechatyQrPanelProps {
  channel: IMChannel;
  gatewayStatus?: {
    status: string;
    qrUrl?: string;
    loginStatus?: string;
    accountInfo?: Record<string, unknown>;
    lastError?: string;
  } | null;
  onConfigChange: (update: Partial<IMChannel>) => void;
  /** plan 098 W4 — 扫码成功后自动保存 + 自动启动（父组件负责）。 */
  onLinked?: (update: Partial<IMChannel>) => void;
}

export const WechatyQrPanel: React.FC<WechatyQrPanelProps> = ({
  channel,
  gatewayStatus: _gatewayStatus,
  onConfigChange,
  onLinked,
}) => {
  const [state, setState] = useState<OnboardState>('idle');
  const [qrUrl, setQrUrl] = useState('');
  const [_qrCode, setQrCode] = useState('');
  const [error, setError] = useState('');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const startOnboard = useCallback(async () => {
    // Clear existing token to allow re-scan UI to show
    onConfigChange({ token: undefined, status: 'disconnected' });
    setState('loading');
    setError('');
    try {
      const data = await wechatQrLoginStart();
      if (!mountedRef.current) return;
      if (data.qrcode && data.qrcode_url) {
        setQrCode(data.qrcode);
        setQrUrl(data.qrcode_url);
        setState('scanning');
        startPolling(data.qrcode);
      } else {
        setError('iLink 返回的二维码数据不完整');
        setState('error');
      }
    } catch (e: unknown) {
      if (!mountedRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[WeChat QR] Start failed:', msg);
      setError(msg);
      setState('error');
    }
  }, [onConfigChange]);

  const startPolling = useCallback(
    (qrcode: string) => {
      let attempts = 0;
      const maxAttempts = 150; // 5 minutes at 2s interval

      pollRef.current = setInterval(async () => {
        attempts++;
        if (attempts > maxAttempts || !mountedRef.current) {
          if (pollRef.current) clearInterval(pollRef.current);
          if (mountedRef.current) {
            setError('二维码已过期，请重新扫码');
            setState('error');
          }
          return;
        }
        try {
          const data = await wechatQrLoginPoll(qrcode);
          if (!mountedRef.current) return;

          if (data.done && data.token) {
            if (pollRef.current) clearInterval(pollRef.current);
            setState('success');
            // Auto-fill token into channel config + 自动启动（plan 098 W4）
            const update: Partial<IMChannel> = {
              token: data.token,
              advanced: {
                ...(channel.advanced || {}),
                ilinkBotId: data.ilink_bot_id,
                baseurl: data.baseurl,
              },
              enabled: true,
            };
            if (onLinked) onLinked(update);
            else onConfigChange(update);
            return;
          }

          if (data.status === 'scaned') {
            setState('scaned');
            return;
          }

          if (data.status === 'expired') {
            if (pollRef.current) clearInterval(pollRef.current);
            // Auto refresh QR
            startOnboard();
            return;
          }

          if (data.error) {
            if (pollRef.current) clearInterval(pollRef.current);
            setError(data.error);
            setState('error');
          }
        } catch {
          // polling error is non-fatal, keep trying
        }
      }, 2000);
    },
    [onConfigChange, channel.advanced]
  );

  // If token already exists, show logged-in state
  const hasToken = !!channel.token;
  const displayState = hasToken ? 'success' : state;

  return (
    <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-4">
      <h5 className="text-sm font-medium text-claude-text">微信扫码登录</h5>
      <p className="text-xs text-claude-textSecondary">
        微信个人号机器人，通过 iLink Bot API 接入。扫码登录获取访问令牌，无需公网 IP。
      </p>

      {/* QR Code display */}
      <div className="flex flex-col items-center gap-3">
        {displayState === 'loading' && (
          <div className="text-center py-8">
            <div className="w-8 h-8 border-2 border-claude-accent border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs text-claude-textSecondary mt-3">正在获取二维码...</p>
          </div>
        )}

        {(displayState === 'scanning' || displayState === 'scaned') && qrUrl && (
          <>
            <div className="p-3 bg-white rounded-lg border border-claude-border">
              <QRCodeSVG value={qrUrl} size={180} level="M" />
            </div>
            <div className="text-center space-y-1">
              <p className={`text-sm font-medium ${displayState === 'scaned' ? 'text-green-600' : 'text-orange-600'}`}>
                {displayState === 'scaned' ? '已扫码，请在手机上确认登录' : '请使用微信扫描上方二维码'}
              </p>
              <p className="text-xs text-claude-textSecondary">
                {displayState === 'scaned'
                  ? '请在手机上点击「确认登录」'
                  : '扫描后请在手机上确认登录'}
              </p>
            </div>
          </>
        )}

        {displayState === 'success' && (
          <div className="text-center space-y-3 py-4">
            <div className="text-4xl">✅</div>
            <p className="text-sm font-medium text-green-600">
              {hasToken ? '已登录' : '登录成功'}
            </p>
            <p className="text-xs text-claude-textSecondary">
              {hasToken
                ? 'Token 已保存，连接状态见下方「连接状态」。'
                : 'Token 已自动保存，正在自动启动连接…'}
            </p>
            {channel.token && (
              <div className="text-xs text-claude-textSecondary font-mono bg-claude-surfaceInset px-2 py-1 rounded">
                Token: {channel.token.slice(0, 12)}...{channel.token.slice(-4)}
              </div>
            )}
            <button
              onClick={startOnboard}
              className="px-4 py-2 bg-claude-surface border border-claude-border text-claude-text rounded-lg text-sm hover:bg-claude-surfaceInset transition-colors"
            >
              重新扫码
            </button>
          </div>
        )}

        {displayState === 'error' && (
          <div className="text-center space-y-3 py-4">
            <div className="text-4xl">❌</div>
            <p className="text-sm text-red-600">{error || '登录失败'}</p>
            <button
              onClick={startOnboard}
              className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm hover:bg-claude-accent/90 transition-colors"
            >
              重新扫码
            </button>
          </div>
        )}

        {displayState === 'idle' && !hasToken && (
          <div className="text-center space-y-3 py-6">
            <div className="text-4xl opacity-30">💬</div>
            <p className="text-sm text-claude-textSecondary">
              点击「扫码登录」获取微信访问令牌
            </p>
            <button
              onClick={startOnboard}
              className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm hover:bg-claude-accent/90 transition-colors"
            >
              扫码登录
            </button>
          </div>
        )}
      </div>

      {/* Manual token input (fallback) */}
      <div className="border-t border-claude-border pt-3">
        <label className="block text-xs text-claude-textSecondary mb-1">Token（扫码自动填充）</label>
        <input
          type="password"
          value={channel.token || ''}
          onChange={(e) => onConfigChange({ token: e.target.value })}
          placeholder="通过扫码登录获取，或手动输入"
          className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
        />
      </div>
    </div>
  );
};
