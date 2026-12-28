/**
 * McpServerCard —— MCP 服务卡片
 *
 * ⭐ v1.0.37 / plan 162：能力中心 MCP 页的卡片形态（demo v2/v3）。
 *   卡片是**列表项**，不是详情 —— 详情走 `McpServerForm` 弹窗。
 *
 * ⚠️ 「默认」徽标的判据**只有一处**：`server.id === defaultId`
 *   （`defaultId` 来自 `services/mcp/defaultServer.ts` 的解析结果）。
 *   置顶卡片与本卡片读的是同一个 id ⇒ 两处不会各说各话。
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

export interface McpServerCardProps {
  server: MCPServerConfig;
  /** 当前默认 MCP 的 id（null = 没有默认） */
  defaultId?: string | null;
  /** 分类中文名（由调用方按自己的分类表解析） */
  categoryLabel?: string;
  /** 认证方式中文名 */
  authLabel?: string;
  /** 「我创建的」区标记（企业级） */
  enterprise?: boolean;
  /** 点击卡片 ⇒ 打开配置表单 */
  onOpen: (server: MCPServerConfig) => void;
  /** 编辑（仅企业级） */
  onEdit?: (server: MCPServerConfig) => void;
  /** 删除（仅企业级） */
  onDelete?: (server: MCPServerConfig) => void;
}

/** 认证方式 → 中文（与既有 MCPPanel 口径一致） */
export function authTypeLabel(authType: string): string {
  const labels: Record<string, string> = {
    none: '无需认证',
    api_key: 'API Key',
    oauth: 'OAuth',
    bearer_token: 'Bearer Token',
    http_header: '自定义 Header',
  };
  return labels[authType] || authType;
}

export const McpServerCard: React.FC<McpServerCardProps> = ({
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
      data-testid="mcp-card"
      data-mcp-id={server.id}
      onClick={() => onOpen(server)}
      className="p-4 rounded-lg border border-claude-border bg-claude-surface hover:border-claude-accent/50 cursor-pointer transition-colors"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {server.icon && (
              <span className="text-base leading-none shrink-0" aria-hidden="true">
                {server.icon}
              </span>
            )}
            <span className="font-medium text-claude-text truncate">{title}</span>
            {isDefault && (
              <span
                data-testid="mcp-default-badge"
                className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent text-white font-medium shrink-0"
                title="当前默认 MCP"
              >
                默认
              </span>
            )}
            {enterprise && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 shrink-0">
                企业级
              </span>
            )}
            {server.enabled ? (
              <CheckCircleIcon className="w-4 h-4 text-green-500 shrink-0" aria-label="已启用" />
            ) : (
              <XCircleIcon className="w-4 h-4 text-claude-textSecondary shrink-0" aria-label="未启用" />
            )}
          </div>
          <p className="text-xs text-claude-textSecondary mt-1 line-clamp-2">
            {server.description_zh || server.description}
          </p>
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {categoryLabel && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
                {categoryLabel}
              </span>
            )}
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary">
              {authLabel ?? authTypeLabel(server.authType)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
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
    </div>
  );
};

export default McpServerCard;
