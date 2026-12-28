import React, { useState, useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState, AppDispatch } from '../../store';
import { updateServerRuntime } from '../../store/settingsSlice';
import { agentRouter } from '../../services/agentRouter';
import { GatewayCard } from './GatewayCard';

export const ServerConnectionTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);
  const busState = useSelector((state: RootState) => state.daoBus);
  const [showToken, setShowToken] = useState(false);
  const [busConnected, setBusConnected] = useState(false);

  useEffect(() => {
    const check = () => {
      setBusConnected(agentRouter.isConnected());
    };
    check();
    const interval = setInterval(check, 5000);
    return () => clearInterval(interval);
  }, []);

  const handleReconnect = async () => {
    try {
      await agentRouter.refresh();
    } catch (e) {
      console.error('[ServerConnectionTab] Reconnect failed:', e);
    }
  };

  const serverConnected = busState.connection?.connected ?? false;

  if (!settings) return <div className="text-claude-textSecondary">{t('common.loading')}</div>;

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-medium text-claude-text">{t('settingsServerConnection.title')}</h2>

      {/* Connection Status */}
      <div className="space-y-3">
        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border flex items-center justify-between">
          <div>
            <div className="text-sm font-medium text-claude-text">{t('settingsConnection.serverStatus')}</div>
            <div className="text-xs text-claude-textSecondary mt-1">
              ClawDao Server Runtime
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={`text-sm font-medium ${serverConnected ? 'text-green-400' : 'text-red-400'}`}>
              {serverConnected ? t('settingsConnection.connected') : t('settingsConnection.disconnected')}
            </span>
            <button
              onClick={handleReconnect}
              className="px-3 py-1.5 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-xs hover:bg-claude-surfaceHover transition-colors"
            >
              {t('settingsConnection.reconnect')}
            </button>
          </div>
        </div>

        <div className="p-4 rounded-lg bg-claude-surface border border-claude-border flex items-center justify-between">
          <div>
            <div className="text-sm font-medium text-claude-text">{t('settingsConnection.moduleBus')}</div>
            <div className="text-xs text-claude-textSecondary mt-1">
              WebSocket {busConnected ? 'connected' : 'disconnected'}
            </div>
          </div>
          <span className={`text-sm font-medium ${busConnected ? 'text-green-400' : 'text-red-400'}`}>
            {busConnected ? t('settingsConnection.connected') : t('settingsConnection.disconnected')}
          </span>
        </div>
      </div>

      {/* Pi Gateway */}
      <div className="pt-2">
        <GatewayCard />
      </div>

      {/* Server Configuration */}
      <div className="space-y-3 pt-2 border-t border-claude-border">
        <h3 className="text-sm font-medium text-claude-text">{t('settingsServer.title')}</h3>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsServer.port')}</label>
          <input
            type="number"
            value={settings.serverRuntime.port}
            onChange={(e) =>
              dispatch(updateServerRuntime({ port: parseInt(e.target.value, 10) }))
            }
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsServer.hostname')}</label>
          <select
            value={settings.serverRuntime.hostname || '127.0.0.1'}
            onChange={(e) =>
              dispatch(updateServerRuntime({ hostname: e.target.value }))
            }
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          >
            <option value="127.0.0.1">{t('settingsServer.localOnly')}</option>
            <option value="0.0.0.0">{t('settingsServer.remoteAccess')}</option>
          </select>
          <p className="text-xs text-claude-textSecondary mt-1">{t('settingsServer.remoteHint')}</p>
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">{t('settingsServer.authToken')}</label>
          <div className="flex gap-2">
            <input
              type={showToken ? 'text' : 'password'}
              value={settings.serverRuntime.authToken || ''}
              onChange={(e) =>
                dispatch(updateServerRuntime({ authToken: e.target.value || undefined }))
              }
              placeholder={t('settingsServer.optional')}
              className="flex-1 px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
            />
            <button
              onClick={() => setShowToken(!showToken)}
              className="px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-textSecondary text-sm hover:text-claude-text"
            >
              {showToken ? t('settingsServer.hide') : t('settingsServer.show')}
            </button>
          </div>
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">
            {t('settingsServer.heartbeatInterval')}
          </label>
          <input
            type="number"
            value={settings.serverRuntime.heartbeatIntervalMs}
            onChange={(e) =>
              dispatch(updateServerRuntime({ heartbeatIntervalMs: parseInt(e.target.value, 10) }))
            }
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>

        <div>
          <label className="block text-sm text-claude-textSecondary mb-1">
            {t('settingsServer.reconnectMaxDelay')}
          </label>
          <input
            type="number"
            value={settings.serverRuntime.reconnectMaxDelayMs}
            onChange={(e) =>
              dispatch(
                updateServerRuntime({ reconnectMaxDelayMs: parseInt(e.target.value, 10) })
              )
            }
            className="w-full px-3 py-2 rounded-lg bg-claude-surfaceInset border border-claude-border text-claude-text text-sm focus:outline-none focus:border-claude-accent"
          />
        </div>
      </div>
    </div>
  );
};
