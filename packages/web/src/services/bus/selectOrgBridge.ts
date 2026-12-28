/**
 * selectOrgBridge.ts — plan 159
 *
 * sidecar `select_tenant` 发的 `ask:select-org` 事件 → 本桥接器：
 *   ① 用 web 侧凭证从服务端 `GET /api/v1/user/daos` 取组织列表（选项只来自服务端）
 *   ② hint 唯一匹配 ⇒ 直接回传 daoId（用户提示词已指明组织，不弹窗）
 *   ③ 0 个组织 ⇒ 回传失败（无合法目标，fail-closed）
 *   ④ 多个且无唯一匹配 ⇒ dispatch 到 SelectOrgModal 让用户选
 * 提交走 `POST /api/select-org/answer`（sidecar 精确白名单已加）。
 */

import { store } from '../../store';
import { postSidecarJson } from '../http/sidecarPost';
import { requestDdnHub } from '../http/ddnHubApi';
import { accountBridgeService } from '../accountBridge';
import {
  popSelectOrg,
  pushSelectOrg,
  type SelectOrgAnswer,
  type SelectOrgOption,
} from '../../store/slices/selectOrg.slice';

export interface SelectOrgEvent {
  callId: string;
  sessionKey: string;
  hint?: string;
  timeoutMs?: number;
  publishedAt?: number;
}

interface DaoListPayload {
  items?: Array<Record<string, unknown>>;
}

type Poster = (path: string, body: unknown) => Promise<{ ok: boolean; status: number; error?: string }>;
let posterImpl: Poster = (path, body) => postSidecarJson(path, body);

/** 测试注入 poster。 */
export function __setSelectOrgPoster(fn: Poster) { posterImpl = fn; }
/** 测试复位。 */
export function __resetSelectOrgPoster() { posterImpl = (path, body) => postSidecarJson(path, body); }

function normalizeText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 从服务端信封里抽组织列表（item 形状见 accountBridge 的 DdnHubDaoListResponse）。 */
function extractOptions(payload: DaoListPayload | null): SelectOrgOption[] {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const out: SelectOrgOption[] = [];
  for (const item of items) {
    const dao = (item.dao && typeof item.dao === 'object' ? item.dao : item) as Record<string, unknown>;
    const daoId = normalizeText(item.daoId) || normalizeText(dao.uuid) || normalizeText(dao.id) || normalizeText(item.id);
    const daoName = normalizeText(dao.name) || normalizeText(item.name);
    if (!daoId) continue;
    const role = item.role as Record<string, unknown> | undefined;
    out.push({
      daoId,
      daoName: daoName || daoId,
      ...(role?.name ? { roleLabel: String(role.name) } : {}),
    });
  }
  return out;
}

/**
 * 直接回传答案给 sidecar，并清理本地队列。
 *
 * ⭐⭐⭐ 2026-12-09 真机事故修复 —— **`popSelectOrg(...)` 之前从来没被 dispatch**。
 *
 * 旧实现：
 * ```ts
 * const result = await posterImpl('/api/select-org/answer', { callId, answer });
 * popSelectOrg({ callId });   // ← 只是**构造**了一个 action 对象，然后丢掉
 * ```
 * `popSelectOrg` 是从 createSlice 解构出来的 action creator，只返回
 * `{type:'selectOrg/popSelectOrg', payload}`，**不会**碰 store ⇒ reducer 永不执行
 * ⇒ `selectOrg.current` 永远是那张请求 ⇒ `SelectOrgModal` 的 `open={!!request}`
 * 永远为 true ⇒ **弹窗永久驻留**：
 *   · sidecar 那边照常 resolve（pending 已删，工具拿到 ok:true）；
 *   · 再点任何按钮只会把已失效的 callId 再 POST 一次（404），界面毫无变化；
 *   · `InputAnchorPopover` 的 `dismissPolicy="explicit"` 又把 Esc / 点遮罩
 *     **显式禁用**（决策类防误触）⇒ 零逃生口，用户只能重启应用。
 *
 * 保持原语义（先回传、成功/失败都收尸；失败时 sidecar 按 timeoutMs
 * fail-closed，绝不猜组织），只把落库动作补上 dispatch。
 *
 * ⚠️ 对照同文件里正确写法：`store.dispatch(pushSelectOrg({...}))`。
 */
export async function submitSelectOrgAnswer(callId: string, answer: SelectOrgAnswer): Promise<boolean> {
  try {
    const result = await posterImpl('/api/select-org/answer', { callId, answer });
    store.dispatch(popSelectOrg({ callId }));
    return result.ok;
  } catch {
    store.dispatch(popSelectOrg({ callId }));
    return false;
  }
}

/**
 * 收到 `ask:select-org` 事件。异步取组织 → 决策弹窗或直接回传。
 */
export async function handleSelectOrgEvent(payload: unknown): Promise<boolean> {
  if (!payload || typeof payload !== 'object') return false;
  const e = payload as Partial<SelectOrgEvent>;
  const callId = normalizeText(e.callId);
  if (!callId) return false;

  // replay 幂等：已处理过 / 当前正处理同一 callId ⇒ 忽略
  const state = store.getState() as { selectOrg: { current: { callId: string } | null; handledCallIds: string[] } };
  if (state.selectOrg.handledCallIds.includes(callId) || state.selectOrg.current?.callId === callId) {
    return false;
  }

  // ⭐⭐ 2026-12-09 真机事故修复（同族缺陷 B）—— **单槽设计不再静默丢弃**。
  //
  // `selectOrg.slice` 的 `pushSelectOrg` 是「一次只处理一个」：`current` 非空
  // 且 callId 不同时直接 return。而本函数在此之前**已经把「已处理」返回给
  // 调用方** ⇒ 第二个 select_tenant 既得不到弹窗、也得不到任何回传 ⇒ 只能干等
  // 到 timeoutMs（写操作场景 = 180s 白等），而用户屏幕上还是一张旧弹窗，点它
  // 只会把**上一条**请求的答案再送一次。
  // ⇒ 这里改成 fail-closed：立刻回传 cancelled，让 AI 马上拿到明确失败并告知
  //   用户「上一张组织选择还开着」，而不是静默吞掉。
  const busy = (store.getState() as { selectOrg: { current: { callId: string } | null } }).selectOrg.current;
  if (busy && busy.callId !== callId) {
    await submitSelectOrgAnswer(callId, { kind: 'cancelled' });
    return true;
  }

  const session = await accountBridgeService.getSession();
  const token = normalizeText(session?.authToken);
  const baseUrl = normalizeText(session?.baseUrl);
  if (!token || !baseUrl) {
    // 未登录 ⇒ fail-closed：不让 AI 猜组织
    await submitSelectOrgAnswer(callId, { kind: 'cancelled' });
    return true;
  }

  let options: SelectOrgOption[] = [];
  try {
    const list = await requestDdnHub<DaoListPayload>({
      baseUrl,
      path: '/api/v1/user/daos?page=1&pageSize=100',
      token,
      fallbackMessage: '获取组织列表失败',
    });
    options = extractOptions(list);
  } catch {
    await submitSelectOrgAnswer(callId, { kind: 'cancelled' });
    return true;
  }

  if (options.length === 0) {
    await submitSelectOrgAnswer(callId, { kind: 'cancelled' });
    return true;
  }

  const hint = normalizeText(e.hint);
  if (hint) {
    const exact = options.filter(o => o.daoName === hint);
    if (exact.length === 1) {
      // 唯一匹配 ⇒ 用户提示词已指明，直接回传，不弹窗
      await submitSelectOrgAnswer(callId, {
        kind: 'selected',
        daoId: exact[0].daoId,
        daoName: exact[0].daoName,
      });
      return true;
    }
    // 多个同名 ⇒ 歧义，继续走弹窗让用户在同名里选
  }

  if (options.length === 1) {
    // 只有一个组织 ⇒ 无歧义，直接回传（等价于 UI 下拉的单组织自动选）
    await submitSelectOrgAnswer(callId, {
      kind: 'selected',
      daoId: options[0].daoId,
      daoName: options[0].daoName,
    });
    return true;
  }

  // 多组织且无唯一匹配 ⇒ 弹窗
  store.dispatch(pushSelectOrg({
    callId,
    sessionKey: normalizeText(e.sessionKey),
    ...(hint ? { hint } : {}),
    options,
    ...(typeof e.timeoutMs === 'number' ? { timeoutMs: e.timeoutMs } : {}),
    ...(typeof e.publishedAt === 'number' ? { publishedAt: e.publishedAt } : {}),
    receivedAt: new Date().toISOString(),
  }));
  return true;
}
