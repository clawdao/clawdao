/**
 * components/chat/ModelPicker.tsx — v1.0.27-pi plan 19 stage 3 →
 * v1.0.28-pi plan 20 stage 6.5 → 2026-07-18 drop-in expansion.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ⚠ DO NOT DELETE — v1.0.27 plan 038 P1.3 改判：保留待用
 * ═══════════════════════════════════════════════════════════════════════════
 * Plan 038 §2 P1.3 原计划是「ModelPicker 删除 + 注释清理」。但 2026-08-22
 * 用户拍板：ModelPicker 暂不删除，理由是「这是很多应用都有的组件，后期
 * 可能复用」（例如未来的 model marketplace / 老板页 toolbar / 团队成员
 * 模型切换面板等）。本文件因此保留并加本 banner 防止后续随手 git rm。
 *
 * 当前无生产引用（grep `import.*ModelPicker` apps/desktop/src 仅本文件
 * 与 SessionPanel/index.tsx 中 2 处被注释的历史删除标记）。但组件本身可
 * 独立工作（自包含 popup / keyboard nav / reasoning effort），未来任何
 * 需要「选 provider + model + reasoning 强度」三合一面板的地方可直接 import。
 *
 * 复用 import 范例（用默认 export）：
 *   import ModelPicker from '../../components/chat/ModelPicker';
 *   <ModelPicker modelEntries={...} value={...} onChange={...} />
 *
 * 重新启用需要同时：① import；② 配套 model_change 副作用（见组件内
 * recordModelChange 调用，本组件自带 optimistic 写 session JSONL）。
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Per-session model picker rendered as a 2-level popup (Codex pattern):
 *   Level 1 — list of providers, drawn from `modelEntries` (Settings → Models)
 *   Level 2 — the chosen provider's models + 推理强度 selector
 *
 * 2026-07-18 — three behavioural changes:
 *   • Source merge (REMOVED): previously the picker pulled the Pi
 *     Gateway's auto-discovered providers (`/api/llm/providers`) and
 *     merged it with `modelEntries`. The user-reported "1000+ models"
 *     disaster screenshot showed the SDK's full list drowning the
 *     user-configured rows. The Settings registry is now the SOLE
 *     source — SDK auto-discovery does not reach the picker.
 *   • 2-level navigation: clicking a provider opens its model list
 *     + reasoning-effort selector. That keeps the popup width sane
 *     (no 1000-row scroll) and matches what the user pointed at
 *     in the Codex screenshot.
 *   • Reasoning-effort: lives inside the level-2 panel as a
 *     「低 / 中 / 高」 chip row, mirroring Codex's
 *     "自定义 中" affordance. Host-owned persistence via the
 *     `onReasoningEffortChange` prop.
 *   • Empty-state CTA: when no Settings entries exist, the trigger
 *     becomes a click target that navigates to Settings → Model.
 *     ⭐ v1.0.36 / plan 143：以前这里只 `dispatch(setActiveTab('model'))`
 *     —— 只切了设置页**内部**的 tab，设置页本身（`activeView`）没开
 *     ⇒ 用户看到的是「点了没反应」。现在走 `navigateToSettings('model')`
 *     （跨视图请求 ⇒ App 壳层负责把设置页显示出来）。
 *
 * The round-trip to the sidecar (`/api/sessions/.../model`) is
 * unchanged — same JSONL write, same optimistic local cache.
 *
 * ponytail: native popup, no portal / no headlessui. Keyboard
 * navigation mirrors SlashCommandMenu (ArrowUp/Down + Enter + Esc).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CpuChipIcon, ChevronUpIcon, ChevronRightIcon, ChevronLeftIcon } from '@heroicons/react/24/outline';
// ⭐ v1.0.36 / plan 143 —— 「去配置模型」= 跨视图请求（打开「设置 → 模型」）。
import { navigateToSettings } from '../../services/navigation';
import type { ModelEntry } from '../../services/llm';
// ⭐ v1.0.33 / fix-45 —— 打 gateway 一律走带凭据的通道（详见调用处注释）。
import { fetchWithAuth } from '../../services/http/gatewayService';

export interface ProviderInfo {
  id: string;
  isLocal: boolean;
  defaultBaseUrl?: string;
  models: Array<{ id: string; name: string; contextWindow: number }>;
}

export interface ModelSelection {
  provider: string;
  modelId: string;
}

/**
 * Reasoning effort (mapped to the Pi SDK's `thinkingLevel` slot).
 * Ponytail: 3 enum values — Codex's dropdown used 低 / 中 / 高
 * informally, so we keep that as the user-facing vocabulary.
 */
export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface ModelPickerProps {
  /** Optional session key — when provided, switches write a `model_change` JSONL entry. */
  sessionKey?: string | null;
  /** Initial value (e.g. from session's most recent model_change entry). */
  value?: ModelSelection | null;
  /** Notify the parent of changes. */
  onChange?: (next: ModelSelection) => void;
  /** Compact variant — smaller height, used inline in the chat input row. */
  compact?: boolean;
  /** Popup direction. Defaults to `'up'` (Codex / plan 20 stage 6.5). */
  direction?: 'up' | 'down';
  /**
   * User-managed models from Redux `state.model.entries`. This is
   * the SOLE source the picker reads — the SDK auto-discovered
   * catalog is NOT consulted. If undefined or empty, the trigger
   * becomes the "去配置" CTA.
   */
  modelEntries?: ModelEntry[];
  /** Current reasoning effort (host owns persistence). */
  reasoningEffort?: ReasoningEffort | null;
  /** Notify the parent when the user picks a different reasoning effort. */
  onReasoningEffortChange?: (effort: ReasoningEffort) => void;
}

/**
 * 2026-07-18 — the Pi Gateway `/api/llm/providers` auto-discovery
 * path was REMOVED per user screenshot feedback. The 1000+ model
 * list coming back from `listProviders()` ("amazon-bedrock /
 * Nova 2 L…", "amazon-bedrock / Nova Lite", etc.) drowned the
 * user-configured ones from Settings → Models. Ponytail rule:
 * Settings is the single source of truth — the SDK's bulk catalog
 * does NOT show up in the picker anymore. The empty state below
 * routes the user to Settings → Models when no entries exist.
 */

export const ModelPicker: React.FC<ModelPickerProps> = ({
  sessionKey,
  value,
  onChange,
  compact,
  direction = 'up',
  modelEntries,
  reasoningEffort,
  onReasoningEffortChange,
}) => {
  const [selection, setSelection] = useState<ModelSelection | null>(value ?? null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  // ponytail: 2-level popup, Codex-style. `view === 'list'` shows
  // providers; clicking a provider sets `activeProviderId` and
  // renders the model/effort detail view. Closing the popup resets
  // back to the list so the next open starts at the top.
  const [view, setView] = useState<'list' | 'detail'>('list');
  const [activeProviderId, setActiveProviderId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const [popupAnchor, setPopupAnchor] = useState<{ left: number; right: number; bottom: number; width: number; alignRight: boolean } | null>(null);

  /**
   * ponytail: Settings-only projection. Each entry's `id` becomes
   * the provider key; `models[]` becomes that provider's model
   * list. Local rows show a "(本地)" tag so Ollama / LM Studio
   * entries are visually distinguishable from remote APIs.
   */
  const providerRows = useMemo(() => {
    if (!modelEntries) return [];
    return modelEntries
      .filter((e) => e.enabled && e.type === 'llm')
      .map((entry) => ({
        id: entry.id,
        name: entry.name || entry.id,
        isLocal: entry.category === 'local',
        models: entry.models,
      }));
  }, [modelEntries]);

  const activeProvider = useMemo(
    () => providerRows.find((p) => p.id === activeProviderId) ?? null,
    [providerRows, activeProviderId],
  );

  // ponytail: keep local `selection` in sync when the host's `value`
  // prop changes (e.g. session switch clears the prior selection).
  useEffect(() => {
    if (value !== undefined) setSelection(value);
  }, [value]);

  // ponytail: re-measure anchor when `open` flips — single effect,
  // no resize observer. Popup height is bounded so the anchor stays
  // stable across machines.
  useEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    // ponytail: 2-level popup needs a wider anchor so the model
    // detail panel doesn't push the trigger out of alignment.
    // ponytail: when the trigger lives in a `rightToolbar` slot
    // (the common case for chat inputs), anchoring the popup to
    // the trigger's `left` runs the panel off the right edge —
    // user screenshot showed the 服务商 row getting clipped.
    // Detect right-half placement and stash both absolute `left`
    // and a derived `alignLeft` so the JSX can render
    // `right: window.innerWidth - rect.right` instead. We don't
    // pin a single mode at compute-time because the trigger can
    // migrate between resize events.
    const isRightHalf = rect.left > window.innerWidth / 2;
    setPopupAnchor({
      left: rect.left,
      right: rect.right,
      bottom: window.innerHeight - rect.top + 4,
      width: Math.max(rect.width, 320),
      alignRight: isRightHalf,
    });
    setView('list');
  }, [open]);

  // ponytail: outside click + Escape — close + reset to list view
  // so the next open starts at the top.
  useEffect(() => {
    if (!open) return;
    const onMouse = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t)) return;
      if (popupRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouse);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onMouse);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /**
   * ponytail: commit both selection + (optional) `model_change`
   * JSONL entry. Host may opt out of JSONL persistence by leaving
   * `sessionKey` blank — the picker still updates local state so
   * the trigger label refreshes.
   */
  const handleSelect = async (providerId: string, modelId: string) => {
    setOpen(false);
    setSelection({ provider: providerId, modelId: modelId });
    onChange?.({ provider: providerId, modelId: modelId });
    if (sessionKey) {
      setLoading(true);
      try {
        // ⭐⭐⭐ v1.0.33 / fix-45 —— 必须走带凭据的通道。
        //
        //   旧实现是裸 `fetch()` ⇒ 没有 Authorization 头 ⇒ 桌面形态
        //   （Tauri webview ⇒ 跨源 `http://127.0.0.1:5291`）里会话 cookie
        //   送不到 ⇒ gateway 的 `authMiddleware` ⇒ **401**
        //   ⇒ 表现是「模型切了，但 `model_change` **没记进 JSONL**」
        //   （console 只有一行 warn，业务上完全静默）。
        const res = await fetchWithAuth(
          `/api/sessions/${encodeURIComponent(sessionKey)}/model`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: providerId, modelId: modelId }),
          },
        );
        if (!res.ok) {
          console.warn('[ModelPicker] recordModelChange failed:', res.status);
        }
      } catch (err) {
        console.warn('[ModelPicker] recordModelChange threw:', err);
      } finally {
        setLoading(false);
      }
    }
  };

  // ponytail: when the user picks a model inside the level-2 view
  // we also fall back to the list view next time they open. Closing
  // is delegated to `handleSelect` (which sets `open=false`).
  const handlePickProvider = (id: string) => {
    setActiveProviderId(id);
    setView('detail');
  };

  const handleBack = () => {
    setView('list');
    setActiveProviderId(null);
  };

  // Find a label for the current selection. Falls back to the raw
  // id pair so even if the host passes a stale reference we still
  // render something readable.
  const currentLabel = useMemo(() => {
    if (!selection) return null;
    const provider = providerRows.find((p) => p.id === selection.provider);
    if (!provider) return `${selection.provider} / ${selection.modelId}`;
    const found = provider.models.find((m) => m === selection.modelId);
    return `${provider.name} / ${found ?? selection.modelId}${provider.isLocal ? ' (本地)' : ''}`;
  }, [selection, providerRows]);

  // ponytail: empty CTA — if `modelEntries` is missing or no entries
  // pass the (enabled && type==='llm') filter, surface a clickable
  // link to Settings → Models.
  // ⭐ v1.0.36 / plan 143：走 `navigateToSettings('model')`（跨视图请求）
  //   —— 设置页会**真的被打开**，不再只是切了它内部的 tab。
  if (providerRows.length === 0) {
    return (
      <button
        type="button"
        onClick={() => navigateToSettings('model')}
        className={`inline-flex items-center gap-1 text-amber-600 hover:text-amber-700 text-[11px] rounded px-1 transition-colors ${
          compact ? 'h-6' : 'h-7'
        }`}
        title="前往 设置 → 模型 添加模型"
      >
        <CpuChipIcon className="w-3 h-3" />
        <span>去配置模型</span>
        <ChevronRightIcon className="w-3 h-3" />
      </button>
    );
  }

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={loading}
        className={`inline-flex items-center gap-1 text-claude-textSecondary hover:text-claude-text text-[11px] transition-colors ${
          compact ? 'h-6' : 'h-7'
        }`}
        title="选择模型（仅来自 设置 → 模型）"
      >
        <CpuChipIcon className="w-3 h-3" />
        <span className="truncate max-w-[160px]">{currentLabel ?? '选择模型'}</span>
        <ChevronUpIcon className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && popupAnchor && (
        <div
          ref={popupRef}
          style={{
            position: 'fixed',
            // ponytail: 2026-07-18 — when the trigger sits in the
            // right toolbar (right-hand half of the viewport), the
            // popup spans LEFTWARD instead of off the right edge.
            // anchor.left is preserved for left-side triggers; the
            // `right:` computed from `window.innerWidth - trigger.right`
            // overrides it for right-side ones. This swaps at open
            // time so resize doesn't silently break the alignment.
            ...(popupAnchor.alignRight
              ? { right: window.innerWidth - popupAnchor.right }
              : { left: popupAnchor.left }),
            ...(direction === 'up'
              ? { bottom: popupAnchor.bottom }
              : { top: triggerRef.current!.getBoundingClientRect().bottom + 4 }),
            width: popupAnchor.width,
          }}
          className="z-50 max-h-72 overflow-y-auto bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1 text-sm"
        >
          {view === 'list' && (
            <>
              <div className="px-3 py-1.5 text-[11px] uppercase tracking-wide text-claude-textTertiary flex items-center justify-between">
                <span>服务商（{providerRows.length}）</span>
                <span className="text-[10px] normal-case tracking-normal">仅显示设置中配置的</span>
              </div>
              {providerRows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => handlePickProvider(row.id)}
                  className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text"
                >
                  <span className="font-mono text-[12px] truncate flex-1">
                    {row.name}{row.isLocal ? ' (本地)' : ''}
                  </span>
                  <span className="text-[10px] text-claude-textTertiary">
                    {row.models.length} 模型
                  </span>
                  <ChevronRightIcon className="w-3 h-3 text-claude-textTertiary" />
                </button>
              ))}
            </>
          )}

          {view === 'detail' && activeProvider && (
            <>
              <button
                type="button"
                onClick={handleBack}
                className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-claude-textTertiary hover:text-claude-text hover:bg-claude-surfaceInset text-[11px] border-b border-claude-border"
              >
                <ChevronLeftIcon className="w-3 h-3" />
                返回服务商列表
              </button>
              <div className="px-3 py-1.5 text-[11px] uppercase tracking-wide text-claude-textTertiary">
                {activeProvider.name}{activeProvider.isLocal ? ' (本地)' : ''} · 模型
              </div>
              {activeProvider.models.length === 0 && (
                <div className="px-3 py-2 text-[11px] text-claude-textTertiary">
                  该服务商暂未配置任何模型。
                </div>
              )}
              {activeProvider.models.map((modelId) => {
                const isActive = selection?.provider === activeProvider.id && selection?.modelId === modelId;
                return (
                  <button
                    key={modelId}
                    type="button"
                    onClick={() => void handleSelect(activeProvider.id, modelId)}
                    className={`w-full text-left px-3 py-1.5 ${
                      isActive
                        ? 'bg-claude-accent/10 text-claude-text font-medium'
                        : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
                    }`}
                  >
                    <span className="font-mono text-[12px] truncate">{modelId}</span>
                  </button>
                );
              })}

              {onReasoningEffortChange && (
                <>
                  <div className="border-t border-claude-border my-1" />
                  <div className="px-3 pt-2 pb-1">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[11px] uppercase tracking-wide text-claude-textTertiary">
                        推理强度
                      </span>
                      <span className="text-[11px] text-claude-textSecondary">
                        {reasoningEffort === 'low'
                          ? '低'
                          : reasoningEffort === 'high'
                            ? '高'
                            : '中'}
                      </span>
                    </div>
                    <div className="flex gap-1">
                      {(['low', 'medium', 'high'] as const).map((level) => {
                        const isActive = (reasoningEffort ?? 'medium') === level;
                        const label = level === 'low' ? '低' : level === 'high' ? '高' : '中';
                        return (
                          <button
                            key={level}
                            type="button"
                            onClick={() => onReasoningEffortChange(level)}
                            className={`flex-1 px-2 py-1 text-[11px] rounded transition-colors ${
                              isActive
                                ? 'bg-claude-accent text-white'
                                : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text hover:bg-claude-surfaceMuted'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default ModelPicker;
