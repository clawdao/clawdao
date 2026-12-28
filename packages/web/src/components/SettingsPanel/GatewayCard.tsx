import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  startGateway,
  stopGateway,
  restartGateway,
  getGatewayStatus,
  gatewayHealth,
  listSessions,
} from '../../services/http/gatewayService';
import type { GatewayInfo } from '../../services/http/gatewayService';
import {
  CpuChipIcon,
  ArrowPathIcon,
  PlayIcon,
  StopIcon,
  BoltIcon,
  ClockIcon,
  UserGroupIcon,
  SignalIcon,
} from '@heroicons/react/24/solid';

type GatewayStatus = 'stopped' | 'starting' | 'running' | 'error';

export const GatewayCard: React.FC = () => {
  const [status, setStatus] = useState<GatewayStatus>('stopped');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [uptime, setUptime] = useState<string>('--');
  const [activeSessions, setActiveSessions] = useState(0);
  const [healthLatency, setHealthLatency] = useState<number | null>(null);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ── Polling ─────────────────────────────────────────────────

  const pollStatus = useCallback(async () => {
    try {
      const info: GatewayInfo = await getGatewayStatus();
      const newStatus = info.status as GatewayStatus;
      setStatus(newStatus);

      if (newStatus === 'running') {
        setErrorMsg(null);

        if (info.startedAt) {
          const elapsed = Math.floor((Date.now() - new Date(info.startedAt).getTime()) / 1000);
          setUptime(formatUptime(elapsed));
        }

        try {
          const healthStart = performance.now();
          await gatewayHealth();
          setHealthLatency(Math.round(performance.now() - healthStart));
        } catch {
          setHealthLatency(null);
        }

        try {
          const sessions = await listSessions();
          // ponytail: plan 18 stage 3 — listSessions now returns the
          // full SessionInfo[] from `SessionManager.list()`. UI cares
          // about count, not the total wrapper, which the new shape
          // dropped because `sessions.length` is the same thing.
          setActiveSessions(sessions.sessions?.length ?? 0);
        } catch {
          // sessions endpoint may not be available
        }
      } else if (newStatus === 'stopped' || newStatus === 'error') {
        setUptime('--');
        setActiveSessions(0);
        setHealthLatency(null);
        if (newStatus === 'error' && info.error) {
          setErrorMsg(info.error);
        }
      }
    } catch {
      setStatus('stopped');
      setUptime('--');
      setActiveSessions(0);
      setHealthLatency(null);
    }
  }, []);

  useEffect(() => {
    pollStatus();
    pollingRef.current = setInterval(pollStatus, 5000);
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, [pollStatus]);

  // ── Actions ─────────────────────────────────────────────────

  const handleStart = useCallback(async () => {
    setStatus('starting');
    try {
      const result = await startGateway();
      setStatus(result.success ? 'running' : 'error');
      if (!result.success) setErrorMsg(result.error || '启动失败');
      else setErrorMsg(null);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || '启动异常');
    }
  }, []);

  const handleStop = useCallback(async () => {
    try {
      await stopGateway();
      setStatus('stopped');
      setErrorMsg(null);
    } catch (err: any) {
      setErrorMsg(err?.message || '停止异常');
    }
  }, []);

  const handleRestart = useCallback(async () => {
    setStatus('starting');
    try {
      const result = await restartGateway();
      setStatus(result.success ? 'running' : 'error');
      if (!result.success) setErrorMsg(result.error || '重启失败');
      else setErrorMsg(null);
    } catch (err: any) {
      setStatus('error');
      setErrorMsg(err?.message || '重启异常');
    }
  }, []);

  const statusBadge = (() => {
    switch (status) {
      case 'running':  return 'bg-green-100 text-green-700';
      case 'starting': return 'bg-yellow-100 text-yellow-700';
      case 'error':    return 'bg-red-100 text-red-700';
      default:         return 'bg-gray-100 text-gray-600';
    }
  })();

  const statusLabel = (() => {
    switch (status) {
      case 'running':  return '运行中';
      case 'starting': return '启动中';
      case 'error':    return '异常';
      default:         return '已停止';
    }
  })();

  const statusDot = (() => {
    switch (status) {
      case 'running':  return 'bg-green-500';
      case 'starting': return 'bg-yellow-500 animate-pulse';
      case 'error':    return 'bg-red-500';
      default:         return 'bg-gray-500';
    }
  })();

  return (
    <div className="p-4 rounded-lg bg-claude-surface border border-claude-border">
      {/* Header row */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-claude-accent/10 flex items-center justify-center">
            <CpuChipIcon className="w-5 h-5 text-claude-accent" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-claude-text">Pi 网关</h3>
            <p className="text-xs text-claude-textSecondary">
              系统内置 Agent 运行时引擎（所有数字员工运行于此）
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className={`w-2.5 h-2.5 rounded-full ${statusDot}`} />
            <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusBadge}`}>
              {statusLabel}
            </span>
          </div>
          {/* Action buttons */}
          <div className="flex items-center gap-1">
            {status === 'stopped' && (
              <button onClick={handleStart}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-green-500 text-white text-xs font-medium hover:bg-green-600 transition-colors">
                <PlayIcon className="w-3.5 h-3.5" />
                启动
              </button>
            )}
            {status === 'error' && (
              <button onClick={handleRestart}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-500 text-white text-xs font-medium hover:bg-red-600 transition-colors">
                <ArrowPathIcon className="w-3.5 h-3.5" />
                重启
              </button>
            )}
            {status === 'running' && (
              <>
                <button onClick={handleRestart}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-xs font-medium hover:bg-claude-border transition-colors">
                  <ArrowPathIcon className="w-3.5 h-3.5" />
                  重启
                </button>
                <button onClick={handleStop}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-yellow-500/10 text-yellow-600 text-xs font-medium hover:bg-yellow-500/20 transition-colors">
                  <StopIcon className="w-3.5 h-3.5" />
                  停止
                </button>
              </>
            )}
            {status === 'starting' && (
              <span className="flex items-center gap-1 px-3 py-1.5 text-yellow-600 text-xs">
                <ArrowPathIcon className="w-3.5 h-3.5 animate-spin" />
                启动中...
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Metrics grid */}
      <div className="grid grid-cols-3 gap-4">
        <div className="p-3 rounded-lg bg-claude-surfaceInset">
          <div className="flex items-center gap-1.5 text-xs text-claude-textSecondary mb-1">
            <ClockIcon className="w-3.5 h-3.5" />
            运行时长
          </div>
          <div className="text-lg font-semibold text-claude-text">{uptime}</div>
        </div>
        <div className="p-3 rounded-lg bg-claude-surfaceInset">
          <div className="flex items-center gap-1.5 text-xs text-claude-textSecondary mb-1">
            <SignalIcon className="w-3.5 h-3.5" />
            响应延迟
          </div>
          <div className={`text-lg font-semibold font-mono ${
            healthLatency !== null && healthLatency > 1000 ? 'text-red-500' : 'text-claude-text'
          }`}>
            {healthLatency !== null ? `${healthLatency}ms` : '--'}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-claude-surfaceInset">
          <div className="flex items-center gap-1.5 text-xs text-claude-textSecondary mb-1">
            <UserGroupIcon className="w-3.5 h-3.5" />
            活跃 Session
          </div>
          <div className="text-lg font-semibold text-claude-text">{activeSessions}</div>
        </div>
      </div>

      {/* Error display */}
      {errorMsg && (
        <div className="mt-3 p-2 rounded bg-red-500/10 border border-red-500/20 text-red-500 text-xs">
          {errorMsg}
        </div>
      )}

      {/* Auto-refresh indicator */}
      <div className="mt-3 flex items-center gap-1.5 text-[10px] text-claude-textSecondary">
        <ArrowPathIcon className="w-2.5 h-2.5" />
        每 5 秒自动刷新
      </div>
    </div>
  );
};

/** Format seconds into human-readable uptime */
function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export default GatewayCard;
