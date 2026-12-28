/**
 * McpPublishDialog —— 选一个「我创建的 MCP」发布到市场
 *
 * ⭐ v1.0.37 / plan 162：把「发布我的 MCP」做成**真能走通**的流程，
 *   而不是又一个死按钮。
 *
 * 流程：选条目 → 构造正文（`buildMcpSnapshot`）→ 交给 `MarketplacePublishModal`
 *   （DDN-Hub 的发布表单，snapshot 作为 `configSnapshot` 随草稿提交）。
 *
 * ⚠️ **凭证不出门**：正文只带 env 的**键名**，值永远留在用户本机。
 */

import React, { useEffect, useState } from 'react';
import type { MCPServerConfig } from '../../../services/mcp/types';
import type { MarketplaceSnapshot } from '../../../services/marketplace/marketplaceTransfer';
import { buildMcpSnapshot } from '../../../services/marketplace/assetSnapshots';

export interface McpPublishDialogProps {
  open: boolean;
  /** 可发布的 MCP（「我创建的」= 企业级） */
  servers: MCPServerConfig[];
  onClose: () => void;
  /** 选好了 ⇒ 把正文交出去（父组件负责打开发布表单） */
  onPublish: (snapshot: MarketplaceSnapshot) => void;
}

export const McpPublishDialog: React.FC<McpPublishDialogProps> = ({
  open,
  servers,
  onClose,
  onPublish,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedId(servers[0]?.id ?? null);
      setError(null);
    }
  }, [open, servers]);

  if (!open) return null;

  const handleConfirm = () => {
    const server = servers.find((s) => s.id === selectedId);
    if (!server) {
      setError('先选一个 MCP');
      return;
    }
    try {
      onPublish(buildMcpSnapshot({ server }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-label="关闭" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="发布 MCP 到市场"
        className="relative w-[560px] max-w-[92vw] bg-claude-surface rounded-xl shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-claude-border">
          <div>
            <h2 className="text-base font-semibold text-claude-text">发布 MCP 到「发现」市场</h2>
            <p className="text-xs text-claude-textSecondary mt-0.5">
              选一个要发布的 MCP —— 凭证（env 的值）不会随发布离开你的机器
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-claude-surfaceInset text-claude-textSecondary"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {servers.length === 0 ? (
            <p className="text-sm text-claude-textSecondary text-center py-6">
              还没有「我创建的」MCP —— 先在「我的 MCP → 我创建的」里新建一个。
            </p>
          ) : (
            <div className="space-y-2">
              {servers.map((s) => (
                <label
                  key={s.id}
                  className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                    selectedId === s.id
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border hover:border-claude-accent/50'
                  }`}
                >
                  <input
                    type="radio"
                    name="mcp-publish-target"
                    checked={selectedId === s.id}
                    onChange={() => setSelectedId(s.id)}
                    className="mt-1"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-claude-text truncate">
                      {s.name_zh || s.name}
                    </span>
                    <span className="block text-xs text-claude-textSecondary mt-0.5 line-clamp-2">
                      {s.description_zh || s.description}
                    </span>
                    {s.requiredEnvKeys?.length > 0 && (
                      <span className="block text-[11px] text-claude-textSecondary mt-1">
                        需要安装方填写：{s.requiredEnvKeys.join(' / ')}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="mt-3 text-xs text-red-500">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-3 px-5 py-3 border-t border-claude-border">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={servers.length === 0}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium disabled:opacity-50"
          >
            下一步：填写发布信息
          </button>
        </div>
      </div>
    </div>
  );
};

export default McpPublishDialog;
