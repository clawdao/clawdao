/**
 * McpDefaultCard —— 「当前默认 MCP」的**置顶卡片**
 *
 * ⭐ v1.0.37 / plan 162：它**取代**了原先的 `DefaultMcpBanner`（独立横幅）。
 *
 * ── 为什么改形态（demo v2 用户批注）──────────────────────────────────────
 *   横幅独占一整行、内容量很低（一个徽标 + 一句话），却把列表整体往下推；
 *   而「当前默认是谁」这件事**必须显眼**。⇒ 改成**列表置顶卡片**：
 *   既保住显眼度，又不打断浏览节奏，且与其它卡片形态一致。
 *
 * ── 单一机制 ────────────────────────────────────────────────────────────
 *   · 「默认是谁」只由 `services/mcp/defaultServer.ts` 决定，本组件**只读**。
 *   · 本组件是**唯一**展示默认 MCP 的地方（原 `DefaultMcpBanner` 已删除）
 *     ⇒ 不会再出现「横幅说 A、徽标说 B」。
 *
 * ── 降噪（plan 160 的口径延续）──────────────────────────────────────────
 *   · 凭证已配置 ⇒ CTA = 「修改 API Key」，副标题 = 「凭证已配置，可随时修改」
 *   · 凭证未配置 ⇒ CTA = 「配置 API Key」，副标题点名必填 env key
 */

import React, { useEffect, useState } from 'react';
import { SparklesIcon } from '@heroicons/react/24/solid';
import type { MCPServerConfig } from '../../../services/mcp/types';
import { hasMcpCredentials } from '../../../services/mcp/envStore';

export interface McpDefaultCardProps {
  /** 当前默认的 MCP；undefined = 没有默认 ⇒ 不渲染。 */
  server?: MCPServerConfig;
  /** 点击 CTA ⇒ 打开该 MCP 的配置表单。 */
  onConfigure: (srv: MCPServerConfig) => void;
}

export const McpDefaultCard: React.FC<McpDefaultCardProps> = ({ server, onConfigure }) => {
  /** null = 还没查到（按「未配置」渲染，避免闪一下错的 CTA） */
  const [credentialsReady, setCredentialsReady] = useState<boolean | null>(null);

  const serverId = server?.id;
  useEffect(() => {
    if (!server) {
      setCredentialsReady(null);
      return;
    }
    let alive = true;
    void hasMcpCredentials(server).then((ok) => {
      if (alive) setCredentialsReady(ok);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  if (!server) return null;

  const title = server.name_zh || server.name;
  const requiredKeys = server.requiredEnvKeys ?? [];
  const needsCredentials = requiredKeys.length > 0;
  const ready = credentialsReady === true;

  return (
    <div
      data-testid="mcp-default-card"
      className="p-4 rounded-lg border border-claude-accent/40 bg-claude-accent/5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <span
            aria-hidden="true"
            className="w-9 h-9 rounded-lg bg-claude-accent/15 text-claude-accent flex items-center justify-center shrink-0"
          >
            <SparklesIcon className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                data-testid="mcp-default-badge"
                className="text-[10px] px-1.5 py-0.5 rounded bg-claude-accent text-white font-medium"
              >
                默认
              </span>
              <span data-testid="mcp-default-title" className="font-medium text-claude-text truncate">
                {title}
              </span>
            </div>
            <p
              data-testid="mcp-default-hint"
              className="text-xs text-claude-textSecondary mt-1"
            >
              {!needsCredentials
                ? '当前默认 MCP · 无需凭证，可直接使用'
                : ready
                  ? '凭证已配置，可随时修改'
                  : `启用前需填写 ${requiredKeys.join(' / ')}`}
            </p>
          </div>
        </div>
        <button
          type="button"
          data-testid="mcp-default-cta"
          onClick={() => onConfigure(server)}
          className="shrink-0 px-3 py-1.5 bg-claude-accent text-white rounded-lg text-xs font-medium hover:bg-claude-accent/90 transition-colors"
        >
          {needsCredentials ? (ready ? '修改 API Key' : '配置 API Key') : '配置'}
        </button>
      </div>
    </div>
  );
};

export default McpDefaultCard;
