/**
 * apps/project/components/DiscoverAppsSegment.tsx —— 发现 ›「应用」页签（客户端内嵌市场）
 *
 * 保留最初设计：内嵌 ddn-hub 的 `/marketplace`（与官网市场同源同版式），
 * 浏览、查看详情、点击安装全部在客户端内部完成，不把链接跳出到外部浏览器。
 * 市场内「安装」通过 `clawdao://` postMessage 桥接回 `MarketplaceInstallHandler`。
 *
 * 保留最新设计：胶囊页签的「应用 n」计数与本段顶部「已上架 n」状态条，
 * 计数来自公开市场已发布（`status='active'`）内容。
 *
 * @module apps/project/components/DiscoverAppsSegment
 */
import React from 'react';

import { DdnHubMarketplaceView } from '../../marketplace/ddn-hub-marketplace';

export interface DiscoverAppsSegmentProps {
  /** 已上架（active）内容数；取数失败时为 null，不显示数字。 */
  publishedCount: number | null;
  onRefresh?: () => void;
}

export function DiscoverAppsSegment({
  publishedCount,
  onRefresh,
}: DiscoverAppsSegmentProps) {
  return (
    <div className="h-full w-full flex flex-col" data-testid="discover-apps">
      <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-2">
        <div className="flex items-center gap-2 text-[12px] text-claude-textSecondary">
          {publishedCount !== null ? (
            <span
              data-testid="discover-apps-published-status"
              className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] border border-claude-accent/40 bg-claude-accent/10 text-claude-accent"
            >
              已上架 {publishedCount}
            </span>
          ) : null}
          <span>在客户端内查看详情、点击安装</span>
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
      <div className="flex-1 min-h-0">
        <DdnHubMarketplaceView path="/marketplace" className="w-full h-full" />
      </div>
    </div>
  );
}

export default DiscoverAppsSegment;
