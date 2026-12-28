/**
 * RuntimesTab — Plan 33 (v1.0.26) C1-3 / Phase 3 + v1.0.27 rewrite.
 *
 * Settings UI panel for the two bundled runtimes (Bun, Python) exposed
 * by agent-server. v1.0.27 redesigned this from a server-driven list
 * (which went blank whenever agent-server returned 500) into a static
 * pair of toggles backed by the persisted `AppSettings.embeddedRuntimes`
 * field. The agent-server `/api/runtimes` endpoint is still consulted
 * for status metadata (ready/exists/missing/version/source/arch) — when
 * the server is unreachable we show a soft "未响应" badge but the
 * toggles stay operable.
 *
 * Wiring:
 *   - Toggle state          → settingsSlice.embeddedRuntimes (persisted
 *                             via AppSettings → Tauri Store)
 *   - Status metadata       → GET  /api/runtimes
 *   - Redownload (stub)     → POST /api/runtimes/redownload
 *
 * ⭐ plan 076 W1：这两条原先走 `invoke('proxy_http_request', { req: { url:
 *   'http://127.0.0.1:5291/...' } })` —— ① **端口写死**；② 绕一层 Rust 命令
 *   才拿到一个 HTTP 响应。⇒ 改成**直连 gateway**（`fetchWithAuth`）：
 *   同源时用相对路径，浏览器形态与 Tauri 形态**同一条路**。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { fetchWithAuth } from '../../services/http/gatewayService';
import type { RootState, AppDispatch } from '../../store';
import { setEmbeddedRuntime } from '../../store/settingsSlice';

interface RuntimeInfo {
  name: string;
  version: string;
  path: string;
  exists: boolean;
  ready: boolean;
  detectedVersion: string | null;
  source: 'bundled' | 'user';
  arch: string;
}

interface RuntimesResponse {
  runtimes: RuntimeInfo[];
  ready: number;
}

interface RuntimeMeta {
  title: string;
  subtitle: string;
  logo: React.ReactNode;
}

const RUNTIME_META: Record<string, RuntimeMeta> = {
  bun: {
    title: 'Bun',
    subtitle: '允许使用本软件提供的 Bun 运行时（启动比 Node 快 3 倍）',
    logo: (
      <div className="w-9 h-9 rounded-lg bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center text-amber-700 dark:text-amber-300 text-sm font-bold">
        Bun
      </div>
    ),
  },
  python: {
    title: 'Python',
    subtitle: '允许使用本软件提供的 Python 运行时（脚本、自动化与数据处理）',
    logo: (
      <div className="w-9 h-9 rounded-lg bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-700 dark:text-blue-300 text-sm font-bold">
        Py
      </div>
    ),
  },
};

const RUNTIME_KEYS: Array<'bun' | 'python'> = ['bun', 'python'];

/**
 * ⚠️ 2026-11-03 —— 兜底值必须是**模块级常量**，不能写在 selector 里。
 *   `?? { bun: true, python: true }` 每次调用都新建一个对象 ⇒ 引用必变 ⇒
 *   react-redux 的快照比对永远判定「变了」⇒ **任何** store 变化都触发重渲染
 *   （React #185 的放大器之一）。
 */
const DEFAULT_EMBEDDED_RUNTIMES = { bun: true, python: true };

export const RuntimesTab: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const enabled = useSelector(
    (state: RootState) =>
      state.settings.settings?.embeddedRuntimes ?? DEFAULT_EMBEDDED_RUNTIMES,
  );

  const [statusList, setStatusList] = useState<RuntimeInfo[]>([]);
  const [readyCount, setReadyCount] = useState(0);
  const [serverReachable, setServerReachable] = useState(true);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [redownloading, setRedownloading] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusErr(null);
    try {
      const resp = await fetchWithAuth('/api/runtimes');
      if (!resp.ok) {
        throw new Error(`agent-server returned ${resp.status}`);
      }
      const parsed = (await resp.json()) as RuntimesResponse;
      setStatusList(parsed.runtimes);
      setReadyCount(parsed.ready);
      setServerReachable(true);
    } catch (e) {
      setStatusErr(e instanceof Error ? e.message : String(e));
      setStatusList([]);
      setReadyCount(0);
      setServerReachable(false);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const toggle = (name: 'bun' | 'python', value: boolean) => {
    dispatch(setEmbeddedRuntime({ name, enabled: value }));
  };

  const redownload = async (name: string) => {
    setRedownloading(name);
    try {
      // Phase 1.3 stub — full redownload pipeline lives in
      // scripts/ci/setup-embedded-services.cjs (called by the Rust
      // launcher on startup). This endpoint will be wired in a later
      // commit; for now it surfaces the action so the UI is honest.
      await fetchWithAuth('/api/runtimes/redownload', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    } catch (e) {
      setStatusErr(`重新下载 ${name} 失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRedownloading(null);
      // Re-fetch to pick up any change.
      fetchStatus();
    }
  };

  const findStatus = (name: string): RuntimeInfo | undefined =>
    statusList.find((rt) => rt.name === name);

  return (
    <div className="space-y-4">
      <p className="text-xs text-claude-textSecondary">
        允许使用随包提供的 Bun 和 Python 工具。关闭后，对应运行时不会被 agent 任务调用，但不会卸载本地文件。
      </p>

      <div className="space-y-3">
        {RUNTIME_KEYS.map((name) => {
          const meta = RUNTIME_META[name];
          if (!meta) return null;
          const status = findStatus(name);
          const isEnabled = enabled[name];
          return (
            <div
              key={name}
              className="flex items-center gap-3 p-3 rounded-lg border border-claude-border bg-claude-surface"
            >
              {meta.logo}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-claude-text">
                    {meta.title}
                  </span>
                  {status && (
                    <>
                      <span className="text-[11px] font-mono text-claude-textTertiary">
                        v{status.version}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded ${
                          status.ready
                            ? 'bg-green-500/15 text-green-600 dark:text-green-400'
                            : status.exists
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                              : 'bg-red-500/15 text-red-600 dark:text-red-400'
                        }`}
                      >
                        {status.ready
                          ? 'ready'
                          : status.exists
                            ? 'exists'
                            : 'missing'}
                      </span>
                    </>
                  )}
                </div>
                <p className="text-xs text-claude-textSecondary mt-0.5">
                  {meta.subtitle}
                </p>
                {status && status.detectedVersion && status.detectedVersion !== `v${status.version}` && (
                  <p className="text-[11px] text-claude-textTertiary mt-0.5 font-mono">
                    detected: {status.detectedVersion}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => redownload(name)}
                  disabled={!serverReachable || redownloading === name}
                  className="px-2.5 py-1 text-[11px] rounded border border-claude-border text-claude-textSecondary hover:bg-claude-surfaceInset disabled:opacity-50"
                  title={serverReachable ? '重新下载运行时' : 'agent-server 未响应，无法触发重新下载'}
                >
                  {redownloading === name ? '下载中…' : '重新下载'}
                </button>
                <label className="inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    onChange={(e) => toggle(name, e.target.checked)}
                    className="sr-only peer"
                    aria-label={`允许使用 ${meta.title} 运行时`}
                  />
                  <div className="w-9 h-5 rounded-full bg-claude-surfaceInset peer-checked:bg-claude-accent relative transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-4 after:h-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
                </label>
              </div>
            </div>
          );
        })}
      </div>

      <div className="pt-2 border-t border-claude-border text-[11px] text-claude-textTertiary space-y-1">
        {!serverReachable && !loadingStatus && (
          // Note: deliberately does NOT say "agent-server 未响应" — that
          // would be misleading. The agent-server may be perfectly healthy
          // (see 服务监控); the runtime-status endpoint is a separate,
          // optional probe. If the probe is down, the toggles still work
          // and only the ready/exists badges on each row are missing.
          <p>
            运行时状态获取失败 — 开关仍可切换，只是右侧 ready/exists 标签不可用。
            {statusErr && (
              <span className="ml-1 font-mono text-claude-textTertiary">({statusErr})</span>
            )}
            <button onClick={fetchStatus} className="ml-2 underline text-claude-textSecondary">
              重试
            </button>
          </p>
        )}
        {serverReachable && (
          <p>
            ready {readyCount} / {statusList.length}
            {statusList[0] && ` · arch ${statusList[0].arch}`}
          </p>
        )}
      </div>
    </div>
  );
};

// ⭐ plan 076 W1：原先这里有一份本地 `ProxyHttpResponse`（给 `proxy_http_request`
//   用的）—— 改成直连 gateway 后**不再需要** ⇒ 删掉（不留死类型）。

export default RuntimesTab;
