/**
 * `extensions/dispatch-task-session.ts` —— 派工的**任务会话**决策（纯函数）。
 *
 * ## 为什么单独成模块（v1.0.33 / fix-53）
 *
 * 两条用户批注（2026-10-31 截图）都落在这里：
 *   ① 「该会话应该放在 clawdao 的应用分组之下」⇒ 任务会话要归属到应用
 *   ② 「每次派工都应该是新会话」⇒ 每单生成一个新的 sessionId
 *
 * ⚠️ `dispatch-to-employee.ts` 已撞 **800 行硬门槛** ⇒ 按仓内纪律**拆分**，
 *   而不是加豁免；顺带让这条规则**可单测**（不必挂一个假 ExtensionAPI）。
 *
 * @module extensions/dispatch-task-session
 */

import { randomUUID } from 'node:crypto';
import { employeeSessionKeyOf } from '../session-identity';

/** 应用归属（`{projectId, projectPath}` 的松散形状）。 */
export interface DispatchProjectBinding {
  projectId?: string;
  projectPath?: string;
}

export interface DispatchTaskSessionPlan {
  /** 本次任务的会话 id（uuid）。 */
  sessionId: string;
  /** 目标员工的任务会话 key（`clawdao:employee:<employeeId>:<sessionId>`）。 */
  employeeSessionKey: string;
  /** 要写进绑定表的应用；`null` = 不写（前端还有 cwd 兜底）。 */
  project: DispatchProjectBinding | null;
  /** 归属判据的来源（诊断用）。 */
  source: 'cwd' | 'source' | null;
}

/**
 * 决定「这一单派工用哪个会话、归到哪个应用」。
 *
 * 判据顺序（谁的证据更硬谁先）：
 *   ① 任务 `cwd` 在绑定表里能反查到应用（用户此前把某个会话归到那个应用时
 *      写过 `{projectId, projectPath}`）—— 这是**任务实际目录**；
 *   ② 否则继承发起会话的绑定 —— 仅当 `cwd` 与它**是同一个目录**
 *      （冲突阶梯把任务挪到了员工常驻应用时，挂到用户的应用下反而错）。
 *
 * @param opts.samePath 路径比较（测试可注入；生产传 `employee-roster.samePath`）
 * @param opts.newId    会话 id 生成器（测试可注入 ⇒ 断言「每次不同」）
 */
export function planDispatchTaskSession(opts: {
  employeeId: string;
  cwd?: string;
  sourceProject?: DispatchProjectBinding | null;
  resolveProjectByPath?: (path: string) => DispatchProjectBinding | null;
  samePath: (a: string, b: string) => boolean;
  newId?: () => string;
}): DispatchTaskSessionPlan {
  const sessionId = (opts.newId ?? randomUUID)();
  const employeeSessionKey = employeeSessionKeyOf(opts.employeeId, sessionId);

  const sourceProject = opts.sourceProject ?? null;
  const byCwd = opts.cwd ? (opts.resolveProjectByPath?.(opts.cwd) ?? null) : null;
  const fromSource =
    sourceProject?.projectPath && opts.cwd && opts.samePath(opts.cwd, sourceProject.projectPath)
      ? sourceProject
      : null;
  const project = byCwd ?? fromSource;

  return {
    sessionId,
    employeeSessionKey,
    project,
    source: byCwd ? 'cwd' : fromSource ? 'source' : null,
  };
}

/**
 * 执行 {@link planDispatchTaskSession} 的**副作用部分**：写应用绑定 + 打日志。
 *
 * `dispatch-to-employee.ts` 已撞 800 行硬门槛 ⇒ 连这段收尾也放这里。
 */
export async function beginDispatchTaskSession(opts: {
  employeeId: string;
  cwd?: string;
  sourceProject?: DispatchProjectBinding | null;
  resolveProjectByPath?: (path: string) => DispatchProjectBinding | null;
  samePath: (a: string, b: string) => boolean;
  bindSessionProject?: (
    sessionKey: string,
    project: DispatchProjectBinding,
  ) => Promise<boolean>;
  newId?: () => string;
}): Promise<DispatchTaskSessionPlan> {
  const plan = planDispatchTaskSession(opts);
  if (plan.project) {
    void opts.bindSessionProject?.(plan.employeeSessionKey, plan.project);
    console.log(
      `[dispatch-to-employee] task session ${plan.employeeSessionKey} → project ` +
        `${plan.project.projectId ?? '-'} (${plan.project.projectPath ?? '-'}, via ${plan.source})`,
    );
  } else {
    console.log(
      `[dispatch-to-employee] task session ${plan.employeeSessionKey}: no project for cwd ${opts.cwd ?? '-'}`,
    );
  }
  return plan;
}
