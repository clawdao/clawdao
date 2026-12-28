/**
 * `extensions/dispatch-control.ts` —— v1.0.37 / plan 156：**CEO 能查得到、也停得掉**在途派工。
 *
 * ## 用户诉求（2026-11-27 原话）
 *
 * > 「有没有可能，CEO 判断是否重复，毕竟刚提交了一次，这次有提交了大部分相同的内容，
 * > 它应该根据记忆做出判断，然后**先去查找之前的派工**，或者**弹窗提醒用户**，
 * > 是否要继续发送，还是要**终止前面的会话**等，这总可以做到吧？」
 *
 * ⭐ 这句话点出了**两个真实缺失的能力**（都不在仓里）：
 *
 * | 能力 | 现状 | 本模块提供 |
 * |---|---|---|
 * | 「**先去查找之前的派工**」 | ❌ CEO **没有任何工具**能看在途派工 | `list_running_tasks` |
 * | 「**终止前面的会话**」 | ❌ `cancelActivePrompt` 只在内部（取代路径）可达 | `cancel_running_task` |
 *
 * ## 为什么必须给 CEO 这两个工具（而不是只靠机制）
 *
 * plan 155 的机制判据是**确定性**的（同员工 + 同目录 + 旧会话已闲）⇒ 覆盖不全：
 * - 同一件活但**目录不同**（员工常驻应用 ≠ 用户当前应用）⇒ 判据不命中；
 * - 旧会话**还在跑**（用户同时在两个会话里指挥）⇒ 判据故意不命中。
 *
 * ⇒ 这两种情况下**只有 CEO 能判断**（它手里有对话历史、有语义）
 *   ⇒ 机制负责**兜底**，CEO 负责**补齐** ⇒ 两条路并存，不是二选一。
 *
 * ## 取消的**归因**必须「不唤醒 CEO」
 *
 * ⚠️ 若取消产生的回报**不带** `superseded` 标记 ⇒ 前端会把它登记成「待唤醒」
 *   ⇒ **唤醒那个会话的 CEO** ⇒ 它收到「失败 ⇒ 判断是重派还是自己接手」
 *   ⇒ **很可能再派一次** ⇒ 自激循环（真机 2026-11-23 出现过连派三次）。
 *
 * ⇒ 取消**复用** `supersedeDispatchSnapshot`（登记「被取代」）
 *   ⇒ 回报带 `superseded` ⇒ 前端**不唤醒** ⇒ 不重派 ⇒ 单一归属。
 *   只是**文案**不同（「被 CEO 取消」而不是「被新派工取代」）。
 *
 * @module server/extensions/dispatch-control
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from '@sinclair/typebox';

import {
  CANCELLED_BY_CEO_ERROR,
  CANCELLED_BY_CEO_REASON,
} from './dispatch-async';

/** 列出在途派工的工具名。 */
export const LIST_RUNNING_TASKS_TOOL_NAME = 'list_running_tasks';
/** 取消在途派工的工具名。 */
export const CANCEL_RUNNING_TASK_TOOL_NAME = 'cancel_running_task';

/** 一条在途派工（CEO 看到的最小形状）。 */
export interface DispatchControlEntry {
  dispatchId: string;
  sessionKey?: string;
  employeeId: string;
  employeeName?: string;
  employeeSessionKey?: string;
  status: string;
  taskTitle?: string;
  taskPreview?: string;
  projectPath?: string;
  cwd?: string;
  startedAt?: string;
}

/** 本模块需要的依赖（全部可注入 ⇒ 单测可覆盖）。 */
export interface DispatchControlDeps {
  /** 当前在途 + 最近完成的派工快照。 */
  listActiveDispatches?: () => DispatchControlEntry[];
  /** 把一条派工标记为「被取代 / 被取消」（⇒ 回报不唤醒 CEO）。 */
  supersedeDispatch?: (dispatchId: string, supersededBy: string, opts?: { error?: string; reason?: string }) => void;
  /** 终止某个员工会话上正在跑的回合。 */
  cancelActivePrompt?: (sessionKey: string, reason?: string) => Promise<boolean>;
  /**
   * ⭐⭐⭐ v1.0.39 / plan 177 —— 取消一个**还在排队**（没启动）的单。
   *
   * 排队中的单没有活跃回合、也还没有员工会话 ⇒ `cancelActivePrompt` 无能为力
   * ⇒ 必须从队列里摘掉（否则它会在有空位时被启动）。
   */
  cancelQueued?: (dispatchId: string) => boolean;
}

/**
 * ⭐ 纯函数：**在途**（还在跑的）派工。
 *
 * ⚠️ 只列 `running` / `queued` ⇒ 「之前派过但已经做完的」不在列表里
 *   ⇒ CEO 不会被历史噪音干扰。
 */
export function listInflightDispatches(
  dispatches: DispatchControlEntry[],
  opts: { employeeId?: string } = {},
): DispatchControlEntry[] {
  return dispatches.filter(
    (d) =>
      (d.status === 'running' || d.status === 'queued') &&
      (!opts.employeeId || d.employeeId === opts.employeeId),
  );
}

/** 工具返回的统一形状。 */
function toolResult(text: string, details: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text }], details };
}

/**
 * ⭐⭐⭐ v1.0.37 / plan 156 —— **派工控制工具**（`list_running_tasks` + `cancel_running_task`）。
 *
 * ⚠️ **per-session 工厂**：Pi 的工具 `execute()` 闭包过不了 JSON 序列化
 *   ⇒ 必须在 sidecar 注册（与 `dispatch_to_employee` 同理）。
 */
export function createDispatchControlExtension(deps: DispatchControlDeps) {
  return function dispatchControlExtension(pi: ExtensionAPI) {
    // ── ① list_running_tasks ────────────────────────────────────────────────
    pi.registerTool({
      name: LIST_RUNNING_TASKS_TOOL_NAME,
      label: 'List Dispatches',
      description:
        '列出**当前还在跑**的派工（谁、在哪片目录、干的什么、什么时候开始的）。\n' +
        '⭐ **什么时候用**：你在**记得**之前派过同一件事给同一个员工时 —— ' +
        '先查一下，看那个员工身上是不是**还有一单在跑**。\n' +
        '⛔ **不要**用它查「员工干完没有」—— 回报会自动回来把你叫醒（那才是进度的事实来源）。\n' +
        '⚠️ 返回的 `taskPreview` 是那单的任务正文片段 ⇒ 拿它和**你现在要派的事**对照，' +
        '才能判断「是不是同一件活」。',
      promptSnippet: 'list_running_tasks · 查当前还在跑的派工',
      parameters: Type.Object({
        employeeId: Type.Optional(
          Type.String({ description: '只看某个员工的在途派工；不给则看全部' }),
        ),
      }),
      async execute(_toolCallId, params) {
        const p = (params ?? {}) as { employeeId?: unknown };
        const employeeId = typeof p.employeeId === 'string' ? p.employeeId.trim() : undefined;
        const all = deps.listActiveDispatches?.() ?? [];
        const inflight = listInflightDispatches(all, employeeId ? { employeeId } : {});
        return toolResult(
          JSON.stringify({
            ok: true,
            count: inflight.length,
            dispatches: inflight.map((d) => ({
              dispatchId: d.dispatchId,
              employeeId: d.employeeId,
              employeeName: d.employeeName ?? null,
              projectPath: d.projectPath ?? d.cwd ?? null,
              taskTitle: d.taskTitle ?? null,
              taskPreview: d.taskPreview ?? null,
              startedAt: d.startedAt ?? null,
              originSessionKey: d.sessionKey ?? null,
            })),
          }),
          { count: inflight.length },
        );
      },
    });

    // ── ② cancel_running_task ────────────────────────────────────────────────
    pi.registerTool({
      name: CANCEL_RUNNING_TASK_TOOL_NAME,
      label: 'Cancel Dispatch',
      description:
        '**终止一单还在跑的派工**（员工那个会话会被停下），并如实标记为「已被 CEO 取消」。\n' +
        '⭐ **什么时候用**：你刚派完（或正要派）就发现**同一件活已经有人在做了** —— ' +
        '用 `list_running_tasks` 拿到那个 `dispatchId`，再调本工具停掉它，避免两个人抢同一份文件。\n' +
        '⛔ **不要**用它停「正常的失败单」或「用户已经知道的活」—— 只停**重复**的那一单。\n' +
        '⚠️ 停掉之后**不会**把你叫醒（这是预期结果，不是失败）⇒ 不用再重派一次。\n' +
        '⭐ 不确定用户要不要停 ⇒ 先用 `ask_user_question` 问用户。',
      promptSnippet: 'cancel_running_task · 终止一单还在跑的派工（重复活时用）',
      parameters: Type.Object({
        dispatchId: Type.String({ description: '要终止的派工 id（用 list_running_tasks 拿）' }),
        reason: Type.Optional(
          Type.String({ description: '终止原因（会如实写进回报，供 CEO 与用户判断）' }),
        ),
      }),
      async execute(_toolCallId, params) {
        const p = (params ?? {}) as { dispatchId?: unknown; reason?: unknown };
        const dispatchId = typeof p.dispatchId === 'string' ? p.dispatchId.trim() : '';
        if (!dispatchId) {
          return toolResult(
            JSON.stringify({ ok: false, code: 'INVALID_DISPATCH_ID', error: 'dispatchId 必须是非空字符串' }),
            { error: true },
          );
        }
        const reason =
          typeof p.reason === 'string' && p.reason.trim() !== ''
            ? p.reason.trim()
            : CANCELLED_BY_CEO_REASON;

        const all = deps.listActiveDispatches?.() ?? [];
        const inflight = listInflightDispatches(all);
        const target = inflight.find((d) => d.dispatchId === dispatchId);
        if (!target) {
          // ⭐ 如实报错 + **把还在跑的都列出来** ⇒ CEO 能自己纠正（而不是反复试）。
          return toolResult(
            JSON.stringify({
              ok: false,
              code: 'DISPATCH_NOT_INFLIGHT',
              error: `没有这一单在跑：${dispatchId}`,
              inflight: inflight.map((d) => ({
                dispatchId: d.dispatchId,
                employeeName: d.employeeName ?? null,
                taskTitle: d.taskTitle ?? null,
                startedAt: d.startedAt ?? null,
              })),
            }),
            { error: true, code: 'DISPATCH_NOT_INFLIGHT' },
          );
        }
        // ⭐⭐⭐ plan 177 —— 排队中的单**还没有员工会话**（会话在真正启动时才建）
        //   ⇒ 不能用「没有 sessionKey」把它挡在门外，否则 CEO 取消不掉排队单。
        const isQueued = target.status === 'queued';
        if (!isQueued && !target.employeeSessionKey) {
          return toolResult(
            JSON.stringify({
              ok: false,
              code: 'DISPATCH_HAS_NO_SESSION',
              error: `这一单没有员工会话 key ⇒ 无从终止：${dispatchId}`,
            }),
            { error: true, code: 'DISPATCH_HAS_NO_SESSION' },
          );
        }

        // ⭐⭐⭐ **先登记「被取消」，再终止**（回报是**异步**生成的 ⇒ 顺序是承重的）。
        deps.supersedeDispatch?.(dispatchId, 'cancelled-by-ceo', {
          error: CANCELLED_BY_CEO_ERROR,
          reason,
        });
        const stopped = isQueued
          ? (deps.cancelQueued?.(dispatchId) ?? false)
          : await deps.cancelActivePrompt?.(target.employeeSessionKey as string, reason);
        return toolResult(
          JSON.stringify({
            ok: true,
            cancelled: stopped === true,
            dispatchId,
            employeeId: target.employeeId,
            employeeName: target.employeeName ?? null,
            taskTitle: target.taskTitle ?? null,
            reason,
            note:
              '已终止这一单，并把它的回报标记成「已被 CEO 取消」⇒ ' +
              '**不会**把你叫醒 ⇒ 不用重派（这是预期结果，不是失败）。',
          }),
          { cancelled: stopped === true, dispatchId },
        );
      },
    });
  };
}

export default createDispatchControlExtension;
