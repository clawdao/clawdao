/**
 * QuotaBreakdown —— 「额度明细」列表（纯展示）。
 *
 * 2026-10-03 从已删除的 `components/SettingsPanel/AccountTab.tsx` 搬来，
 * 宿主改为用户中心弹窗（`MemberBenefitsModal`）。之所以拆成独立组件而不是塞进弹窗：
 * 弹窗搬完这两块之后到了 620 行，越过仓库的 500 行软阈值（`scripts/check-file-length.mjs`），
 * 而这两块各自是自洽的关注点 —— 一个纯函数式渲染，一个自带取数。
 *
 * ⚠️ 本组件**只渲染**。余额从哪来、什么时候取，一律是宿主的事
 *   （`state.officialGateway.balance`，与药丸 / 模型管理同一个 slice）。
 *   它不读 store、不发请求 —— 那会让「额度明细」在第二个界面里长出第二份取数逻辑。
 *
 * ⚠️ plan 065 Δ80：某条额度的 `remaining.tokens` 缺失时显示 **0**，不是「—」。
 *   「这条额度没有算力了」是**事实**，「系统算不出这条额度有多少」才是「读不到」。
 *   两者在界面上必须长得不一样 —— 破坏点：把 `?? 0` 改成 `?? '—'`。
 */
import React from 'react';
import { formatExpiryDate, formatQuota } from '../../utils/quotaFormat';

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  active: { text: '生效中', cls: 'text-claude-textSecondary' },
  exhausted: { text: '已用完', cls: 'text-claude-textSecondary' },
  expired: { text: '已到期', cls: 'text-amber-600' },
  revoked: { text: '已撤销', cls: 'text-red-500' },
};

export interface QuotaBreakdownItem {
  title: string;
  status: string;
  scope?: string;
  remaining?: { tokens?: number } | null;
  expiresAt?: string | null;
}

const QuotaBreakdown: React.FC<{ items: QuotaBreakdownItem[] }> = ({ items }) => {
  // ⚠️ 空列表**不渲染这个区块**：一个空的「额度明细」标题会被读成
  //   「你一笔额度都没有」，而真相可能是「服务端没给这一栏」。
  if (items.length === 0) return null;

  return (
    <div
      data-testid="memberbenefits-quota-breakdown"
      className="mt-3 border-t border-claude-border pt-3 dark:border-claude-darkBorder"
    >
      <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-claude-textSecondary dark:text-claude-darkTextSecondary">
        额度明细
      </p>
      <ul className="space-y-2">
        {items.map((item, i) => {
          const status = STATUS_LABEL[ item.status ] ?? { text: item.status, cls: 'text-claude-textSecondary' };
          return (
            <li key={`${item.title}-${i}`} className="flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <span className="text-claude-text dark:text-claude-darkText">{item.title}</span>
                <span className="ml-2 text-claude-textSecondary dark:text-claude-darkTextSecondary">{status.text}</span>
                {item.scope === 'global' && (
                  <span className="ml-2 rounded-full bg-claude-surfaceInset px-1.5 py-0.5 text-[10px] text-claude-textSecondary dark:bg-claude-darkSurfaceHover dark:text-claude-darkTextSecondary">
                    全局
                  </span>
                )}
              </div>
              <div className="shrink-0 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {formatQuota(item.remaining?.tokens ?? 0)}
                {item.expiresAt && <span className="ml-2">到期 {formatExpiryDate(item.expiresAt)}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default QuotaBreakdown;
