import React, { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@/services/tauri';

/**
 * SettingsPanel / ServicesTab — third-party service registry UI
 *
 * Plan 006 (embedded-services-architecture). Lists every service
 * currently registered (bundled + runtime-loaded) and exposes:
 *
 *   - add by URL  (probe → generate manifest → save)
 *   - add by JSON (paste a manifest)
 *   - start / stop / remove (runtime-loaded only)
 *   - status refresh (3s poll)
 *
 * ponytail: this panel does NOT mirror the design polish of
 * ServiceMonitorTab (gradient cards, ring charts). It's a registry,
 * not a monitor — a flat list with status dots is enough. Upgrade
 * when the use-case demands it.
 */

interface ServiceInfo {
  name: string;
  version: string;
  status: 'stopped' | 'starting' | 'running' | 'error';
  port: number;
  hostname: string;
  pid?: number | null;
  token?: string | null;
  startedAt?: string | null;
  error?: string | null;
}

interface AddServiceResult {
  success: boolean;
  path?: string | null;
  name?: string | null;
  error?: string | null;
}

interface ProbeResult {
  healthy: boolean;
  status?: number | null;
  openapi?: unknown;
  derivedName?: string | null;
  derivedManifest?: string | null;
  error?: string | null;
}

const POLL_INTERVAL = 3000;

const STATUS_COLOR: Record<ServiceInfo['status'], string> = {
  running: 'bg-green-500',
  starting: 'bg-amber-400 animate-pulse',
  stopped: 'bg-gray-400',
  error: 'bg-red-500',
};

const STATUS_LABEL: Record<ServiceInfo['status'], string> = {
  running: '运行中',
  starting: '启动中',
  stopped: '已停止',
  error: '错误',
};

export const ServicesTab: React.FC = () => {
  const { t } = useTranslation();
  const [services, setServices] = useState<ServiceInfo[]>([]);
  const [showAddUrl, setShowAddUrl] = useState(false);
  const [showAddJson, setShowAddJson] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<ServiceInfo[]>('list_services');
      setServices(list);
    } catch (e) {
      // list_services failure is non-fatal — just show empty state.
      console.warn('[ServicesTab] list_services failed:', e);
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_INTERVAL);
    return () => clearInterval(id);
  }, [refresh]);

  const handleRemove = async (name: string) => {
    setBusy(true);
    setError(null);
    try {
      await invoke<boolean>('remove_service', { name });
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async (name: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await invoke<{ success: boolean; error?: string | null }>('start_service', { name });
      if (!r.success) {
        setError(r.error || 'start failed');
      }
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">第三方服务</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => { setShowAddUrl(true); setShowAddJson(false); }}
            className="px-3 py-1.5 text-sm rounded bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50"
            disabled={busy}
          >
            通过 URL 添加
          </button>
          <button
            type="button"
            onClick={() => { setShowAddJson(true); setShowAddUrl(false); }}
            className="px-3 py-1.5 text-sm rounded bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50"
            disabled={busy}
          >
            通过 JSON 添加
          </button>
          <button
            type="button"
            onClick={refresh}
            className="px-3 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            刷新
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-red-300 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {showAddUrl && (
        <AddByUrlPanel
          onClose={() => setShowAddUrl(false)}
          onAdded={() => { setShowAddUrl(false); refresh(); }}
          onError={setError}
        />
      )}

      {showAddJson && (
        <AddByJsonPanel
          onClose={() => setShowAddJson(false)}
          onAdded={() => { setShowAddJson(false); refresh(); }}
          onError={setError}
        />
      )}

      <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-200 dark:divide-gray-700">
        {services.length === 0 ? (
          <div className="p-6 text-center text-sm text-gray-500">
            还没有任何第三方服务。点击「通过 URL 添加」或「通过 JSON 添加」来注册一个。
            <br />
            <span className="text-xs">
              也可以用 <code>clawdao-add-third-party-service</code> skill。
            </span>
          </div>
        ) : (
          services.map((svc) => (
            <div key={svc.name} className="p-3 flex items-center gap-3">
              <span className={`inline-block w-2.5 h-2.5 rounded-full ${STATUS_COLOR[svc.status]}`} />
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">
                  {svc.name} <span className="text-xs text-gray-500">v{svc.version}</span>
                </div>
                <div className="text-xs text-gray-500 truncate">
                  {STATUS_LABEL[svc.status]}
                  {svc.port ? ` · :${svc.port}` : ''}
                  {svc.error ? ` · ${svc.error}` : ''}
                </div>
              </div>
              <div className="flex gap-2">
                {svc.status !== 'running' && (
                  <button
                    type="button"
                    onClick={() => handleStart(svc.name)}
                    disabled={busy}
                    className="px-2 py-1 text-xs rounded border border-green-300 text-green-700 hover:bg-green-50 dark:hover:bg-green-900/30"
                  >
                    启动
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleRemove(svc.name)}
                  disabled={busy}
                  className="px-2 py-1 text-xs rounded border border-red-300 text-red-700 hover:bg-red-50 dark:hover:bg-red-900/30"
                >
                  移除
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <p className="text-xs text-gray-500">
        {t('settings.services.helpText', '服务清单位于 ~/.clawdao/services/*.json（由 core/paths::clawdao_config_home 解析）。重启应用或点击刷新以重新加载。')}
      </p>
    </div>
  );
};

const AddByUrlPanel: React.FC<{
  onClose: () => void;
  onAdded: () => void;
  onError: (msg: string) => void;
}> = ({ onClose, onAdded, onError }) => {
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [busy, setBusy] = useState(false);

  const handleProbe = async () => {
    setBusy(true);
    onError('');
    try {
      const r = await invoke<ProbeResult>('probe_service_url', {
        req: { url: url.trim(), bearerToken: token.trim() || null },
      });
      setProbe(r);
      if (!r.healthy) onError(r.error || 'health check failed');
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = async () => {
    if (!probe?.derivedManifest) {
      onError('probe first');
      return;
    }
    setBusy(true);
    try {
      const r = await invoke<AddServiceResult>('add_service', {
        req: { manifestJson: probe.derivedManifest, fileName: null },
      });
      if (r.success) {
        onAdded();
      } else {
        onError(r.error || 'add failed');
      }
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded border border-gray-200 dark:border-gray-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">通过 URL 添加</h3>
        <button onClick={onClose} className="text-xs text-gray-500 hover:text-gray-700">关闭</button>
      </div>
      <input
        type="text"
        placeholder="https://hermes.example.com"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        className="w-full px-2 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800"
      />
      <input
        type="password"
        placeholder="(可选) Bearer token"
        value={token}
        onChange={(e) => setToken(e.target.value)}
        className="w-full px-2 py-1.5 text-sm rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800"
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleProbe}
          disabled={!url || busy}
          className="px-3 py-1 text-sm rounded bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50"
        >
          探测
        </button>
        <button
          type="button"
          onClick={handleAdd}
          disabled={!probe?.healthy || busy}
          className="px-3 py-1 text-sm rounded bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50"
        >
          保存
        </button>
      </div>
      {probe && (
        <div className="text-xs text-gray-600 dark:text-gray-400">
          {probe.healthy ? (
            <>健康 ✓{probe.openapi ? ' · 发现 OpenAPI' : ''} · 名称: {probe.derivedName}</>
          ) : (
            <>不健康: {probe.error}</>
          )}
        </div>
      )}
    </div>
  );
};

const AddByJsonPanel: React.FC<{
  onClose: () => void;
  onAdded: () => void;
  onError: (msg: string) => void;
}> = ({ onClose, onAdded, onError }) => {
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);

  const handleAdd = async () => {
    setBusy(true);
    onError('');
    try {
      // Validate JSON locally first to avoid a round-trip.
      JSON.parse(json);
      const r = await invoke<AddServiceResult>('add_service', {
        req: { manifestJson: json, fileName: null },
      });
      if (r.success) {
        onAdded();
      } else {
        onError(r.error || 'add failed');
      }
    } catch (e) {
      onError(`invalid JSON: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded border border-gray-200 dark:border-gray-700 p-3 space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">通过 JSON 添加</h3>
        <button onClick={onClose} className="text-xs text-gray-500 hover:text-gray-700">关闭</button>
      </div>
      <textarea
        placeholder='{ "name": "hermes", "version": "1.0.0", "runtime": "remote", "proxyBaseUrl": "..." }'
        value={json}
        onChange={(e) => setJson(e.target.value)}
        rows={6}
        className="w-full px-2 py-1.5 text-xs font-mono rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800"
      />
      <button
        type="button"
        onClick={handleAdd}
        disabled={!json || busy}
        className="px-3 py-1 text-sm rounded bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50"
      >
        保存
      </button>
    </div>
  );
};

export default ServicesTab;
