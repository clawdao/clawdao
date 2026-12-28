// file-length-exempt: ImSettingsTab.tsx: ~930 行（4 个 IM 平台配置 + 扫码自动启动 + WebSocket 测试）；v1.0.4 之后处理

import React, { useState, useCallback, useEffect, useRef } from 'react';
import type { IMChannel, IMChannelType } from '@clawdao/shared-types';
import { imTestConnection, type IMConnectivityTestResult } from '../../services/imChannel/port';
import { IM_PLATFORM_CONFIGS, gatewayActionLabel, IM_GATEWAY_DISAMBIGUATION_HINT, type ImPlatformConfig } from '../../services/im/platformMeta';
import { DingTalkQrPanel } from './DingTalkQrPanel';
import { FeishuQrPanel } from './FeishuQrPanel';
import { PopoQrPanel } from './PopoQrPanel';
import { NimQrPanel } from './NimQrPanel';
import { WechatyQrPanel } from './WechatyQrPanel';
import { WecomQrPanel } from './WecomQrPanel';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { store } from '../../store';
import {
  startGateway,
  stopGateway,
  getGatewayStatus,
  listGatewayStatuses,
  listenToGatewayEvents,
  stopListeningToGatewayEvents,
  selectGatewayStatusForPlatform,
  selectGatewayLoading,
  selectGatewayMessages,
  selectGatewayOutbound,
  type IMOutboundMessage,
} from '../../store/imGatewaySlice';
import {
  applyQrLink,
  buildGatewayConfig,
  channelStatusFromRuntime,
} from './imGatewayStart';

interface ImSettingsTabProps {
  channels: IMChannel[];
  onChange: (channels: IMChannel[]) => void;
  /** Employee ID for multi-account per platform support */
  employeeId?: string;
  /** plan 098 W5 — 老板页快捷入口：打开即定位到指定平台。 */
  initialType?: IMChannelType;
  /**
   * plan 098 W4 — 扫码成功后立即把 channels 落库（只写 channels，不碰
   * 其它未保存编辑）。父组件不传时仅更新草稿。
   */
  onPersistChannels?: (channels: IMChannel[]) => Promise<void> | void;
}

interface AutoStartState {
  type: IMChannelType;
  phase: 'starting' | 'ready' | 'error';
  message?: string;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export { IM_PLATFORM_CONFIGS };
export type { ImPlatformConfig };

// (Old inline `IM_PLATFORM_CONFIGS` block deleted 2026-09-02 — moved to
// `services/im/platformMeta.ts` so the message renderer can look up
// "wechat-work → 企业微信" without pulling in the full settings panel
// module. The original 175-line literal now lives in one place only,
// imported above.)

const STATUS_LABELS: Record<string, { text: string; color: string; bg: string }> = {
  connected: { text: '已连接', color: 'text-green-600', bg: 'bg-green-50' },
  connecting: { text: '连接中', color: 'text-orange-600', bg: 'bg-orange-50' },
  disconnected: { text: '未连接', color: 'text-gray-500', bg: 'bg-gray-50' },
  error: { text: '连接失败', color: 'text-red-600', bg: 'bg-red-50' },
};

export const ImSettingsTab: React.FC<ImSettingsTabProps> = ({
  channels,
  onChange,
  employeeId,
  initialType,
  onPersistChannels,
}) => {
  const dispatch = useAppDispatch();
  const [selectedType, setSelectedType] = useState<IMChannelType>(() => {
    if (initialType) return initialType;
    const firstEnabled = IM_PLATFORM_CONFIGS.find((p) =>
      channels.find((c) => c.type === p.type)?.enabled
    )?.type;
    return firstEnabled ?? 'wechat';
  });
  const [autoStart, setAutoStart] = useState<AutoStartState | null>(null);
  const autoStartTokenRef = useRef(0);
  // ⭐ 乐观状态回写不能读闭包里的旧 channels —— 扫码刚写入新凭证时，
  //   一次状态更新就会把凭证覆盖回旧值。用 ref 永远读最新值。
  const channelsRef = useRef(channels);
  useEffect(() => {
    channelsRef.current = channels;
  }, [channels]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testResult, setTestResult] = useState<IMConnectivityTestResult | null>(null);

  const gatewayStatus = useAppSelector(selectGatewayStatusForPlatform(selectedType, employeeId));
  const gatewayLoading = useAppSelector(selectGatewayLoading);
  // Filter messages by current employee's account (supports multi-account per platform)
  const allGatewayMessages = useAppSelector(selectGatewayMessages);
  const allGatewayOutbound = useAppSelector(selectGatewayOutbound);
  const gatewayMessages = employeeId
    ? allGatewayMessages.filter((m) => m.accountId === employeeId && m.platform === selectedType)
    : allGatewayMessages;
  const gatewayOutbound = employeeId
    ? allGatewayOutbound.filter((m) => m.accountId === employeeId && m.platform === selectedType)
    : allGatewayOutbound;

  // Listen to gateway events and sync initial status
  useEffect(() => {
    listenToGatewayEvents(dispatch, () => store.getState());
    // Refresh all gateway statuses on mount to sync with actual runtime state
    dispatch(listGatewayStatuses());
    return () => {
      stopListeningToGatewayEvents();
    };
  }, [dispatch]);

  const selectedConfig = IM_PLATFORM_CONFIGS.find((p) => p.type === selectedType)!;
  // ⭐ v1.0.34 plan 096 W5 —— 按钮/提示文案按**当前平台**生成。
  //   原来写死「启动 Gateway」+「接收微信消息」⇒ 飞书面板也显示"微信"，
  //   而且 "Gateway" 与 ClawDao 自身的应用网关撞名（用户明确提出过）。
  const platformName = selectedConfig.name;
  const startLabel = gatewayActionLabel(platformName, 'start');
  const stopLabel = gatewayActionLabel(platformName, 'stop');

  const getChannel = useCallback(
    (type: IMChannelType): IMChannel => {
      return channelsRef.current.find((c) => c.type === type) || { type, enabled: false };
    },
    []
  );

  const selectedChannel = getChannel(selectedType);

  const updateChannel = useCallback(
    (type: IMChannelType, patch: Partial<IMChannel>) => {
      const current = channelsRef.current;
      const existing = current.find((c) => c.type === type);
      const updated: IMChannel = existing
        ? { ...existing, ...patch }
        : { type, enabled: false, ...patch };
      const newChannels = existing
        ? current.map((c) => (c.type === type ? updated : c))
        : [...current, updated];
      channelsRef.current = newChannels;
      onChange(newChannels);
    },
    [onChange]
  );

  // 老板页入口：props 变化时切换平台（模型弹窗可能会复用同一实例）。
  useEffect(() => {
    if (initialType) setSelectedType(initialType);
  }, [initialType]);

  // 切平台 / 关弹窗时取消还在跑的自动启动轮询（避免对已卸载组件 setState）。
  useEffect(() => {
    return () => {
      autoStartTokenRef.current += 1;
    };
  }, [selectedType]);

  const toggleEnabled = useCallback(
    (type: IMChannelType, e: React.MouseEvent) => {
      e.stopPropagation();
      const ch = getChannel(type);
      updateChannel(type, { enabled: !ch.enabled });
    },
    [getChannel, updateChannel]
  );

  const handleStartGateway = useCallback(async () => {
    const channel = getChannel(selectedType);
    setAutoStart(null);
    try {
      const status = await dispatch(
        startGateway(buildGatewayConfig(selectedType, channel, employeeId)),
      ).unwrap();
      // ⭐ plan 098 W4 —— spawn 返回只代表「进程起来了」，返回的是
      //   `starting`。旧代码在这里直接写 `connected` = 假成功。
      const mapped = channelStatusFromRuntime(status?.status);
      updateChannel(selectedType, {
        status: mapped ?? 'connecting',
        errorMessage: status?.status === 'error' ? status.lastError : undefined,
      });
    } catch (err: unknown) {
      console.error('[IM Gateway] Start failed:', err);
      const message = err instanceof Error ? err.message : String(err);
      updateChannel(selectedType, { status: 'error', errorMessage: message });
      alert(message);
    }
  }, [selectedType, getChannel, dispatch, updateChannel, employeeId]);

  const handleStopGateway = useCallback(async () => {
    try {
      await dispatch(stopGateway({ platform: selectedType, accountId: employeeId })).unwrap();
      setAutoStart(null);
      // Sync channel status to 'disconnected' on stop
      updateChannel(selectedType, { status: 'disconnected' });
    } catch (err: unknown) {
      console.error('[IM Gateway] Stop failed:', err);
    }
  }, [selectedType, dispatch, updateChannel, employeeId]);

  /**
   * plan 098 W4 —— 自动启动并**等到终态**。
   *
   * - 若同一平台已有 running/starting 实例，先 stop（扫码换了新凭证，
   *   旧进程必须用新凭证重启，否则 Rust 会把旧 status 直接还回来）。
   * - 每秒查一次真实状态（事件 + 轮询双保险），最多 25 秒。
   * - `running` 才写 `connected`；`error` 写真实 lastError。
   */
  const runAutoStart = useCallback(
    async (type: IMChannelType, channel: IMChannel) => {
      const token = ++autoStartTokenRef.current;
      setAutoStart({ type, phase: 'starting' });
      updateChannel(type, { status: 'connecting', errorMessage: undefined });

      try {
        const current = selectGatewayStatusForPlatform(type, employeeId)(store.getState());
        if (current?.status === 'running' || current?.status === 'starting') {
          await dispatch(stopGateway({ platform: type, accountId: employeeId }))
            .unwrap()
            .catch(() => undefined);
          await sleep(300);
          if (token !== autoStartTokenRef.current) return;
        }
        await dispatch(
          startGateway(buildGatewayConfig(type, channel, employeeId)),
        ).unwrap();
      } catch (err: unknown) {
        if (token !== autoStartTokenRef.current) return;
        const message = err instanceof Error ? err.message : String(err);
        console.error('[IM Gateway] Auto-start failed:', err);
        setAutoStart({ type, phase: 'error', message });
        updateChannel(type, { status: 'error', errorMessage: message });
        return;
      }

      for (let i = 0; i < 25; i += 1) {
        await sleep(1_000);
        if (token !== autoStartTokenRef.current) return;
        let live = selectGatewayStatusForPlatform(type, employeeId)(store.getState());
        if (!live || (live.status !== 'running' && live.status !== 'error')) {
          try {
            const polled = await dispatch(
              getGatewayStatus({ platform: type, accountId: employeeId }),
            ).unwrap();
            if (polled) live = polled;
          } catch {
            // 浏览器形态 / 命令暂时不可用 —— 以 redux 事件为准
          }
        }
        if (!live) continue;
        if (live.status === 'running') {
          setAutoStart({ type, phase: 'ready' });
          updateChannel(type, { status: 'connected', errorMessage: undefined });
          return;
        }
        if (live.status === 'error') {
          const message = live.lastError || '启动失败（未返回具体原因）';
          setAutoStart({ type, phase: 'error', message });
          updateChannel(type, { status: 'error', errorMessage: message });
          return;
        }
      }

      if (token !== autoStartTokenRef.current) return;
      const timeoutMessage = '启动超时：25 秒内未就绪，请点「重试启动」或查看连接状态';
      setAutoStart({ type, phase: 'error', message: timeoutMessage });
      updateChannel(type, { status: 'error', errorMessage: timeoutMessage });
    },
    [dispatch, employeeId, updateChannel],
  );

  /** 扫码成功 → 保存草稿（可选落库）→ 自动启动。 */
  const handleQrLinked = useCallback(
    async (update: Partial<IMChannel>) => {
      const { channels: next, channel } = applyQrLink(
        channelsRef.current,
        selectedType,
        update,
      );
      channelsRef.current = next;
      onChange(next);
      if (onPersistChannels) {
        try {
          await onPersistChannels(next);
        } catch (err) {
          // 落库失败不阻塞启动（当前会话仍然可用），但要让 operator 看见。
          console.warn('[IM Gateway] Persist channels after QR failed:', err);
        }
      }
      await runAutoStart(selectedType, channel);
    },
    [selectedType, onChange, onPersistChannels, runAutoStart],
  );

  const handleRetryAutoStart = useCallback(() => {
    void runAutoStart(selectedType, getChannel(selectedType));
  }, [runAutoStart, selectedType, getChannel]);

  // 事件快照与轮询双保险：running → connected / error → error。
  // ⚠️ 不能因为 phase 已经是 ready 就忽略后续 error —— 凭证错误可能在
  //    「bus 连上」之后才被发现（旧实现还发过假的 logged_in）。
  useEffect(() => {
    if (!autoStart || autoStart.type !== selectedType) return;
    if (gatewayStatus?.status === 'running') {
      if (autoStart.phase !== 'ready') {
        setAutoStart({ type: selectedType, phase: 'ready' });
        updateChannel(selectedType, { status: 'connected', errorMessage: undefined });
      }
    } else if (gatewayStatus?.status === 'error') {
      if (autoStart.phase !== 'error') {
        const message = gatewayStatus.lastError || '启动失败（未返回具体原因）';
        setAutoStart({ type: selectedType, phase: 'error', message });
        updateChannel(selectedType, { status: 'error', errorMessage: message });
      }
    }
  }, [
    gatewayStatus?.status,
    gatewayStatus?.lastError,
    autoStart,
    selectedType,
    updateChannel,
  ]);

  const handleTest = useCallback(async () => {
    setTestStatus('testing');
    setTestResult(null);

    try {
      // Platform-specific field mapping
      const adv = selectedChannel.advanced || {};
      const testConfig: Parameters<typeof imTestConnection>[0] = {
        platform: selectedType,
        token: selectedChannel.token,
      };

      if (selectedType === 'wechat-work') {
        // 企业微信: bot_id in token, secret in advanced.secret
        testConfig.api_secret = adv.secret as string | undefined;
      } else if (selectedType === 'qq') {
        // QQ: app_id in advanced.appId, token in advanced.token
        testConfig.app_id = adv.appId as string | undefined;
        testConfig.token = adv.token as string | undefined;
      } else if (selectedType === 'feishu') {
        // 飞书: app_id in token (from QR login), api_secret in advanced.appSecret
        testConfig.app_id = selectedChannel.token || (adv.appId as string | undefined);
        testConfig.api_secret = adv.appSecret as string | undefined;
      } else {
        // Default mapping
        testConfig.api_secret = adv.apiSecret as string | undefined;
        testConfig.app_id = adv.appId as string | undefined;
      }

      const result = await imTestConnection(testConfig);

      setTestResult(result);
      setTestStatus(result.verdict === 'pass' ? 'success' : 'error');
    } catch (err: unknown) {
      setTestStatus('error');
      setTestResult({
        platform: selectedType,
        tested_at: Date.now() / 1000,
        verdict: 'fail',
        checks: [
          {
            code: 'test_exception',
            level: 'fail',
            message: err instanceof Error ? err.message : String(err),
          },
        ],
      });
    }
  }, [selectedType, selectedChannel]);

  const domesticPlatforms = IM_PLATFORM_CONFIGS.filter((p) => p.category === 'domestic');
  const internationalPlatforms = IM_PLATFORM_CONFIGS.filter((p) => p.category === 'international');

  const renderPlatformItem = (config: ImPlatformConfig) => {
    const ch = getChannel(config.type);
    const isSelected = selectedType === config.type;
    const isEnabled = ch.enabled;
    const isConnected = ch.status === 'connected';

    return (
      <div
        key={config.type}
        onClick={() => {
          setSelectedType(config.type);
          setTestStatus('idle');
          setTestResult(null);
        }}
        className={`flex items-center justify-between px-3 py-2.5 cursor-pointer transition-colors ${
          isSelected
            ? 'bg-claude-accent/10 border-l-2 border-claude-accent'
            : 'hover:bg-claude-surfaceInset'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isConnected ? 'bg-green-500' : isEnabled ? 'bg-yellow-500' : 'bg-gray-300'
            }`}
          />
          <span className="text-lg shrink-0">{config.icon}</span>
          <span className={`text-sm truncate ${isSelected ? 'text-claude-accent font-medium' : 'text-claude-text'}`}>
            {config.name}
          </span>
        </div>
        <button
          onClick={(e) => toggleEnabled(config.type, e)}
          className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ml-2 ${
            isEnabled ? 'bg-claude-accent' : 'bg-claude-border'
          }`}
        >
          <div
            className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
              isEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>
    );
  };

  // Derive connection status from both persisted channel status and runtime gateway status
  const effectiveStatus = (() => {
    if (gatewayStatus?.status === 'running') return 'connected';
    if (gatewayStatus?.status === 'starting') return 'connecting';
    if (gatewayStatus?.status === 'error') return 'error';
    return selectedChannel.status || 'disconnected';
  })();
  const statusInfo = STATUS_LABELS[effectiveStatus] || STATUS_LABELS.disconnected;

  // Derive effective sidecar status (always show something)
  const effectiveSidecarStatus = gatewayStatus?.status || 'stopped';
  // plan 098 W4 — 只显示当前平台的自动启动结果，切平台不串味。
  const currentAutoStart =
    autoStart && autoStart.type === selectedType ? autoStart : null;

  // Render platform-specific configuration panel
  const renderPlatformConfig = () => {
    const handleConfigChange = (update: Partial<IMChannel>) => {
      updateChannel(selectedType, update);
    };

    switch (selectedType) {
      case 'wechat':
        return <WechatyQrPanel channel={selectedChannel} gatewayStatus={gatewayStatus} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      case 'dingtalk':
        return <DingTalkQrPanel channel={selectedChannel} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      case 'feishu':
        return <FeishuQrPanel channel={selectedChannel} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      case 'wechat-work':
        return <WecomQrPanel channel={selectedChannel} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      case 'popo':
        return <PopoQrPanel channel={selectedChannel} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      case 'yunxin':
        return <NimQrPanel channel={selectedChannel} onConfigChange={handleConfigChange} onLinked={handleQrLinked} />;
      default:
        return renderManualConfig();
    }
  };

  const renderManualConfig = () => (
    <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
      <h5 className="text-sm font-medium text-claude-text">基础配置</h5>
      <div>
        <label className="block text-xs text-claude-textSecondary mb-1">Token / API Key</label>
        <input
          type="password"
          value={selectedChannel.token || ''}
          onChange={(e) => updateChannel(selectedType, { token: e.target.value })}
          placeholder="输入 Token 或 API Key"
          className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
        />
      </div>
      {selectedConfig.type === 'discord' && (
        <div>
          <label className="block text-xs text-claude-textSecondary mb-1">默认频道 ID</label>
          <input
            type="text"
            value={selectedChannel.channelId || ''}
            onChange={(e) => updateChannel(selectedType, { channelId: e.target.value })}
            placeholder="频道 ID"
            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
          />
        </div>
      )}
      {selectedConfig.type === 'twitter' && (
        <div>
          <label className="block text-xs text-claude-textSecondary mb-1">用户名</label>
          <input
            type="text"
            value={selectedChannel.username || ''}
            onChange={(e) => updateChannel(selectedType, { username: e.target.value })}
            placeholder="@username"
            className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
          />
        </div>
      )}
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={selectedChannel.autoReply ?? true}
          onChange={(e) => updateChannel(selectedType, { autoReply: e.target.checked })}
          className="w-4 h-4 rounded accent-claude-accent"
        />
        <span className="text-sm text-claude-text">自动回复消息</span>
      </label>
    </div>
  );

  return (
    <div className="flex h-full">
      {/* Left: Platform List */}
      <div className="w-52 border-r border-claude-border flex flex-col shrink-0 overflow-y-auto">
        <div className="px-3 py-2 text-xs font-medium text-claude-textSecondary border-b border-claude-border">
          🇨🇳 国内平台
        </div>
        <div className="flex flex-col">{domesticPlatforms.map(renderPlatformItem)}</div>
        <div className="border-t border-claude-border my-1" />
        <div className="px-3 py-2 text-xs font-medium text-claude-textSecondary border-b border-claude-border">
          🌍 国际平台
        </div>
        <div className="flex flex-col">{internationalPlatforms.map(renderPlatformItem)}</div>
        <div className="px-3 py-2 text-xs text-claude-textSecondary italic text-center">
          更多国际平台即将支持...
        </div>
      </div>

      {/* Right: Detail Panel */}
      <div className="flex-1 min-w-0 overflow-y-auto p-6 bg-claude-bg">
        <div className="max-w-xl space-y-5">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-2xl">{selectedConfig.icon}</span>
              <div>
                <h4 className="text-base font-medium text-claude-text">
                  {selectedConfig.name}设置
                </h4>
              </div>
            </div>
            <span
              className={`text-xs px-2.5 py-1 rounded-full font-medium ${statusInfo.bg} ${statusInfo.color}`}
            >
              {statusInfo.text}
            </span>
          </div>

          {/* Description */}
          <p className="text-xs text-claude-textSecondary">{selectedConfig.description}</p>

          {/* Steps */}
          <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-2">
            <h5 className="text-xs font-medium text-claude-textSecondary mb-2">操作步骤</h5>
            {selectedConfig.steps.map((step, idx) => (
              <div key={idx} className="flex items-start gap-2 text-sm text-claude-text">
                <span className="text-claude-accent font-medium shrink-0">{idx + 1}.</span>
                <span>{step}</span>
              </div>
            ))}
          </div>

          {/* Config manual link */}
          <a
            href={selectedConfig.configManualUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-claude-accent hover:underline"
          >
            配置手册 →
          </a>

          {/* Platform-specific config (QR or manual) */}
          {renderPlatformConfig()}

          {/* plan 098 W4 — 扫码后的真实自动启动状态（不是预写的「已连接」） */}
          {currentAutoStart && (
            <div
              className={`p-3 rounded-lg border text-sm ${
                currentAutoStart.phase === 'ready'
                  ? 'bg-green-50 border-green-200 text-green-700'
                  : currentAutoStart.phase === 'starting'
                    ? 'bg-yellow-50 border-yellow-200 text-yellow-700'
                    : 'bg-red-50 border-red-200 text-red-700'
              }`}
              data-testid="im-auto-start-banner"
            >
              {currentAutoStart.phase === 'starting' && (
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 border-2 border-yellow-500 border-t-transparent rounded-full animate-spin shrink-0" />
                  <span>已扫码，正在自动启动{platformName}连接…</span>
                </div>
              )}
              {currentAutoStart.phase === 'ready' && (
                <div className="flex items-center gap-2">
                  <span>✅</span>
                  <span>
                    {platformName}连接已自动启动，可直接使用（在{platformName}里发消息即可）。
                  </span>
                </div>
              )}
              {currentAutoStart.phase === 'error' && (
                <div className="space-y-2">
                  <div className="flex items-start gap-2">
                    <span className="shrink-0">❌</span>
                    <span>
                      自动启动失败：{currentAutoStart.message || '未知原因'}。
                      你仍可点下方按钮手动重试（凭证已保存）。
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRetryAutoStart}
                    disabled={gatewayLoading}
                    className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 disabled:opacity-50 transition-colors"
                  >
                    {gatewayLoading ? '启动中…' : '重试启动'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Test connectivity */}
          {selectedConfig.supportsTestConnectivity && (
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <button
                  onClick={handleTest}
                  disabled={testStatus === 'testing'}
                  className="flex items-center gap-2 px-3 py-2 border border-claude-border rounded-lg text-sm text-claude-text hover:bg-claude-surfaceInset transition-colors disabled:opacity-50"
                >
                  {testStatus === 'testing' ? (
                    <>
                      <span className="w-4 h-4 border-2 border-claude-accent border-t-transparent rounded-full animate-spin" />
                      测试中...
                    </>
                  ) : (
                    <>
                      <span>🔊</span>
                      测试连通性
                    </>
                  )}
                </button>
                {testStatus === 'success' && (
                  <span className="text-sm text-green-600">✅ 测试通过</span>
                )}
                {testStatus === 'error' && (
                  <span className="text-sm text-red-600">❌ 测试未通过</span>
                )}
              </div>

              {/* Detailed test results */}
              {testResult && (
                <div className="p-3 rounded-lg bg-claude-surface border border-claude-border space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                        testResult.verdict === 'pass'
                          ? 'bg-green-500/15 text-green-600'
                          : testResult.verdict === 'warn'
                          ? 'bg-yellow-500/15 text-yellow-600'
                          : 'bg-red-500/15 text-red-600'
                      }`}
                    >
                      {testResult.verdict === 'pass' ? '通过' : testResult.verdict === 'warn' ? '警告' : '失败'}
                    </span>
                    <span className="text-xs text-claude-textSecondary">
                      {new Date(testResult.tested_at * 1000).toLocaleString()}
                    </span>
                  </div>
                  {testResult.checks.map((check, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-xs">
                      <span
                        className={`shrink-0 mt-0.5 ${
                          check.level === 'pass'
                            ? 'text-green-600'
                            : check.level === 'warn'
                            ? 'text-yellow-600'
                            : check.level === 'info'
                            ? 'text-sky-600'
                            : 'text-red-600'
                        }`}
                      >
                        {check.level === 'pass' ? '✅' : check.level === 'warn' ? '⚠️' : check.level === 'info' ? 'ℹ️' : '❌'}
                      </span>
                      <div>
                        <span className="text-claude-text">{check.message}</span>
                        {check.suggestion && (
                          <p className="text-claude-textSecondary mt-0.5">{check.suggestion}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Gateway Sidecar Status — always visible */}
          <div className={`p-3 rounded-lg border space-y-2 ${
            effectiveSidecarStatus === 'running' ? 'bg-green-50 border-green-200' :
            effectiveSidecarStatus === 'starting' ? 'bg-yellow-50 border-yellow-200' :
            effectiveSidecarStatus === 'stopping' ? 'bg-gray-50 border-gray-300' :
            effectiveSidecarStatus === 'error' ? 'bg-red-50 border-red-200' :
            'bg-gray-50 border-gray-200'
          }`}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-claude-text">连接状态</span>
              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                effectiveSidecarStatus === 'running' ? 'bg-green-100 text-green-700' :
                effectiveSidecarStatus === 'starting' ? 'bg-yellow-100 text-yellow-700' :
                effectiveSidecarStatus === 'stopping' ? 'bg-gray-200 text-gray-700' :
                effectiveSidecarStatus === 'error' ? 'bg-red-100 text-red-700' :
                'bg-gray-100 text-gray-600'
              }`}>
                {effectiveSidecarStatus === 'running' ? '已启动' :
                 effectiveSidecarStatus === 'starting' ? '启动中' :
                 effectiveSidecarStatus === 'stopping' ? '停止中' :
                 effectiveSidecarStatus === 'error' ? '错误' : '已停止'}
              </span>
            </div>
            {/* ⭐ v1.0.34 plan 096 W5 —— 显式消歧：这里连的是 IM 平台，
                不是 ClawDao 自身的应用网关（agent-server / 5291）。 */}
            <div className="text-xs text-claude-textSecondary">
              {IM_GATEWAY_DISAMBIGUATION_HINT}
            </div>
            {gatewayStatus?.pid && (
              <div className="text-xs text-claude-textSecondary">PID: {gatewayStatus.pid}</div>
            )}
            {gatewayStatus?.qrUrl && (
              <div className="text-xs text-claude-textSecondary">
                QR: <a href={gatewayStatus.qrUrl} target="_blank" rel="noopener noreferrer" className="text-claude-accent hover:underline">{gatewayStatus.qrUrl.slice(0, 60)}...</a>
              </div>
            )}
            {gatewayStatus?.accountInfo && (
              <div className="text-xs text-green-600">
                账号: {(gatewayStatus.accountInfo as Record<string, string>).accountName ?? '已登录'}
              </div>
            )}
            {gatewayStatus?.lastError && (
              <div className="text-xs text-red-600">错误: {gatewayStatus.lastError}</div>
            )}
            {!gatewayStatus && (
              <div className="text-xs text-claude-textSecondary">
                点击「{startLabel}」开始接收消息
              </div>
            )}
          </div>

          {/* Gateway not started warning */}
          {selectedChannel.token && effectiveSidecarStatus === 'stopped' && (
            <div className="p-3 rounded-lg bg-yellow-50 border border-yellow-200 text-sm text-yellow-700">
              <div className="flex items-center gap-2">
                <span>⚠️</span>
                <span>Token 已保存，但{platformName}连接未启动。点击下方「{startLabel}」开始接收{platformName}消息。</span>
              </div>
            </div>
          )}

          {/* Gateway Controls */}
          <div className="flex items-center gap-3">
            {gatewayStatus?.status === 'running' || gatewayStatus?.status === 'starting' ? (
              <button
                onClick={handleStopGateway}
                disabled={gatewayLoading}
                className="flex items-center gap-2 px-4 py-2 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600 hover:bg-red-100 transition-colors disabled:opacity-50"
              >
                <span>⏹</span>
                {stopLabel}
              </button>
            ) : (
              <button
                onClick={handleStartGateway}
                disabled={gatewayLoading || !selectedChannel.token}
                className="flex items-center gap-2 px-4 py-2 bg-claude-accent text-white rounded-lg text-sm hover:bg-claude-accent/90 transition-colors disabled:opacity-50"
              >
                {gatewayLoading ? (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <span>▶</span>
                )}
                {startLabel}
              </button>
            )}
          </div>

          {/* Incoming + Outbound Messages (v1.0.29 — unified timeline) */}
          {(gatewayMessages.length > 0 || gatewayOutbound.length > 0) && (
            <div className="p-3 rounded-lg bg-claude-surface border border-claude-border space-y-2">
              <div className="flex items-center justify-between">
                <h5 className="text-xs font-medium text-claude-textSecondary">最近消息</h5>
                <span className="text-xs text-claude-textSecondary">
                  {gatewayMessages.length + gatewayOutbound.length} 条
                  {gatewayOutbound.length > 0 && (
                    <span className="ml-2">
                      ({gatewayOutbound.filter((o) => o.status === 'sent').length} 已发出)
                    </span>
                  )}
                </span>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {/* Render inbound + outbound in a single timeline, newest
                    first, deduped by id. We splice the two arrays and
                    sort by the relevant timestamp field. */}
                {[
                  ...gatewayMessages.map((m) => ({
                    kind: 'inbound' as const,
                    id: m.id,
                    platform: m.platform,
                    sender: m.senderId,
                    chatType: m.chatType,
                    content: m.content,
                    ts: m.receivedAt,
                    status: null as string | null,
                    error: null as string | null,
                  })),
                  ...gatewayOutbound.map((m) => ({
                    kind: 'outbound' as const,
                    id: m.id,
                    platform: m.platform,
                    sender: m.conversationId,
                    chatType: 'direct' as const,
                    content: m.content,
                    ts: m.sentAt ?? m.timestamp,
                    status: m.status,
                    error: m.error ?? null,
                  })),
                ]
                  .sort((a, b) => b.ts - a.ts)
                  .slice(0, 10)
                  .map((msg) => {
                    const isOutbound = msg.kind === 'outbound';
                    return (
                      <div
                        key={msg.id}
                        className={`text-xs p-2 rounded border ${
                          isOutbound
                            ? 'bg-blue-50 border-blue-200 ml-4'
                            : 'bg-claude-surfaceInset border-claude-border mr-4'
                        }`}
                      >
                        <div className="flex items-center gap-2 text-claude-textSecondary">
                          <span className="font-mono">[{msg.platform}]</span>
                          <span>{isOutbound ? '🤖' : msg.chatType === 'group' ? '👥' : '👤'}</span>
                          <span className="truncate">{msg.sender}</span>
                          {isOutbound && msg.status && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-medium ${
                              msg.status === 'sent' ? 'bg-green-100 text-green-700' :
                              msg.status === 'sending' ? 'bg-yellow-100 text-yellow-700' :
                              msg.status === 'failed' ? 'bg-red-100 text-red-700' :
                              'bg-gray-100 text-gray-600'
                            }`}>
                              {msg.status === 'sent' ? '✓已送达' :
                               msg.status === 'sending' ? '⏳发送中' :
                               msg.status === 'failed' ? '✗失败' : '⏭已跳过'}
                            </span>
                          )}
                          <span className="ml-auto text-claude-textSecondary">
                            {new Date(msg.ts).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="text-claude-text mt-1 break-words">
                          {msg.content || (msg.error ? <span className="text-red-600">{msg.error}</span> : '（无内容）')}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Account ID */}
          {selectedChannel.accountId && (
            <div className="px-3 py-2 rounded-md bg-green-50 text-green-700 text-sm font-mono">
              Account ID: {selectedChannel.accountId}
            </div>
          )}

          {/* Advanced settings */}
          <div>
            <button
              onClick={() => setShowAdvanced(!showAdvanced)}
              className="flex items-center gap-1 text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
            >
              <span>{showAdvanced ? '▼' : '▶'}</span>
              高级设置
            </button>
            {showAdvanced && (
              <div className="mt-3 p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
                {selectedConfig.advancedFields.map((field) => (
                  <div key={field}>
                    <label className="block text-xs text-claude-textSecondary mb-1 capitalize">
                      {field}
                    </label>
                    <input
                      type="text"
                      value={((selectedChannel.advanced as Record<string, string>)?.[field]) || ''}
                      onChange={(e) =>
                        updateChannel(selectedType, {
                          advanced: { ...(selectedChannel.advanced || {}), [field]: e.target.value },
                        })
                      }
                      placeholder={`输入 ${field}`}
                      className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ImSettingsTab;
