/**
 * 连接监控 —— 「连接状态」面板
 *
 * 把 agent-server / 子应用 dev server / 本地模型 / 侧车的端口与归属摆到台面上：
 * 谁在跑、占哪个端口、被谁占了、能不能停。数据来自 3s 轮询的 `useEndpoints`。
 *
 * ponytail: 只在「有东西在跑 / 有冲突 / 探测失败」时渲染 —— 空态不占地方，
 * 应用页本来就干净。要常显再加。
 */
import { useState } from 'react';
import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { cleanOrphan, stopEndpoint } from '../service';
import { useEndpoints } from '../hooks/useEndpoints';
import type { EndpointState, EndpointStatus } from '../types';

const DOT: Record<EndpointState, string> = {
  running: 'bg-emerald-500',
  starting: 'bg-amber-500 animate-pulse',
  stopped: 'bg-claude-textSecondary/40',
  conflict: 'bg-rose-500',
};

const KIND_LABEL: Record<string, string> = {
  service: '服务',
  project: '应用',
  model: '模型',
  agent: '智能体',
  process: '进程',
};

export function EndpointMonitor({ className = '' }: { className?: string }) {
  const { endpoints, error, refresh } = useEndpoints();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  // 已停止的不展示（ProjectList / 服务页已有自己的空态）
  const visible = endpoints.filter((e) => e.state !== 'stopped');
  const conflicts = visible.filter((e) => e.state === 'conflict').length;
  const running = visible.filter((e) => e.state === 'running').length;

  if (visible.length === 0 && !error) return null;

  const run = async (ep: EndpointStatus, fn: () => Promise<string | void>) => {
    setBusy(ep.id);
    setNotice(null);
    try {
      const text = await fn();
      setNotice({ tone: 'ok', text: text || `已停止 ${ep.label}` });
      await refresh();
    } catch (err) {
      setNotice({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`mb-4 rounded-xl border border-claude-border bg-claude-surface ${className}`}>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-claude-borderLight">
        <span className="text-xs font-medium text-claude-text">连接状态</span>
        <span className="text-xs text-claude-textSecondary">
          {running} 运行中
          {conflicts > 0 && <span className="text-rose-500"> · {conflicts} 端口冲突</span>}
        </span>
        <button
          onClick={() => void refresh()}
          title="立即刷新"
          className="ml-auto p-1 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset transition-colors"
        >
          <ArrowPathIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-rose-500">
          <ExclamationTriangleIcon className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">状态探测失败：{error}</span>
        </div>
      )}

      <ul className="divide-y divide-claude-borderLight">
        {visible.map((ep) => (
          <li key={ep.id} className="flex items-center gap-2 px-3 py-2 text-xs">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT[ep.state]}`} />
            <span className="font-medium text-claude-text truncate max-w-[10rem]" title={ep.label}>
              {ep.label}
            </span>
            <span className="text-claude-textSecondary shrink-0">
              {KIND_LABEL[ep.kind] ?? ep.kind}
            </span>
            {ep.port && (
              <span className="font-mono text-claude-textSecondary shrink-0">:{ep.port}</span>
            )}
            <span className="text-claude-textSecondary truncate">
              {ep.state === 'conflict' ? (
                <span className="text-rose-500" title={ep.detail ?? undefined}>
                  被 {ep.occupiedBy ?? '未知进程'}
                  {ep.occupiedByPid ? `（pid ${ep.occupiedByPid}）` : ''} 占用
                </span>
              ) : ep.state === 'starting' ? (
                '启动中…'
              ) : (
                ep.detail ?? ep.url ?? ''
              )}
            </span>

            <span className="ml-auto flex items-center gap-1 shrink-0">
              {ep.state === 'conflict' && ep.occupiedByPid && (
                <button
                  disabled={busy === ep.id}
                  onClick={() => void run(ep, () => cleanOrphan(ep.port!))}
                  className="px-2 py-0.5 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40 transition-colors"
                >
                  清理
                </button>
              )}
              {ep.owned && (ep.state === 'running' || ep.state === 'starting') && (
                <button
                  disabled={busy === ep.id}
                  onClick={() => void run(ep, () => stopEndpoint(ep))}
                  className="px-2 py-0.5 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceInset disabled:opacity-40 transition-colors"
                >
                  {busy === ep.id ? '处理中…' : '停止'}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>

      {notice && (
        <div
          className={`px-3 py-2 text-xs border-t border-claude-borderLight ${
            notice.tone === 'ok' ? 'text-claude-textSecondary' : 'text-rose-500'
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}
