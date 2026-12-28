/**
 * dispatch-to-employee —— Pi 扩展：注册 `dispatch_to_employee` 工具。
 *
 * ⭐ v1.0.32 / plan 071 —— **把 053 C-7 早就画好、但从未接线的能力接上**。
 *
 * ## 为什么必须在 sidecar
 *
 * Pi 的工具 `execute()` 闭包**过不了 JSON 序列化** ⇒ 前端定义的工具到了
 * 服务端只剩一个 schema，没有实现 ⇒ **LLM 能调的每个工具都必须在这里
 * `pi.registerTool()`**（`extensions/create-employee.ts` 的头注已经写过这条规矩）。
 *
 * 真机取证（2026-10-25）：110 个 CEO 会话、9259 次工具调用，
 * `dispatch_to_employee` = **0**、`create_orchestration` = **0**
 * ⇒ 前端那套派工实现（`services/pi/ceoTools.ts` / `orchestration/ceo-tools.ts`
 * / `extensions/v2Tools.ts`）**全是死代码**（生产零调用点）。
 *
 * ## 三层兜底派工（053 §0.2 的规格，原样实现）
 *
 * ```
 * L1 语义匹配（system_prompt 优先，capabilities 只作次要信号）→ 派给该员工
 * L2 兜底员工（is_fallback=1 AND tool_access='readwrite'）        → 派给兜底员工
 * L3 CEO 亲自执行                                                → 模型自己动手
 * ```
 *
 * L1/L2 的判据在**模型脑子里**（代码观测不到，硬打标签就是自欺），
 * 本模块只负责**执行派工**与**闸门**。
 *
 * ## ⭐ 应用冲突阶梯（用户 2026-10-25 18:49 拍板：**不能阻断任务**）
 *
 * 用户的应用 A 与目标员工的常驻应用 B 冲突时：
 * ```
 * ① 画布上找得到「在 A 上的中转节点」 ⇒ 派给它（请它转派）——不打扰用户
 * ② 画布上当前会话（CEO）就是中转       ⇒ CEO 中转：直接派给目标，在它的常驻应用里做
 * ③ 两者都没有                           ⇒ 问用户：在 A 执行 / 临时编排 / 在 B 执行
 * ```
 * ⛔ 永不：静默改目录 / 因冲突拒绝执行 / 把活交给未获授权的员工。
 *
 * @module server/extensions/dispatch-to-employee
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { randomUUID } from 'crypto';
import { readRoster, type RosterEmployee } from './employee-roster';
// ⭐ v1.0.35 / plan 128 —— 「应用冲突阶梯」已拆成独立模块（800 行硬门槛 ⇒ 拆分而非豁免）。
//   re-export 保持既有 import 面（`fix-71-dispatch-activation.test.ts` 等）不破。
import {
  resolveConflict,
  buildConflictQuestion,
  planDispatchConflict,
  type ConflictResolution,
} from './dispatch-conflict';
export { resolveConflict, buildConflictQuestion };
export type { ConflictResolution };
// ⭐ v1.0.32 / plan 071 —— 本回合的派工状态（供「先派工闸」读取）。
// ⭐⭐ v1.0.33 / fix-42 —— 两个标志：`markDispatchAttempted`（**试过了**）
//   与 `markDispatched`（**成功了**）—— 详见 `dispatch-state.ts` 的对照表。
import { markDispatchAttempted, markDispatched } from './dispatch-state';
// ⭐ A7 判据的度量（用户 2026-10-25 23:04 拍板的新口径）。
// ⭐⭐ fix-43 —— 异步派工 ⇒ 多一个「在途派工」计数（回报未到时 A7 暂缓）。
import { recordDispatchPending } from './dispatch-metrics';
// ⭐⭐⭐ v1.0.33 / fix-43 —— **异步派工 + 回报通道**（不再 await 员工整个回合）。
import { publishQueuedDispatch, failDispatchSnapshot } from './dispatch-async';
// ⭐ v1.0.34 / plan 112 —— 派工成功回话的渲染（纯函数；拆出去是为了不撞 800 行门槛）。
import { renderDispatchSuccessMessage } from './dispatch-message';
// ⭐⭐⭐ v1.0.39 / plan 177 —— **任务身份**（「是不是同一件活」的唯一真值）。
import { taskFingerprint, dispatchTaskText } from './dispatch-task-identity';
// ⭐⭐⭐ v1.0.39 / plan 190 ③a' —— **员工级排队**的实现已搬进 `dispatch-concurrency-host.ts`
//   （本文件只管闸门决策 ⇒ 不再撞 800 行硬门槛）。
// ⭐⭐⭐ v1.0.39 / plan 190 ③d —— **派工墙钟预算**（排队上限 + 过期文案，唯一真值）。
import { readDispatchWallMs, dispatchQueueExpiryReason } from './dispatch-deadline';
// ⭐⭐ v1.0.39 / plan 190 ⑤ —— **网络路径提示**（选错工作目录 ⇒ 当场可见）。
import { composeDispatchNote } from '../network-path';
// ⭐⭐⭐ v1.0.39 / plan 177 —— **真正启动一单**（本文件已撞 800 行硬门槛 ⇒ 拆出去）。
import { launchDispatch } from './dispatch-launch';
// v1.0.32 / plan 070 W5 —— key 形态的常量来源（唯一）：不许硬编码 CEO 的 key 字面量。
import { CEO_OWNER_ID, LEGACY_EMPLOYEE_PREFIX } from '../session-identity';

// ⭐ v1.0.33 / fix-39 —— 工具名搬进 `shared/`：
//   web 侧也要按这个名字数「这轮真派工了几次」（`[ceo-turn]` 日志），
//   两边各写一份字面量 = 「同一份真相源被抄成两份」的经典病（fix-38 同款根因）。
//   ⇒ 唯一真相源在 `shared/dispatch-tool-name.ts`，这里 import + re-export
//   （re-export 保持既有引用面 `dispatch-to-employee.DISPATCH_TO_EMPLOYEE_TOOL_NAME` 不破）。
import { DISPATCH_TO_EMPLOYEE_TOOL_NAME } from '../../shared/dispatch-tool-name';
export { DISPATCH_TO_EMPLOYEE_TOOL_NAME };

// ⭐ fix-52 —— 契约形状搬到 `dispatch-types.ts`（本文件已撞 800 行硬门槛）。
//   re-export 保持既有 import 面（`dispatch-async.ts` 等）不破。
import type {
  DispatchPromptRequest,
  DispatchPromptResponse,
  DispatchSessionContext,
} from './dispatch-types';
export type {
  DispatchPromptRequest,
  DispatchPromptResponse,
  DispatchSessionContext,
} from './dispatch-types';

// ⭐⭐ v1.0.34 / plan 093 —— 依赖契约与「重派取代」各自成文件
//   （本文件撞了仓内 800 行硬门槛 ⇒ **拆分**而不是加豁免）。
import type { DispatchDeps } from './dispatch-deps';
import { supersedeRunningDispatches, originWorkingRoots } from './dispatch-supersede';
// v1.0.37 / plan 147 —— 「员工任务会话 → 归属」的登记（弹窗多投 + 前端逐级定位）。
import { registerAskQuestionOrigin } from './ask-question-origin';
// ⭐⭐ v1.0.39 / plan 190 ③a' —— **并发槽位 + 排队宿主**（进程内状态；本文件只管闸门决策）。
import {
  DEFAULT_MAX_CONCURRENT,
  acquireSlot,
  cancelQueuedDispatch,
  drainQueue,
  enqueueDispatch,
  inflightOf,
  releaseSlot,
  setEmployeeCap,
  __listQueuedDispatches,
  __queueMaxWaitMs,
  __resetDispatchState,
} from './dispatch-concurrency-host';
// v1.0.37 / plan 147 —— 「先取代、再判并发闸门」的准入决策（顺序承重）。
import { planDispatchAdmission } from './dispatch-admission';
// re-export 保持既有 import 面（`pi-runtime.ts` / 各测试）不破。
export type { DispatchDeps };
export { supersedeRunningDispatches };
// ⭐⭐ v1.0.39 / plan 190 ③a' —— 同理：并发常量与测试 seam 仍从这里导出。
export {
  DEFAULT_MAX_CONCURRENT,
  cancelQueuedDispatch,
  __listQueuedDispatches,
  __queueMaxWaitMs,
  __resetDispatchState,
};

/* ------------------------------------------------------------------ 闸门 */

/** 派工超时：真实任务要跑几分钟 ⇒ 2h 兜底（不是 FE 那套 30s）。 */
export const DEFAULT_DISPATCH_TIMEOUT_MS = 2 * 60 * 60 * 1000;

export function defaultMaxConcurrentTasks(e: RosterEmployee): number {
  if (e.maxConcurrentTasks !== null && e.maxConcurrentTasks !== undefined) {
    return Math.max(1, Math.trunc(e.maxConcurrentTasks));
  }
  if (e.isFallback) return DEFAULT_MAX_CONCURRENT.fallback;
  if (e.role === 'director') return DEFAULT_MAX_CONCURRENT.director;
  return DEFAULT_MAX_CONCURRENT.member;
}

/** 目标是否可被派工（状态闸门）。 */
export function isDispatchable(e: RosterEmployee): boolean {
  return e.status !== 'offline' && e.status !== 'frozen';
}

/**
 * ⭐ 解析**调度源**的员工档案（派工闸门要用）。
 *
 * ⚠️⚠️ **为什么不能直接用 ownerId 查**（2026-10-25 审计发现的真 bug）：
 * CEO 会话的 ownerId 是 `'ceo'`（或 per-session 的 `'ceo:<sessionId>'`），
 * 而 `employees` 表里**没有** id='ceo' 的行 —— CEO 的真身是那条
 * `role='director'` 的员工记录（真机：Alex）。
 * ⇒ 直接查 ⇒ `source === undefined` ⇒ `source?.canDelegate === false` **恒不成立**
 * ⇒ **闸门形同虚设**（这正是 052 §D-5 当初指出的问题，一直没真修）。
 *
 * ⇒ 这里显式解析：ownerId 直查 → 查不到且是 CEO ⇒ 取**唯一那条 director**。
 */
export function resolveSourceProfile(
  roster: readonly RosterEmployee[],
  ownerId: string | null | undefined,
): RosterEmployee | undefined {
  if (!ownerId) return undefined;
  const direct = roster.find((e) => e.id === ownerId);
  if (direct) return direct;
  if (ownerId === 'ceo' || ownerId.startsWith('ceo:')) {
    const directors = roster.filter((e) => e.role === 'director');
    if (directors.length === 1) return directors[0];
    return directors[0] ?? roster.find((e) => e.canDelegate === true);
  }
  return undefined;
}

/** 派工许可（源能否派工 + 目标是否可派工）。纯函数 ⇒ 可单测、可做 ABAB 变异。 */
export interface DispatchPermission {
  allowed: boolean;
  code?: 'CANNOT_DELEGATE' | 'TARGET_UNAVAILABLE' | 'DISPATCH_LOOP';
  message?: string;
}

export function checkDispatchPermission(opts: {
  source: RosterEmployee | undefined;
  target: RosterEmployee;
  ownerId: string | null | undefined;
}): DispatchPermission {
  if (!isDispatchable(opts.target)) {
    return {
      allowed: false,
      code: 'TARGET_UNAVAILABLE',
      message: `员工 ${opts.target.name} 当前是 ${opts.target.status}，不可派工`,
    };
  }
  if (opts.source?.canDelegate === false) {
    return {
      allowed: false,
      code: 'CANNOT_DELEGATE',
      message: `调度源「${opts.source.name || opts.source.id}」未开启 canDelegate，无法分发任务`,
    };
  }
  // ⭐⭐ v1.0.33 / fix-38 —— 自派闸门必须比 **source.id**（CEO 的真身），
  //   而不是 `ownerId`。
  //
  // ⚠️⚠️ 旧写法 `opts.target.id === opts.ownerId` **恒不成立**：
  //   CEO 会话的 ownerId 是 `'ceo'`（或 `ceo:<sessionId>`），
  //   而目标员工的 id 是 **uuid**（真机 Alex = `3549661b-…`）
  //   ⇒ 两个字符串永远不相等 ⇒ `DISPATCH_LOOP` 这条闸门**形同虚设**
  //   ⇒ CEO 真机上把任务派给了自己（用户 2026-10-28 截图反馈）。
  //
  // ⭐ `resolveSourceProfile` 已经是「CEO 真身」的**唯一真相源**
  //   （ownerId='ceo' ⇒ 花名册里那条 role='director' 的行 = Alex）
  //   ⇒ 直接复用它，不另起一份判定。
  //
  // 两条判据都留：`ownerId` 命中（员工会话 ownerId == 目标 id）
  // 与 `source.id` 命中（CEO 派给自己）都要拦。
  const isSelfByOwner = !!opts.ownerId && opts.target.id === opts.ownerId;
  const isSelfBySource = !!opts.source && opts.target.id === opts.source.id;
  if (isSelfByOwner || isSelfBySource) {
    return {
      allowed: false,
      code: 'DISPATCH_LOOP',
      message: `不能派给自己（目标「${opts.target.name || opts.target.id}」就是当前会话的负责人）`,
    };
  }
  return { allowed: true };
}

/* ---------------------------------------------------------- 临时编排落库 */

/** 落一条临时编排（复用已在库的 orchestration_* 表，不新建机制）。 */
export function recordTemporaryOrchestration(opts: {
  goalId?: string;
  employee: RosterEmployee;
  task: string;
  sessionProject: string;
}): string {
  const now = Date.now();
  const strategyId = randomUUID();
  const subId = randomUUID();
  try {
    // ⛔ 延迟 require：db.ts → pi-runtime → extensions 的加载顺序不能被这里搅乱。
    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb() as unknown as SqliteLike;
    // ⭐ `orchestration_strategies.goal_id` 有**外键** ⇒ 必须指向一条真实的
    //   `session_goals` 行（否则 insert 直接被 FK 拒绝 ⇒ 临时编排静默不落库）。
    //   ⇒ 没有 goal 就先建一条最小目标行。
    const goalId = opts.goalId && ensureGoalRow(db, opts.goalId, opts.task, now)
      ? opts.goalId
      : ensureTempGoal(db, opts.task, now);
    db.prepare(
      `INSERT INTO orchestration_strategies (id, goal_id, mode, description, status, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      strategyId,
      goalId,
      'serial',
      `临时编排：${opts.employee.name || opts.employee.id} ← ${opts.sessionProject}`,
      'running',
      now,
      now,
    );
    db.prepare(
      `INSERT INTO orchestration_sub_strategies
         (id, strategy_id, parent_id, employee_id, employee_name, mode, task_description,
          input_context, output_context, output_key, expected_output, status, retry_policy,
          retry_count, started_at_ms, completed_at_ms, error_message, timeout_ms, sort_order,
          created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      subId,
      strategyId,
      null,
      opts.employee.id,
      opts.employee.name || opts.employee.id,
      'serial',
      opts.task,
      null,
      null,
      null,
      null,
      'running',
      'none',
      0,
      now,
      null,
      null,
      DEFAULT_DISPATCH_TIMEOUT_MS,
      0,
      now,
      now,
    );
  } catch (err) {
    console.warn('[dispatch-to-employee] temporary orchestration record failed:', err);
  }
  return strategyId;
}

/** `node:sqlite` 的最小结构（只用到 prepare/get/run）。 */
type SqliteLike = {
  prepare: (sql: string) => {
    get: (...p: unknown[]) => unknown;
    run: (...p: unknown[]) => unknown;
  };
};

/**
 * ⭐ 保证 `session_goals` 里有这条 goal（外键要求）。
 *
 * @returns 是否真的存在（存在则不重复建）
 */
function ensureGoalRow(
  db: SqliteLike,
  goalId: string,
  objective: string,
  now: number,
): boolean {
  try {
    const existing = db.prepare('SELECT session_id FROM session_goals WHERE session_id = ?').get(goalId);
    if (existing) return true;
    db.prepare(
      `INSERT INTO session_goals
         (session_id, goal_id, objective, status, token_budget, tokens_used, time_used_seconds, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, 'active', NULL, 0, 0, ?, ?)`,
    ).run(goalId, goalId, objective.slice(0, 4000), now, now);
    return true;
  } catch {
    return false;
  }
}

/** 为一次临时编排建一条最小目标行，返回它的 session_id。 */
function ensureTempGoal(
  db: SqliteLike,
  objective: string,
  now: number,
): string {
  const id = `temp-goal-${randomUUID()}`;
  db.prepare(
    `INSERT INTO session_goals
       (session_id, goal_id, objective, status, token_budget, tokens_used, time_used_seconds, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, 'active', NULL, 0, 0, ?, ?)`,
  ).run(id, id, `临时编排：${objective}`.slice(0, 4000), now, now);
  return id;
}

/* -------------------------------------------------------------- 工具本体 */

function toolResult(text: string, details: Record<string, unknown>, isError = false) {
  return {
    content: [{ type: 'text' as const, text }],
    details,
    isError,
  };
}

function errorResult(code: string, message: string, extra: Record<string, unknown> = {}) {
  return toolResult(
    JSON.stringify({ ok: false, code, error: message, ...extra }),
    { error: true, code, message, ...extra },
    true,
  );
}

export function createDispatchToEmployeeExtension(deps: DispatchDeps) {
  return function dispatchToEmployeeExtension(pi: ExtensionAPI) {
    pi.registerTool({
      name: DISPATCH_TO_EMPLOYEE_TOOL_NAME,
      label: 'Dispatch To Employee',
      description:
        '把一个任务派给组织里的某名员工执行。\n' +
        '⭐ 这是你的**首选动作**：任务能交给别人做时，**第一步就派工**，' +
        '不要先自己扫描/读文件/试做一遍再决定派不派（那样既白干又把员工的活抢了）。\n' +
        '派工时带上完整上下文（用户原话 + 关键约束），员工不必二次询问。\n' +
        '选人依据：先读该员工 system_prompt 的语义（他擅长什么），capabilities 只作次要信号。\n' +
        '⭐⭐ **派工是异步的**：调用后**立刻返回**，不会等他/她干完。\n' +
        '员工完成后，结果会**自动回到这个会话**（你会在会话里看到一条「员工回报」）。\n' +
        '⇒ 所以：**不要**再派一次同一个任务，也**不要**自己写一份同样的交付物；\n' +
        '   先告诉用户「已派给 X，正在执行」，然后结束本回合。\n' +
        '⭐⭐⭐ **不同的活不会互相顶掉**（2026-12-09 起）：你给同一个员工连派几件**不同的**活，' +
        '它们会**并行 / 排队**跑完，谁也不取消谁。\n' +
        '⚠️ 只有**逐字相同的任务**（或你用 `supersedesDispatchIds` 显式点名）才会顶掉旧单 —— ' +
        '所以「同一件活又派了一遍」时，请**先 `list_running_tasks` 看一眼**再决定。\n' +
        '员工常驻的应用与你当前选的应用不一致时，系统会按「编排中转 → 员工常驻应用 → 问你」' +
        '的顺序自动处理，**不会因为冲突把任务停下来**。',
      promptSnippet: 'dispatch_to_employee · 把任务派给指定员工执行',
      parameters: Type.Object({
        employeeId: Type.String({ description: '目标员工的 id（用 list_employees 看花名册）' }),
        task: Type.String({ description: '要派给员工的任务描述（含用户原话与关键约束）' }),
        context: Type.Optional(
          Type.String({ description: '补充上下文：产出要求、验收标准、已知约束' }),
        ),
        supersedesDispatchIds: Type.Optional(
          Type.Array(Type.String(), {
            description:
              '⭐ 显式指定要**顶掉**的旧派工 id（用 list_running_tasks 拿）。' +
              '只在「你确认新活就是那件旧活、且旧活还在跑」时用；不给则只有逐字相同的任务才会顶掉旧单。',
          }),
        ),
      }),
      async execute(toolCallId, params, signal) {
        const p = (params ?? {}) as {
          employeeId?: unknown;
          task?: unknown;
          context?: unknown;
          supersedesDispatchIds?: unknown;
        };
        if (typeof p.employeeId !== 'string' || p.employeeId.trim() === '') {
          return errorResult('INVALID_EMPLOYEE_ID', 'employeeId 必须是非空字符串');
        }
        if (typeof p.task !== 'string' || p.task.trim() === '') {
          return errorResult('INVALID_TASK', 'task 必须是非空字符串');
        }

        // ── 当前会话上下文（cwd = 用户选的应用）────────────────────────
        //
        // ⭐⭐ v1.0.34 / plan 093 —— **用 deps.sessionKey**（per-session
        // 工厂闭包），不再运行时反查「最近活跃会话」。
        const approvalCtx = deps.sessionKey;
        const sessionCtx = deps.getSessionContext(approvalCtx);
        const ownerId = sessionCtx?.ownerId ?? null;
        const dispatchSessionKey =
          sessionCtx?.sessionKey ?? approvalCtx ?? `${LEGACY_EMPLOYEE_PREFIX}${CEO_OWNER_ID}`;
        // ⭐⭐⭐ v1.0.37 / plan 155 —— **这一单的工作目录集合**
        //   （跨会话「重复派工」判据的入参：同员工 + 同目录 ⇒ 才是同一件活的遗留）。
        const originPaths = originWorkingRoots(sessionCtx);

        // ⭐⭐⭐ fix-42 —— **尝试过派工**（工具被调用就置位，**不等成功**）。
        //
        // ⚠️⚠️⚠️ **为什么必须在最前面**（真机死循环，2026-10-29 10:00~10:22）：
        // 「先派工闸」的放行判据是「**尝试过**派工」⇒ 只要 CEO 调了这个工具，
        // 闸门就**不许**再把它拦下来 ⇒ CEO 不会被逼进「拦 → 派 → 失败 → 再被拦」
        // 的无限循环。
        //
        // ⚠️ 为什么放在**任何检查之前**（连「员工不存在」「不能派给自己」这种
        // 拒绝也算「试过了」）：否则 CEO 每次都派同一个目标、每次都被同一个
        // 检查拒掉 ⇒ 闸门又把它拦回去 ⇒ **死循环**。
        markDispatchAttempted(dispatchSessionKey);

        const roster = readRoster();
        const employeeId = p.employeeId.trim();
        const target =
          roster.find((e) => e.id === employeeId) ??
          roster.find((e) => e.name === employeeId);
        if (!target) {
          return errorResult(
            'UNKNOWN_EMPLOYEE',
            `组织里没有 id 为 ${employeeId} 的员工；先用 list_employees 看花名册`,
          );
        }

        // ── 闸门 1~3（状态 / 源能否派工 / 自派）──────────────────────────
        //   ⭐ 源档案走 `resolveSourceProfile`（CEO 的真身是 employees 表里
        //     那条 director 行 ⇒ 否则 can_delegate 闸门恒不成立）。
        // ⭐ 任务正文**先取成局部常量**（下面要塞进闭包里；TS 对属性收窄
        //   不会跨过函数调用保留 ⇒ 闭包里 `p.task` 会退化成 `unknown`）。
        const taskInput = p.task;
        const contextInput = typeof p.context === 'string' ? p.context : '';
        // ⭐⭐⭐ v1.0.39 / plan 177 —— CEO **显式指定**要顶掉的旧单 id。
        const supersedesDispatchIds = Array.isArray(p.supersedesDispatchIds)
          ? p.supersedesDispatchIds.filter(
              (id): id is string => typeof id === 'string' && id.trim() !== '',
            )
          : [];
        // ⭐⭐⭐ v1.0.39 / plan 177 —— **这一单的任务指纹**（「是不是同一件活」的唯一判据）。
        //
        // ⚠️ 含 `context`：上下文不同 ⇒ 交付要求不同 ⇒ 是**不同的活** ⇒ 不互相顶掉。
        const fingerprint = taskFingerprint(
          dispatchTaskText(taskInput.trim(), contextInput.trim()),
        );
        const source = resolveSourceProfile(roster, ownerId);
        const permission = checkDispatchPermission({ source, target, ownerId });
        if (!permission.allowed) {
          return errorResult(permission.code ?? 'DISPATCH_FORBIDDEN', permission.message ?? '不允许派工');
        }

        // ── ⭐⭐⭐ v1.0.37 / plan 147 —— **准入决策**（取代 → 冲突阶梯 → 并发闸门）──
        //
        // 「重派 ⇒ 停上一单」（plan 093 的原诉求）若排在后面，就**等不到**：
        //   ① 并发闸门：满员时要么**排队等 2 小时**、要么直接拒
        //      （`CONCURRENCY_LIMIT_REACHED`）⇒ 取代那一行根本走不到；
        //   ② 应用冲突阶梯：可能要**弹窗问用户** ⇒ 等 60s。
        //
        // ⚠️ 真机 2026-11-24（会话 `ceo-1795474022316-3`）：06:57:31 的重派
        //   **没有**停掉 06:48:02 那一单 ⇒ 两个员工会话**并行**发布同一个
        //   版本（87 秒重叠）⇒ notes 被两个写入者互相覆盖（员工自己都发现了）。
        //
        // ⇒ 整段封进 `planDispatchAdmission`（顺序由**函数**保证，不是靠代码位置）。
        const admission = await planDispatchAdmission({
          cap: defaultMaxConcurrentTasks(target),
          // ⭐⭐⭐ plan 177 —— 默认**排队**（不拒任务）；只有员工被显式关掉扩容才拒绝。
          canQueue: target.canRequestScaling !== false,
          inflightOf: () => inflightOf(target.id),
          // ⭐⭐⭐ 承重：取代 + 冲突阶梯都在这里 ⇒ 闸门读到的在途数**已扣减**。
          resolve: async () => {
            // ① 取代**原始目标**（先停旧单 ⇒ 弹窗问用户的那 60 秒里它已经停了）
            const supersededForTarget = await supersedeRunningDispatches(
              target.id,
              {
                cancelActivePrompt: deps.cancelActivePrompt,
                listActiveDispatches: deps.listActiveDispatches,
                supersedeDispatch: deps.supersedeDispatch,
                isSessionBusy: deps.isSessionBusy,
                releaseSlot,
                cancelQueued: cancelQueuedDispatch,
              },
              {
                originSessionKey: dispatchSessionKey,
                originPaths,
                // ⭐⭐⭐ plan 177 —— **只有同一件活**（指纹相同 / CEO 显式点名）才顶掉旧单。
                taskFingerprint: fingerprint,
                supersedesDispatchIds,
              },
            );

            // ② 应用冲突阶梯（**绝不阻断**）—— 执行搬进 `dispatch-conflict.ts`
            //    （800 行硬门槛 ⇒ 拆分而非豁免）。
            const task = taskInput.trim();
            const contextText = contextInput.trim();
            const conflictPlan = await planDispatchConflict({
              sessionCwd: sessionCtx?.cwd,
              target,
              roster,
              ownerId,
              task,
              askUser: deps.askUser,
              toolCallId,
              ownerSessionKey: sessionCtx?.sessionKey ?? `${LEGACY_EMPLOYEE_PREFIX}${CEO_OWNER_ID}`,
              signal,
              recordTemporaryOrchestration,
            });
            const effectiveTarget = conflictPlan.effectiveTarget;
            const cwd = conflictPlan.cwd;
            // ⭐⭐ v1.0.39 / plan 190 ⑤ —— **网络盘当场提醒**（派工落在网络盘上 ⇒
            //   命令慢几十倍 ⇒ CEO 与员工都要**在做之前**就知道）。
            //
            // ⚠️ 拼装走 `composeDispatchNote`（纯函数 ⇒ 可行为级断言）。
            const note = composeDispatchNote(conflictPlan.note, cwd);

            // ③ 阶梯把活改派给「当前应用里的中转节点」⇒ 那个员工身上也可能
            //    挂着本会话的旧单 ⇒ 一并停掉，否则一样会两单并行。
            const supersededForEffective =
              effectiveTarget.id === target.id
                ? supersededForTarget
                : await supersedeRunningDispatches(
                    effectiveTarget.id,
                    {
                      cancelActivePrompt: deps.cancelActivePrompt,
                      listActiveDispatches: deps.listActiveDispatches,
                      supersedeDispatch: deps.supersedeDispatch,
                      isSessionBusy: deps.isSessionBusy,
                      releaseSlot,
                      cancelQueued: cancelQueuedDispatch,
                    },
                    {
                      originSessionKey: dispatchSessionKey,
                      originPaths,
                      taskFingerprint: fingerprint,
                      supersedesDispatchIds,
                    },
                  );

            return {
              task,
              contextText,
              effectiveTarget,
              cwd,
              note,
              superseded:
                effectiveTarget.id === target.id
                  ? supersededForTarget
                  : [...supersededForTarget, ...supersededForEffective],
            };
          },
          pickSuperseded: (r) => r.superseded,
        });

        const { effectiveTarget, cwd, note, task, contextText } = admission.resolved;
        const superseded = admission.superseded;

        // ⭐⭐⭐ plan 177 —— 满员**不拒任务**：只有员工被显式关掉扩容才拒绝。
        if (!admission.admitted && admission.reason === 'CONCURRENCY_LIMIT_REACHED') {
          return errorResult(
            'CONCURRENCY_LIMIT_REACHED',
            `员工 ${target.name} 的并发上限是 ${admission.maxConcurrentTasks ?? defaultMaxConcurrentTasks(target)}，当前已满，且该员工被显式关闭了扩容（可稍后再派，或调整该员工的并发上限）`,
            { maxConcurrentTasks: admission.maxConcurrentTasks },
          );
        }

        // ── 执行（**异步**；满员则**排队**）──────────────────────────────
        //
        // ⭐⭐⭐ fix-43 —— **不再 `await` 员工整个回合**。
        //
        // ⚠️ 真机取证（2026-10-29 10:01~10:22）：旧实现同步 await ⇒
        //   CEO 回合被 Lisa 的回合占死**整整 20 分钟** ⇒ CEO 一个字都
        //   说不出来、什么都做不了 ⇒ 用户只能按停止。
        //
        // ⇒ 现在：派工**立刻返回**（带一个可追踪的 `dispatchId`），
        //   员工的完成结果经**回报通道**回到 CEO 会话。
        //
        // ⚠️ **不再透传上游 signal**：这是异步派工与 fix-42 同步派工的
        //   **本质差别** —— CEO 回合结束**不该**杀死员工的活
        //   （那正是异步的意义）。用户点「停止」停的是 CEO 那个会话；
        //   员工的活跑完仍会回报。
        //
        // ⭐⭐⭐ v1.0.39 / plan 177 —— 满员 ⇒ **入队并立刻返回**（不阻塞 CEO 回合、
        //   不拒任务）；有单结算时 `drainQueue` 把排队的启动掉。
        const dispatchId = randomUUID();
        setEmployeeCap(effectiveTarget.id, defaultMaxConcurrentTasks(effectiveTarget));

        // ⭐ 交付权在**派工受理时**就交出去 ⇒ CEO 在等待期间不许自己再产一份
        //   （「产出收权闸」判据用 `dispatched`）。
        markDispatched(dispatchSessionKey);
        // ⭐ A7 度量：派工**在途**（回报未到时 A7 暂缓）。
        recordDispatchPending(dispatchSessionKey);

        /**
         * 真正启动这一单（**同步占槽** ⇒ 队列契约：下一次 `inflightOf()` 读得到）。
         */
        const launch = (): void => {
          acquireSlot(effectiveTarget.id, dispatchId);
          void (async () => {
            try {
              await launchDispatch({
                dispatchId,
                sessionKey: dispatchSessionKey,
                effectiveTarget,
                task,
                contextText,
                ...(cwd ? { cwd } : {}),
                sourceProject: sessionCtx?.project ?? null,
                sourceModel: sessionCtx?.model ?? null,
                director: roster.find((e) => e.role === 'director') ?? null,
                taskFingerprint: fingerprint,
                deps: {
                  promptEmployee: deps.promptEmployee,
                  ...(deps.resolveProjectByPath
                    ? { resolveProjectByPath: deps.resolveProjectByPath }
                    : {}),
                  ...(deps.bindSessionProject
                    ? { bindSessionProject: deps.bindSessionProject }
                    : {}),
                },
                // ⭐ 槽位在**整个后台回合**结束时才释放（按 dispatchId ⇒ 幂等），
                //   释放后立刻把该员工排队的下一单启动掉。
                onSettled: (report) => {
                  releaseSlot(effectiveTarget.id, report.dispatchId);
                  drainQueue(effectiveTarget.id);
                },
              });
            } catch (err) {
              releaseSlot(effectiveTarget.id, dispatchId);
              failDispatchSnapshot(
                dispatchId,
                `派工启动失败：${err instanceof Error ? err.message : String(err)}`,
              );
              console.warn('[dispatch-to-employee] launch failed:', err);
              drainQueue(effectiveTarget.id);
            }
          })();
        };

        const queued = !admission.admitted;
        let queuePosition = 0;
        if (queued) {
          // ⭐ 先登记排队快照（任务列表立刻可见 / cancel_running_task 能停），
          //   再入队。
          publishQueuedDispatch({
            dispatchId,
            sessionKey: dispatchSessionKey,
            employeeId: effectiveTarget.id,
            employeeName: effectiveTarget.name,
            taskTitle:
              task
                .split('\n')
                .map((line) => line.trim())
                .find((line) => line.length > 0)
                ?.slice(0, 80) ?? '',
            taskPreview: task.replace(/\s+/g, ' ').trim().slice(0, 500),
            taskFingerprint: fingerprint,
            ...(cwd ? { cwd } : {}),
          });
          queuePosition = enqueueDispatch({
            dispatchId,
            employeeId: effectiveTarget.id,
            launch,
            // ⭐⭐⭐ plan 190 ③d —— 排太久没启动 ⇒ **如实结算为失败**（不静默消失）。
            onExpire: () => {
              const wallMs = readDispatchWallMs();
              failDispatchSnapshot(dispatchId, dispatchQueueExpiryReason(wallMs));
            },
          });
          console.log(
            `[dispatch-to-employee] 员工 ${effectiveTarget.name} 并发已满 ⇒ 派工 ${dispatchId} 排队第 ${queuePosition} 位`,
          );
        } else {
          launch();
        }

        return toolResult(
          JSON.stringify({
            ok: true,
            dispatched: true,
            queued,
            ...(queued ? { queuePosition } : {}),
            dispatchId,
            employeeId: effectiveTarget.id,
            employeeName: effectiveTarget.name,
            cwd: cwd ?? null,
            // ⭐ v1.0.34 / plan 112 —— **派工起始时刻**。
            //   CEO 判断「员工还活着吗」需要这个事实（而不是去查文件系统）。
            startedAt: new Date().toISOString(),
            note: note || null,
            reply: '',
            // ⭐⭐ v1.0.34 / plan 093 —— 如实告诉模型「上一单被停了」，
            // 不然它会以为两单在跑（真机：用户看到的就是这个）。
            supersededDispatches: superseded.map((s) => ({
              dispatchId: s.dispatchId,
              taskTitle: s.taskTitle ?? null,
            })),
            // ⭐ v1.0.34 / plan 112 —— 文案渲染拆进独立纯函数
            //   （`dispatch-to-employee.ts` 撞了 800 行硬门槛 ⇒ 拆分而非豁免）。
            //   ⭐⭐ 这段文案是**行为**（CEO 拿到什么就照着做）⇒ 拆出来后
            //   **可以行为级断言**，不必再靠「源码里有没有这句话」的文本守卫。
            message: renderDispatchSuccessMessage({
              employeeName: effectiveTarget.name,
              employeeId: effectiveTarget.id,
              superseded,
              startedAt: new Date().toISOString(),
              queued,
            }),
          }),
          {
            dispatched: true,
            queued,
            dispatchId,
            employeeId: effectiveTarget.id,
            cwd: cwd ?? null,
            note: note || null,
          },
        );
      },
    });
  };
}

export default createDispatchToEmployeeExtension;
