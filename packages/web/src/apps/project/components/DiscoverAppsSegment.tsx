/**
 * apps/project/components/DiscoverAppsSegment.tsx —— 发现 ›「应用」页签（已发布内容卡片）
 *
 * 数据来自公开市场 `GET /api/v1/marketplace/asset`（只取 `status='active'`），
 * 包含**应用 / 技能 / MCP / 员工 / 提示词 / 组织模板** —— 用户主动提交并审核通过后上架，
 * 不是「自动上线」。
 *
 * 版式对齐 `project-hub-redesign-demo.html`：卡片网格，字段含类型徽章、名称、描述、
 * 标识 / 版本 / 作者、状态与「查看」链接（跳 ddn-hub 公开详情页）。
 * 空态 / 失败态明确，不画假数据。
 *
 * @module apps/project/components/DiscoverAppsSegment
 */
import React from 'react';

import { getDdnHubAdminBaseUrl } from '../../../services/ddnHubConfig';
import type { PublicMarketAsset } from '../services/publicMarketplaceApi';

export interface DiscoverAppsSegmentProps {
  assets: PublicMarketAsset[];
  loading: boolean;
  error: string | null;
  onRefresh?: () => void;
}

interface TypeMeta {
  label: string;
  color: string;
  bg: string;
}

const TYPE_META: Record<string, TypeMeta> = {
  app: { label: '应用', color: '#1677ff', bg: 'rgba(22,119,255,0.10)' },
  skill: { label: '技能', color: '#722ed1', bg: 'rgba(114,46,209,0.10)' },
  mcp: { label: 'MCP', color: '#13c2c2', bg: 'rgba(19,194,194,0.12)' },
  employee: { label: '员工', color: '#c41d7f', bg: 'rgba(196,29,127,0.10)' },
  prompt: { label: '提示词', color: '#fa8c16', bg: 'rgba(250,140,22,0.12)' },
  template: { label: '组织模板', color: '#d48806', bg: 'rgba(212,136,6,0.12)' },
};

const FALLBACK_TYPE: TypeMeta = { label: '内容', color: '#6b7280', bg: 'rgba(107,114,128,0.12)' };

function typeMetaOf(type: string): TypeMeta {
  return TYPE_META[type] || FALLBACK_TYPE;
}

function detailUrlOf(asset: PublicMarketAsset): string {
  const base = getDdnHubAdminBaseUrl().replace(/\/+$/, '');
  return `${base}/marketplace/detail/${encodeURIComponent(asset.uuid)}`;
}

export function DiscoverAppsSegment({
  assets,
  loading,
  error,
  onRefresh,
}: DiscoverAppsSegmentProps) {
  const visibleAssets = assets;
  const count = visibleAssets.length;
  return (
    <div className="px-5 py-4 space-y-3" data-testid="discover-apps">
      <div className="flex items-center justify-end gap-3">
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            data-testid="discover-apps-refresh"
            className="h-7 px-2.5 rounded-md border border-claude-border bg-claude-surface text-[12px] text-claude-textSecondary hover:border-claude-accent hover:text-claude-accent"
          >
            刷新
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="rounded-xl border border-claude-border bg-claude-surface p-8 text-center text-[12px] text-claude-textSecondary">
          加载中：正在拉取已发布内容…
        </div>
      ) : error ? (
        <div
          data-testid="discover-apps-error"
          className="rounded-xl border border-claude-error/30 bg-claude-error/10 px-4 py-3 text-[12px] text-claude-text"
        >
          已发布内容加载失败：{error}
        </div>
      ) : count === 0 ? (
        <div
          data-testid="discover-apps-empty"
          className="rounded-xl border border-claude-border bg-claude-surface p-10 text-center"
        >
          <div className="text-[13px] font-medium text-claude-text">还没有已发布的内容</div>
          <div className="mt-1 text-[12px] text-claude-textSecondary">
            在「能力」里提交发布（员工、技能、MCP 或应用），审核通过后会出现在这里。
          </div>
        </div>
      ) : (
        <div
          className="grid gap-3"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}
          data-testid="discover-apps-grid"
        >
          {visibleAssets.map(asset => {
            const meta = typeMetaOf(asset.type);
            return (
              <article
                key={`${asset.type}-${asset.uuid}`}
                data-testid={`discover-app-card-${asset.slug}`}
                className="rounded-xl border border-claude-border bg-claude-surface p-3.5 flex flex-col gap-2 hover:border-claude-accent/50 transition-colors"
              >
                <div className="flex items-start gap-2.5">
                  <div
                    className="w-9 h-9 rounded-lg inline-flex items-center justify-center shrink-0"
                    style={{ color: meta.color, backgroundColor: meta.bg }}
                    aria-hidden="true"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="w-4.5 h-4.5">
                      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" strokeLinejoin="round" />
                      <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h3 className="text-[13px] font-semibold text-claude-text truncate max-w-full">
                        {asset.name}
                      </h3>
                      <span
                        data-testid={`discover-app-type-${asset.slug}`}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                        style={{ color: meta.color, backgroundColor: meta.bg }}
                      >
                        {meta.label}
                      </span>
                      <span
                        data-testid={`discover-app-status-${asset.slug}`}
                        className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] border border-claude-accent/40 bg-claude-accent/10 text-claude-accent"
                      >
                        已上架
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-claude-textSecondary leading-relaxed line-clamp-2">
                      {asset.description || '暂无描述'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11px] text-claude-textTertiary font-mono min-w-0">
                  <span className="truncate">{asset.slug}</span>
                  {asset.version ? (
                    <span className="shrink-0">· v{asset.version}</span>
                  ) : null}
                </div>

                <div className="mt-auto flex items-center justify-between gap-2 pt-1.5 border-t border-claude-border/60">
                  <span className="text-[11px] text-claude-textTertiary truncate">
                    {asset.author || '来自社区'}
                  </span>
                  <a
                    href={detailUrlOf(asset)}
                    target="_blank"
                    rel="noreferrer"
                    data-testid={`discover-app-open-${asset.slug}`}
                    className="h-7 px-2.5 rounded-md text-[12px] inline-flex items-center bg-claude-accent text-white hover:opacity-90 shrink-0"
                  >
                    查看
                  </a>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default DiscoverAppsSegment;
