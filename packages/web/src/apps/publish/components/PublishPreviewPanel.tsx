/**
 * PublishPreviewPanel —— 统一发布页右栏：安装包预览 + 发布前校验 + 提交进度与结果
 *
 * ⭐ v1.0.41 / plan 204 §1.8：
 *   · 选择阶段**不打包**，只展示「提交时将生成的安装包」（文件名 / 预计大小 / 包内文件）；
 *   · 点「提交审核」才按 6 步执行：读取源文件 → 自动打包 → 计算校验和 → 上传安装包 →
 *     创建草稿 → 提交审核；
 *   · 「保存草稿」不打包；失败停在该步且保留已完成信息（包信息随结果带回）。
 */

import React from 'react';
import type { PublishSourceItem } from '../../../services/marketplace/publishSources';
import type {
  PublishPricingInput,
  StageState,
  SubmitResult,
} from '../../../services/marketplace/publishSubmit';

export interface PublishPreviewPanelProps {
  item: PublishSourceItem;
  pricing: PublishPricingInput;
  pricingErrors: string[];
  authBlock: string | null;
  running: boolean;
  stages: StageState[];
  result: SubmitResult | null;
  onSubmit: () => void;
  onSaveDraft: () => void;
}

function pricingText(pricing: PublishPricingInput): string {
  if (pricing.priceType === 'points') return `${pricing.pointsCost} 积分`;
  if (pricing.priceType === 'paid') return `¥ ${pricing.price}`;
  return '免费';
}

export const PublishPreviewPanel: React.FC<PublishPreviewPanelProps> = ({
  item,
  pricing,
  pricingErrors,
  authBlock,
  running,
  stages,
  result,
  onSubmit,
  onSaveDraft,
}) => {
  const parsed = item.parsed;
  const pkg = parsed.package;
  const isReady = parsed.status === 'ready';
  const blocking = parsed.status === 'blocked';
  const pricingOk = pricingErrors.length === 0;
  const canRun = isReady && pricingOk && !authBlock && !running;
  const shownPkg = result?.package;

  const checks: Array<{ label: string; ok: boolean }> = [
    { label: '全部字段读自源文件（无手填）', ok: isReady },
    { label: '权限 / 连接信息已通过解析', ok: isReady },
    {
      label: 'MCP 只带 env 键名，绝不带值（其它类型不涉及凭证）',
      ok: true,
    },
    { label: `定价合法（${pricingText(pricing)}）`, ok: pricingOk },
    {
      label: `预计体积合理（约 ${pkg.estimatedKb} KB · configSnapshot ≤ 512KB）`,
      ok: pkg.estimatedKb <= 512,
    },
  ];

  return (
    <aside
      data-testid="publish-preview-panel"
      className="w-80 shrink-0 border-l border-claude-border bg-claude-surface overflow-y-auto p-4 space-y-4"
    >
      {/* 安装包卡片 */}
      <div
        data-testid="publish-package-card"
        className="rounded-lg border border-claude-border bg-claude-bg p-3"
      >
        <h3 className="text-sm font-medium text-claude-text">安装包（提交审核时自动打包）</h3>
        <p className="text-[11px] text-claude-textSecondary mt-0.5">
          用户安装用的就是这份包，发布上传的是同一份。
        </p>
        <dl className="mt-2 text-xs space-y-1">
          <div className="flex justify-between gap-2">
            <dt className="text-claude-textSecondary">文件名</dt>
            <dd data-testid="publish-package-file" className="text-claude-text font-mono break-all text-right">
              {shownPkg?.fileName || pkg.fileName}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-claude-textSecondary">大小</dt>
            <dd data-testid="publish-package-size" className="text-claude-text">
              {shownPkg ? `${shownPkg.sizeKb} KB` : `约 ${pkg.estimatedKb} KB`}
            </dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-claude-textSecondary">包内文件</dt>
            <dd data-testid="publish-package-files" className="text-claude-text break-all text-right">
              {(shownPkg?.files || pkg.files).join('、')}
            </dd>
          </div>
          {shownPkg?.sha256 && (
            <div className="flex justify-between gap-2">
              <dt className="text-claude-textSecondary">sha256</dt>
              <dd data-testid="publish-package-sha256" className="text-claude-text font-mono break-all text-right">
                {shownPkg.sha256}
              </dd>
            </div>
          )}
        </dl>
      </div>

      {/* 发布前校验 */}
      <div data-testid="publish-checklist" className="rounded-lg border border-claude-border bg-claude-bg p-3">
        <h3 className="text-sm font-medium text-claude-text">发布前校验</h3>
        <ul className="mt-2 space-y-1.5">
          {checks.map((c) => (
            <li key={c.label} className="flex items-start gap-1.5 text-xs">
              <span className={c.ok ? 'text-green-600' : 'text-red-600'}>{c.ok ? '✓' : '✕'}</span>
              <span className="text-claude-textSecondary">{c.label}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* 发布身份拦截 */}
      {authBlock && (
        <div
          data-testid="publish-auth-block"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          {authBlock}
        </div>
      )}

      {/* 主按钮 */}
      <div className="space-y-2">
        <button
          type="button"
          data-testid="publish-submit-btn"
          disabled={!canRun}
          onClick={onSubmit}
          className="w-full px-3 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:bg-claude-accent/90 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {running ? '提交中…' : '提交审核'}
        </button>
        <button
          type="button"
          data-testid="publish-draft-btn"
          disabled={!isReady || !pricingOk || !!authBlock || running}
          onClick={onSaveDraft}
          className="w-full px-3 py-1.5 rounded-lg border border-claude-border text-claude-text text-xs hover:bg-claude-surfaceInset disabled:opacity-50 disabled:cursor-not-allowed"
        >
          保存草稿（不打包）
        </button>
        {blocking && (
          <p className="text-[11px] text-red-600">该项不可发布：先按中栏「解析失败」清单处理。</p>
        )}
      </div>

      {/* 6 步进度 */}
      {stages.length > 0 && (
        <div data-testid="publish-stages" className="rounded-lg border border-claude-border bg-claude-bg p-3">
          <h3 className="text-sm font-medium text-claude-text">打包与提交进度</h3>
          <ol className="mt-2 space-y-1.5">
            {stages.map((s) => (
              <li
                key={s.key}
                data-testid={`publish-stage-${s.key}`}
                data-state={s.state}
                className="text-xs"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={
                      s.state === 'done'
                        ? 'text-green-600'
                        : s.state === 'failed'
                          ? 'text-red-600'
                          : s.state === 'active'
                            ? 'text-claude-accent'
                            : 'text-claude-textSecondary'
                    }
                  >
                    {s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'active' ? '●' : '○'}
                  </span>
                  <span className="text-claude-text">{s.label}</span>
                </div>
                {s.detail && (
                  <div className="pl-4 text-[11px] text-claude-textSecondary break-all">{s.detail}</div>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* 提交结果 */}
      {result && (
        <div
          data-testid="publish-result"
          data-outcome={result.outcome}
          className={`rounded-lg border px-3 py-2.5 text-xs ${
            result.ok
              ? 'border-green-300 bg-green-50 text-green-800'
              : 'border-red-300 bg-red-50 text-red-700'
          }`}
        >
          <p className="font-medium">{result.ok ? result.message : `失败：${result.message}`}</p>
          {result.hint && <p className="mt-1 text-[11px]">{result.hint}</p>}
          {result.uuid && <p className="mt-1 text-[11px] break-all">资产 uuid：{result.uuid}</p>}
          {!result.ok && result.failedStage && (
            <p className="mt-1 text-[11px]">
              停在步骤：{stages.find((s) => s.key === result.failedStage)?.label || result.failedStage}；
              安装包信息已保留，重试无需重新打包
            </p>
          )}
          {result.ok && result.outcome === 'draft' && (
            <p className="mt-1 text-[11px]">草稿已保存；修改源文件 / 定价后请重新点「提交审核」。</p>
          )}
        </div>
      )}

      <p className="text-[11px] text-claude-textSecondary">
        上架后：出现在「发现 › 应用」市场列表；审核结果（AI 审计 PASS ⇒ 直接上架；REVIEW ⇒ 转平台人工审核）
        会在这里展示。
      </p>
    </aside>
  );
};

export default PublishPreviewPanel;
