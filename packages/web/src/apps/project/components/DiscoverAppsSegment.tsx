/**
 * apps/project/components/DiscoverAppsSegment.tsx —— 发现 ›「应用」页签（已上架应用卡片）
 *
 * 版式对齐 `project-hub-redesign-demo.html`（发现 › 应用）：
 *   - 卡片网格：名称 / 描述 / 已上线徽章 / 应用目录 `apps/<slug>` / 在线地址 / 打开；
 *   - 只读展示已上线应用（数据源 `/api/v1/public/apps`），不在发现页内新建；
 *   - 空态 / 失败态明确，不画假数据。
 *
 * @module apps/project/components/DiscoverAppsSegment
 */
import React from 'react';

import type { PublicApp } from '../services/publicAppsApi';

export interface DiscoverAppsSegmentProps {
  apps: PublicApp[];
  loading: boolean;
  error: string | null;
  onRefresh?: () => void;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function DiscoverAppsSegment({ apps, loading, error, onRefresh }: DiscoverAppsSegmentProps) {
  const visibleApps = apps.filter(app => app.online);
  const onlineCount = visibleApps.length;
  return (
    <div className="px-5 py-4 space-y-3" data-testid="discover-apps">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12px] text-claude-textSecondary">
          已上架的应用可以直接打开；每个应用对应一个项目，认领审批通过并验收后会出现在这里。
        </div>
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
          加载中：正在拉取已上架应用…
        </div>
      ) : error ? (
        <div
          data-testid="discover-apps-error"
          className="rounded-xl border border-claude-error/30 bg-claude-error/10 px-4 py-3 text-[12px] text-claude-text"
        >
          应用列表加载失败：{error}
        </div>
      ) : onlineCount === 0 ? (
        <div
          data-testid="discover-apps-empty"
          className="rounded-xl border border-claude-border bg-claude-surface p-10 text-center"
        >
          <div className="text-[13px] font-medium text-claude-text">还没有已上架的应用</div>
          <div className="mt-1 text-[12px] text-claude-textSecondary">
            创意认领或反馈修复的项目验收通过后，应用会自动上线并出现在这里。
          </div>
        </div>
      ) : (
        <div
          className="grid gap-3"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}
          data-testid="discover-apps-grid"
        >
          {visibleApps.map(app => (
            <article
              key={`${app.slug}-${app.projectUuid || ''}`}
              data-testid={`discover-app-card-${app.slug}`}
              className="rounded-xl border border-claude-border bg-claude-surface p-3.5 flex flex-col gap-2 hover:border-claude-accent/50 transition-colors"
            >
              <div className="flex items-start gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-claude-accent/10 text-claude-accent inline-flex items-center justify-center shrink-0">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="w-4.5 h-4.5" aria-hidden="true">
                    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" strokeLinejoin="round" />
                    <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" strokeLinejoin="round" />
                  </svg>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[13px] font-semibold text-claude-text truncate">{app.name}</h3>
                    <span
                      data-testid={`discover-app-online-${app.slug}`}
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] border ${
                        app.online
                          ? 'border-claude-accent/40 bg-claude-accent/10 text-claude-accent'
                          : 'border-claude-border bg-claude-surfaceInset text-claude-textSecondary'
                      }`}
                    >
                      {app.online ? '已上线' : '未上线'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-claude-textSecondary leading-relaxed line-clamp-2">
                    {app.desc || '暂无描述'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-claude-textTertiary font-mono">
                <span aria-hidden="true">📁</span>
                <span className="truncate">apps/{app.slug}</span>
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 pt-1.5 border-t border-claude-border/60">
                <span className="text-[11px] text-claude-textTertiary truncate" title={app.url || ''}>
                  {app.url ? `在线 · ${hostOf(app.url)}` : '暂无在线地址'}
                </span>
                {app.url ? (
                  <a
                    href={app.url}
                    target="_blank"
                    rel="noreferrer"
                    data-testid={`discover-app-open-${app.slug}`}
                    className="h-7 px-2.5 rounded-md text-[12px] inline-flex items-center bg-claude-accent text-white hover:opacity-90 shrink-0"
                  >
                    打开
                  </a>
                ) : (
                  <span className="text-[11px] text-claude-textTertiary shrink-0">未上线</span>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

export default DiscoverAppsSegment;
