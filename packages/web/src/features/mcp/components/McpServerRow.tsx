/**
 * McpServerRow —— MCP 服务的「列表视图」紧凑行
 *
 * 与 `McpServerCard` 是同一条数据的两种形态：字段、徽标判据、动作完全相同，
 * 只是布局从卡片改为单行，便于一屏看更多条目。
 */

import React from 'react';
import {
  CheckCircleIcon,
  XCircleIcon,
  ChevronRightIcon,
  PencilIcon,
  TrashIcon,
} from '@heroicons/react/24/solid';
import type { MCPServerConfig } from '../../../services/mcp/types';
import { authTypeLabel } from './McpServerCard';

export interface McpServerRowProps {
  server: MCPServerConfig;
  defaultId?: string | null;
  categoryLabel?: string;
  authLabel?: string;
  enterprise?: boolean;
  onOpen: (server: MCPServerConfig) => void;
  onEdit?: (server: MCPServerConfig) => void;
  onDelete?: (server: MCPServerConfig) => void;
}

export const McpServerRow: React.FC<McpServerRowProps> = ({
  server,
  defaultId,
  categoryLabel,
  authLabel,
  enterprise,
  onOpen,
  onEdit,
  onDelete,
}) => {
  const isDefault = !!defaultId && server.id === defaultId;
  const title = server.name_zh || server.name;

  return (
    <div
      data-testid="mcp-row"
      data-mcp-id={server.id}
      onClick={() => onOpen(server)}
      className="flex items-center gap-3 px-3 py-2 rounded-lg border border-claude-border bg-claude-surface hover:border-claude-accent/50 cursor-pointer transition-colors"
    >
      {server.icon && (
        <span className="text-base leading-none shrink-0" aria-hidden="true">
          {server.icon}
        </span>
      )}
      <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
        <span className="text-sm font-medium text-claude-text truncate">{title}</span>
        {isDefault && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent text-white font-medium shrink-0">
            默认
          </span>
        )}
        {enterprise && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 shrink-0">
            企业级
          </span>
        )}
        <span className="text-xs text-claude-textSecondary truncate hidden md:inline">
          {server.description_zh || server.description}
        </span>
      </div>
      <div className="shrink-0 flex items-center gap-2">
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary hidden lg:inline">
          {categoryLabel}
        </span>
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary hidden lg:inline">
          {authLabel ?? authTypeLabel(server.authType)}
        </span>
        {server.enabled ? (
          <CheckCircleIcon className="w-4 h-4 text-green-500 shrink-0" aria-label="已启用" />
        ) : (
          <XCircleIcon className="w-4 h-4 text-claude-textSecondary shrink-0" aria-label="未启用" />
        )}
        {onEdit && (
          <button
            type="button"
            aria-label={`编辑 ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onEdit(server);
            }}
            className="p-1 rounded text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
          >
            <PencilIcon className="w-3.5 h-3.5" />
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            aria-label={`删除 ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(server);
            }}
            className="p-1 rounded text-red-400 hover:bg-red-50 transition-colors"
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </button>
        )}
        <ChevronRightIcon className="w-4 h-4 text-claude-textSecondary shrink-0" />
      </div>
    </div>
  );
};

export default McpServerRow;
