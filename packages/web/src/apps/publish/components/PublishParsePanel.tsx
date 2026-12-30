/**
 * PublishParsePanel —— 统一发布页中栏：源文件解析结果（只读、带来源）+ 发布设置（仅定价可改）
 *
 * ⚠️ 内容字段**没有任何输入框**（「代码/文件才是真相」）；
 *   唯一可编辑的是平台字段「定价」：免费 / 积分数量 / 付费金额（§1.5）。
 */

import React from 'react';
import type { PublishSourceItem } from '../../../services/marketplace/publishSources';
import type { PublishPricingInput } from '../../../services/marketplace/publishSubmit';

export interface PublishParsePanelProps {
  item: PublishSourceItem;
  pricing: PublishPricingInput;
  pricingErrors: string[];
  onPricingChange: (next: PublishPricingInput) => void;
  showSource: boolean;
  onToggleSource: () => void;
  onAi: () => void;
  aiBusy: boolean;
}

const STATUS_BADGE: Record<string, { text: string; cls: string }> = {
  ready: { text: '解析通过', cls: 'bg-green-100 text-green-700' },
  'needs-config': { text: '需补全源文件', cls: 'bg-amber-100 text-amber-700' },
  blocked: { text: '不可发布', cls: 'bg-red-100 text-red-700' },
};

function toNumber(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

export const PublishParsePanel: React.FC<PublishParsePanelProps> = ({
  item,
  pricing,
  pricingErrors,
  onPricingChange,
  showSource,
  onToggleSource,
  onAi,
  aiBusy,
}) => {
  const parsed = item.parsed;
  const badge = STATUS_BADGE[parsed.status];
  const pointsInvalid = pricingErrors.some((e) => e.includes('积分'));
  const priceInvalid = pricingErrors.some((e) => e.includes('付费'));

  return (
    <section
      data-testid="publish-parse-panel"
      className="flex-1 min-w-0 overflow-y-auto bg-claude-bg p-4 space-y-4"
    >
      {/* 解析结果头部 */}
      <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-claude-text truncate">{parsed.title}</h2>
            <p data-testid="publish-source-file" className="text-xs text-claude-textSecondary mt-0.5 break-all">
              源文件：{parsed.sourceFile}
            </p>
          </div>
          <span className={`px-2 py-0.5 rounded text-xs font-medium shrink-0 ${badge.cls}`}>
            {badge.text}
          </span>
        </div>

        {/* 解析失败清单 */}
        {parsed.issues.length > 0 && (
          <div
            data-testid="publish-issues"
            className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2.5 space-y-1"
          >
            {parsed.issues.map((issue, idx) => (
              <p
                key={`${issue.field || 'issue'}-${idx}`}
                data-testid="publish-issue"
                data-blocking={issue.blocking ? 'true' : 'false'}
                className="text-xs text-red-700"
              >
                解析失败：{issue.message}
              </p>
            ))}
            <div className="pt-1 flex items-center gap-2">
              <button
                type="button"
                data-testid="publish-ai-inline-btn"
                onClick={onAi}
                disabled={aiBusy}
                className="px-2.5 py-1 rounded-md border border-red-300 text-red-700 text-xs hover:bg-red-100 disabled:opacity-50"
              >
                🤖 让 AI 补全源文件
              </button>
              <span className="text-[11px] text-red-600">
                内容信息以源文件为准，请改源文件（或让 AI 起草补丁写回）后重新解析
              </span>
            </div>
          </div>
        )}

        {/* 字段表（只读） */}
        <table className="w-full mt-3 text-xs">
          <tbody>
            {parsed.fields.map((field) => (
              <tr key={field.key} data-testid="publish-field" data-field={field.key} className="border-t border-claude-border">
                <td className="py-1.5 pr-2 text-claude-textSecondary whitespace-nowrap align-top w-28">
                  {field.label}
                </td>
                <td className="py-1.5 pr-2 text-claude-text break-all align-top">{field.value}</td>
                <td className="py-1.5 text-claude-textSecondary whitespace-nowrap align-top text-[11px]">
                  <span data-testid="publish-field-source">{field.source}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            data-testid="publish-toggle-source"
            onClick={onToggleSource}
            className="px-2.5 py-1 rounded-md border border-claude-border text-xs text-claude-text hover:bg-claude-surfaceInset"
          >
            {showSource ? '收起源文件' : '查看源文件'}
          </button>
          <button
            type="button"
            onClick={onAi}
            disabled={aiBusy}
            className="px-2.5 py-1 rounded-md border border-claude-border text-xs text-claude-text hover:bg-claude-surfaceInset disabled:opacity-50"
          >
            🤖 让 AI 补全源文件
          </button>
        </div>

        {showSource && (
          <pre
            data-testid="publish-source-viewer"
            className="mt-2 max-h-64 overflow-auto rounded-md bg-claude-surfaceInset p-3 text-[11px] text-claude-text whitespace-pre-wrap break-all"
          >
            {parsed.sourceText || '（源文件为空）'}
          </pre>
        )}
      </div>

      {/* 发布设置（平台字段，仅定价可改） */}
      <div className="rounded-lg border border-claude-border bg-claude-surface p-4">
        <h3 className="text-sm font-medium text-claude-text">发布设置（平台字段，不属于内容包）</h3>
        <p className="text-xs text-claude-textSecondary mt-0.5">
          定价不写死在内容里：默认取源文件的 price_type（缺省免费），发布者可覆盖。
        </p>

        <div
          data-testid="publish-pricing"
          className="mt-3 flex flex-wrap items-center gap-4 text-sm text-claude-text"
        >
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              name="publish-price-type"
              value="free"
              data-testid="pricing-type-free"
              checked={pricing.priceType === 'free'}
              onChange={() => onPricingChange({ ...pricing, priceType: 'free' })}
            />
            免费
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              name="publish-price-type"
              value="points"
              data-testid="pricing-type-points"
              checked={pricing.priceType === 'points'}
              onChange={() => onPricingChange({ ...pricing, priceType: 'points' })}
            />
            积分
          </label>
          {pricing.priceType === 'points' && (
            <input
              type="number"
              inputMode="numeric"
              aria-label="积分数量"
              data-testid="pricing-points-input"
              aria-invalid={pointsInvalid}
              value={Number.isFinite(pricing.pointsCost) ? String(pricing.pointsCost) : ''}
              onChange={(e) =>
                onPricingChange({ ...pricing, pointsCost: toNumber(e.target.value) })
              }
              className={`w-28 rounded-md border px-2 py-1 text-sm bg-claude-bg text-claude-text ${
                pointsInvalid ? 'border-red-500' : 'border-claude-border'
              }`}
            />
          )}
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              name="publish-price-type"
              value="paid"
              data-testid="pricing-type-paid"
              checked={pricing.priceType === 'paid'}
              onChange={() => onPricingChange({ ...pricing, priceType: 'paid' })}
            />
            付费
          </label>
          {pricing.priceType === 'paid' && (
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              aria-label="付费金额"
              data-testid="pricing-price-input"
              aria-invalid={priceInvalid}
              value={Number.isFinite(pricing.price) ? String(pricing.price) : ''}
              onChange={(e) => onPricingChange({ ...pricing, price: toNumber(e.target.value) })}
              className={`w-28 rounded-md border px-2 py-1 text-sm bg-claude-bg text-claude-text ${
                priceInvalid ? 'border-red-500' : 'border-claude-border'
              }`}
            />
          )}
        </div>

        {pricingErrors.length > 0 && (
          <div className="mt-2 space-y-1">
            {pricingErrors.map((err) => (
              <p key={err} data-testid="pricing-error" className="text-xs text-red-600">
                ✕ {err}
              </p>
            ))}
          </div>
        )}
        <p className="text-xs text-claude-textSecondary mt-2" data-testid="pricing-summary">
          当前定价：
          {pricing.priceType === 'free'
            ? '免费'
            : pricing.priceType === 'points'
              ? `${pricing.pointsCost} 积分`
              : `¥ ${pricing.price}`}
        </p>
      </div>
    </section>
  );
};

export default PublishParsePanel;
