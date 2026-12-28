// @ts-nocheck
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface MCPServerConfig {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string;
  baseUrl?: string;
  headers?: string;
  enabled: boolean;
}

export const MCPTab: React.FC = () => {
  const { t } = useTranslation();
  const [servers, setServers] = useState<MCPServerConfig[]>([]);
  const [editing, setEditing] = useState<MCPServerConfig | null>(null);

  const handleAdd = () => {
    const server: MCPServerConfig = {
      id: crypto.randomUUID(),
      name: t('settings.mcp.newServerName'),
      transport: 'http',
      baseUrl: 'http://localhost:3000',
      enabled: true,
    };
    setServers([...servers, server]);
    setEditing(server);
  };

  const handleSave = (server: MCPServerConfig) => {
    setServers(servers.map((s) => (s.id === server.id ? server : s)));
    setEditing(null);
  };

  const handleDelete = (id: string) => {
    setServers(servers.filter((s) => s.id !== id));
    if (editing?.id === id) setEditing(null);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium text-claude-text">{t('settings.mcp.title')}</h3>
        <button
          onClick={handleAdd}
          className="px-3 py-1.5 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors"
        >
          {t('settings.mcp.addServer')}
        </button>
      </div>

      <div className="space-y-3">
        {servers.map((server) => (
          <div key={server.id} className="bg-claude-surface rounded-lg border border-claude-border p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <h4 className="font-medium text-claude-text">{server.name}</h4>
                <span
                  className={`text-xs px-2 py-0.5 rounded-full ${
                    server.enabled ? 'bg-green-500/10 text-green-400' : 'bg-gray-500/10 text-gray-400'
                  }`}
                >
                  {server.enabled ? t('settings.mcp.enabled') : t('settings.mcp.disabled')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setEditing(server)}
                  className="text-xs text-claude-accent hover:underline"
                >
                  {t('settings.mcp.edit')}
                </button>
                <button
                  onClick={() => handleDelete(server.id)}
                  className="text-xs text-red-400 hover:text-red-300"
                >
                  {t('settings.mcp.delete')}
                </button>
              </div>
            </div>

            {editing?.id === server.id ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.name')}</label>
                  <input
                    type="text"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.transport')}</label>
                  <select
                    value={editing.transport}
                    onChange={(e) => setEditing({ ...editing, transport: e.target.value as 'stdio' | 'http' })}
                    className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                  >
                    <option value="http">HTTP</option>
                    <option value="stdio">stdio</option>
                  </select>
                </div>

                {editing.transport === 'stdio' ? (
                  <>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.command')}</label>
                      <input
                        type="text"
                        value={editing.command || ''}
                        onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                        placeholder="npx @modelcontextprotocol/server-filesystem"
                        className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.args')}</label>
                      <input
                        type="text"
                        value={editing.args || ''}
                        onChange={(e) => setEditing({ ...editing, args: e.target.value })}
                        placeholder="/path/to/directory"
                        className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.baseUrl')}</label>
                      <input
                        type="text"
                        value={editing.baseUrl || ''}
                        onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                        placeholder="http://localhost:3000"
                        className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">{t('settings.mcp.headers')}</label>
                      <textarea
                        value={editing.headers || ''}
                        onChange={(e) => setEditing({ ...editing, headers: e.target.value })}
                        placeholder='{"Authorization": "Bearer token"}'
                        rows={3}
                        className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
                      />
                    </div>
                  </>
                )}

                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={editing.enabled}
                    onChange={(e) => setEditing({ ...editing, enabled: e.target.checked })}
                    className="rounded border-claude-border"
                  />
                  <label className="text-sm text-claude-text">{t('settings.mcp.enabledLabel')}</label>
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => handleSave(editing)}
                    className="px-3 py-1.5 bg-claude-accent text-white rounded text-sm"
                  >
                    {t('settings.mcp.save')}
                  </button>
                  <button
                    onClick={() => setEditing(null)}
                    className="px-3 py-1.5 bg-claude-surfaceInset text-claude-text rounded text-sm"
                  >
                    {t('settings.mcp.cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="text-sm text-claude-textSecondary">
                <div>{t('settings.mcp.transport')}: {server.transport}</div>
                {server.transport === 'stdio' ? (
                  <div>{t('settings.mcp.command')}: {server.command || '—'}</div>
                ) : (
                  <div>{t('settings.mcp.url')}: {server.baseUrl || '—'}</div>
                )}
              </div>
            )}
          </div>
        ))}

        {servers.length === 0 && (
          <div className="text-center text-claude-textSecondary py-8">
            {t('settings.mcp.empty')}
          </div>
        )}
      </div>
    </div>
  );
};
