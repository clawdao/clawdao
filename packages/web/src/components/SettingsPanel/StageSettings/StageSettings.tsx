/**
 * v1.0.26 — Stage Settings Tab（ADR-028 薄壳版）
 *
 * B2 舞台 / C3 录播由独立应用 clawdao-live-studio 承载，这里配置：
 *   1. live-studio 服务地址（StagePanel / RecordButton / RecordingsTab 共用）
 *   2. live-studio 录播 workspace 路径透传（A4-3）
 */

import React, { useEffect, useState, useCallback } from 'react';
import {
  setLiveStudioBaseUrl,
  liveStudioHealth,
  getWorkspace,
  setWorkspace,
  DEFAULT_LIVE_STUDIO_URL,
  type LiveStudioHealth,
} from '../../../services/livestudio/livestudioClient';
import { useAppDispatch, useAppSelector } from '../../../store/hooks';
import { persistSettings } from '../../../store/settingsSlice';
import { ArrowPathIcon, CheckCircleIcon, XCircleIcon } from '@heroicons/react/24/solid';

export const StageSettings: React.FC = () => {
  const dispatch = useAppDispatch();
  const settings = useAppSelector((s: any) => s.settings?.settings);
  const savedUrl = settings?.liveStudioUrl;
  const [url, setUrl] = useState(savedUrl ?? DEFAULT_LIVE_STUDIO_URL);
  const [workspace, setWorkspaceState] = useState('');
  const [health, setHealth] = useState<LiveStudioHealth | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wsMessage, setWsMessage] = useState<string | null>(null);

  const probe = useCallback(async () => {
    setChecking(true);
    setError(null);
    try {
      setLiveStudioBaseUrl(url);
      const h = await liveStudioHealth();
      setHealth(h);
      if (settings) {
        dispatch(persistSettings({ ...settings, liveStudioUrl: url }));
      }
      const ws = await getWorkspace();
      setWorkspaceState(ws.workspace);
    } catch (e: any) {
      setHealth(null);
      setError(e?.message ?? String(e));
    } finally {
      setChecking(false);
    }
  }, [url, settings, dispatch]);

  useEffect(() => {
    if (savedUrl) setLiveStudioBaseUrl(savedUrl);
    probe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveWorkspace = useCallback(async () => {
    setWsMessage(null);
    try {
      await setWorkspace(workspace);
      setWsMessage('已保存到 live-studio');
    } catch (e: any) {
      setWsMessage(e?.message ?? String(e));
    }
  }, [workspace]);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-base font-semibold text-claude-text">B2 舞台 / C3 录播（v1.0.26）</h3>
        <p className="text-xs text-claude-textSecondary mt-1">
          由独立应用 <code className="px-1 rounded bg-claude-bg">clawdao-live-studio</code> 承载
          （ADR-028：ClawDao 消费但不拥有）。liveact-server 对接、WebCodecs 渲染、
          录播合成（经 video-factory ffmpeg）都在 live-studio 内完成。
        </p>
      </div>

      <div className="space-y-3">
        <label className="block">
          <span className="text-xs text-claude-textSecondary">live-studio 服务地址</span>
          <div className="flex gap-2 mt-1">
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={DEFAULT_LIVE_STUDIO_URL}
              className="flex-1 rounded-md bg-claude-bg border border-claude-border px-3 py-2 text-sm font-mono"
            />
            <button
              onClick={probe}
              disabled={checking}
              className="px-3 py-2 text-sm rounded-md bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-50"
            >
              <ArrowPathIcon
                className={'w-4 h-4 inline-block mr-1' + (checking ? ' animate-spin' : '')}
              />
              {checking ? '检测中…' : '检测'}
            </button>
          </div>
        </label>

        <label className="block">
          <span className="text-xs text-claude-textSecondary">录播 workspace（透传 live-studio）</span>
          <div className="flex gap-2 mt-1">
            <input
              type="text"
              value={workspace}
              onChange={(e) => setWorkspaceState(e.target.value)}
              placeholder="~/Movies/clawdao/recordings/"
              disabled={!health}
              className="flex-1 rounded-md bg-claude-bg border border-claude-border px-3 py-2 text-sm font-mono disabled:opacity-50"
            />
            <button
              onClick={saveWorkspace}
              disabled={!health}
              className="px-3 py-2 text-sm rounded-md bg-claude-accent text-white hover:bg-claude-accent/90 disabled:opacity-50"
            >
              保存
            </button>
          </div>
          {wsMessage && <p className="text-xs text-claude-textSecondary mt-1">{wsMessage}</p>}
        </label>
      </div>

      <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
        {checking && <div className="text-sm text-claude-textSecondary">检测中…</div>}
        {!checking && health && (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm">
              <CheckCircleIcon className="w-5 h-5 text-green-400" />
              <span className="text-claude-text">live-studio 连接成功</span>
            </div>
            <div className="text-xs text-claude-textSecondary font-mono">
              v{health.version} · liveact {health.liveact_reachable ? '✅' : '⚠️ 不可达'} ·
              video-factory {health.video_factory_reachable ? '✅' : '⚠️ 不可达'}
            </div>
            {!health.liveact_reachable && (
              <div className="text-xs text-claude-textSecondary">
                liveact-server 未启动：
                <code className="px-1 rounded bg-claude-bg">
                  cd clawdao-live-studio/infra && docker compose up -d
                </code>
              </div>
            )}
          </div>
        )}
        {!checking && error && (
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm">
              <XCircleIcon className="w-5 h-5 text-red-400" />
              <span className="text-claude-text">连接失败</span>
            </div>
            <div className="text-xs text-red-400 font-mono break-all">{error}</div>
            <div className="text-xs text-claude-textSecondary mt-2">
              启动方法：
              <code className="px-1 rounded bg-claude-bg">
                cd ~/Documents/projects/Hub/clawdao-live-studio && bun run dev
              </code>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default StageSettings;
