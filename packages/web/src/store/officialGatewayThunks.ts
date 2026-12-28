/**
 * Official-gateway thunks — entry seeding, catalog sync, master switch.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (E-1 ~ E-4), ADR-043 (protocol surface) / ADR-045 (credentials).
 *
 * Deliberately thin: each thunk reads state, computes a payload, and
 * dispatches ONE action. All mutation lives in the reducers so the
 * "switch everything at once" property is a property of the action
 * definition, not of call ordering.
 */
import { createAsyncThunk } from '@reduxjs/toolkit';
import type { RootState } from './index';
import {
  OFFICIAL_GATEWAY_ENTRY_ID,
  buildOfficialGatewayEntry,
  fetchOfficialModels,
  syncOfficialGatewayEntry,
} from '../services/llm';
import { addModel, updateModel, setActiveModel, persistModels } from './modelSlice';
import { setOfficialGatewayMode } from './officialGatewayMode';
import type { LlmSetupReason } from '../services/llm/llmSetupPrompt';
// ⭐ 401/403 的**共享归因**（与模型列表那条路同一份真相源，见 llmSetupPrompt.ts）。
import {
  classifyGatewayAuthFailure,
  isGatewayAuthFailureStatus,
} from '../services/llm/llmSetupPrompt';
// plan 065 Δ166.2 —— 凭证的唯一读取入口（ADR-045）。
// 刻意**不**引 React hook：thunk 里拿不到 hook，而 hook 里拿不到 thunk。
import { accountBridgeService, getDdnHubSessionToken } from '../services/accountBridge';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
import { accountFetch } from '../services/http/accountFetch';
import {
  loadOfficialGatewaySnapshot,
  saveOfficialGatewaySnapshot,
  clearOfficialGatewaySnapshot,
  // plan 065 Δ220 —— 类型也直接取自 storage.ts 这个唯一定义处，
  // 不再经 officialGatewayMode 转发（转发 = 第二条同名路径）。
  type EmployeeModelSnapshot,
} from '../services/llm/storage';

/**
 * ⚠️ plan 065 Δ96：把「响应里的一个数读成 `number | null`」收敛成**一个**函数。
 *
 * **为什么需要它（不是洁癖）**：原来这段模式在本文件里**复制了三份**
 * （`balance` 的 `available.tokens` / `daily.cap` / `daily.used`，
 * 以及 `usage` 的 `tokens`），而三份的**守卫强度不一样**：
 *
 *   · `available.tokens` 走的是 `raw === undefined || raw === null ? null
 *     : Number.isFinite(Number(raw)) ? Number(raw) : null` —— 完整；
 *   · `daily.cap` / `daily.used` 只有 `== null ? null : Number(v)` ——
 *     **`Number` 的两个陷阱都漏了**：
 *       `Number(true) === 1`  → `dailyCap: 1` → 界面以为上限是 1 Token
 *       `Number({})  === NaN` → `dailyCap: NaN` → `NaN > 0` 为 false
 *     两者都**静默**：不报错、不降级为一个可见的「读不到」。
 *
 * **后果不是理论上的**（消费方全部读同一个 store）：
 *   · `OfficialQuotaPill`：`dailyUsed / dailyCap >= 0.9`，
 *     `dailyCap = 1` 时**几乎永远成立** ⇒ 药丸**永久琥珀**，
 *     也就是用一个错误的紧急信号去回答一个正常状态（违反 R-2 信任崩塌）。
 *   · `AccountTab` / `OfficialGatewaySwitch`：`dailyCap > 0` 为 false
 *     ⇒ 整行「今日 X / Y」**消失**。
 *   两处都与 `available` 的处理**不一致**，而 `available` 才是 Δ70
 *   专门加过守卫的那个 —— 同一处出现两种口径。
 *
 * **顺带修掉注释里的一句假话**：Δ70 的注释写着
 * 「`dailyCap` / `dailyUsed` / `dailyResetsAt` 一直用 `null` 表示未知」——
 * 对 `resetsAt` 成立，对 `dailyCap` / `dailyUsed` **只对 `null`/`undefined` 成立**，
 * 对 `NaN` / `true` 这类并不成立。现在才真的成立。
 *
 * **为什么保留「数字字符串仍可用」**：`Number('200000') === 200000` 是**有意的宽松**
 * —— 跨服务发版期 JSON 里冒出字符串数字是常态，静默变 0 比报错更糟。
 * 守卫只挡**无法解释成数字**的值，不挡能解释的。
 *
 * ⚠️ **别用 `Number()` 的隐式转换当守卫** —— 它有一整排陷阱：
 *   `Number(true) === 1`   `Number([]) === 0`   `Number('') === 0`
 *   `Number({}) === NaN`   `Number(' ') === 0`  `Number('Infinity') === Infinity`
 *   每一个都会**静默**变成一个「看起来正常」的数字。
 *   （写这个函数的第一版就是 `Number.isFinite(Number(v))`，
 *   **被本轮自己新写的测试当场抓住 `Number([]) === 0` 那一条**。）
 *   ⇒ 这里改成**显式类型白名单**：只收 `number` 与「能解析成有限数的字符串」。
 */
const numOrNull = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t === '') return null;                       // `Number(' ') === 0`
    const n = Number(t);
    return Number.isFinite(n) ? n : null;            // 'abc' → NaN, 'Infinity' → ∞
  }
  // boolean / object / array / null / undefined —— 一律「读不到」。
  // ⚠️ `null` 必须在这里被拒：`Number(null) === 0`，放行就把「没给」变成「真的是 0」。
  return null;
};

/**
 * Ensure the read-only official-gateway entry exists in the model store.
 *
 * Idempotent — safe to call on every app start. Runs before the catalog
 * sync so the entry is present (and selectable) even if the network is
 * down; a missing entry would leave the switch with nothing to point at.
 */
export const ensureOfficialGatewayEntry = createAsyncThunk<
  { entryId: string; created: boolean },
  void,
  { state: RootState }
>('officialGateway/ensureEntry', async (_arg, { getState, dispatch }) => {
  const state = getState();
  const existing = state.model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);

  if (existing) {
    return { entryId: existing.id, created: false };
  }

  const entry = {
    ...buildOfficialGatewayEntry([]),
    id: OFFICIAL_GATEWAY_ENTRY_ID,
    // Seeded DISABLED. The entry existing is not the same as the user
    // having opted into official billing — auto-enabling would silently
    // start spending platform quota on first launch.
    enabled: false,
  };

  dispatch(addModel(entry));
  return { entryId: entry.id, created: true };
});

/**
 * Refresh the gateway's model list from `GET /v1/models`.
 *
 * Never rejects: a failed sync keeps the previous list so the picker keeps
 * working with stale-but-valid models instead of emptying out.
 */
export const syncOfficialGatewayCatalog = createAsyncThunk<
  { ok: boolean; models: number; error?: string; reason?: LlmSetupReason },
  void,
  { state: RootState }
>('officialGateway/syncCatalog', async (_arg, { getState, dispatch }) => {
  const state = getState();
  const existing = state.model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);

  const result = await fetchOfficialModels();
  if (!result.ok || !result.models.length) {
    return { ok: false, models: 0, error: result.error, reason: result.reason };
  }

  const next = syncOfficialGatewayEntry(existing, result.models);
  // syncOfficialGatewayEntry returns the SAME object when nothing changed —
  // skip the dispatch so we don't churn subscribers.
  if (next !== existing) {
    if (existing) {
      dispatch(updateModel(next));
    } else {
      dispatch(addModel(next));
    }
    // ⚠️ 2026-10-10：目录同步同样要落盘。`syncOfficialGatewayEntry` 会把
    //   「服务端下发的模型列表」写进条目，而 `addModel` 的自动选中逻辑
    //   又以 `entry.enabled` 为门槛（见 `ensureOfficialGatewayEntry` 里那段
    //   「为什么这一位是承重的」注释）—— 条目只在内存里更新的话，重启后
    //   就回到一个「有 id、无模型、enabled 可能为 false」的半成品状态。
    await dispatch(persistModels());
  }

  return { ok: true, models: result.models.length };
});

/**
 * ⭐ v1.0.40 / plan 196 P0-2 —— 在**官方模型之间**切换（唯一有效写法）。
 *
 * ── 为什么不能走「写员工 pin」那条老路 ────────────────────────────────
 * `resolver.ts` 第 0 步（官方总开关）**刻意吞掉** CEO / 员工的 pin：
 * 只要 `activeModelIds.llm` 指向官方条目，就直接返回
 * `{ entry: gatewayEntry, model: gatewayEntry.defaultModel || models[0] }`
 * ⇒ 写 `employees.modelProvider / modelName` 在官方算力开启时**完全不生效**
 * （UI 显示「当前」与实际请求不一致 = 假选择）。
 *
 * ⇒ 官方算力开启时，「选哪个官方模型」的真值就是**官方条目的 `defaultModel`**，
 *   本 thunk 是它的唯一写入点（coding-standards §10）。
 *
 * ── 为什么必须校验白名单 ──────────────────────────────────────────────
 * 目录会被 `syncOfficialGatewayEntry` 覆盖（服务端白名单变了、旧模型下线）。
 * 若允许写入一个已不在 `entry.models` 里的模型名，`resolver` 第 0 步照样
 * 返回它 ⇒ 请求打到网关被 403 `model_not_in_allowlist`（生产实测过的真实错误码）
 * ⇒ 「选的时候没报错，用的时候才炸」。这里 fail-fast 并给出可执行提示。
 *
 * ⚠️ 与 `syncOfficialGatewayEntry` 的关系：同步时若 `defaultModel` 仍在新列表里
 * 就保留（见该函数），所以用户的选择能跨同步存活；被下线时会被回落成 `models[0]`。
 */
export const selectOfficialGatewayModel = createAsyncThunk<
  { model: string },
  string,
  { state: RootState }
>('officialGateway/selectModel', async (model, { getState, dispatch }) => {
  const state = getState();
  const entry = state.model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);
  if (!entry) {
    throw new Error('官方算力尚未初始化，请稍后重试');
  }
  if (!entry.models.includes(model)) {
    throw new Error(`模型「${model}」不在官方白名单里（可能刚被下线），请重新同步目录后再选`);
  }
  // 幂等：已经是它就别 dispatch（省一次落盘 + 一次订阅者抖动）。
  if (entry.defaultModel === model) return { model };

  dispatch(updateModel({ ...entry, defaultModel: model }));
  // ⚠️ 必须落盘：`defaultModel` 活在条目里，不 persist 重启即回落成列表首项
  //   ⇒ 用户选过的模型悄悄变回去（与开关状态丢失同款事故，见 setEnabled 的注释）。
  await dispatch(persistModels());
  return { model };
});

/**
 * Turn the official gateway on or off for EVERYTHING at once.
 *
 * One dispatch moves the LLM active model and every employee's binding
 * together (see `officialGatewayMode.ts` for why atomicity matters).
 *
 * The rollback snapshot is **persisted to disk**, not just carried in the
 * action. A user who enables the switch, restarts the app, and then turns
 * it back off would otherwise find every employee's original model binding
 * permanently gone — the payload that carried them died with the process.
 * Restoring from the disk snapshot makes the round trip survive restarts.
 */
export const setOfficialGatewayEnabled = createAsyncThunk<
  { enabled: boolean; changed: number },
  boolean,
  { state: RootState }
>('officialGateway/setEnabled', async (enabled, { getState, dispatch }) => {
  const state = getState();
  const entry = state.model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);
  if (!entry) {
    // Nothing to switch to. Rejecting here (rather than dispatching a
    // no-op) keeps the UI's error path honest.
    throw new Error('官方算力尚未初始化，请稍后重试');
  }

  let previousEmployees: Record<string, EmployeeModelSnapshot>;
  let previousLlmEntryId: string | null;

  if (enabled) {
    // ⚠️ plan 065 Δ166.2：**没有凭证就不许「开」**，且必须发生在
    //   任何写盘 / dispatch 之前。
    //
    //   为什么这道闸属于 thunk 而不是某个控件：总开关的复选框一直有
    //   `disabled={!loggedIn}`，看起来已经够了；但 Δ166 之后
    //   **模型管理页的「设为默认」也是入口**，它不经过那个复选框。
    //   只把闸门留在 UI 上，等于凭空多出一条「无凭证把所有员工切到网关」
    //   的路径 —— 而网关此时认不出任何人。
    //   ⇒ 闸门属于**机制**。同款先例就在上面几行：条目没初始化时也是在这里拒绝。
    //
    //   与上面那句注释同样的理由：拒绝而不是静默 no-op，
    //   是为了让 UI 的错误路径说实话。
    const token = await getDdnHubSessionToken();
    if (!token) {
      throw new Error('请先登录亿检链账号后再使用官方算力');
    }

    // Capture now — this is the only moment the "before" state exists.
    previousEmployees = {};
    for (const emp of state.employee.items) {
      previousEmployees[ emp.id ] = {
        modelProvider: emp.modelProvider,
        modelName: emp.modelName,
      };
    }
    previousLlmEntryId = state.model.activeModelIds.llm;
    await saveOfficialGatewaySnapshot({ previousLlmEntryId, previousEmployees, savedAt: Date.now() });
  } else {
    // Restoring, not snapshotting: read back what we captured when the
    // switch went on. A missing snapshot means the user never enabled it
    // in this install (or storage was cleared) — there is nothing honest
    // to restore to, so only the LLM selection is reset.
    const stored = await loadOfficialGatewaySnapshot();
    previousEmployees = stored?.previousEmployees ?? {};
    previousLlmEntryId = stored?.previousLlmEntryId ?? null;
  }

  // Enabling an entry that is not `enabled` would make the resolver's
  // "first enabled entry" step skip it. Keep the flag in lockstep.
  if (entry.enabled !== enabled) {
    dispatch(updateModel({ ...entry, enabled }));
  }

  dispatch(setOfficialGatewayMode({
    entryId: OFFICIAL_GATEWAY_ENTRY_ID,
    enabled,
    previousLlmEntryId,
    previousEmployees,
  }));

  // ⚠️⚠️ 2026-10-10：这里**必须**落盘，否则开关状态重启即丢。
  //
  //   实测本机 store.bin：条目 `api-llm-ddn-official` 的 `enabled` 是 **false**，
  //   而 `clawdao.activeModels.v1.llm` 却是 `api-llm-ddn-official`
  //   ⇒ 「开关显示已开启」与「条目 enabled=false」长期并存、互相矛盾。
  //
  //   原因：本 thunk 改了 redux 却从不 `persistModels()`；而唯一会落盘的
  //   `ModelTab.tsx` 网关分支在 dispatch 之后**直接 `return`**，
  //   跳过了那行 `dispatch(persistModels())`
  //   （`ModelTab.tsx:770-774`）。
  //
  //   这个不一致不是「显示不好看」：任何以 `entry.enabled` 为门槛的
  //   选模逻辑都会把官方算力条目当成不可用 —— 第一版 resolver 修复正是
  //   栽在这上面（静默不触发，聊天照旧走自有 Key）。
  //
  //   放在两个 dispatch 之后：必须等 `updateModel` / `setOfficialGatewayMode`
  //   都已生效，`persistModels` 才能读到最终状态。
  await dispatch(persistModels());

  // Only clear after a successful disable — a failed enable must leave
  // the snapshot intact so the user can still roll back.
  if (!enabled) {
    await clearOfficialGatewaySnapshot();
  }

  return { enabled, changed: Object.keys(previousEmployees).length };
});

/**
 * One entitlement row as returned by `GET /v1/balance`.
 *
 * `scope` is `'global'` for the DAO-agnostic registration gift
 * (dao_id IS NULL) and `'dao'` for a DAO-bound grant — the UI labels them
 * differently, so the distinction has to survive the trip.
 */
export interface OfficialBalanceItem {
  title: string;
  status: string;
  expiresAt: string | null;
  remaining: Record<string, number>;
  scope: 'global' | 'dao';
}

/**
 * `GET /v1/balance` — authoritative remaining quota.
 *
 * ⚠️ Field names mirror the server exactly (ddn-hub
 * `controller/ai/openaiCompat.js → balance()`):
 *   - `available` is an OBJECT keyed by unit (`{ tokens: N }`), **not** a
 *     scalar. `Number({tokens: 1})` is NaN, which would render as "NaN 算力".
 *   - the expiry field is `nextExpiry`, not `expiresAt`
 *   - the daily block is NESTED: `daily: { used, cap, remaining, resetsAt,
 *     dayBoundary, timezone }`
 *   - `resetsAt` is an **instant**, not a date string. It has to be rendered
 *     in `daily.timezone` (the platform's accounting timezone), NOT in the
 *     user's browser timezone — otherwise the label says the cap comes back
 *     at 08:00 for a user whose clock is UTC. (plan 065 Δ60; same lesson as
 *     Δ59 on the admin side.)
 * Getting any of these wrong fails silently as a wrong number on screen,
 * so the mapping is done explicitly here and pinned by a test.
 *
 * Failures resolve to `null` rather than rejecting — a pill that hides on
 * error beats a pill that spams the console.
 */
/**
 * 余额读取失败的**具体原因**暂存处（2026-11）。
 *
 * 为什么需要它：thunk 的返回类型是 `Payload | null`，`null` 只表达「读不到」，
 * 不表达**为什么**。而服务端在成功时永远给出明确数字（`{tokens: 0}` 也算），
 * 所以「读不到」必然对应网络 / HTTP / 解析三类**具体**故障之一 ——
 * 让界面显示「正在读取…」而把原因丢掉，等于把一个可修的故障变成不可诊断的。
 *
 * ⭐ 用模块级 setter 而不是把 reason 塞进 thunk 的返回值：
 *   返回值形状被 `fetchOfficialGatewayBalance.fulfilled` 的消费者
 *   （`OfficialQuotaPill` / `MemberBenefitsModal` / 弹窗）**逐字**依赖，
 *   加字段会让那一串比对全部要改；而「错误原因」只有一个消费者（界面文案）。
 */
let balanceErrorSink: ((reason: string | null) => void) | null = null;

/** 由 store 在初始化时注册（见 `officialGatewaySlice.ts`）。 */
export function registerBalanceErrorSink(fn: (reason: string | null) => void): void {
  balanceErrorSink = fn;
}

function recordBalanceError(reason: string): void {
  balanceErrorSink?.(reason);
}

/** 成功读到一次 ⇒ 原因清空（「读不到」不再成立）。 */
export function clearBalanceError(): void {
  balanceErrorSink?.(null);
}

export const fetchOfficialGatewayBalance = createAsyncThunk<
  {
    /**
     * ⚠️ plan 065 Δ70：这一项**可以是 null**，意思是「读不到」，
     * 而**不是**「读到了 0」。
     *
     *   原来这里是 `Number(data?.available?.tokens ?? 0)` + 类型 `number` ——
     *   于是「响应里没有这个字段 / 字段形状变了」会被渲染成**红色的「算力已用完」**。
     *   而 `OfficialQuotaPill` 自己写明了三档设计意图：
     *     「读不到 → 中性（**别用红色制造虚假紧迫感**）」。
     *   下层把「读不到」压成 0，正好把那一档废掉了。
     *
     *   这也违反本 plan 的铁律：**任何一处在「不知道」时都不许显示成「0 / 没有」**。
     *
     *   为什么真的会「读不到」：客户端与服务端是**两个独立发版的仓**
     *   （见 Δ66）。`available` 的形状一旦改动，这里就会静默退化成 0，
     *   而且用户看到的是一个**确定的、错误的**结论。
     *
     *   同一个返回体里的 `dailyCap` / `dailyUsed` / `dailyResetsAt` 也用
     *   `null` 表示未知 —— **Δ96 才真正做到**：此前 `dailyCap` / `dailyUsed`
     *   只有 `== null` 一道守卫，`Number(true) === 1` / `Number({}) === NaN`
     *   会静默穿透，所以这句话当时只对 `resetsAt` 成立。口径见 `numOrNull`。
     *   注意 D2：`available` 是个**按币种分键的对象**（`{ tokens, credits? }`），
     *   所以「只有 credits、没有 tokens」是合法状态（credits 不与算力互兑），
     *   那种情况下 tokens 就是真的 0，与「读不到」必须能区分开。
     */
    available: number | null;
    nextExpiry: string | null;
    dailyCap: number | null;
    dailyUsed: number | null;
    /** When the daily cap resets (ISO instant). null when no cap is configured. */
    dailyResetsAt: string | null;
    /** The accounting day this usage belongs to, e.g. `2026-09-01`. */
    dailyDayBoundary: string | null;
    /** IANA zone the cap is measured in, e.g. `Asia/Shanghai`. */
    dailyTimezone: string | null;
    items: OfficialBalanceItem[];
  } | null,
  { token?: string | null; baseUrl?: string },
  { state: RootState }
>('officialGateway/fetchBalance', async (args) => {
  const { getGatewayApiRoot } = await import('../services/llm/officialGateway');
  const { getDdnHubAuthHeaders } = await import('../services/accountBridge');
  // 凭证只认 accountBridge 的会话（ADR-045）。原来的无参
  // getDdnHubAuthToken() 回落到一个从未被写入的 localStorage 键，
  // 结果永远空串 → 余额永远读不到（静默）。
  const headers = args.token
    ? { Authorization: `Bearer ${args.token}` }
    : await getDdnHubAuthHeaders();
  if (!headers.Authorization) return null;

  // ⚠️ 2026-10-16：`getAccountBaseUrl()` → `getGatewayApiRoot()`。
  //   四条网关端点已从裸 `/v1/*` 迁到 `/api/v1/*`（生产边缘只反代 `/api/`），
  //   沿用站点根会打到 SPA 兜底页 ⇒ res.ok 为真、res.json() 抛错
  //   ⇒ 界面显示「无法读取算力余额」，而服务端所有单测全绿。
  const base = getGatewayApiRoot(args.baseUrl);
  try {
    // ⚠️ 2026-10-11：**不把失败原因吞掉**。
    //   服务端 `balance()` 永远返回 `available: {tokens: N}`（含 0），
    //   所以「读不到」**只可能**来自网络异常 / 非 2xx / 响应形状漂移 ——
    //   也就是说它一定有**具体原因**，界面却只显示「正在读取…」。
    //   用户诉求原话：「读不到的原因要么是网络问题，要么是平台配置问题，
    //   接口应该会返回明确结果的」。
    //   ⇒ 这里把 reason 记进 slice，由界面**原样告诉用户是哪一种**。
    //
    // ⭐⭐⭐ 2026-11-13（plan 119）：**不能直接 `fetch`**。
    //   桌面端 WebView 的 origin 是 `http://tauri.localhost`，账号服务在
    //   `https://limschain.com` ⇒ 跨源；而这条请求带 `Authorization` 头
    //   ⇒ 浏览器**必须**先发 CORS 预检 ⇒ 账号服务不回
    //   `Access-Control-Allow-Origin` ⇒ **预检就挂了，真实请求根本没发出去**
    //   ⇒ 界面只能看到「无法连接到账号服务（Failed to fetch）」。
    //   ⇒ 改走 sidecar 代理（`accountFetch`）：出网的是 sidecar（服务器）
    //     ⇒ 不受同源策略约束。
    const res = await accountFetch({
      url: `${base}/v1/balance`,
      headers,
    });
    if (res.error && !res.ok) {
      recordBalanceError(res.error);
      return null;
    }
    if (!res.ok) {
      // ⭐⭐⭐ 401/403 走**共享归因**（`classifyGatewayAuthFailure`，
      //    与模型列表那条路同一份真相源）⇒ 用户看到的是
      //    「登录已失效，请重新登录」而不是裸的「账号服务返回 401」。
      //    ⚠️ 以前这里只「如实记录」状态码 ⇒ 同一个 401 在「我的权益」里
      //      显示成一句查不出问题的提示，用户完全不知道该做什么。
      //    （真实现场：token 过期 7.9 小时，界面却显示「已连接」+「401」。）
      if (isGatewayAuthFailureStatus(res.status)) {
        const failure = classifyGatewayAuthFailure(res.body);
        recordBalanceError(failure.error);
        // ⭐⭐ plan 141 —— 只有 `needsRelogin` 才真的降级（清会话 + 提示）。
        //   「模型没开放 / 账号被停用」不该把用户踢去重新登录。
        if (failure.needsRelogin) {
          void accountBridgeService.handleAuthFailure();
        }
        return null;
      }
      recordBalanceError(`账号服务返回 ${res.status}`);
      return null;
    }
    const data = res.json as {
      available?: { tokens?: unknown };
      nextExpiry?: unknown;
      daily?: {
        cap?: unknown;
        used?: unknown;
        resetsAt?: unknown;
        dayBoundary?: unknown;
        timezone?: unknown;
      } | null;
      breakdown?: OfficialBalanceItem[];
    } | null;
    if (!data || typeof data !== 'object') {
      recordBalanceError(res.error ?? '账号服务响应不是合法 JSON');
      return null;
    }
    // The gateway returns a bare JSON body (no success() envelope) —
    // see ADR-043 §2.2.

    // Δ70：`available.tokens` 缺失/非数字 → **null（读不到）**，不是 0。
    // 「真的是 0」由服务端返回 `available: { tokens: 0 }` 表达 ——
    // 那时 `data.available.tokens === 0`，是数字，走下面的分支。
    // Δ96：三处数字口径收敛到 `numOrNull`，`available` 行为不变。
    const available = numOrNull(data?.available?.tokens);
    const daily = data?.daily ?? null;

    return {
      available,
      nextExpiry: typeof data?.nextExpiry === 'string' ? data.nextExpiry : null,
      dailyCap: numOrNull(daily?.cap),
      dailyUsed: numOrNull(daily?.used),
      dailyResetsAt: typeof daily?.resetsAt === 'string' ? daily.resetsAt : null,
      dailyDayBoundary: typeof daily?.dayBoundary === 'string' ? daily.dayBoundary : null,
      dailyTimezone: typeof daily?.timezone === 'string' ? daily.timezone : null,
      items: Array.isArray(data?.breakdown) ? data.breakdown : [],
    };
  } catch {
    return null;
  }
});

/**
 * `GET /v1/usage` — per-model consumption, for 「我的权益」.
 *
 * Shape mirrors ddn-hub `controller/ai/openaiCompat.js → usage()`:
 *   { object, period, from, to, tokens, byModel: [{ modelKey, tokens }] }
 * `byModel` is pre-sorted server-side (descending) so the UI doesn't re-rank.
 */
export interface OfficialUsage {
  /**
   * ⚠️ plan 065 Δ71：`null` = **读不到**，与「读到 0」是两件事。
   * 原来的 `Number(data?.tokens ?? 0)` 会让一个缺字段/形状漂了的响应
   * 渲染成**「共消耗 0 算力」** —— 一个确定的、错误的结论。
   *
   *   讽刺的是：本函数**上面那段注释**（Δ47 写的）刚刚论证完
   *   「任何一处在「不知道」的时候都不许显示成「0 / 没有」」，
   *   紧接着下一行就 `?? 0`。
   *   同一处代码对**同一个问题**用了两套策略：失败路径抛出去（正确），
   *   字段缺失路径压成 0（错误）。
   *
   *   `byModel` 保持 `[]` 不动：它的渲染条件是 `length > 0`，
   *   空数组**什么都不显示**，不会对外宣称「没有分模型消耗」，所以不构成谎报。
   *   `from` / `to` 也保持 `''`：全仓无人消费（`AccountTab` 不渲染期间），
   *   改可空只是无收益的改动 —— 不为了「看起来严谨」而扩大 diff。
   */
  tokens: number | null;
  byModel: Array<{ modelKey: string; tokens: number }>;
  /**
   * plan 065 G-11：按会话的消耗明细（服务端预排序，降序）。
   *
   * ⚠️ 与 `byModel` 同样的纪律：缺失时保持 `[]`，**绝不**压成 0 或 null ——
   *   渲染条件是 `length > 0`，空数组什么都不显示，不构成谎报。
   *   （压成 null 的话，UI 就得区分「没有会话」和「读不到」，那是另一套三态。）
   *
   * `sessionId === '(no-session)'` 是**服务端哨兵**，语义是
   * 「这一笔没有会话归属」（第三方 OpenAI 兼容客户端不会传会话标识），
   * **不是**某个叫这个名字的会话。UI 必须显示成人话，不能原样透出。
   */
  bySession: Array<{ sessionId: string; tokens: number }>;
  from: string;
  to: string;
}

export const fetchOfficialGatewayUsage = createAsyncThunk<
  OfficialUsage | null,
  { token?: string | null; baseUrl?: string; period?: 'day' | 'month' },
  { state: RootState }
>('officialGateway/fetchUsage', async (args) => {
  const { getGatewayApiRoot } = await import('../services/llm/officialGateway');
  const { getDdnHubAuthHeaders } = await import('../services/accountBridge');
  const headers = args.token
    ? { Authorization: `Bearer ${args.token}` }
    : await getDdnHubAuthHeaders();
  if (!headers.Authorization) return null;

  // ⚠️ 同上：API 根（…/api），不是站点根。2026-10-16。
  const base = getGatewayApiRoot(args.baseUrl);
  const period = args.period ?? 'day';
  // ⚠️ 失败必须**抛出去**（→ rejected），不能 `return null`（plan 065 Δ47）。
  //   `return null` 把「没登录」和「查不到」压成同一个值，而 AccountTab 只看
  //   payload：`null` → 渲染成「暂无用量数据」。
  //   于是网络抖动 / token 过期 / 500 都会被显示成「你没有消耗记录」——
  //   用户会以为赠送没到账，去反复重登，而真实原因没人看得见。
  //   这是本 plan 反复守的那条纪律在客户端的同一个漏洞：
  //   **任何一处在「不知道」的时候都不许显示成「0 / 没有」**。
  //
  //   `!headers.Authorization` 仍然 `return null` —— 那是**真的没登录**，
  //   是合法空值，不是故障。两者必须分开。
  //
  // ⭐⭐⭐ 2026-11-13（plan 119）：走 sidecar 代理，不走裸 fetch ——
  //   裸 fetch 在桌面端会被账号服务的 CORS 预检拦掉（连真实请求都发不出去），
  //   界面只能显示「用量加载失败」，而用户看到的其实是「跨源被拦」。
  const res = await accountFetch({
    url: `${base}/v1/usage?period=${encodeURIComponent(period)}`,
    headers,
  });
  if (res.error && !res.ok) {
    throw new Error(res.error);
  }
  if (!res.ok) {
    throw new Error(`GET /v1/usage → HTTP ${res.status}`);
  }
  const data = res.json as {
    tokens?: unknown;
    byModel?: unknown;
    bySession?: unknown;
    from?: unknown;
    to?: unknown;
  } | null;
  if (!data || typeof data !== 'object') {
    throw new Error(res.error ?? 'GET /v1/usage → 响应不是合法 JSON');
  }
  // Δ71：缺字段/非数字 → null（读不到），不是 0。
  // 「真的是 0」由服务端返回 `tokens: 0` 表达 —— 那是数字，走下面的分支。
  // Δ96：同样收敛到 `numOrNull`（这里原本是第三份复制品）。
  const tokens = numOrNull(data?.tokens);
  return {
    tokens,
    byModel: Array.isArray(data?.byModel) ? data.byModel : [],
    bySession: Array.isArray(data?.bySession) ? data.bySession : [],
    from: typeof data?.from === 'string' ? data.from : '',
    to: typeof data?.to === 'string' ? data.to : '',
  };
});

/** Re-export so callers can flip just the LLM picker without the employee fan-out. */
export { setActiveModel };
