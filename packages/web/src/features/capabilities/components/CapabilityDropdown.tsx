/**
 * CapabilityDropdown — v1.0.10 MiniMax-MCP integration
 *
 * Unified selector that replaces the chat-input-area `SkillSelector`
 * and folds its many category chips into a single row. Overflow
 * categories live behind a "更多 ▾" popover so the dropdown shows
 * more capabilities in the visible list below (max-h bumped from 320
 * → 420 px so 2–3 extra rows show without scrolling).
 *
 * Scope:
 *   - `session`  — only skills (used in session-create/edit form, future)
 *   - `chat-input` — skills + enabled MCP tools (default; used by
 *                    SessionPanel + CEO chat). Selecting an MCP server
 *                    is equivalent to "pinning" it for the next message;
 *                    the LLM can then auto-invoke its tools via the
 *                    chatWithToolLoop fallback path.
 *
 * Category chips:
 *   - Show first N categories as full chips
 *   - Remaining categories collapse into a "更多 ▾" popover
 *   - Active category is highlighted; click toggles
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MagnifyingGlassIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PuzzlePieceIcon,
  CommandLineIcon,
  EllipsisHorizontalIcon,
  ArrowPathIcon,
} from '@heroicons/react/24/solid';
import { skillService, type Skill } from '../../../services/skills/skills';
import {
  DEFAULT_LABELS,
  categoryDisplayName,
  type CapabilityItem,
} from './capabilityLabels';
import { ChipButton } from './ChipButton';
import { mcpRegistry } from '../../../services/mcp/registry';
import type { MCPServerConfig } from '../../../services/mcp/types';
import { ensureBrowserMcpServersEnabled } from '../../../services/mcp/autoStartBrowser';

export interface CapabilityDropdownProps {
  /** Selected capability ids (skills + MCP server ids). */
  selectedIds: string[];
  /** Called when the user toggles a capability on/off. */
  onChange: (ids: string[]) => void;
  /**
   * Which capabilities to surface:
   *   - 'session'    → skills only
   *   - 'chat-input' → skills + enabled MCP tools
   */
  scope?: 'session' | 'chat-input';
  disabled?: boolean;
  /**
   * v1.0.27-pi follow-up — 「浏览器操控」关闭时由 host 传入 true。
   * browser 分类的技能条目进入禁用态（不可勾选，标注原因），与
   * sidecar 侧的工具剥离保持一致。
   */
  browserDisabled?: boolean;
  /** Max visible chips before they fold into "更多 ▾". Default 6. */
  visibleChipLimit?: number;
  /** Override labels (for unit testing / re-use in other surfaces). */
  labels?: {
    trigger?: string;
    selectedCount?: (n: number) => string;
    searchPlaceholder?: string;
    moreChipsLabel?: (n: number) => string;
    emptyHint?: string;
    closeButton?: string;
  };
}

export const CapabilityDropdown: React.FC<CapabilityDropdownProps> = ({
  selectedIds,
  onChange,
  scope = 'chat-input',
  disabled = false,
  browserDisabled = false,
  visibleChipLimit = 6,
  labels: labelOverrides,
}) => {
  const labels = { ...DEFAULT_LABELS, ...labelOverrides };
  const dropdownRef = useRef<HTMLDivElement>(null);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  const [skills, setSkills] = useState<Skill[]>([]);
  const [mcpServers, setMcpServers] = useState<MCPServerConfig[]>([]);
  // ⭐ v1.0.33 / fix-47 —— 用户技能加载失败时的原因（null = 正常）。
  //   之前失败被 `console.warn` 吞掉 ⇒ 用户看到的是「我装了技能，列表里却没有」，
  //   而且没有任何线索。现在把它显示在面板里。
  const [userSkillsError, setUserSkillsError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  // v1.0.27-pi follow-up — inline UX feedback for the browser-MCP
  // auto-start path. When the user pins a `browser-*` skill, the
  // helper triggers a `npx -y @executeautomation/playwright-mcp-server`
  // cold-spawn which is dominated by the npm tarball download on
  // first use (~50MB, 30s~2min). Without an inline status the user
  // sees nothing happen between click and first send, then suddenly
  // a 30s+ wait. The status line surfaces the wait so they know
  // what's happening and don't re-click.
  type AutoStartStatus =
    | { kind: 'idle' }
    | { kind: 'pending' }
    | { kind: 'ok'; message?: string }
    | { kind: 'error'; message: string };
  const [autoStartStatus, setAutoStartStatus] = useState<AutoStartStatus>({ kind: 'idle' });
  // Auto-clear the `ok` state after a beat so the status line doesn't
  // linger and clutter the toolbar. `error` does NOT auto-clear
  // (the user must read it); it can be dismissed by toggling any
  // browser skill again.
  const okClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (autoStartStatus.kind !== 'ok') return;
    if (okClearTimerRef.current) clearTimeout(okClearTimerRef.current);
    okClearTimerRef.current = setTimeout(() => {
      setAutoStartStatus({ kind: 'idle' });
      okClearTimerRef.current = null;
    }, 1500);
    return () => {
      if (okClearTimerRef.current) {
        clearTimeout(okClearTimerRef.current);
        okClearTimerRef.current = null;
      }
    };
  }, [autoStartStatus]);

  /**
   * ⭐ fix-47 —— 把注册表同步进组件 state。
   *
   * ⭐ **只在真的变了才 setState**：否则每次打开面板都会产生一次
   *   无意义的 re-render。
   *
   * ⭐ 用 **ref 存签名**而不是「函数式 setState」：函数式 updater 没法走
   *   React 的 eager bailout ⇒ **每次调用都会重新渲染** ⇒ 于是每次打开
   *   面板都多一次渲染（以及 React 的 act 警告）。
   */
  const skillsSigRef = React.useRef<string | null>(null);
  const skillsErrorRef = React.useRef<string | null>(null);

  const syncSkills = React.useCallback(() => {
    const next = skillService.getSkills();
    const signature = next.map((s) => `${s.id}:${s.enabled ? 1 : 0}:${s.name}`).join('|');
    if (signature !== skillsSigRef.current) {
      skillsSigRef.current = signature;
      setSkills([...next]);
    }
    const err = skillService.getUserSkillsError();
    if (err !== skillsErrorRef.current) {
      skillsErrorRef.current = err;
      setUserSkillsError(err);
    }
  }, []);

  // ── Load data ────────────────────────────────────────────────────────
  useEffect(() => {
    let mounted = true;
    (async () => {
      await skillService.init();
      if (!mounted) return;
      syncSkills();
      await mcpRegistry.init();
      if (!mounted) return;
      setMcpServers(scope === 'chat-input' ? mcpRegistry.getEnabledServers() : []);
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  /**
   * ⭐ v1.0.33 / fix-47 —— 重新从磁盘读一遍用户技能。
   *
   * ## 为什么必须有这一步（这才是「自装 skill 搜不到」的真根因）
   *
   * 用户技能住在 `~/.clawdao/skills/`。**装法有两种**：
   *   1. 在 App 里通过「能力 › 技能」/ 市场安装 —— 走 `skillService.installUserSkill()`
   *      ⇒ 内部会 `refreshUserSkills()` ⇒ 注册表是新的；
   *   2. **用户自己把技能目录拷进去**（`npx skills add …` / 手动复制）
   *      ⇒ **没有任何前端代码被触发** ⇒ 内存里的注册表还是 App 启动时的样子。
   *
   * 而这个弹窗**在 mount 时就把 `getSkills()` 拷进了自己的 `useState`**
   * ⇒ 之后注册表怎么变它都不知道 ⇒ 搜不到。
   *
   * ⇒ 现在：**每次打开面板都重读一次磁盘**，并且订阅注册表变化
   *   （装完/删完立刻可见，不必重启 App）。
   */
  const reloadSkills = React.useCallback(async () => {
    // ⭐ 只有**真的慢**（>150ms）才亮转圈 ⇒ 快速路径零额外渲染。
    //   （每次都 setState(true/false) 会制造无意义的 re-render。）
    const slowTimer = setTimeout(() => setReloading(true), 150);
    try {
      await skillService.refreshUserSkills();
      syncSkills();
    } finally {
      clearTimeout(slowTimer);
      // 已经是 false 时 React 会 bail out（不产生 re-render）。
      setReloading(false);
    }
  }, [syncSkills]);

  // 订阅注册表变化 ⇒ 别的界面装了/删了技能，这里立刻跟着变。
  useEffect(() => {
    const unsubscribe = skillService.subscribe(() => {
      syncSkills();
    });
    return unsubscribe;
  }, [syncSkills]);

  // 打开面板 ⇒ 重读磁盘（覆盖「手工拷进去」的安装方式）。
  const handleToggleOpen = () => {
    if (disabled) return;
    const next = !isOpen;
    setIsOpen(next);
    if (next) {
      void reloadSkills();
    }
  };

  // ── Build capability items + categories ─────────────────────────────
  const items = useMemo<CapabilityItem[]>(() => {
    const out: CapabilityItem[] = [];
    for (const s of skills) {
      out.push({
        id: s.id,
        name: s.name,
        description: s.description,
        category: s.category || 'other',
        kind: 'skill',
        enabled: !!s.enabled,
      });
    }
    if (scope === 'chat-input') {
      for (const m of mcpServers) {
        out.push({
          id: m.id,
          name: m.name_zh || m.name,
          description: m.description_zh || m.description,
          category: 'mcp',
          kind: 'mcp-server',
          enabled: !!m.enabled,
        });
      }
    }
    return out;
  }, [skills, mcpServers, scope]);

  const enabledItems = useMemo(() => items.filter((i) => i.enabled), [items]);

  // ── Categories (always include 'all'; prepend 'mcp' first if available) ─
  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const it of enabledItems) {
      counts.set(it.category, (counts.get(it.category) || 0) + 1);
    }
    const seen = new Set<string>();
    const out: Array<{ id: string; name: string; count: number }> = [];
    // Always include "全部" first
    out.push({ id: 'all', name: '全部', count: enabledItems.length });
    seen.add('all');
    // Then any category that actually has items
    for (const it of enabledItems) {
      if (seen.has(it.category)) continue;
      seen.add(it.category);
      out.push({
        id: it.category,
        name: categoryDisplayName(it.category),
        count: counts.get(it.category) || 0,
      });
    }
    return out;
  }, [enabledItems]);

  const visibleChips = categories.slice(0, visibleChipLimit);
  const overflowChips = categories.slice(visibleChipLimit);

  // ── Filtered items ──────────────────────────────────────────────────
  const filteredItems = useMemo(() => {
    let result = enabledItems;
    if (selectedCategory !== 'all') {
      result = result.filter((i) => i.category === selectedCategory);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.id.toLowerCase().includes(q) ||
          (i.description ?? '').toLowerCase().includes(q),
      );
    }
    return result;
  }, [enabledItems, selectedCategory, searchQuery]);

  /**
   * ⭐ fix-47 —— **已停用**但命中搜索的能力。
   *
   * 「能力」弹窗只列**启用中**的能力 ⇒ 一个被停用过的自装技能，
   * 搜不到、也看不出为什么。这里数一下并给一句人话。
   */
  const disabledMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return 0;
    return items.filter(
      (i) =>
        !i.enabled &&
        (i.name.toLowerCase().includes(q) ||
          i.id.toLowerCase().includes(q) ||
          (i.description ?? '').toLowerCase().includes(q)),
    ).length;
  }, [items, searchQuery]);

  // ── Click outside to close (both dropdown and overflow popover) ────
  useEffect(() => {
    if (!isOpen && !overflowOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!dropdownRef.current) return;
      if (!dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setOverflowOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [isOpen, overflowOpen]);

  // ── Toggle handler ──────────────────────────────────────────────────
  const toggle = (id: string) => {
    const willBeSelected = !selectedIds.includes(id);
    if (willBeSelected) {
      onChange([...selectedIds, id]);
    } else {
      onChange(selectedIds.filter((x) => x !== id));
    }
    // v1.0.27-pi follow-up — when a browser-* skill is being pinned,
    // also enable the corresponding MCP server (playwright /
    // chrome-devtools) and push the enabled flag to the sidecar. This
    // is the only way Pi's session can see `mcp__playwright__*` tools:
    // the bridge's `loadAll()` filters by `process.env.CLAWDAO_MCP_ENABLED_*`,
    // which is renderer-controlled via `pushMcpEnvToSidecar`.
    //
    // UX feedback: flip the inline status to `pending` SYNCHRONOUSLY
    // (before the async import) so the user sees the loading indicator
    // on the same frame as the checkbox tick. The helper resolves
    // later and updates to `ok` or `error`.
    //
    // We do NOT auto-disable on un-check — see
    // services/mcp/autoStartBrowser.ts docblock for the rationale.
    if (willBeSelected && id.startsWith('browser-')) {
      setAutoStartStatus({ kind: 'pending' });
      // v1.0.27-pi — was a dynamic `import(...)` (to avoid pulling
      // the autoStartBrowser bundle on the chat-input cold path),
      // but the dynamic form defeated vitest's `vi.mock` replacement
      // and we lose the ability to test the helper path. Static
      // import here is safe: autoStartBrowser has no circular dep,
      // and its side-effects are just `mcpRegistry` / `fetchWithAuth`
      // references that tree-shake when the call site isn't taken.
      // Bundle cost is negligible (~1 kB minified).
      ensureBrowserMcpServersEnabled().then((r) => {
        if (r.ok && r.supplyReady) {
          const changed = r.serversChanged;
          if (changed.length === 0) {
            // already enabled — confirm the user that everything is ready
            setAutoStartStatus({ kind: 'ok', message: '浏览器能力已就绪' });
          } else {
            setAutoStartStatus({
              kind: 'ok',
              message: `已启动 ${changed.join('、')} MCP，浏览器工具已就绪`,
            });
          }
        } else if (r.ok && !r.supplyReady) {
          // v1.0.39 —— env 推成功但工具没真的起来（spawn 失败/挂死）：
          // 旧实现这里仍显示「已启动」⇒ 静默失效。现在如实报错。
          const detail = Object.entries(r.supplyErrors)
            .map(([id, msg]) => `${id}: ${msg}`)
            .join('；');
          setAutoStartStatus({
            kind: 'error',
            message: `浏览器工具未就绪：${detail}`,
          });
        } else {
          const failedIds = r.serversFailed.join('、');
          const firstErr = r.serversFailed
            .map((id) => r.errors[id] ?? 'unknown')
            .join('；');
          console.warn(
            '[CapabilityDropdown] autoStartBrowser failed for',
            failedIds,
            r.errors,
          );
          setAutoStartStatus({
            kind: 'error',
            message: `启动 ${failedIds} 失败：${firstErr}`,
          });
        }
      });
    }
  };
  // v1.0.27-pi follow-up — browser 分类技能在「浏览器操控」关闭时禁用。
  const isItemDisabled = (item: CapabilityItem): boolean =>
    browserDisabled && item.kind === 'skill' && item.category === 'browser';

  const triggerLabel = selectedIds.length > 0
    ? labels.selectedCount(selectedIds.length)
    : labels.trigger;

  return (
    <div ref={dropdownRef} className="relative">
      {/* ── Trigger ─────────────────────────────────────────────── */}
      <button
        type="button"
        onClick={handleToggleOpen}
        disabled={disabled}
        className={`min-w-[80px] flex items-center justify-between px-2.5 py-1.5 bg-claude-surface border border-claude-border rounded-lg text-sm transition-colors ${
          disabled
            ? 'opacity-50 cursor-not-allowed'
            : 'hover:border-claude-accent/50 cursor-pointer'
        }`}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <PuzzlePieceIcon className="w-4 h-4 text-claude-accent shrink-0" />
          <span className="text-claude-text truncate">{triggerLabel}</span>
        </div>
        <ChevronDownIcon
          className={`w-4 h-4 text-claude-textSecondary transition-transform shrink-0 ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* ── Auto-start status line (v1.0.27-pi) ───────────────────
          Renders BELOW the trigger (not inside the dropdown panel)
          so it remains visible after the user closes the panel. The
          panel is anchored `bottom-full` to the trigger, so closing
          the panel brings this line back into view automatically. */}
      {autoStartStatus.kind !== 'idle' && (
        <div
          role={autoStartStatus.kind === 'error' ? 'alert' : 'status'}
          aria-live={autoStartStatus.kind === 'error' ? 'assertive' : 'polite'}
          data-testid="capability-dropdown-autostart-status"
          className={`mt-1 flex items-center gap-1.5 text-[11px] px-2 py-1 rounded max-w-[20rem] ${
            autoStartStatus.kind === 'pending'
              ? 'bg-blue-500/10 text-blue-600 border border-blue-500/30'
              : autoStartStatus.kind === 'ok'
                ? 'bg-green-500/10 text-green-600 border border-green-500/30'
                : 'bg-red-500/10 text-red-600 border border-red-500/30'
          }`}
        >
          {autoStartStatus.kind === 'pending' ? (
            <>
              <svg
                className="w-3 h-3 animate-spin shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                aria-hidden
              >
                <circle cx="12" cy="12" r="9" opacity={0.25} />
                <path d="M21 12a9 9 0 0 0-9-9" strokeLinecap="round" />
              </svg>
              <span>正在启动浏览器 MCP（首次下载约 30s~2min）…</span>
            </>
          ) : autoStartStatus.kind === 'ok' ? (
            <>
              <svg
                className="w-3 h-3 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M5 13l4 4L19 7" />
              </svg>
              <span className="truncate" title={autoStartStatus.message}>
                {autoStartStatus.message ?? '浏览器能力已就绪'}
              </span>
            </>
          ) : (
            <>
              <svg
                className="w-3 h-3 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.5}
                strokeLinecap="round"
                aria-hidden
              >
                <path d="M12 9v4M12 17h.01M3.5 19h17a1.5 1.5 0 0 0 1.3-2.25l-8.5-14.5a1.5 1.5 0 0 0-2.6 0L2.2 16.75A1.5 1.5 0 0 0 3.5 19z" />
              </svg>
              <span className="truncate" title={autoStartStatus.message}>
                {autoStartStatus.message}
              </span>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setAutoStartStatus({ kind: 'idle' })}
                className="ml-auto shrink-0 opacity-60 hover:opacity-100"
              >
                ×
              </button>
            </>
          )}
        </div>
      )}

      {/* ── Panel ───────────────────────────────────────────────── */}
      {isOpen && (
        <div
          role="listbox"
          aria-multiselectable
          className="absolute z-50 bottom-full left-0 mb-1 w-80 bg-claude-surface border border-claude-border rounded-lg shadow-lg overflow-hidden flex flex-col"
        >
          {/* Search */}
          <div className="p-2 border-b border-claude-border">
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-claude-textSecondary" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={labels.searchPlaceholder}
                aria-label={labels.searchPlaceholder}
                className="w-full pl-8 pr-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded text-sm focus:outline-none focus:border-claude-accent"
              />
              {/* ⭐ fix-47：显式「刷新」入口 —— 手工把技能目录拷进
                  `~/.clawdao/skills/` 之后，用户在这里点一下就能看到。 */}
              <button
                type="button"
                onClick={() => void reloadSkills()}
                disabled={reloading}
                title="重新扫描已安装技能"
                aria-label="重新扫描已安装技能"
                data-testid="capability-dropdown-refresh"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-claude-textSecondary hover:text-claude-text hover:bg-claude-surface disabled:opacity-40"
              >
                <ArrowPathIcon
                  className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>

          {/* ⭐ fix-47：用户技能加载失败的原因**显示出来**（不再只进 console）。 */}
          {userSkillsError && (
            <div
              role="alert"
              data-testid="capability-dropdown-user-skills-error"
              className="px-3 py-2 text-[11px] leading-relaxed bg-red-500/10 text-red-600 border-b border-red-500/30"
            >
              已安装技能读取失败：{userSkillsError}
              <button
                type="button"
                onClick={() => void reloadSkills()}
                className="ml-2 underline hover:no-underline"
              >
                重试
              </button>
            </div>
          )}

          {/* ── Folded category row (the actual fix vs the old layout) ── */}
          <div
            className="flex items-center gap-1 p-2 border-b border-claude-border overflow-x-auto whitespace-nowrap"
            // Hide scrollbar visually while keeping keyboard scroll
            style={{ scrollbarWidth: 'none' }}
          >
            {visibleChips.map((cat) => (
              <ChipButton
                key={cat.id}
                active={selectedCategory === cat.id}
                onClick={() => setSelectedCategory(cat.id)}
                label={cat.name}
                count={cat.count}
              />
            ))}
            {overflowChips.length > 0 && (
              <button
                ref={overflowBtnRef}
                type="button"
                onClick={() => setOverflowOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={overflowOpen}
                className={`shrink-0 px-2 py-0.5 rounded text-xs font-medium flex items-center gap-1 ${
                  overflowOpen
                    ? 'bg-claude-accent text-white'
                    : 'bg-claude-surfaceInset text-claude-textSecondary hover:text-claude-text'
                }`}
              >
                <EllipsisHorizontalIcon className="w-3 h-3" />
                {labels.moreChipsLabel(overflowChips.length)}
              </button>
            )}
            {/* Overflow popover */}
            {overflowOpen && overflowChips.length > 0 && (
              <div
                role="menu"
                className="absolute z-10 mt-9 ml-2 bg-claude-surface border border-claude-border rounded-lg shadow-lg p-2 max-h-64 overflow-y-auto"
                style={{ minWidth: '14rem' }}
              >
                {overflowChips.map((cat) => (
                  <ChipButton
                    key={cat.id}
                    active={selectedCategory === cat.id}
                    onClick={() => {
                      setSelectedCategory(cat.id);
                      setOverflowOpen(false);
                    }}
                    label={cat.name}
                    count={cat.count}
                    block
                  />
                ))}
              </div>
            )}
          </div>

          {/* ── Capability list — taller than the legacy SkillSelector so
                the folding actually surfaces more rows. ── */}
          <div className="flex-1 overflow-y-auto p-2 space-y-1" style={{ maxHeight: '420px' }}>
            {filteredItems.length === 0 ? (
              <div className="text-center py-6 text-claude-textSecondary text-sm">
                {labels.emptyHint}
                {/* ⭐ fix-47：空结果时把「有 N 个已停用的」点出来，
                    否则用户会以为「这个技能不存在」。 */}
                {disabledMatches > 0 && (
                  <div
                    data-testid="capability-dropdown-disabled-hint"
                    className="mt-2 text-[11px] text-claude-textTertiary"
                  >
                    有 {disabledMatches} 个能力匹配但处于停用状态 ——
                    去「能力 › 技能」启用后即可在这里勾选
                  </div>
                )}
              </div>
            ) : (
              filteredItems.map((item) => {
                const isSelected = selectedIds.includes(item.id);
                const itemDisabled = isItemDisabled(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={itemDisabled}
                    onClick={() => toggle(item.id)}
                    className={`w-full flex items-start gap-2 px-2 py-2 rounded text-left transition-colors ${
                      itemDisabled
                        ? 'opacity-50 cursor-not-allowed'
                        : isSelected
                          ? 'bg-claude-accent/10 border border-claude-accent/30'
                          : 'hover:bg-claude-surfaceInset border border-transparent'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 mt-0.5 ${
                        isSelected
                          ? 'bg-claude-accent border-claude-accent'
                          : 'border-claude-border'
                      }`}
                    >
                      {isSelected && <CheckIcon className="w-3 h-3 text-white" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-claude-text truncate flex items-center gap-1.5">
                        {item.kind === 'mcp-server' ? (
                          <CommandLineIcon className="w-3.5 h-3.5 text-claude-accent shrink-0" />
                        ) : (
                          <PuzzlePieceIcon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0" />
                        )}
                        <span className="truncate">{item.name}</span>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-claude-surfaceInset text-claude-textSecondary shrink-0">
                          {categoryDisplayName(item.category)}
                        </span>
                        {itemDisabled ? (
                          <span className="text-[10px] text-claude-textSecondary truncate">
                            浏览器操控已关闭，暂不可用
                          </span>
                        ) : item.description ? (
                          <span className="text-[10px] text-claude-textSecondary truncate">
                            {item.description}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Footer */}
          <div className="p-2 border-t border-claude-border flex justify-end">
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                setOverflowOpen(false);
              }}
              className="px-3 py-1 text-sm text-claude-textSecondary hover:text-claude-text"
            >
              {labels.closeButton}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ── Helpers ──────────────────────────────────────────────────────────────

export default CapabilityDropdown;
