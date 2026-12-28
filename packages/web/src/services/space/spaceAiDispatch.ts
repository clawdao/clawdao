/**
 * services/space/spaceAiDispatch.ts — plan 166 §4.29（S2/S3）：
 * AI 整理改走**派工会话**的 web 侧入口（渲染层 → `space_ai_dispatch` 命令）。
 *
 * ## 与脚本路径（spaceAiOrganize.ts）的分工
 *
 * - 脚本路径：黑盒跑 LLM（保留为引擎，UI 已不再直连）；
 * - **本路径（现在的主路）**：面板把候选/预算/输出约定组装成任务说明，
 *   派给固定「整理员」员工在真实会话里执行 —— 流式可见、可插话、
 *   历史集中在整理员的固定会话里。
 * - 单一机制：候选来自 `space_ai_run_begin`、提案校验来自
 *   `space_ai_run_finish`（经 `space_tidy_submit` 工具）——这两条
 *   服务端真值与脚本路径**共用**，本文件不重算任何东西。
 *
 * @module services/space/spaceAiDispatch
 */

import { invoke } from '../tauri';
import { toCeoSessionKey } from '../pi/ceoSessionKey';
import { providerIdFromDisplayName } from '../llm/providerId';
import { modelForEntry } from '../llm/resolver';
import { type ModelEntry } from '../llm/catalog';
import { fetchAiDue } from './spaceAiOrganize';
import { store } from '../../store';
import { ensureSessionLoaded, setActiveSession } from '../../store/sessionSlice';

/** `space_ai_dispatch` 的返回形状（与 sidecar 逐字段对应）。 */
export interface SpaceAiDispatchHandle {
  ok: boolean;
  dispatchId?: string;
  runId?: string;
  employeeId?: string;
  employeeName?: string;
  /** 整理员的固定会话 key（`clawdao:employee:<id>`；跳转入口）。 */
  employeeSessionKey?: string;
  model?: string | null;
  fileCount?: number;
  skippedCount?: number;
  scheduled?: boolean;
  createdEmployee?: boolean;
  skipped?: boolean;
  error?: string;
}

/** 面板下拉选中的模型（FE 解析好的 wire id 形态）。 */
export interface TidyDispatchModel {
  provider: string;
  name: string;
  api?: string;
  baseUrl?: string;
}

function parseHandle(raw: Record<string, unknown>): SpaceAiDispatchHandle {
  const r = raw as Partial<SpaceAiDispatchHandle>;
  return {
    ok: r.ok === true,
    ...(r.dispatchId ? { dispatchId: r.dispatchId } : {}),
    ...(r.runId ? { runId: r.runId } : {}),
    ...(r.employeeId ? { employeeId: r.employeeId } : {}),
    ...(r.employeeName ? { employeeName: r.employeeName } : {}),
    ...(r.employeeSessionKey ? { employeeSessionKey: r.employeeSessionKey } : {}),
    ...(r.model !== undefined ? { model: r.model } : {}),
    ...(typeof r.fileCount === 'number' ? { fileCount: r.fileCount } : {}),
    ...(typeof r.skippedCount === 'number' ? { skippedCount: r.skippedCount } : {}),
    ...(r.scheduled !== undefined ? { scheduled: r.scheduled } : {}),
    ...(r.createdEmployee !== undefined ? { createdEmployee: r.createdEmployee } : {}),
    ...(r.skipped !== undefined ? { skipped: r.skipped } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

/**
 * 把面板下拉选中的 LLM 条目解析成派工模型（wire id 形态）。
 *
 * ⚠️ provider 必须是 sidecar 认识的 **wire id**（`entry.providerId` 优先，
 * 否则从显示名推导 —— 与 CEO 聊天路径同一条映射规则）。
 */
export function entryToDispatchModel(entry: ModelEntry): TidyDispatchModel {
  const provider = entry.providerId || providerIdFromDisplayName(entry.name);
  return {
    provider,
    name: modelForEntry(entry),
    ...(entry.api ? { api: entry.api } : {}),
    ...(entry.baseUrl || entry.localUrl ? { baseUrl: entry.baseUrl || entry.localUrl } : {}),
  };
}

/**
 * S2 —— 发起一次整理派工（手动：manual / deep）。
 *
 * @returns 手柄（ok=false 时 error 有原因）；**不等整理员跑完**——
 *          提案经 `space_tidy_submit` 异步入库，面板用 `pollTidyRunSettle` 等收口。
 */
export async function dispatchSpaceAiOrganize(opts: {
  trigger: 'manual' | 'deep' | 'weekly' | 'monthly';
  /** 面板下拉显式选择的模型（未选 = 跟随整理员/CEO 配置）。 */
  model?: TidyDispatchModel | null;
  scheduled?: boolean;
}): Promise<SpaceAiDispatchHandle> {
  // ⭐ 动态 import：ceoSessionId 顶层静态依赖 store 单例（模块求值顺序陷阱，
  //   它自己的文件头写了这条规矩）。
  const { resolveCeoSessionId } = await import('../chat/ceoSessionId');
  const originSessionKey = toCeoSessionKey(resolveCeoSessionId());
  const raw = await invoke<Record<string, unknown>>('space_ai_dispatch', {
    trigger: opts.trigger,
    originSessionKey,
    scheduled: opts.scheduled === true,
    ...(opts.model ? { model: { provider: opts.model.provider, name: opts.model.name, ...(opts.model.api ? { api: opts.model.api } : {}), ...(opts.model.baseUrl ? { baseUrl: opts.model.baseUrl } : {}) } } : {}),
  });
  return parseHandle(raw);
}

/**
 * S3 —— cron tick 入口：**频率门在服务端**（`space_ai_due`），due 才后台派工。
 *
 * 派工手柄里 `scheduled: true` ⇒ sidecar 会在整理员跑完后往 CEO 会话
 * 落一条「员工回报」摘要（用户拍板：知情但不打断）。
 */
export interface ScheduledTidyOutcome {
  ran: boolean;
  reason?: string;
  handle?: SpaceAiDispatchHandle;
}

export async function maybeDispatchSpaceAiOrganize(): Promise<ScheduledTidyOutcome> {
  const due = await fetchAiDue();
  if (!due.due || due.frequency === 'off') return { ran: false, reason: due.reason };
  try {
    const handle = await dispatchSpaceAiOrganize({
      trigger: due.frequency,
      scheduled: true,
    });
    if (!handle.ok) {
      console.warn('[spaceAiDispatch] scheduled dispatch failed:', handle.error);
      return { ran: false, reason: 'dispatch-failed', handle };
    }
    return { ran: true, handle };
  } catch (err) {
    console.warn('[spaceAiDispatch] scheduled dispatch threw:', err);
    return { ran: false, reason: 'dispatch-error' };
  }
}

/**
 * 轮询等一轮运行收口（提案是整理员**异步**提交的）。
 *
 * @returns 终态：done / failed / skipped / timeout（超过 timeoutMs 仍 running）。
 */
export async function pollTidyRunSettle(
  runId: string,
  opts?: { intervalMs?: number; timeoutMs?: number },
): Promise<'done' | 'failed' | 'skipped' | 'timeout'> {
  const intervalMs = opts?.intervalMs ?? 4000;
  const timeoutMs = opts?.timeoutMs ?? 15 * 60 * 1000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await invoke<Record<string, unknown>>('space_ai_runs_list', { limit: 20 });
      const runs = Array.isArray(raw.runs) ? (raw.runs as Array<Record<string, unknown>>) : [];
      const row = runs.find((r) => r.id === runId);
      const status = row?.status;
      if (status === 'done' || status === 'failed' || status === 'skipped') return status;
    } catch {
      /* 单次查询失败不算败：下一拍再试（sidecar 可能正忙） */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return 'timeout';
}

/**
 * ⭐ v1.0.38 —— **手动整理：先给说明，用户自己发**（用户 2026-12-08 拍板）。
 *
 * 点「AI 整理 / 深度整理」不再立刻在后台开干，而是：
 * ① sidecar 建运行 + 组装任务说明（**不派工**）；
 * ② 跳到整理员的固定会话；
 * ③ 把说明写进会话输入框 ⇒ **用户可以改完再发**，跑起来后随时可点会话里的「停止」。
 *
 * ⚠️ 定时链路（weekly / monthly）没有人在场，仍然走 `dispatchSpaceAiOrganize`。
 */
export interface SpaceAiPrepareHandle {
  ok: boolean;
  runId?: string;
  prompt?: string;
  employeeId?: string;
  employeeName?: string;
  employeeSessionKey?: string;
  model?: string | null;
  fileCount?: number;
  skippedCount?: number;
  createdEmployee?: boolean;
  skipped?: boolean;
  error?: string;
}

export async function prepareSpaceAiOrganize(opts: {
  trigger: 'manual' | 'deep';
  model?: TidyDispatchModel | null;
}): Promise<SpaceAiPrepareHandle> {
  const raw = await invoke<Record<string, unknown>>('space_ai_prepare', {
    trigger: opts.trigger,
    ...(opts.model
      ? {
          model: {
            provider: opts.model.provider,
            name: opts.model.name,
            ...(opts.model.api ? { api: opts.model.api } : {}),
            ...(opts.model.baseUrl ? { baseUrl: opts.model.baseUrl } : {}),
          },
        }
      : {}),
  });
  const r = raw as Partial<SpaceAiPrepareHandle>;
  return {
    ok: r.ok === true,
    ...(r.runId ? { runId: r.runId } : {}),
    ...(typeof r.prompt === 'string' ? { prompt: r.prompt } : {}),
    ...(r.employeeId ? { employeeId: r.employeeId } : {}),
    ...(r.employeeName ? { employeeName: r.employeeName } : {}),
    ...(r.employeeSessionKey ? { employeeSessionKey: r.employeeSessionKey } : {}),
    ...(r.model !== undefined ? { model: r.model } : {}),
    ...(typeof r.fileCount === 'number' ? { fileCount: r.fileCount } : {}),
    ...(typeof r.skippedCount === 'number' ? { skippedCount: r.skippedCount } : {}),
    ...(r.createdEmployee !== undefined ? { createdEmployee: r.createdEmployee } : {}),
    ...(r.skipped !== undefined ? { skipped: r.skipped } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

/** ⭐ v1.0.38 —— 用户主动取消一轮整理（幂等；不取消会一直占着 running）。 */
export async function cancelTidyRun(runId: string): Promise<{ ok: boolean; status?: string; error?: string }> {
  const raw = await invoke<Record<string, unknown>>('space_ai_run_cancel', { runId });
  const r = raw as { ok?: boolean; status?: string; error?: string };
  return {
    ok: r.ok === true,
    ...(r.status ? { status: r.status } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

/**
 * ⭐⭐ v1.0.38（真机 2026-12-08）—— 「跳到员工 Tab」的窗口事件名。
 *
 * ## 为什么需要它
 *
 * 真机：点「AI 整理」只把任务说明写进了输入框，**界面还停在「空间」页**
 * ⇒ 用户以为「点了没反应」，要自己手动去点左边的「员工」才看到提示词。
 *
 * `activeView` 是 App 壳层的本地 state（不是 Redux），只有 `app/windowNavigation.ts`
 * 那个**唯一注册点**能改 ⇒ 这里只负责**发事件**，注册在那边（依赖方向 app → services）。
 */
export const NAVIGATE_TO_SESSIONS_EVENT = 'clawdao-navigate-sessions';

/** 请 App 壳层切到「员工」Tab（SessionPanel）。SSR / 无 window 时静默不做事。 */
export function requestNavigateToSessions(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(NAVIGATE_TO_SESSIONS_EVENT));
}

/**
 * 跳转到整理员的固定会话（面板「AI 整理 / 深度整理」的落点）。
 *
 * 复用任务中心同款机制：`ensureSessionLoaded`（按 key 灌进 store）→
 * `setActiveSession`（切换激活）→ **切到「员工」Tab**（否则用户看不到输入框）。
 * **不另造会话打开机制**。
 */
export async function openTidySession(employeeSessionKey: string): Promise<void> {
  store.dispatch(
    ensureSessionLoaded({ sessionKey: employeeSessionKey, projectId: null, projectPath: null }),
  );
  store.dispatch(setActiveSession(employeeSessionKey));
  requestNavigateToSessions();
}
