/**
 * v1.0.25 — ApiProviderConfigForm (Plan 29)
 *
 * Self-contained LLM API provider add/edit form. Reused by:
 *   - `ModelTab` "添加大模型" modal (settings page)
 *   - `OnboardingWizard` Step 3 (first-run user LLM setup)
 *
 * Owns ALL form state internally. On save, dispatches `addModel` /
 * `updateModel` + `persistModels` directly, then calls `onSaved(entryId)`.
 * Parent decides what to do after save (close modal / stay open / etc.).
 *
 * `footer` prop is for embedding scenarios (e.g. wizard Step 3) that
 * want to inject extra action buttons (返回上一步 / 暂时跳过 / 完成配置)
 * below the form. The form's own "保存" button is always rendered at
 * the bottom of the right column.
 *
 * Plan 29 §3.1 — extracted from ModelTab.renderApiAddModal (200+ lines).
 * No new state schema; the 10+ form fields are exactly what was already
 * living in ModelTab.
 */

import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { RootState, AppDispatch } from '../../store';
import {
  addModel,
  updateModel,
  checkModel,
  persistModels,
} from '../../store/modelSlice';
import {
  createModelEntry,
  typeToDefaultCapability,
  findBuiltinTemplateByPiId,
  type ModelEntry,
  BUILTIN_PROVIDERS,
  BUILTIN_PROVIDERS_BY_ID,
  PROVIDER_GROUP_LABELS,
  PROVIDER_GROUP_ORDER,
  builtinModelMeta,
  providerIdFromDisplayName,
} from '../../services/llm';
// v1.0.33 / fix-13 — 「协议 ↔ 端点」成对判定（与 sidecar 同源，见 protocolPair.ts）。
import { reconcileProtocolWithEndpoint } from '../../services/llm/protocolPair';
import { capabilityToLabel, CAPABILITY_CATALOG } from '../../services/capabilities';

import { fetchWithAuth } from '../../services/http/gatewayService';

/** Provider descriptor returned by the Pi Gateway `/api/llm/providers` endpoint. */
interface PiProviderInfo {
  id: string;
  isLocal: boolean;
  defaultBaseUrl?: string;
  models: Array<{ id: string; name: string; contextWindow: number }>;
}

/** UI list-item shape: pi id + curated display metadata merged from BUILTIN_MODEL_TEMPLATES. */
interface ProviderListItem {
  providerId: string;
  displayName: string;
  baseUrl: string;
  isLocal: boolean;
  models: string[];
  logo: string | null;
  docUrl: string | null;
  modelListUrl: string | null;
  officialUrl: string | null;
  /**
   * ⭐ v1.0.40 / plan 196 P2-8 —— 目录自带的 per-model 窗口（`china-compat`
   * 组）。随模板一路带到 `ModelEntry.modelMeta` ⇒ `providerSync` 推给
   * sidecar ⇒ 用户**不需要手工填窗口**。
   */
  modelMeta?: ModelEntry['modelMeta'];
}

export interface ApiProviderConfigFormProps {
  /** Called after a successful save. Modal scenario: close modal.
   *  Wizard scenario: increment "已添加 N 个" counter. */
  onSaved?: (entryId: string) => void;
  /** Optional content rendered below the form (outside the 2-column layout).
   *  Used by wizard to inject 返回上一步 / 暂时跳过 / 完成配置 buttons. */
  footer?: React.ReactNode;
  /** Optional auto-selected provider providerId on mount (wizard scenario).
   *  Falls back to first provider in the catalog. */
  defaultSelectedProviderId?: string;
  /**
   * v1.0.27-pi D — edit-existing-entry mode. When provided, the form
   * pre-populates with the entry's values, skips the auto-select-first
   * provider behavior, and saves via `updateModel` instead of `addModel`.
   * Drives consistency with the add modal (same field set, same
   * 协议→地址联动, same logo + protocol dropdowns).
   *
   * Note: the entry's `name` is shown but **not** editable — the
   * provider identity is the `name` (renderer-unique), and changing it
   * would orphan the apiKey saved under the old key in sidecar
   * auth.json. To rename, the user should remove + re-add.
   */
  initialEntry?: ModelEntry | null;
}

export const ApiProviderConfigForm: React.FC<ApiProviderConfigFormProps> = ({
  onSaved,
  footer,
  defaultSelectedProviderId,
  initialEntry,
}) => {
  const { t: translate } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const allEntries = useSelector((state: RootState) => state.model.entries);
  const apiEntries = useMemo(
    () => allEntries.filter((e) => e.category === 'api'),
    [allEntries]
  );

  // ===== Form state (was in ModelTab before extraction) =====
  const [selectedProviderTemplate, setSelectedProviderTemplate] =
    useState<Omit<ModelEntry, 'id' | 'enabled'> | null>(null);
  const [addFormApiKey, setAddFormApiKey] = useState('');
  const [addFormBaseUrl, setAddFormBaseUrl] = useState('');
  // v1.0.27-pi D — explicit API protocol selection. Defaulted from
  // BuiltinProvider.defaultApi when the user picks a provider, but
  // overridable per-entry. Forwarded to the sidecar with every chat
  // request (and to the persisted ModelEntry) so the right protocol
  // is used regardless of what pi-ai's catalog would default to.
  const [addFormApi, setAddFormApi] = useState<string>('');
  // v1.0.27-pi D — 协议→地址联动的"上一次自动填的 baseUrl"锚点。
  // 改协议时如果当前 baseUrl == 锚点（说明是上一步自动填的、用户没改过），
  // 就覆盖成新协议的推荐 URL；如果当前 baseUrl 已经被用户手动改过
  // （baseUrl != 锚点），就不动，避免抹掉用户私有 endpoint。
  const [addFormLastAutoBaseUrl, setAddFormLastAutoBaseUrl] = useState<string>('');
  const [addFormEnabledModels, setAddFormEnabledModels] = useState<Set<string>>(
    new Set()
  );
  const [addFormCapabilities, setAddFormCapabilities] = useState<Set<string>>(
    new Set()
  );
  const [addFormProviderEnabled, setAddFormProviderEnabled] = useState(true);
  const [providerSearch, setProviderSearch] = useState('');

  // Plan 037.4 — "检查"按钮的 loading + 结果反馈。原本只 dispatch
  // checkModel thunk(写进 state.model.validationStatus),form 不消费,
  // 用户感觉"点了没反应"。现在本地追踪 in-flight 状态 + inline 成功/失败
  // 提示。键用 entry.id(edit) 或 fallback to 临时 key(add)— 都
  // 是 stable，不会因为 form state 抖动重复触发。
  const [checkingEntryId, setCheckingEntryId] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<
    { valid: boolean; error?: string } | null
  >(null);

  // Custom provider / model add state
  const [showCustomProviderForm, setShowCustomProviderForm] = useState(false);
  const [customProviderName, setCustomProviderName] = useState('');
  const [customProviderBaseUrl, setCustomProviderBaseUrl] = useState('');
  const [showCustomModelForm, setShowCustomModelForm] = useState(false);
  const [customModelId, setCustomModelId] = useState('');
  const [customModelName, setCustomModelName] = useState('');
  const [editableModels, setEditableModels] = useState<string[]>([]);

  // ⭐ v1.0.34 plan 096 W1 — 自定义模型表单**就地展开**在「+ 添加」按钮正下方。
  //
  // 原来它渲染在 Capabilities 区段**之后** ⇒ 弹窗（本身可滚动、内容很长）
  // 里的用户点完「添加」后，表单出现在**视口最底部** ⇒ 主观感受是
  // 「输入框跑到下面去了」。
  //
  // 用户给的两个选项里选「就地展开」而不是「再弹一层窗」：按钮本身已经
  // 在弹窗里，弹窗套弹窗是更差的交互（焦点陷阱 / 层级 / Esc 语义）。
  //
  // 打开时把表单滚进视野 —— 模型列表很长时表单可能在折叠线以下，
  // `block: 'nearest'` 只做最小滚动，不打断用户上下文。
  const customModelFormRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!showCustomModelForm) return;
    const raf = requestAnimationFrame(() => {
      customModelFormRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [showCustomModelForm]);

  // ===== Dynamic provider catalog from Pi Gateway sidecar =====
  const [dynamicProviders, setDynamicProviders] = useState<PiProviderInfo[] | null>(null);
  const [dynamicProvidersLoading, setDynamicProvidersLoading] = useState(false);

  // Plan 037 v3 §3.2 (D-1) — apiKey 回显源从 entry.apiKey（store.bin，
  // 已废弃）改为 auth.json（经 providerAuth cache 水合）。legacyKey
  // 是未迁移存量数据的兜底。失败（sidecar 未启动）时静默回退。
  const hydrateApiKey = useCallback((providerName: string, legacyKey?: string) => {
    (async () => {
      try {
        const { initProviderAuth, fetchProviderAuth } = await import('../../services/llm');
        await initProviderAuth();
        const cfg = await fetchProviderAuth(providerIdFromDisplayName(providerName));
        setAddFormApiKey(cfg?.apiKey || legacyKey || '');
      } catch {
        setAddFormApiKey(legacyKey || '');
      }
    })();
  }, []);

  // ===== Reset helper (used after save) =====
  const resetFormState = useCallback(() => {
    setSelectedProviderTemplate(null);
    setAddFormApiKey('');
    setAddFormBaseUrl('');
    setAddFormApi('');
    setAddFormLastAutoBaseUrl('');
    setAddFormEnabledModels(new Set());
    setAddFormCapabilities(new Set());
    setAddFormProviderEnabled(true);
    // Plan 037.4 — clear stale check feedback on form reset.
    setCheckResult(null);
    setCheckingEntryId(null);
    setProviderSearch('');
    setShowCustomProviderForm(false);
    setShowCustomModelForm(false);
    setCustomProviderName('');
    setCustomProviderBaseUrl('');
    setCustomModelId('');
    setCustomModelName('');
    setEditableModels([]);
  }, []);

  // ===== Fetch provider catalog from Pi Gateway (lazy, idempotent) =====
  useEffect(() => {
    if (dynamicProviders !== null || dynamicProvidersLoading) return;
    let cancelled = false;
    setDynamicProvidersLoading(true);
    (async () => {
      try {
        const res = await fetchWithAuth('/api/llm/providers', {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' },
        });
        if (cancelled) return;
        if (!res.ok) throw new Error(`Pi Gateway returned ${res.status}`);
        const data = (await res.json()) as { providers?: PiProviderInfo[] };
        if (cancelled) return;
        setDynamicProviders(data.providers ?? []);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          '[ApiProviderConfigForm] Failed to fetch /api/llm/providers, using built-in catalog:',
          msg
        );
        setDynamicProviders([]);
      } finally {
        if (!cancelled) setDynamicProvidersLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dynamicProviders, dynamicProvidersLoading]);

  // ===== Merge dynamic + static catalogs (live models override static) =====
  const mergedApiProviders = useMemo<ProviderListItem[] | null>(() => {
    if (dynamicProviders === null) return null;
    return dynamicProviders.map((p) => {
      const builtin = findBuiltinTemplateByPiId(p.id);
      return {
        providerId: p.id,
        displayName: builtin?.name ?? p.id,
        baseUrl: p.defaultBaseUrl ?? builtin?.baseUrl ?? '',
        isLocal: p.isLocal,
        models: p.models.map((m) => m.id),
        logo: builtin?.logo ?? null,
        docUrl: builtin?.docUrl ?? null,
        modelListUrl: builtin?.modelListUrl ?? null,
        officialUrl: builtin?.officialUrl ?? null,
        modelMeta: builtin?.modelMeta,
      };
    });
  }, [dynamicProviders]);

  /** Convert a ProviderListItem (merged dynamic+builtin) to the
   *  Omit<ModelEntry, 'id' | 'enabled'> shape consumed by the form. */
  const providerListItemToTemplate = useCallback(
    (item: ProviderListItem): Omit<ModelEntry, 'id' | 'enabled'> => ({
      name: item.displayName,
      type: 'llm',
      category: 'api',
      baseUrl: item.baseUrl,
      models: item.models,
      defaultModel: item.models[0] ?? '',
      logo: item.logo ?? undefined,
      docUrl: item.docUrl ?? undefined,
      modelListUrl: item.modelListUrl ?? undefined,
      officialUrl: item.officialUrl ?? undefined,
      isSystem: true,
      // ⭐ v1.0.40 / plan 196 P2-8 —— 预置窗口随模板落地（未预置 ⇒
      // `undefined` = 「不知道」，绝不写空对象冒充「声明过」）。
      modelMeta: item.modelMeta,
    }),
    []
  );

  const handleSelectProviderTemplate = useCallback(
    (template: Omit<ModelEntry, 'id' | 'enabled'>, providerId?: string) => {
      setSelectedProviderTemplate(template);
      setShowCustomProviderForm(false);
      setShowCustomModelForm(false);
      // Plan 037.4 — switching providers makes the previous check
      // result irrelevant (different provider, different catalog).
      setCheckResult(null);
      setCheckingEntryId(null);

      // v1.0.27-pi D — 选 provider 时按 defaultApi 的 protocolEndpoints
      // 推荐 URL 预填 baseUrl（如果有映射），并把锚点设成"自动填的 URL"
      // ——这样后续切协议时联动逻辑能识别"用户没改过"。
      const builtin = providerId ? BUILTIN_PROVIDERS_BY_ID[providerId] : undefined;
      const apiForUrl = template.api || builtin?.defaultApi || '';
      const autoBaseUrl = apiForUrl && builtin?.protocolEndpoints?.[apiForUrl]
        ? builtin.protocolEndpoints[apiForUrl]
        : template.baseUrl || '';

      const existing = apiEntries.find((e) => e.name === template.name);
      if (existing) {
        setAddFormBaseUrl(existing.baseUrl || template.baseUrl || '');
        setAddFormLastAutoBaseUrl('');  // existing entry — user owns the URL
        // D-1 — apiKey 回显走 auth.json（legacy entry.apiKey 仅作兜底）
        hydrateApiKey(existing.name, existing.apiKey);
        setAddFormApi(existing.api || template.api || '');
        setAddFormEnabledModels(new Set(existing.models));
        setAddFormCapabilities(
          new Set(existing.capabilities ?? typeToDefaultCapability(template.type))
        );
        setAddFormProviderEnabled(existing.enabled);
        setEditableModels([...existing.models]);
      } else {
        setAddFormBaseUrl(autoBaseUrl);
        setAddFormLastAutoBaseUrl(autoBaseUrl);
        setAddFormApiKey('');
        setAddFormApi(template.api || '');
        setAddFormEnabledModels(new Set(template.models.slice(0, 1)));
        setAddFormCapabilities(new Set(typeToDefaultCapability(template.type)));
        setAddFormProviderEnabled(true);
        setEditableModels([...template.models]);
      }
    },
    [apiEntries, hydrateApiKey]
  );

  // ===== v1.0.27-pi D — Pre-populate form from initialEntry (edit mode) =====
  //
  // Runs once on mount when `initialEntry` is provided. The data
  // identity here is "the entry being edited" — we copy its persisted
  // fields into the form state, look up the matching builtin template
  // for protocolEndpoints联动, and skip the auto-select-first-provider
  // path below. Re-running on a prop change is intentionally NOT
  // supported: parent components that need to "edit a different entry"
  // should remount this form (the typical modal pattern: close + reopen
  // with a different `initialEntry`).
  const initialEntryAppliedRef = React.useRef(false);
  useEffect(() => {
    if (!initialEntry || initialEntryAppliedRef.current) return;
    initialEntryAppliedRef.current = true;

    // Strip the renderer-unique fields the form omits.
    const { id: _id, enabled: _enabled, ...rest } = initialEntry;

    // Look up the builtin template by display name so we get
    // `protocolEndpoints` for the 协议→地址联动.
    const builtin = BUILTIN_PROVIDERS.find(
      (p) => p.displayName === initialEntry.name
    );
    const providerId = builtin?.providerId;
    const restWithProviderId = providerId ? { ...rest, providerId } : rest;

    // pre-populate state directly (no provider list auto-pick).
    setSelectedProviderTemplate(restWithProviderId);
    setAddFormBaseUrl(initialEntry.baseUrl || '');
    // editing existing → user owns the URL, no auto-fill anchor.
    setAddFormLastAutoBaseUrl('');
    // D-1 — apiKey 回显走 auth.json（legacy entry.apiKey 仅作兜底）
    hydrateApiKey(initialEntry.name, initialEntry.apiKey);
    setAddFormApi(initialEntry.api || '');
    setAddFormEnabledModels(new Set(initialEntry.models));
    setAddFormCapabilities(
      new Set(initialEntry.capabilities ?? typeToDefaultCapability(initialEntry.type))
    );
    setAddFormProviderEnabled(initialEntry.enabled);
    setEditableModels([...initialEntry.models]);
  }, [initialEntry, hydrateApiKey]);

  // ===== Auto-select default provider on mount (skip in edit mode) =====
  useEffect(() => {
    if (initialEntry) return;  // edit mode: pre-populated above
    if (selectedProviderTemplate !== null) return;
    const items = mergedApiProviders;
    let firstItem: ProviderListItem | null = null;
    if (items && items.length > 0) {
      // Try defaultSelectedProviderId first
      if (defaultSelectedProviderId) {
        firstItem = items.find((i) => i.providerId === defaultSelectedProviderId) ?? items[0];
      } else {
        firstItem = items[0];
      }
    } else {
      // Fallback: use the static catalog directly
      const target = defaultSelectedProviderId
        ? BUILTIN_PROVIDERS.find((p) => p.providerId === defaultSelectedProviderId)
        : BUILTIN_PROVIDERS[0];
      if (target) {
        firstItem = {
          providerId: target.providerId,
          displayName: target.displayName,
          baseUrl: target.baseUrl,
          isLocal: target.group === 'local',
          models: target.models,
          logo: target.logo,
          docUrl: target.docUrl,
          modelListUrl: target.modelListUrl,
          officialUrl: target.officialUrl,
        };
      }
    }
    if (firstItem) {
      handleSelectProviderTemplate(providerListItemToTemplate(firstItem), firstItem.providerId);
    }
    // Run once on mount + when catalog first arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergedApiProviders !== null]);

  // ===== Save handler =====
  const handleSaveApiProvider = useCallback(async () => {
    if (!selectedProviderTemplate) return;
    const enabledModels = Array.from(addFormEnabledModels);
    if (enabledModels.length === 0) {
      alert('请至少选择一个模型');
      return;
    }

    const providerName = selectedProviderTemplate.name;
    const apiKey = addFormApiKey;
    const baseUrl = addFormBaseUrl || selectedProviderTemplate.baseUrl;
    const capabilities = Array.from(addFormCapabilities);
    // v1.0.27-pi D — explicit API protocol selection. Empty string
    // means "use the model default" (rendered as `undefined` in the
    // entry so the sidecar can fall back to the catalog lookup).
    let api = addFormApi.trim() || undefined;

    // ⚠️ v1.0.33 / fix-13：协议与端点**必须成对**，否则请求会打到一条
    // 不存在的路径（`anthropic` wire + `/v1` 端点 ⇒ `…/v1/v1/messages`
    // ⇒ 上游 `404 page not found`，本机 2026-10-21 实测）。
    //
    // 这里在**保存前**修正（端点是地面真相），而不是等用户在老板窗口里
    // 撞一次裸 404 才发现。修正过就明说改了什么 —— 静默改写用户的配置
    // 与「静默存下一个坏配置」一样不可接受。
    const pair = reconcileProtocolWithEndpoint(api, baseUrl);
    if (pair.changed) {
      api = pair.api;
      alert(
        `已按端点自动调整协议：\n${pair.reason}\n\n` +
        `（协议与端点不成对时，请求会被发到一条不存在的路径上，表现为 404。）`,
      );
    }

    const existing = apiEntries.find((e) => e.name === providerName);
    let savedId: string;
    // Plan 037 v3 §3.2 (D-1) — the apiKey is written through to
    // auth.json below and must NOT be persisted on the entry
    // (store.bin is no longer a key store).
    if (existing) {
      const updated: ModelEntry = {
        ...existing,
        baseUrl,
        apiKey: undefined,
        api,
        models: enabledModels,
        defaultModel: enabledModels[0],
        enabled: addFormProviderEnabled,
        capabilities,
      };
      dispatch(updateModel(updated));
      savedId = existing.id;
    } else {
      const entry = createModelEntry({
        ...selectedProviderTemplate,
        baseUrl,
        apiKey: undefined,
        api,
        models: enabledModels,
        defaultModel: enabledModels[0],
        enabled: addFormProviderEnabled,
        capabilities,
      });
      dispatch(addModel(entry));
      savedId = entry.id;
    }

    // Sync API key to providerAuth (write-through to auth.json —
    // the single persistent key store, D-1)
    if (apiKey) {
      try {
        const { setProviderAuth } = await import('../../services/llm');
        setProviderAuth(providerName, apiKey);
      } catch {
        // providerAuth may not be available; non-fatal
      }
    }

    await dispatch(persistModels());

    // Notify parent (modal: close; wizard: stay open + reset for next add)
    if (onSaved) {
      onSaved(savedId);
    }
    // Reset form so user can add another provider if they want
    resetFormState();
  }, [
    selectedProviderTemplate,
    addFormEnabledModels,
    addFormApiKey,
    addFormBaseUrl,
    addFormApi,
    addFormCapabilities,
    addFormProviderEnabled,
    apiEntries,
    dispatch,
    onSaved,
    resetFormState,
  ]);

  // ===== Render: build the merged list with grouping + search filter =====
  // Source of truth: the static BUILTIN_PROVIDERS catalog. The picker
  // is populated the moment React renders — no async fetch, no CSP
  // issues, no sidecar startup race. The live sidecar fetch
  // (mergedApiProviders) is consulted only to enrich the per-provider
  // model list with the latest model ids Pi currently exposes.
  const listItems: ProviderListItem[] = BUILTIN_PROVIDERS.map((p) => {
    const live = mergedApiProviders?.find((m) => m.providerId === p.providerId);
    return {
      providerId: p.providerId,
      displayName: p.displayName,
      baseUrl: p.baseUrl,
      isLocal: p.group === 'local',
      models: live && live.models.length > 0 ? live.models : p.models,
      logo: p.logo,
      docUrl: p.docUrl,
      modelListUrl: p.modelListUrl,
      officialUrl: p.officialUrl,
      modelMeta: builtinModelMeta(p),
    };
  });
  const filtered = listItems.filter((item) => {
    const q = providerSearch.toLowerCase();
    return (
      item.displayName.toLowerCase().includes(q) || item.providerId.toLowerCase().includes(q)
    );
  });
  const uniqueById = Array.from(
    new Map(filtered.map((item) => [item.providerId, item])).values()
  );
  // Group the survivors so the 32+ providers are scannable rather than
  // a single 32-row list.
  // ⭐ v1.0.40 / plan 196 P2-8 —— 顺序来自 `PROVIDER_GROUP_ORDER`（唯一真值）。
  // 这里曾硬编码 `['global','china','cloud','local']` ⇒ 新增分组会**静默
  // 整组消失**（条目在，但没有分组头就渲染不出来）。
  const groupedByGroup = PROVIDER_GROUP_ORDER
    .map((group) => ({
      group,
      items: uniqueById.filter((item) => {
        const p = BUILTIN_PROVIDERS_BY_ID[item.providerId];
        return p ? p.group === group : false;
      }),
    }))
    .filter((g) => g.items.length > 0);

  // Check which providers are already added
  const addedNames = new Set(apiEntries.map((e) => e.name));

  return (
    <div>
      <div className="flex h-[420px]">
        {/* Left: Provider List */}
        <div className="w-48 border-r border-claude-border flex flex-col">
          <div className="p-3 border-b border-claude-border">
            <input
              type="text"
              value={providerSearch}
              onChange={(e) => setProviderSearch(e.target.value)}
              placeholder="搜索模型平台"
              className="w-full px-2 py-1.5 text-sm border border-claude-border rounded-lg focus:outline-none focus:border-claude-accent"
            />
          </div>
          <div className="flex-1 overflow-y-auto">
            {dynamicProvidersLoading && (
              <div className="px-3 py-1.5 text-[10px] text-claude-textSecondary/70 border-b border-claude-border/40 flex items-center gap-1.5">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" />
                正在从后端服务同步最新模型…
              </div>
            )}
            {groupedByGroup.map(({ group, items }) => (
              <div key={group} className="py-1">
                <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-claude-textSecondary/60">
                  {PROVIDER_GROUP_LABELS[group]}
                  <span className="ml-1 text-claude-textSecondary/40">({items.length})</span>
                </div>
                {items.map((item) => {
                  const isSelected = selectedProviderTemplate?.name === item.displayName;
                  const isAdded = addedNames.has(item.displayName);
                  const logoUrl = item.logo ? `/assets/providers/${item.logo}` : null;
                  return (
                    <button
                      key={item.providerId}
                      onClick={() =>
                        handleSelectProviderTemplate(providerListItemToTemplate(item), item.providerId)
                      }
                      className={`w-full text-left px-3 py-2 flex items-center gap-2.5 transition-colors ${
                        isSelected
                          ? 'bg-blue-50 text-blue-600 border-l-2 border-blue-500'
                          : 'hover:bg-gray-50 text-claude-text'
                      }`}
                    >
                      {/* Logo (with letter-avatar fallback on load error). The
                          old onError={() => img.style.display='none'} left a
                          blank square when the file was missing — user
                          feedback: "有的缺少 logo". Stateful fallback so
                          broken images collapse to a colored letter chip. */}
                      <ProviderLogo logoUrl={logoUrl} name={item.displayName} size={20} />
                      <span className="text-sm font-medium flex-1 truncate">
                        {item.displayName}
                      </span>
                      {item.isLocal && (
                        <span className="text-[10px] text-claude-textSecondary/70 uppercase">
                          local
                        </span>
                      )}
                      {isAdded && <span className="text-green-500 text-xs">✓</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            {groupedByGroup.length === 0 && (
              <div className="px-3 py-4 text-xs text-claude-textSecondary text-center">
                没有匹配的供应商
              </div>
            )}
          </div>
          <div className="p-3 border-t border-claude-border">
            <button
              onClick={() => setShowCustomProviderForm(true)}
              className="w-full px-3 py-2 text-sm text-claude-textSecondary hover:bg-gray-50 rounded-lg transition-colors flex items-center gap-1.5"
            >
              <span className="text-lg">+</span>
              <span>添加</span>
            </button>
          </div>
        </div>

        {/* Right: Provider Configuration */}
        <div className="flex-1 overflow-y-auto p-6">
          {showCustomProviderForm ? (
            <div className="space-y-5 p-6">
              <h4 className="font-medium text-claude-text">添加自定义提供商</h4>
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1.5">
                  提供商名称
                </label>
                <input
                  type="text"
                  value={customProviderName}
                  onChange={(e) => setCustomProviderName(e.target.value)}
                  placeholder="例如：My API"
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1.5">
                  API 地址
                </label>
                <input
                  type="text"
                  value={customProviderBaseUrl}
                  onChange={(e) => setCustomProviderBaseUrl(e.target.value)}
                  placeholder="https://api.example.com/v1"
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    if (customProviderName.trim() && customProviderBaseUrl.trim()) {
                      const entry = createModelEntry({
                        name: customProviderName.trim(),
                        type: 'llm',
                        category: 'api',
                        baseUrl: customProviderBaseUrl.trim(),
                        models: [],
                        defaultModel: '',
                        enabled: true,
                        isSystem: false,
                      });
                      dispatch(addModel(entry));
                      dispatch(persistModels()).then(() => {
                        if (onSaved) onSaved(entry.id);
                        resetFormState();
                      });
                    }
                  }}
                  disabled={!customProviderName.trim() || !customProviderBaseUrl.trim()}
                  className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
                >
                  保存
                </button>
                <button
                  onClick={() => {
                    setShowCustomProviderForm(false);
                    setCustomProviderName('');
                    setCustomProviderBaseUrl('');
                  }}
                  className="px-4 py-2 border border-claude-border rounded-lg text-sm text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
                >
                  取消
                </button>
              </div>
            </div>
          ) : selectedProviderTemplate ? (
            <div className="space-y-5">
              {/* Provider Header */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <ProviderLogo
                    logoUrl={selectedProviderTemplate.logo
                      ? `/assets/providers/${selectedProviderTemplate.logo}`
                      : null}
                    name={selectedProviderTemplate.name}
                    size={32}
                    textClassName="text-2xl"
                  />
                  <div>
                    <h4 className="font-medium text-claude-text">
                      {selectedProviderTemplate.name}
                    </h4>
                    <p className="text-xs text-claude-textSecondary">
                      {selectedProviderTemplate.baseUrl}
                    </p>
                  </div>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <span className="text-sm text-claude-textSecondary">启用</span>
                  <input
                    type="checkbox"
                    checked={addFormProviderEnabled}
                    onChange={(e) => setAddFormProviderEnabled(e.target.checked)}
                    className="w-10 h-5 rounded-full bg-gray-300 checked:bg-blue-500 appearance-none relative cursor-pointer transition-colors"
                  />
                </label>
              </div>

              {/* Doc Links */}
              {(selectedProviderTemplate.docUrl || selectedProviderTemplate.modelListUrl) && (
                <div className="text-sm">
                  <span className="text-claude-textSecondary">查看 </span>
                  {selectedProviderTemplate.docUrl && (
                    <a
                      href={selectedProviderTemplate.docUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {selectedProviderTemplate.name} 文档
                    </a>
                  )}
                  {selectedProviderTemplate.docUrl && selectedProviderTemplate.modelListUrl && (
                    <span className="text-claude-textSecondary"> 和 </span>
                  )}
                  {selectedProviderTemplate.modelListUrl && (
                    <a
                      href={selectedProviderTemplate.modelListUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {selectedProviderTemplate.name} 模型列表
                    </a>
                  )}
                  <span className="text-claude-textSecondary"> 获取更多详情</span>
                </div>
              )}

              {/* API Key */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1.5">
                  API 密钥
                </label>
                {/* Plan 038 P1.2 — 凭证落点 hint。apiKey 已统一走 providerAuth /
                    auth.json（保存时 setProviderAuth 写入 sidecar），entry
                    落 models.json 时 apiKey: undefined。这里给用户一句明示，
                    避免误以为 key 跟着 entry 一起存。 */}
                <p className="text-xs text-claude-textSecondary mb-1.5 leading-relaxed">
                  ↳ 此密钥保存到 <code className="px-1 py-0.5 bg-claude-surfaceInset rounded text-[11px]">sidecar auth.json</code>，<b>不写入 entry</b>。在 设置 → 模型管理 列表中可单独更新。
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={addFormApiKey}
                    onChange={(e) => {
                      setAddFormApiKey(e.target.value);
                      // Plan 037.4 — clear stale check result on edit,
                      // otherwise the green "✓ 有效" might keep showing
                      // even after the user changed the key.
                      if (checkResult) setCheckResult(null);
                    }}
                    placeholder="请输入 API Key"
                    className="flex-1 px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                  />
                  <button
                    onClick={async () => {
                      if (!selectedProviderTemplate) return;
                      if (!addFormApiKey.trim()) {
                        setCheckResult({ valid: false, error: '请先填写 API 密钥' });
                        return;
                      }
                      // Plan 037.4 — surface loading + result inline.
                      // Old code dispatched the thunk and dropped the
                      // result on the floor (validationStatus state was
                      // never read by this form). Users saw "点了没反应".
                      const entry = createModelEntry({
                        ...selectedProviderTemplate,
                        baseUrl: addFormBaseUrl || selectedProviderTemplate.baseUrl,
                        apiKey: addFormApiKey,
                        // v1.0.27-pi D — forward the explicit API
                        // protocol so the test call routes through
                        // the right protocol (e.g. anthropic-messages
                        // for MiniMax-M3 instead of openai-completions
                        // via the OpenAI-compatible baseUrl).
                        api: addFormApi.trim() || undefined,
                        models: Array.from(addFormEnabledModels),
                        defaultModel: Array.from(addFormEnabledModels)[0] || '',
                        enabled: addFormProviderEnabled,
                      });
                      setCheckingEntryId(entry.id);
                      setCheckResult(null);
                      try {
                        const result = await dispatch(checkModel(entry)).unwrap();
                        setCheckResult({
                          valid: result.valid,
                          error: result.error,
                        });
                      } catch (err) {
                        setCheckResult({
                          valid: false,
                          error: err instanceof Error ? err.message : String(err),
                        });
                      } finally {
                        setCheckingEntryId(null);
                      }
                    }}
                    disabled={checkingEntryId !== null}
                    className="px-3 py-2 text-sm bg-claude-surfaceInset text-claude-textSecondary rounded-lg hover:bg-claude-border transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {checkingEntryId ? '检查中…' : '检查'}
                  </button>
                </div>
                {/* Plan 037.4 — inline result feedback. Green check on
                    success, red on failure (with the error message so
                    the user knows what to fix). Cleared on next edit. */}
                {checkResult && checkingEntryId === null && (
                  <p
                    className={`text-xs mt-1.5 ${
                      checkResult.valid ? 'text-green-600' : 'text-red-600'
                    }`}
                  >
                    {checkResult.valid
                      ? `✓ API Key 有效（已用 ${selectedProviderTemplate?.name} 跑了一次 maxTokens=1 的 chat 探针）`
                      : `✗ ${checkResult.error || 'API Key 无效'}`}
                  </p>
                )}
              </div>

              {/* v1.0.27-pi D — API Protocol (anthropic-messages vs openai-completions, etc.)
                  Sits ABOVE the API 地址 field per user feedback: the protocol
                  decides which baseUrl is correct, so changing the protocol
                  should also re-derive the URL (see the 联动 handler below).
                  Pre-filled from BuiltinProvider.defaultApi when a builtin
                  is picked. Empty = "use model default" (server-side fallback
                  to catalog lookup). */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1.5">
                  API 协议
                </label>
                <select
                  value={addFormApi}
                  onChange={(e) => {
                    const nextApi = e.target.value;
                    setAddFormApi(nextApi);
                    // v1.0.27-pi D — 协议 → 地址联动。改协议时如果当前
                    // baseUrl 跟"默认地址"或"上一个协议推荐的地址"一致
                    // （说明用户没手动改过），就改用新协议推荐的地址。
                    // 如果用户已经手动改过 baseUrl，就不覆盖，避免
                    // 把用户私有 endpoint 抹掉。
                    // selectedProviderTemplate 是 ModelEntry 形状，没有 providerId。
                    // 通过 displayName 反查 builtinProviders 拿 providerId，
                    // 再去 protocolEndpoints 表里查新协议推荐的 URL。
                    const templateName = selectedProviderTemplate?.name ?? '';
                    const templateBuiltin = BUILTIN_PROVIDERS.find(
                      (p) => p.displayName === templateName
                    );
                    const builtin = templateBuiltin
                      ? BUILTIN_PROVIDERS_BY_ID[templateBuiltin.providerId]
                      : undefined;
                    const nextUrl = nextApi
                      ? builtin?.protocolEndpoints?.[nextApi] ??
                        builtin?.baseUrl ??
                        ''
                      : builtin?.baseUrl ?? '';
                    if (
                      nextUrl &&
                      (addFormBaseUrl === '' ||
                        addFormBaseUrl === (builtin?.baseUrl ?? '') ||
                        addFormBaseUrl === addFormLastAutoBaseUrl)
                    ) {
                      setAddFormBaseUrl(nextUrl);
                      setAddFormLastAutoBaseUrl(nextUrl);
                    }
                  }}
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent bg-white"
                >
                  <option value="">（使用模型默认）</option>
                  <option value="anthropic-messages">anthropic-messages（Anthropic Messages）</option>
                  <option value="openai-completions">openai-completions（OpenAI Chat Completions）</option>
                  <option value="openai-responses">openai-responses（OpenAI Responses）</option>
                  <option value="openai-codex">openai-codex（OpenAI Codex）</option>
                  <option value="google-generative-ai">google-generative-ai（Google Gemini）</option>
                  <option value="bedrock-converse-stream">bedrock-converse-stream（AWS Bedrock）</option>
                </select>
                <p className="text-xs text-claude-textSecondary mt-1">
                  默认协议: {selectedProviderTemplate.api || '模型自带（pi-ai catalog）'}。
                  协议与 baseUrl 不匹配时（比如用 OpenAI /v1 调 MiniMax-M3）会 404。
                </p>
              </div>

              {/* API Base URL — sits BELOW 协议 so the protocol can drive
                  the URL. User can still override; once they type, the
                  协议→地址联动 stops auto-overwriting. */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-1.5">
                  API 地址
                </label>
                <input
                  type="text"
                  value={addFormBaseUrl}
                  onChange={(e) => {
                    setAddFormBaseUrl(e.target.value);
                    // user typed — clear the "auto-fill" lock so further
                    // protocol changes don't overwrite their hand-typed URL.
                    setAddFormLastAutoBaseUrl('');
                  }}
                  placeholder="https://api.example.com"
                  className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                />
                <p className="text-xs text-claude-textSecondary mt-1">
                  默认地址: {selectedProviderTemplate.baseUrl}
                </p>
              </div>

              {/* Models */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-medium text-claude-text">模型</label>
                  <button
                    onClick={() => setShowCustomModelForm(true)}
                    className="text-sm text-blue-600 hover:text-blue-700 flex items-center gap-1"
                  >
                    <span>+</span> 添加
                  </button>
                </div>
                <div className="space-y-2">
                  {editableModels.map((model) => (
                    <div
                      key={model}
                      className="flex items-center justify-between p-3 border border-claude-border rounded-lg bg-white"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-sm text-claude-text">{model}</span>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          checked={addFormEnabledModels.has(model)}
                          onChange={(e) => {
                            const next = new Set(addFormEnabledModels);
                            if (e.target.checked) {
                              next.add(model);
                            } else {
                              next.delete(model);
                            }
                            setAddFormEnabledModels(next);
                          }}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600" />
                      </label>
                    </div>
                  ))}
                </div>

                {/* ⭐ v1.0.34 plan 096 W1 — 自定义模型表单**就地展开**在
                    「+ 添加」按钮正下方。原先它渲染在 Capabilities 之后
                    ⇒ 弹窗滚到最底才看见（用户报「输入框跑到下面去了」）。
                    这里**不做嵌套弹窗**：按钮本身已在弹窗内。 */}
                {showCustomModelForm && (
                  <div
                    ref={customModelFormRef}
                    className="mt-2 p-4 border border-claude-border rounded-lg bg-gray-50 space-y-3"
                  >
                    <h5 className="text-sm font-medium text-claude-text">添加自定义模型</h5>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">
                        模型 ID
                      </label>
                      <input
                        type="text"
                        value={customModelId}
                        onChange={(e) => {
                          setCustomModelId(e.target.value);
                          if (!customModelName) setCustomModelName(e.target.value);
                        }}
                        placeholder="例如: gpt-4o"
                        className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-claude-textSecondary mb-1">
                        模型名称（可选）
                      </label>
                      <input
                        type="text"
                        value={customModelName}
                        onChange={(e) => setCustomModelName(e.target.value)}
                        placeholder="显示名称"
                        className="w-full px-3 py-2 border border-claude-border rounded-lg text-sm focus:outline-none focus:border-claude-accent"
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => {
                          if (customModelId.trim()) {
                            const newModel = customModelName.trim() || customModelId.trim();
                            setEditableModels((prev) => [...prev, newModel]);
                            setAddFormEnabledModels(
                              (prev) => new Set(prev).add(newModel)
                            );
                            setCustomModelId('');
                            setCustomModelName('');
                            setShowCustomModelForm(false);
                          }
                        }}
                        className="px-3 py-1.5 bg-claude-accent text-white rounded text-sm hover:bg-claude-accentHover transition-colors"
                      >
                        确认
                      </button>
                      <button
                        onClick={() => {
                          setShowCustomModelForm(false);
                          setCustomModelId('');
                          setCustomModelName('');
                        }}
                        className="px-3 py-1.5 border border-claude-border rounded text-sm text-claude-textSecondary hover:bg-claude-surfaceInset transition-colors"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Capabilities */}
              <div>
                <label className="block text-sm font-medium text-claude-text mb-2">
                  Capabilities
                </label>
                <div className="flex flex-wrap gap-2">
                  {CAPABILITY_CATALOG.map((cap) => {
                    const selected = addFormCapabilities.has(cap.value);
                    return (
                      <button
                        key={cap.value}
                        type="button"
                        onClick={() => {
                          const next = new Set(addFormCapabilities);
                          if (selected) {
                            next.delete(cap.value);
                          } else {
                            next.add(cap.value);
                          }
                          setAddFormCapabilities(next);
                        }}
                        className={`text-xs px-2.5 py-1 rounded-full font-medium border transition-colors ${
                          selected
                            ? 'bg-claude-accent/10 text-claude-accent border-claude-accent/30'
                            : 'bg-white text-gray-500 border-gray-200 hover:border-claude-accent/50 hover:text-claude-text'
                        }`}
                      >
                        {capabilityToLabel(cap.value, translate)}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-claude-textSecondary mt-1.5">
                  选择模型支持的能力类型
                </p>
              </div>

              {/* Save Button */}
              <div className="flex justify-end pt-2">
                <button
                  onClick={handleSaveApiProvider}
                  disabled={addFormEnabledModels.size === 0}
                  className="px-6 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  保存
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-claude-textSecondary">
              请从左侧选择一个提供商
            </div>
          )}
        </div>
      </div>
      {footer}
    </div>
  );
};

/**
 * ProviderLogo — `<img>` with letter-avatar fallback.
 *
 * Why this exists: the old inline `<img onError={style.display='none'}>`
 * left a blank square when the file was missing (e.g. Kimi Coding,
 * Z.AI, Xiaomi MiMo ship without a logo file in the public bundle).
 * User feedback: "有的缺少 logo". This component tracks load failure in
 * state and renders a colored letter chip instead — same shape as the
 * image, no layout shift.
 *
 * The chip color is a stable hash of `name` so the same provider gets
 * the same color across renders (helps the user pattern-match).
 */
const ProviderLogo: React.FC<{
  logoUrl: string | null;
  name: string;
  size?: number;
  textClassName?: string;
}> = ({ logoUrl, name, size = 20, textClassName = 'text-xs' }) => {
  const [failed, setFailed] = React.useState(false);
  // Reset failure state if logoUrl changes (e.g. user picks a different
  // provider) — the previous failure is for the previous URL.
  React.useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  const showFallback = !logoUrl || failed;
  if (showFallback) {
    return (
      <span
        className={`rounded bg-gray-200 flex items-center justify-center font-bold text-gray-600 ${textClassName}`}
        style={{ width: size, height: size }}
        aria-label={`${name} logo`}
      >
        {name.charAt(0)}
      </span>
    );
  }
  return (
    <img
      src={logoUrl ?? undefined}
      alt={name}
      className="rounded object-contain"
      style={{ width: size, height: size }}
      onError={() => setFailed(true)}
    />
  );
};

export default ApiProviderConfigForm;
