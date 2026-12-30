/**
 * UnifiedPublishPage —— 「去发布」统一发布页（v1.0.41 / plan 204）
 *
 * `/publish` 是客户端一级路由页面（`ViewType = 'publish'`），**不是弹窗、不是 iframe**：
 *   左栏 · 选内容（四类：员工 / 技能 / MCP / 应用，各自列「我可发布的」）
 *   中栏 · 解析源文件（只读、带来源）+ 发布设置（仅定价可改）+ AI 补源文件
 *   右栏 · 安装包预览（提交时自动打包）+ 校验清单 + 6 步进度 + 结果
 *
 * 提交走 `publishSubmit.ts`（`accountFetch` + `getDdnHubAuthHeaders()` 直连 ddn-hub 用户资产 API）。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppSelector } from '../../store/hooks';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import {
  consumePendingPublishTarget,
  type NavigateToPublishDetail,
} from '../../services/navigation';
import {
  PUBLISH_KINDS,
  parseEmployeeSource,
  type EmployeePresetLike,
  type PublishKind,
} from '../../services/marketplace/publishParse';
import {
  toSourceItem,
  type PublishSourceItem,
} from '../../services/marketplace/publishSources';
import {
  describePublishIdentity,
  getPublishAuthBlockMessage,
  submitPublishAsset,
  validatePricing,
  type PublishPricingInput,
  type StageState,
  type SubmitResult,
} from '../../services/marketplace/publishSubmit';
import { suggestPublishPatch } from '../../services/marketplace/publishAi';
import { writeBackPublishPatch, type PublishPatch } from '../../services/marketplace/publishWriteBack';
import { usePublishSources } from './usePublishSources';
import PublishSourceList from './components/PublishSourceList';
import PublishParsePanel from './components/PublishParsePanel';
import PublishPreviewPanel from './components/PublishPreviewPanel';
import PublishAiPanel from './components/PublishAiPanel';

export interface UnifiedPublishPageProps {
  /** 返回能力页（App 壳层切回 `capabilities`） */
  onBack: () => void;
}

const DEFAULT_PRICING: PublishPricingInput = { priceType: 'free', pointsCost: 50, price: 19 };

function initialKind(target: NavigateToPublishDetail): PublishKind {
  if (target.kind && (PUBLISH_KINDS as readonly string[]).includes(target.kind)) {
    return target.kind;
  }
  return 'employee';
}

const UnifiedPublishPage: React.FC<UnifiedPublishPageProps> = ({ onBack }) => {
  const targetRef = useRef<NavigateToPublishDetail | null>(null);
  if (targetRef.current === null) targetRef.current = consumePendingPublishTarget();
  const initialTarget = targetRef.current;

  const [activeKind, setActiveKind] = useState<PublishKind>(() => initialKind(initialTarget));
  const [selectedKey, setSelectedKey] = useState<string | null>(() =>
    initialTarget.kind && initialTarget.id ? `${initialTarget.kind}:${initialTarget.id}` : null,
  );

  const presets = useAppSelector((s) => s.agentPreset?.items ?? []);
  const projects = useAppSelector((s) => s.project?.projects ?? []);
  const { session, loggedIn, loading: sessionLoading } = useDdnHubAccountSession();
  const { collections, setCollections, loading, refresh } = usePublishSources(presets, projects);

  const authBlock = sessionLoading
    ? null
    : getPublishAuthBlockMessage({ loggedIn, session });
  const identity = describePublishIdentity({ loggedIn, session });

  const items = collections[activeKind] ?? [];
  const selectedItem = useMemo<PublishSourceItem | null>(() => {
    const hit = items.find((i) => i.key === selectedKey);
    return hit ?? items[0] ?? null;
  }, [items, selectedKey]);

  useEffect(() => {
    if (selectedItem && selectedItem.key !== selectedKey) setSelectedKey(selectedItem.key);
    // 仅当选中项因切类别 / 重新加载而失效时回填第一项
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItem?.key, activeKind]);

  // ── 定价（平台字段，唯一可改；按条目记忆用户改过的值） ────────────────
  const [pricingMap, setPricingMap] = useState<Record<string, PublishPricingInput>>({});
  const pricing: PublishPricingInput = selectedItem
    ? pricingMap[selectedItem.key] ?? selectedItem.parsed.pricing ?? DEFAULT_PRICING
    : DEFAULT_PRICING;
  const pricingErrors = useMemo(() => validatePricing(pricing), [pricing]);
  const handlePricingChange = useCallback(
    (next: PublishPricingInput) => {
      if (!selectedItem) return;
      setPricingMap((prev) => ({ ...prev, [selectedItem.key]: next }));
    },
    [selectedItem],
  );

  // ── 提交 / 进度 / 结果 ────────────────────────────────────────────────
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<StageState[]>([]);
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [showSource, setShowSource] = useState(false);

  const runSubmit = useCallback(
    async (target: PublishSourceItem, targetPricing: PublishPricingInput, mode: 'submit' | 'draft') => {
      const block = getPublishAuthBlockMessage({ loggedIn, session });
      if (block) {
        setResult({ ok: false, outcome: 'error', message: block });
        return;
      }
      setRunning(true);
      setResult(null);
      setStages([]);
      try {
        const res = await submitPublishAsset({
          parsed: target.parsed,
          pricing: targetPricing,
          mode,
          onProgress: (next) => setStages(next),
        });
        setResult(res);
      } catch (err) {
        setResult({
          ok: false,
          outcome: 'error',
          message: `提交失败：${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setRunning(false);
      }
    },
    [loggedIn, session],
  );

  const handleSubmit = useCallback(() => {
    if (!selectedItem) return;
    void runSubmit(selectedItem, pricing, 'submit');
  }, [selectedItem, pricing, runSubmit]);

  const handleSaveDraft = useCallback(() => {
    if (!selectedItem) return;
    void runSubmit(selectedItem, pricing, 'draft');
  }, [selectedItem, pricing, runSubmit]);

  const handleSelect = useCallback((key: string) => {
    setSelectedKey(key);
    setResult(null);
    setStages([]);
  }, []);

  const handleKindChange = useCallback((kind: PublishKind) => {
    setActiveKind(kind);
    setSelectedKey(null);
    setResult(null);
    setStages([]);
  }, []);

  // ── AI 帮发布：只补源文件，确认后写回 ────────────────────────────────
  const [aiOpen, setAiOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiPatch, setAiPatch] = useState<PublishPatch | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);

  // ⭐ 切换选中项 / 类别时必须清掉上一个条目的补丁 —— 否则会出现「选中员工，
  //   AI 面板却显示上一个应用的 unsolved（如缺 projectUuid）」的串台误报（用户截图实锤）。
  useEffect(() => {
    setAiPatch(null);
    setAiNote(null);
    setAiOpen(false);
  }, [selectedItem?.key, activeKind]);

  const handleAi = useCallback(async () => {
    if (!selectedItem) return;
    setAiOpen(true);
    setAiBusy(true);
    setAiPatch(null);
    setAiNote(null);
    try {
      const patch = await suggestPublishPatch(selectedItem.parsed);
      setAiPatch(patch);
    } finally {
      setAiBusy(false);
    }
  }, [selectedItem]);

  const applyAiPatch = useCallback(
    async (andSubmit: boolean) => {
      if (!selectedItem || !aiPatch) return;
      const { kind, id, key } = selectedItem;
      setAiBusy(true);
      setAiNote(null);
      try {
        const wb = await writeBackPublishPatch({
          kind,
          id,
          sourceText: selectedItem.parsed.sourceText,
          lines: aiPatch.lines,
        });
        const next = await refresh();
        let updated: PublishSourceItem | undefined = (next[kind] ?? []).find((i) => i.id === id);
        if (kind === 'employee' && wb?.preset) {
          updated = toSourceItem(
            'employee',
            id,
            parseEmployeeSource({ preset: wb.preset as EmployeePresetLike }),
          );
          setCollections((prev) => ({
            ...prev,
            employee: prev.employee.map((i) => (i.id === id ? updated! : i)),
          }));
        }
        setSelectedKey(key);
        setAiPatch(null);
        setAiNote('已写回源文件并重新解析');
        if (!andSubmit) return;

        if (!updated) {
          setResult({ ok: false, outcome: 'error', message: '写回后找不到该项，无法提交审核' });
          return;
        }
        if (updated.parsed.status !== 'ready') {
          setResult({
            ok: false,
            outcome: 'error',
            message: `写回后重新解析仍未通过：${updated.parsed.issues[0]?.message || '源文件不完整'}`,
          });
          return;
        }
        const nextPricing = pricingMap[updated.key] ?? updated.parsed.pricing ?? DEFAULT_PRICING;
        await runSubmit(updated, nextPricing, 'submit');
      } catch (err) {
        setAiNote(`写回失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setAiBusy(false);
      }
    },
    [selectedItem, aiPatch, refresh, setCollections, pricingMap, runSubmit],
  );

  return (
    <div data-testid="unified-publish-page" className="h-full flex flex-col bg-claude-bg min-h-0">
      {/* 顶栏：返回 + 路由标识 + 发布身份 + AI */}
      <header className="shrink-0 border-b border-claude-border bg-claude-surface px-4 py-2.5">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            data-testid="publish-back"
            onClick={onBack}
            className="px-2.5 py-1 rounded-md border border-claude-border text-xs text-claude-text hover:bg-claude-surfaceInset"
          >
            ← 返回能力
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-claude-text">发布到「发现」市场</h1>
            <p className="text-[11px] text-claude-textSecondary font-mono">clawdao://app/publish</p>
          </div>
          <span
            data-testid="publish-identity"
            data-ok={identity.ok ? 'true' : 'false'}
            className={`ml-auto px-2.5 py-1 rounded-full text-xs font-medium ${
              identity.ok ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-800'
            }`}
          >
            {identity.ok ? '发布身份：' : '发布身份：'} {identity.text}
          </span>
          <button
            type="button"
            data-testid="publish-ai-btn"
            onClick={() => void handleAi()}
            disabled={!selectedItem || aiBusy}
            className="px-3 py-1.5 rounded-lg border border-claude-accent text-claude-accent text-xs font-medium hover:bg-claude-accent/10 disabled:opacity-50"
          >
            🤖 让 AI 帮我发布
          </button>
        </div>
        {/* 步骤条（对齐 ddn-hub 发布页结构） */}
        <ol data-testid="publish-steps" className="mt-2 flex items-center gap-2 text-[11px] text-claude-textSecondary">
          <li>① 选择内容与安装包</li>
          <li aria-hidden="true">→</li>
          <li>② 解析源文件</li>
          <li aria-hidden="true">→</li>
          <li>③ 确认并提交审核</li>
        </ol>
      </header>

      <div className="flex-1 min-h-0 flex">
        <PublishSourceList
          collections={collections}
          loading={loading}
          activeKind={activeKind}
          selectedKey={selectedItem?.key ?? null}
          onKindChange={handleKindChange}
          onSelect={handleSelect}
        />

        {selectedItem ? (
          <PublishParsePanel
            item={selectedItem}
            pricing={pricing}
            pricingErrors={pricingErrors}
            onPricingChange={handlePricingChange}
            showSource={showSource}
            onToggleSource={() => setShowSource((v) => !v)}
            onAi={() => void handleAi()}
            aiBusy={aiBusy}
          />
        ) : (
          <section className="flex-1 min-w-0 flex items-center justify-center text-sm text-claude-textSecondary">
            {loading ? '正在读取本机内容…' : '左侧选择一个要发布的内容'}
          </section>
        )}

        {selectedItem && (
          <PublishPreviewPanel
            item={selectedItem}
            pricing={pricing}
            pricingErrors={pricingErrors}
            authBlock={authBlock}
            running={running}
            stages={stages}
            result={result}
            onSubmit={handleSubmit}
            onSaveDraft={handleSaveDraft}
          />
        )}
      </div>

      {/* AI 面板浮在右下角，避免挤压三栏布局 */}
      {aiOpen && (
        <div className="fixed right-6 bottom-6 z-40 w-[520px] max-w-[92vw] max-h-[70vh] overflow-y-auto shadow-xl">
          <PublishAiPanel
            patch={aiPatch}
            busy={aiBusy}
            note={aiNote}
            onClose={() => {
              setAiOpen(false);
              setAiPatch(null);
              setAiNote(null);
            }}
            onApply={() => void applyAiPatch(false)}
            onApplyAndSubmit={() => void applyAiPatch(true)}
          />
        </div>
      )}
    </div>
  );
};

export default UnifiedPublishPage;
