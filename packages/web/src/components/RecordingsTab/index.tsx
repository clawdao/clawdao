/**
 * v1.0.26 — 录播列表（A4-2，老板页入口）。
 *
 * 薄壳：仅消费 clawdao-live-studio 的 /api/v1/recordings API；
 * 录制引擎 / ffmpeg 合成 / workspace 管理全部归属 live-studio。
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  listRecordings,
  getWorkspace,
  setWorkspace,
  type RecordingItem,
} from '../../services/livestudio/livestudioClient';
import { ArrowPathIcon } from '@heroicons/react/24/solid';

export const RecordingsTab: React.FC = () => {
  const [items, setItems] = useState<RecordingItem[]>([]);
  const [workspace, setWorkspaceState] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await listRecordings();
      setItems(r.recordings);
      setWorkspaceState(r.workspace);
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleSaveWorkspace = useCallback(async () => {
    try {
      await setWorkspace(workspace);
      await refresh();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
  }, [workspace, refresh]);

  if (error && items.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="max-w-md p-6 rounded-lg bg-claude-surface border border-claude-border text-center">
          <h3 className="text-base font-semibold text-claude-text mb-2">live-studio 未连接</h3>
          <p className="text-sm text-claude-textSecondary mb-3">
            录播由 clawdao-live-studio 承载。请先启动：
          </p>
          <div className="text-xs text-left bg-claude-bg p-3 rounded mb-4 font-mono">
            cd ~/Documents/projects/Hub/clawdao-live-studio
            <br />
            bun run dev
          </div>
          <p className="text-xs text-red-400 mb-3 font-mono break-all">{error}</p>
          <button
            onClick={refresh}
            className="px-4 py-2 text-sm rounded-md bg-claude-accent text-white hover:bg-claude-accent/90"
          >
            重试
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center gap-2">
        <span className="text-xs text-claude-textSecondary">录播目录（live-studio workspace）：</span>
        <input
          value={workspace}
          onChange={(e) => setWorkspaceState(e.target.value)}
          className="flex-1 rounded-md bg-claude-bg border border-claude-border px-2 py-1 text-xs font-mono"
        />
        <button
          onClick={handleSaveWorkspace}
          className="px-2 py-1 text-xs rounded-md bg-claude-accent text-white hover:bg-claude-accent/90"
        >
          保存
        </button>
        <button
          onClick={refresh}
          className="px-2 py-1 text-xs rounded-md bg-claude-surface border border-claude-border hover:bg-claude-surfaceInset"
        >
          <ArrowPathIcon className={'w-3.5 h-3.5' + (loading ? ' animate-spin' : '')} />
        </button>
      </div>

      {items.length === 0 && !loading && (
        <p className="text-sm text-claude-textSecondary">
          暂无录播。舞台会话产生音频流后 live-studio 会自动录制，也可用录制按钮手动触发。
        </p>
      )}

      {items.length > 0 && (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-claude-textSecondary border-b border-claude-border">
              <th className="py-2">开始时间</th>
              <th>会话</th>
              <th>触发</th>
              <th>时长</th>
              <th>状态</th>
              <th>文件</th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.recording_id} className="border-b border-claude-border/50">
                <td className="py-2">{new Date(r.started_at).toLocaleString()}</td>
                <td className="font-mono text-xs">
                  {r.session_id}
                  {r.employee_id ? `（${r.employee_id}）` : ''}
                </td>
                <td>{r.trigger === 'auto' ? '自动' : '手动'}</td>
                <td>{r.duration_ms != null ? `${(r.duration_ms / 1000).toFixed(1)}s` : '—'}</td>
                <td
                  className={
                    r.status === 'failed'
                      ? 'text-red-400'
                      : r.status === 'completed'
                        ? 'text-green-400'
                        : 'text-yellow-400'
                  }
                >
                  {r.status}
                  {r.error ? <span className="block text-xs">{r.error}</span> : null}
                </td>
                <td className="text-xs font-mono">
                  {r.file_url ? (
                    <a className="text-claude-accent hover:underline" href={r.file_url}>
                      mp4
                    </a>
                  ) : (
                    '—'
                  )}
                  {r.files.srt ? ' · srt' : ''}
                  {r.files.json ? ' · json' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

export default RecordingsTab;
