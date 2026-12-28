/**
 * `server/extensions/dispatch-async.ts` —— **异步派工 + 回报通道**（v1.0.33 / fix-43）。
 *
 * ## ⭐⭐⭐ 为什么必须异步（真机取证 2026-10-29）
 *
 * 真机时间线（CEO 会话 `ceo-1793238429015-5`，员工 Lisa）：
 *
 * ```
 * 10:00:59  POST …/ceo-1793238429015-5/prompt   ← CEO 回合开始
 * 10:01:17  CEO 调 dispatch_to_employee(Lisa)
 *            ⭐ 旧实现 `await deps.promptEmployee(...)` ⇒ **CEO 回合被占死**
 * 10:02~10:22  Lisa 的回合跑了整整 20 分钟
 * 10:13:31  POST …（用户插话 ⇒ 排队）
 * 10:16:09  回合 1 被中止
 * ```
 *
 * ⇒ 「派工」被实现成「**同步阻塞调用**」：CEO 必须等员工**整个回合**跑完
 * ⇒ 20 分钟里 CEO 一个字都说不出来、什么都做不了
 * ⇒ 用户只能按停止 ⇒ 触发 fix-42 的那一串连锁反应。
 *
 * ## 异步派工 + 回报通道
 *
 * ```
 * CEO 回合                     后台                       CEO 会话
 * ─────────                   ────                       ─────────
 * dispatch_to_employee
 *   └─ 闸门 / 冲突阶梯
 *   └─ startAsyncDispatch() ──→ promptEmployee(Lisa) ──→ 员工干活
 *   └─ **立刻返回**                                    │
 *      「已派给 Lisa，完成后自动回报」                 │
 *                                                        │
 *                              员工跑完 ──→ 回报 ─────────┘
 *                                          ① bus: dispatch.completed（实时）
 *                                          ② CEO 会话 JSONL（重载后仍在）
 *                                          ③ A7 度量结算（口径同步）
 * ```
 *
 * ### 为什么回报要落两条通道
 *
 * - **① bus 事件**：实时（用户正看着界面 ⇒ 立刻看到结果）；
 * - **② 会话 JSONL**：**重载后仍在**（只走 bus 的话，重启应用回报就没了）。
 *
 * @module server/extensions/dispatch-async
 */

import { randomUUID } from 'crypto';
import {
  recordDispatchSettled,
  getTurnMetrics,
  verdictA7,
  verdictA7DeferReason,
} from './dispatch-metrics';
import type { DispatchPromptRequest, DispatchPromptResponse } from './dispatch-to-employee';
// ⭐ v1.0.35 / plan 128 —— 回报的**结论层**（交接稿）与**全文留档**。
import { buildDispatchDigest } from './dispatch-report-summary';
import { saveDispatchReport } from './dispatch-report-store';
// ⭐⭐⭐ v1.0.39 / plan 190 ③a —— **模块化拆分**（本文件从 875 行回到门禁内）。
//
//   拆出三块，各自只做一件事（coding-standards §1.1）：
//   ① `dispatch-snapshot.ts`      —— 快照**类型**（被三者共用 ⇒ 依赖单向 ⇒ 无循环）；
//   ② `dispatch-ledger-store.ts`  —— 台账**落盘读写**（JSONL 轮转 / TTL / 去重读回）；
//   ③ `dispatch-report-text.ts`   —— 回报**类型 + 正文渲染**（三条通道的唯一渲染口）。
//
//   ⭐ 兼容性：下面全部 **re-export** ⇒ 既有 import 路径**一律不破**
//   （`dispatch-supersede.ts` / `dispatch-control.ts` / 4 个测试文件都从这里 import）。
import type { DispatchSnapshot } from './dispatch-snapshot';
import { PERSIST_MAX_ROWS, persistSnapshot, readPersistedSnapshots } from './dispatch-ledger-store';
// ⭐⭐⭐ v1.0.39 / plan 190 ③b —— **派工墙钟上限**（判据 + 竞速；纯函数在独立模块里）。
import {
  dispatchDeadlineReason,
  raceWithDeadline,
  readDispatchWallMs,
} from './dispatch-deadline';
import {
  CANCELLED_BY_CEO_ERROR,
  CANCELLED_BY_CEO_REASON,
  SUPERSEDED_DISPATCH_ERROR,
  SUPERSEDED_DISPATCH_REASON,
  renderDispatchReportText,
  type DispatchReport,
} from './dispatch-report-text';

export { CANCELLED_BY_CEO_ERROR, CANCELLED_BY_CEO_REASON, SUPERSEDED_DISPATCH_ERROR, SUPERSEDED_DISPATCH_REASON };
export { renderDispatchReportText, type DispatchReport };
export type { DispatchSnapshot };
// ⭐⭐ CL-3 —— 派工**实际失败**时把「交付权」还给 CEO（闸门降级路径；判定与理由见该模块）。
import { maybeRevokeDeliveryGate } from './dispatch-gate-degrade';

/** 回报事件的类型名（前端按它识别；唯一真相源在这里）。 */
export const DISPATCH_COMPLETED_EVENT_TYPE = 'dispatch.completed';

/**
 * ⭐ v1.0.33 / fix-52 —— **派工开始事件**。
 *
 * 为什么必须有：fix-39 之后派工只走 sidecar 原生工具，**不再产生前端
 * taskQueue 条目**；而旧实现只发 `completed` ⇒ 执行期间前端零信息
 * （用户原话：「任务 Tab 里看不到正在执行的任务」）。
 */
export const DISPATCH_STARTED_EVENT_TYPE = 'dispatch.started';

/** 进行中的派工（内存态）。 */
const _inflight = new Map<string, DispatchSnapshot>();
/** 最近完成（内存，保留 10 分钟）。 */
const _recent: DispatchSnapshot[] = [];
const RECENT_TTL_MS = 10 * 60 * 1000;

/**
 * ⭐ v1.0.36 / plan 145 —— 「**已被取代**」的派工（内存态）。
 *
 * ## 为什么要有这张表（而不是只改快照）
 *
 * 派工回报是**异步**产生的：取代发生的那一刻，回报**还没生成**。
 * ⇒ 「这一单被取代了」这个事实必须**先登记**，回报生成时才知道该怎么说。
 *
 * ⚠️ **竞态**：`cancelActivePrompt()` 内部要 `await handle.abort()`，
 *   可能比回报生成**更慢** ⇒ 若在 `cancel` **之后**才登记，回报会先一步
 *   生成（说「用户点了停止」）⇒ 归因又错了。
 * ⇒ 登记必须发生在**取消之前**（见 `supersedeDispatchSnapshot`）。
 *
 * 表里同时存**当时的完整快照** ⇒ 稍后 `settleSnapshot()` 结算时
 * （`_inflight` 里那一单已被移走）仍能还原员工名 / 会话 key 等信息。
 */
const _superseded = new Map<
  string,
  {
    supersededBy: string;
    snapshot: DispatchSnapshot;
    /** 快照里的**短文案**（任务列表展示）。 */
    error?: string;
    /** 回报里的**长文案**（中止原因）。 */
    reason?: string;
  }
>();

function publishStarted(opts: {
  dispatchId: string;
  sessionKey: string;
  employeeId: string;
  employeeName: string;
  employeeSessionKey?: string;
  projectId?: string;
  projectPath?: string;
  /** ⭐⭐⭐ v1.0.37 / plan 155 —— 这一单**实际的工作目录**（cwd）。 */
  cwd?: string;
  /** ⭐⭐⭐ v1.0.37 / plan 156 —— 任务正文预览（判断重复用）。 */
  taskPreview?: string;
  /** ⭐⭐⭐ v1.0.39 / plan 177 —— 任务正文指纹（判断「是不是同一件活」）。 */
  taskFingerprint?: string;
  taskTitle: string;
  startedAt: number;
  /** ⭐⭐⭐ plan 177 —— 初始状态（排队中的单是 `queued`）。 */
  status?: 'running' | 'queued';
  publish?: (topic: string, event: Record<string, unknown>) => void;
}): DispatchSnapshot {
  const snapshot: DispatchSnapshot = {
    dispatchId: opts.dispatchId,
    sessionKey: opts.sessionKey,
    employeeId: opts.employeeId,
    employeeName: opts.employeeName,
    employeeSessionKey: opts.employeeSessionKey,
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
    ...(opts.projectPath ? { projectPath: opts.projectPath } : {}),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.taskPreview ? { taskPreview: opts.taskPreview } : {}),
    ...(opts.taskFingerprint ? { taskFingerprint: opts.taskFingerprint } : {}),
    taskTitle: opts.taskTitle,
    startedAt: new Date(opts.startedAt).toISOString(),
    status: opts.status ?? 'running',
  };
  _inflight.set(opts.dispatchId, snapshot);
  persistSnapshot(snapshot);
  try {
    opts.publish?.(opts.sessionKey, {
      type: DISPATCH_STARTED_EVENT_TYPE,
      ...snapshot,
      text:
        (snapshot.status === 'queued' ? '【派工 · 排队中】' : '【派工】') +
        `${opts.employeeName || opts.employeeId}：${opts.taskTitle}`,
    });
  } catch (err) {
    console.warn('[dispatch-async] publish started failed:', err);
  }
  return snapshot;
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— 登记一个**还在排队**（没启动）的派工。
 *
 * 为什么要先登记：派工工具**立刻返回**给 CEO 一个 `dispatchId` ⇒ 任务列表里
 * 必须立刻能看到它、`cancel_running_task` 也必须能停掉它。
 *
 * ⚠️ 排队中的单**没有占并发槽位**（占槽发生在真正启动时）。
 */
export function publishQueuedDispatch(opts: {
  dispatchId: string;
  sessionKey: string;
  employeeId: string;
  employeeName: string;
  taskTitle: string;
  taskPreview?: string;
  taskFingerprint?: string;
  cwd?: string;
  publish?: (topic: string, event: Record<string, unknown>) => void;
}): DispatchSnapshot {
  return publishStarted({
    dispatchId: opts.dispatchId,
    sessionKey: opts.sessionKey,
    employeeId: opts.employeeId,
    employeeName: opts.employeeName,
    taskTitle: opts.taskTitle,
    ...(opts.taskPreview ? { taskPreview: opts.taskPreview } : {}),
    ...(opts.taskFingerprint ? { taskFingerprint: opts.taskFingerprint } : {}),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    startedAt: Date.now(),
    status: 'queued',
    ...(opts.publish ? { publish: opts.publish } : {}),
  });
}

function settleSnapshot(opts: {
  dispatchId: string;
  ok: boolean;
  error?: string;
  queued?: boolean;
  employeeSessionKey?: string;
}): void {
  const current = _inflight.get(opts.dispatchId);
  // ⭐ v1.0.36 / plan 145 —— 这一单是不是「**被新的派工取代**」？
  //   被取代 ⇒ 失败原因**不是**员工的错、也**不是**用户按了停止 ⇒ 如实写取代。
  const superseded = _superseded.get(opts.dispatchId);
  if (superseded) _superseded.delete(opts.dispatchId);
  _inflight.delete(opts.dispatchId);
  const snapshot: DispatchSnapshot = {
    ...(current ?? superseded?.snapshot ?? {
      dispatchId: opts.dispatchId,
      sessionKey: '',
      employeeId: '',
      employeeName: '',
      taskTitle: '',
      startedAt: new Date().toISOString(),
    }),
    status: opts.ok ? 'done' : 'failed',
    endedAt: new Date().toISOString(),
    error: superseded ? (superseded.error ?? SUPERSEDED_DISPATCH_ERROR) : opts.error,
    ...(superseded?.supersededBy ? { supersededBy: superseded.supersededBy } : {}),
    ...(opts.employeeSessionKey ? { employeeSessionKey: opts.employeeSessionKey } : {}),
  };
  _recent.push(snapshot);
  persistSnapshot(snapshot);
  const cutoff = Date.now() - RECENT_TTL_MS;
  while (_recent.length > 0 && new Date(_recent[0].endedAt ?? 0).getTime() < cutoff) {
    _recent.shift();
  }
  if (_recent.length > 50) _recent.splice(0, _recent.length - 50);
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 177 —— 把一单直接结算成**失败**（排队单启动失败时用）。
 *
 * 排队中的单还没跑过 ⇒ 没有回报通道 ⇒ 必须显式落一个终态，
 * 否则任务列表里会永远挂着「排队中」。
 */
export function failDispatchSnapshot(dispatchId: string, error: string): void {
  settleSnapshot({ dispatchId, ok: false, error });
}

/**
 * ⭐⭐ v1.0.34 / plan 093 —— **把一条派工标记为「被新派工取代」**。
 *
 * ## 为什么不用新的 status 值
 *
 * 落盘状态机只有 `running → done | failed`，而 web 侧有 8 处
 * `status === 'running' || status === 'queued'` 的判据
 * （`dispatch.slice.ts` / `right-panel.tsx` / `useDispatchFeed.ts` /
 * `SessionPanel`）⇒ **加一个枚举值会波及正在被另一条会话改动的
 * `right-panel.tsx`** ⇒ 改用「`status:'failed'` + 明确文案 + 一个
 * 新字段 `supersededBy`」表达，**读侧零改动**。
 *
 * ## 为什么必须区分「被取代」和「跑失败」
 *
 * 用户看到任务列表里一片「失败」，会以为员工干活出了问题；
 * 真相是「被新指令接管了」⇒ 两者的**下一步动作完全不同**
 * （前者要查，后者不用管）。
 */
export function supersedeDispatchSnapshot(
  dispatchId: string,
  supersededBy: string,
  opts?: { error?: string; reason?: string },
): void {
  const current = _inflight.get(dispatchId);
  // ⭐⭐ v1.0.36 / plan 145 —— **先登记「被取代」这个事实**。
  //
  // ⚠️ 为什么必须先于 `cancelActivePrompt()`：
  //   回报是**异步**生成的，而 `cancelActivePrompt()` 内部要
  //   `await handle.abort()`（可能几十毫秒）⇒ 若在取消**之后**才登记，
  //   回报会**先一步**生成（说「用户点了停止」）⇒ 归因又错了
  //   （真机 2026-11-23：CEO 把互杀归因成用户按停止）。
  const snapshot: DispatchSnapshot = {
    ...(current ?? {
      dispatchId,
      sessionKey: '',
      employeeId: '',
      employeeName: '',
      taskTitle: '',
      startedAt: new Date().toISOString(),
    }),
    status: 'failed',
    endedAt: new Date().toISOString(),
    error: opts?.error ?? SUPERSEDED_DISPATCH_ERROR,
    ...(supersededBy ? { supersededBy } : {}),
  };
  _superseded.set(dispatchId, {
    supersededBy,
    snapshot,
    error: opts?.error,
    reason: opts?.reason,
  });
  if (!current) return;
  _inflight.delete(dispatchId);
  _recent.push(snapshot);
  persistSnapshot(snapshot);
  const cutoff = Date.now() - RECENT_TTL_MS;
  while (_recent.length > 0 && new Date(_recent[0].endedAt ?? 0).getTime() < cutoff) {
    _recent.shift();
  }
  if (_recent.length > 50) _recent.splice(0, _recent.length - 50);
}

/**
 * 供 `GET /api/dispatches/active` 使用：进行中 + 最近 10 分钟完成。
 * 前端刷新 / 重连后据此恢复列表（不再「重启就看不见」）。
 */
export function listActiveDispatches(): DispatchSnapshot[] {
  // ⚠️ 读的时候也要按 TTL 剪一次：只在 settle 时剪的话，
  //   长时间没有新派工 ⇒ 昨天完成的条目会一直挂在任务 Tab 里。
  const cutoff = Date.now() - RECENT_TTL_MS;
  while (_recent.length > 0 && new Date(_recent[0].endedAt ?? 0).getTime() < cutoff) {
    _recent.shift();
  }
  // ⭐ fix-52：合并落盘（重启后仍能回看）+ 内存（更新更及时）。
  //   内存覆盖落盘：同一单从 running → done 时，磁盘有两行，读侧取最后一行，
  //   这里再用内存的最新快照覆盖一次。
  const merged = new Map<string, DispatchSnapshot>();
  for (const item of readPersistedSnapshots()) merged.set(item.dispatchId, item);
  // 落盘里仍是 running、但内存里已经没有 ⇒ sidecar 重启过，活也断了
  // ⇒ 如实标失败（不许永远显示「进行中」）。
  // ⭐⭐⭐ plan 177 —— `queued`（排队中）同理：重启后队列已经没了。
  for (const [id, item] of merged) {
    if ((item.status === 'running' || item.status === 'queued') && !_inflight.has(id)) {
      merged.set(id, { ...item, status: 'failed', error: 'agent-server 重启，执行状态未知' });
    }
  }
  for (const item of _inflight.values()) merged.set(item.dispatchId, item);
  for (const item of _recent) merged.set(item.dispatchId, item);
  return [...merged.values()]
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .slice(0, PERSIST_MAX_ROWS);
}

/**
 * ⭐⭐ plan 189 —— 派工台账的遗留 running 收口**已拆到独立模块**
 *   `dispatch-ledger-repair.ts`（800 行硬上限：本文件在本 plan 之前就已
 *   868 行，不能再涨）。启动接线在 `launcher.ts`。
 */

/** 测试用：清空内存表。 */
export function _resetDispatchesForTests(): void {
  _inflight.clear();
  _recent.length = 0;
  _superseded.clear();
}

/** 异步派工需要的依赖（全部可注入 ⇒ 单测可覆盖）。 */
export interface AsyncDispatchDeps {
  /** 执行目标员工的回合。 */
  promptEmployee: (
    employeeId: string,
    req: DispatchPromptRequest,
  ) => Promise<DispatchPromptResponse>;
  /** 发布到 bus（回报的实时通道）。 */
  publish?: (topic: string, event: Record<string, unknown>) => void;
  /** 把回报落进 CEO 会话（重载后仍可见）。 */
  persist?: (sessionKey: string, report: DispatchReport, text: string) => void | Promise<void>;
  /** 回报落地后的钩子（测试 / 观测用）。 */
  onSettled?: (report: DispatchReport) => void;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 190 ③c —— **中止员工会话**（派工超时时用）。
   *
   * ⚠️ 为什么必须有：墙钟到了只是「这一单不再等」，
   *   但员工那个回合**还在后台跑**（还在烧 token、还在改文件）⇒ 必须显式中止。
   *
   * ⭐ 不给 ⇒ 只会结算这一单（员工会话继续跑）⇒ 降级可用，但不如给了干净。
   */
  abortEmployeeSession?: (employeeSessionKey?: string) => void | Promise<void>;
}

/** 一次异步派工的手柄。 */
export interface AsyncDispatchHandle {
  /** 本次派工的 id。 */
  dispatchId: string;
  /** 发起派工的 CEO 会话 key。 */
  sessionKey: string;
  /** 目标员工 id。 */
  employeeId: string;
  /** 目标员工名字。 */
  employeeName: string;
  /** 启动时刻（毫秒）。 */
  startedAt: number;
  /**
   * ⭐ 后台回合结束的 promise（**只用于观测 / 守卫**，调用方不该 await 它）。
   *
   * ⚠️ 存在的唯一理由：让「派工会不会阻塞 CEO 回合」这条不变量
   *   **可被证伪** —— 守卫可以「await 它 ⇒ 必然挂住」来证明工具没有等它。
   */
  done: Promise<void>;
}

/**
 * ⭐ 启动一次**异步**派工。
 *
 * @returns 立刻返回的手柄（**不等**员工回合结束）。
 */
export function startAsyncDispatch(opts: {
  sessionKey: string;
  employeeId: string;
  employeeName: string;
  /** ⭐ fix-52 / fix-53 —— 员工**任务会话** key（点任务条目跳转用）。 */
  employeeSessionKey?: string;
  /** ⭐ fix-53 —— 任务会话继承的应用（侧栏分组）。 */
  projectId?: string;
  projectPath?: string;
  request: DispatchPromptRequest;
  deps: AsyncDispatchDeps;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— **外部指定**的 dispatchId（排队单用）。
   *
   * 排队时 CEO 已经拿到这个 id 了 ⇒ 真正启动时**必须**沿用同一个 id。
   */
  dispatchId?: string;
  /** ⭐⭐⭐ v1.0.39 / plan 177 —— 任务正文指纹（取代判据用）。 */
  taskFingerprint?: string;
}): AsyncDispatchHandle {
  const dispatchId = opts.dispatchId ?? randomUUID();
  const startedAt = Date.now();
  // ⭐⭐⭐ plan 190 ③c —— 本单的**墙钟上限**（`null` = 不设上限）。
  const dispatchWallMs = readDispatchWallMs();
  const taskTitle = (opts.request.prompt ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
    ?.slice(0, 80) ?? '';
  // ⭐⭐⭐ v1.0.37 / plan 156 —— **任务正文预览**（CEO 判断「是不是同一件事」用）。
  //
  // ⚠️ 压成一行（去空白）⇒ 落盘与展示都只有一行 ⇒ 不会撑爆 JSONL。
  const taskPreview = (opts.request.prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  publishStarted({
    dispatchId,
    sessionKey: opts.sessionKey,
    employeeId: opts.employeeId,
    employeeName: opts.employeeName,
    employeeSessionKey: opts.employeeSessionKey,
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    // ⭐⭐⭐ plan 155 —— 这一单**实际的工作目录**（跨会话「重复派工」判据用）。
    cwd: opts.request?.cwd,
    taskPreview,
    ...(opts.taskFingerprint ? { taskFingerprint: opts.taskFingerprint } : {}),
    taskTitle,
    startedAt,
    publish: opts.deps.publish,
  });
  const handle: AsyncDispatchHandle = {
    dispatchId,
    sessionKey: opts.sessionKey,
    employeeId: opts.employeeId,
    employeeName: opts.employeeName,
    startedAt,
    done: Promise.resolve(),
  };

  // ⭐⭐⭐ 关键：**不 await** ⇒ CEO 回合立刻继续。
  const done = (async () => {
    let report: DispatchReport;
    try {
      // ⭐⭐⭐ v1.0.39 / plan 190 ③c —— **派工墙钟上限**。
      //
      //   真机：派工 `90054dcb` 在台账上挂了 **18.5 小时**（2026-12-12 20:05 →
      //   2026-12-13 14:34），最后靠**应用重启**的 `dispatch-ledger-repair` 才收掉。
      //   病根：这一行的 `await` **无界** ⇒ 员工回合不返回 ⇒ 派工永不结算。
      //
      //   ⇒ 现在给它加**墙钟上限**：超时 ⇒ 走**正常的结算路径**（回报 + 通知 CEO +
      //   闸门降级）⇒ 不再需要重启来收口。
      const outcome = await raceWithDeadline(
        opts.deps.promptEmployee(opts.employeeId, opts.request),
        dispatchWallMs,
      );
      if (outcome.kind === 'timeout') {
        // ⚠️ 超时 ⇒ 中止员工会话（否则它还在后台烧 token）。
        try {
          await opts.deps.abortEmployeeSession?.(opts.employeeSessionKey);
        } catch (err) {
          console.warn('[dispatch-async] abort employee session failed:', err);
        }
        report = {
          dispatchId,
          sessionKey: opts.sessionKey,
          employeeId: opts.employeeId,
          employeeName: opts.employeeName,
          ok: false,
          reply: '',
          ...(opts.employeeSessionKey ? { employeeSessionKey: opts.employeeSessionKey } : {}),
          error: dispatchDeadlineReason(dispatchWallMs),
          durationMs: Date.now() - startedAt,
          at: new Date().toISOString(),
        };
      } else {
        const res = outcome.value;
        report = {
          dispatchId,
          sessionKey: opts.sessionKey,
          employeeId: opts.employeeId,
          employeeName: opts.employeeName,
          ok: res?.success !== false,
          reply: res?.reply ?? '',
            ...(opts.employeeSessionKey ? { employeeSessionKey: opts.employeeSessionKey } : {}),
          error: res?.error,
          queued: res?.queued,
          // ⭐⭐ v1.0.39 / plan 190 ④ —— **耗时归因**（「时间花在哪个工具上」）。
          ...(res?.timing ? { timing: res.timing } : {}),
          durationMs: Date.now() - startedAt,
          at: new Date().toISOString(),
        };
      }
    } catch (err) {
      report = {
        dispatchId,
        sessionKey: opts.sessionKey,
        employeeId: opts.employeeId,
        employeeName: opts.employeeName,
        ok: false,
        reply: '',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
        at: new Date().toISOString(),
      };
    }

    // ⭐ v1.0.36 / plan 145 —— 「这一单被新的派工取代了吗？」
    //   （登记发生在**取消之前** ⇒ 此刻判定**不会**漏。
    //   ⇒ 前端据此**不唤醒** CEO —— 被取代是 CEO 自己派新的单的**预期结果**。）
    if (_superseded.has(dispatchId)) {
      report.superseded = true;
      report.ok = false;
      // ⭐⭐⭐ plan 156 —— 取消的文案与「被取代」**不同**（都是如实）。
      report.error = _superseded.get(dispatchId)?.reason ?? SUPERSEDED_DISPATCH_REASON;
    }

    // ── ⭐⭐ v1.0.35 / plan 128 —— 回报分层：全文留档 + 交接稿（结论层）──
    //
    // ⚠️ **为什么在结算时做**（而不是渲染时）：
    // 渲染函数 `renderDispatchReportText` 是**纯函数**（可单测、可 ABAB）⇒
    // 它只负责「拿 digest 渲染」；「落盘 + 算 digest」是**副作用** ⇒ 放这里。
    //
    // ⭐ 顺序很重要：**先落盘、后算摘要** ⇒ 摘要里才有「全文」指针。
    if (report.ok && report.reply.trim().length > 0) {
      const fullTextPath = saveDispatchReport({
        dispatchId,
        ...(opts.employeeName ? { employeeName: opts.employeeName } : {}),
        ...(opts.employeeSessionKey ? { employeeSessionKey: opts.employeeSessionKey } : {}),
        reply: report.reply,
        at: report.at,
      });
      const digest = buildDispatchDigest({
        reply: report.reply,
        ...(opts.employeeSessionKey ? { employeeSessionKey: opts.employeeSessionKey } : {}),
        ...(fullTextPath ? { fullTextPath } : {}),
      });
      report.fullTextPath = fullTextPath;
      report.digest = digest.digest;
      report.digestSource = digest.source;
    }

    // ── ① A7 度量结算 ────────────────────────────────────────────────
    // ⭐ 口径与同步派工**完全一致**（「员工回话非空」= 一次交付），
    //   只是发生时机从「派工返回时」挪到了「回报到达时」。
    recordDispatchSettled(opts.sessionKey, {
      hadReply: report.ok && report.reply.trim().length > 0,
    });
    // ⭐⭐⭐ **重判 A7**（回合结束时的判定是「暂缓」，现在才见分晓）。
    //
    // ⚠️ 为什么必须重判：异步派工下，CEO 回合 finally 里算 A7 时
    //   员工产出**还没到** ⇒ 只能「暂缓」⇒ 回报到达后才有最终结论。
    //   ⇒ 不重判 ⇒ A7 这把尺子**永远停在暂缓** ⇒ 等于没有。
    const metrics = getTurnMetrics(opts.sessionKey);
    const deferReason = verdictA7DeferReason(metrics);
    if (deferReason) {
      console.log(
        `[ceo-turn-metrics] session=${opts.sessionKey} (异步回报后) ` +
          `⇒ A7 DEFERRED：${deferReason}`,
      );
    } else {
      const verdict = verdictA7(metrics);
      console.log(
        `[ceo-turn-metrics] session=${opts.sessionKey} (异步回报后) ` +
          `dispatches=${metrics.dispatches} ceoOutputAttempts=${metrics.ceoOutputAttempts} ` +
          `ceoOutputBlocked=${metrics.ceoOutputBlocked} employeeOutputs=${metrics.employeeOutputs} ` +
          `delegateAnswers=${metrics.delegateAnswers} ` +
          `delegates=[${metrics.delegates.join(',')}] ⇒ A7 ${verdict.pass ? 'PASS' : 'FAIL'}：${verdict.reason}`,
      );
    }

    // ⭐ fix-52 —— 先结算内存快照（任务列表的「进行中 → 完成/失败」）
    settleSnapshot({
      dispatchId,
      ok: report.ok,
      error: report.error,
      queued: report.queued,
      employeeSessionKey: opts.employeeSessionKey,
    });

    // ⭐⭐ CL-3 —— 闸门降级：派工实际失败 ⇒ 交还交付权（理由与判据见 dispatch-gate-degrade.ts）
    maybeRevokeDeliveryGate({ ...opts, dispatchId, report, inflight: _inflight.values() });

    const text = renderDispatchReportText(report);

    // ── ② 实时通道：bus 事件 ─────────────────────────────────────────
    try {
      opts.deps.publish?.(opts.sessionKey, {
        type: DISPATCH_COMPLETED_EVENT_TYPE,
        ...report,
        text,
      });
    } catch (err) {
      console.warn('[dispatch-async] publish failed:', err);
    }

    // ── ③ 持久通道：落进 CEO 会话（重载后仍在）────────────────────────
    try {
      await opts.deps.persist?.(opts.sessionKey, report, text);
    } catch (err) {
      console.warn('[dispatch-async] persist failed:', err);
    }

    try {
      opts.deps.onSettled?.(report);
    } catch (err) {
      console.warn('[dispatch-async] onSettled hook failed:', err);
    }

    console.log(
      `[dispatch-async] dispatch ${dispatchId} settled: ` +
        `${report.ok ? 'OK' : 'FAIL'} · ${report.employeeName || report.employeeId} · ` +
        `${report.durationMs}ms${report.queued ? ' · (queued)' : ''}`,
    );
  })();
  handle.done = done;

  return handle;
}
