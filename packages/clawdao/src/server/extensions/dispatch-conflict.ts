/**
 * `extensions/dispatch-conflict.ts` —— **应用冲突阶梯**（纯函数）。
 *
 * ⭐ v1.0.35 / plan 128 —— 从 `dispatch-to-employee.ts` **拆出来**的。
 *
 * ## 为什么拆
 *
 * `dispatch-to-employee.ts` 撞了仓内 **800 行硬门槛**（CI 硬阻断）。
 * 本仓纪律是「**拆分而非豁免**」（plan 093 的做法）⇒ 把「冲突阶梯」
 * 这块**纯逻辑**挪进独立文件。
 *
 * ⭐ 顺带的好处：这段判据是**行为**（派到谁、在哪执行）⇒
 * 拆成纯函数后**可以行为级断言**，不必再靠「源码里有没有这句话」的文本守卫。
 *
 * ## 行为一字不变（**纯搬迁**）
 *
 * 本模块的代码从 `dispatch-to-employee.ts` **原样搬过来**（含注释）⇒
 * 行为**逐字不变**；`dispatch-to-employee.ts` 继续 re-export，
 * 保持既有 import 面（`fix-71-dispatch-activation.test.ts` 等）不破。
 *
 * @module extensions/dispatch-conflict
 */

import {
  readCanvasGraph,
  findRelayEmployee,
  homeProjectOf,
  samePath,
  type RosterEmployee,
  type CanvasGraph,
} from './employee-roster';
import { askUserQuestion, type AskUserQuestionArgs, type AnswerPayload } from './ask-user-question';

/* ------------------------------------------------------- 冲突阶梯（纯函数） */

export type ConflictResolution =
  | { kind: 'direct'; cwd: string | undefined }
  | { kind: 'relay'; relay: RosterEmployee; cwd: string | undefined }
  | { kind: 'ask'; sessionProject: string; homeProject: string };

/**
 * 冲突阶梯的**判据**（纯函数，便于单测与 ABAB 变异）。
 *
 * - `sessionProject` = 用户选的应用（会话 cwd）
 * - `homeProject`    = 目标员工的常驻应用
 */
export function resolveConflict(opts: {
  sessionCwd: string | undefined;
  target: RosterEmployee;
  roster: readonly RosterEmployee[];
  ownerId: string | null;
  /** ⭐ 注入画布（测试用）；不给则读库。 */
  graph?: CanvasGraph;
}): ConflictResolution {
  const home = homeProjectOf(opts.target)?.path;
  const session = opts.sessionCwd;
  if (!home || !session || samePath(session, home)) {
    return { kind: 'direct', cwd: session ?? home };
  }
  const graph = opts.graph ?? readCanvasGraph();
  const relay = findRelayEmployee(
    opts.roster,
    opts.target.id,
    session,
    graph,
    opts.ownerId ? [opts.ownerId] : [],
  );
  if (relay) return { kind: 'relay', relay, cwd: session };
  // ② 当前会话（CEO）自己就是画布上的中转 ⇒ CEO 中转，不打扰用户。
  if (opts.ownerId) {
    const ownerNode = graph.nodeByEmployee.get(opts.ownerId);
    const targetNode = graph.nodeByEmployee.get(opts.target.id);
    if (ownerNode && targetNode) {
      const ownerReachesTarget = graph.edges.some(
        (e) => e.sourceId === ownerNode && e.targetId === targetNode,
      );
      if (ownerReachesTarget) {
        return { kind: 'relay', relay: opts.roster.find((e) => e.id === opts.ownerId)!, cwd: home };
      }
    }
  }
  return { kind: 'ask', sessionProject: session, homeProject: home };
}

/**
 * 派工冲突时的三个选项（② 征询用户）。
 *
 * ⭐ 默认选项 = 「在员工的常驻应用里做」（选项 c）：
 * 用户不说话时**任务不中断**，而且是在员工**自己的地盘**上做（最安全）。
 */
export function buildConflictQuestion(
  target: RosterEmployee,
  sessionProject: string,
  homeProject: string,
): AskUserQuestionArgs {
  const who = target.roleTitle?.trim() || target.name || target.id;
  return {
    question:
      `「${who}」常驻的应用是「${homeProject}」，而你当前选的是「${sessionProject}」。` +
      `要怎么执行？`,
    header: '派工冲突',
    options: [
      {
        label: `在「${homeProject}」执行`,
        description: '由这位员工在常驻应用里做（默认选项，任务不中断）',
        recommended: true,
      },
      {
        label: `就按「${sessionProject}」做`,
        description: '授权这位员工在当前应用里执行（你明确授权后才越界）',
      },
      {
        label: '临时编排',
        description: '当场建一条委派链再执行（会留一条编排记录）',
      },
    ],
    timeoutMs: 60_000,
  };
}

/* -------------------------------------------------- 冲突阶梯（执行，含副作用） */

/**
 * ⭐⭐⭐ v1.0.37 / plan 147 —— **冲突阶梯的执行**（三个分支）。
 *
 * ## 为什么从 `dispatch-to-employee.ts` 搬出来
 *
 * 那个文件撞 **800 行硬门槛**（CI 硬阻断）⇒ 按仓内纪律**拆分**
 * （而不是加豁免）；顺带让这段**可单测**。
 *
 * ## 语义（**绝不阻断**派工）
 *
 * - `relay` ⇒ 目标常驻别的应用 ⇒ 改派给「当前应用里的中转节点」；
 * - `ask`   ⇒ **问用户**（在用户当前应用跑 / 临时编排 / 在员工常驻应用跑），
 *   问不到（超时 / 取消 / 抛错）⇒ **默认在员工常驻应用跑，任务不中断**；
 * - `direct`⇒ 直接在会话当前应用跑。
 */
export interface DispatchConflictPlan {
  /** 真正执行这一单的员工（`relay` 时可能是另一个员工）。 */
  effectiveTarget: RosterEmployee;
  /** 这一单的工作目录。 */
  cwd: string | undefined;
  /** 如实告诉 CEO 的说明（会进派工回报）。 */
  note: string;
}

export async function planDispatchConflict(opts: {
  sessionCwd: string | undefined;
  target: RosterEmployee;
  roster: readonly RosterEmployee[];
  ownerId: string | null;
  /** 任务正文（建临时编排记录时要用）。 */
  task: string;
  /** 问用户（复用 `ask_user_question` 的同一套实现）。 */
  askUser?: (
    args: AskUserQuestionArgs,
    opts: { toolCallId: string; sessionKey: string; signal?: AbortSignal },
  ) => Promise<AnswerPayload>;
  /** 问询时的 toolCallId（保证幂等键稳定）。 */
  toolCallId: string;
  /** 问询发到哪个会话（= 发起派工的 CEO 会话）。 */
  ownerSessionKey: string;
  signal?: AbortSignal;
  /** 建「临时编排」记录（注入 ⇒ 本模块不依赖 goals 模块）。 */
  recordTemporaryOrchestration?: (o: {
    goalId: string;
    employee: RosterEmployee;
    task: string;
    sessionProject: string;
  }) => void;
}): Promise<DispatchConflictPlan> {
  const conflict = resolveConflict({
    sessionCwd: opts.sessionCwd,
    target: opts.target,
    roster: opts.roster,
    ownerId: opts.ownerId,
  });

  if (conflict.kind === 'relay') {
    if (conflict.relay.id === opts.target.id) {
      // ② CEO 中转：目标自己在常驻应用里做（当前会话就是中转节点）。
      return {
        effectiveTarget: opts.target,
        cwd: conflict.cwd,
        note:
          `该员工常驻「${homeProjectOf(opts.target)?.name ?? homeProjectOf(opts.target)?.path ?? '未知应用'}」` +
          `，本次在其常驻应用执行（你选的是「${opts.sessionCwd}」）。`,
      };
    }
    // ① 画布上「在当前应用里的中转节点」⇒ 派给它，请它转派。
    return {
      effectiveTarget: conflict.relay,
      cwd: conflict.cwd,
      note:
        `原目标「${opts.target.name || opts.target.id}」常驻另一个应用，` +
        `已按组织编排转派给「${conflict.relay.name || conflict.relay.id}」` +
        `（它在当前应用里）代为执行，请它再转派给原目标。`,
    };
  }

  if (conflict.kind === 'ask') {
    const question = buildConflictQuestion(
      opts.target,
      conflict.sessionProject,
      conflict.homeProject,
    );
    let answer: AnswerPayload;
    try {
      const ask = opts.askUser ?? askUserQuestion;
      answer = await ask(question, {
        toolCallId: `${opts.toolCallId}-conflict`,
        sessionKey: opts.ownerSessionKey,
        signal: opts.signal,
      });
    } catch (err) {
      console.warn('[dispatch-conflict] ask user failed:', err);
      answer = { kind: 'timeout' };
    }
    const label = answer.kind === 'options' ? answer.labels[0] : undefined;
    if (answer.kind === 'options' && label && label.startsWith('就按')) {
      return {
        effectiveTarget: opts.target,
        cwd: conflict.sessionProject,
        note: `已按你的授权，在「${conflict.sessionProject}」执行。`,
      };
    }
    if (answer.kind === 'options' && label && label.startsWith('临时编排')) {
      opts.recordTemporaryOrchestration?.({
        goalId: `temp-${Date.now()}`,
        employee: opts.target,
        task: opts.task,
        sessionProject: conflict.sessionProject,
      });
      return {
        effectiveTarget: opts.target,
        cwd: conflict.sessionProject,
        note: `已建立临时编排，并在「${conflict.sessionProject}」执行。`,
      };
    }
    return {
      effectiveTarget: opts.target,
      cwd: conflict.homeProject,
      note: `未收到授权，已在「${conflict.homeProject}」执行（任务未中断）。`,
    };
  }

  return { effectiveTarget: opts.target, cwd: conflict.cwd, note: '' };
}
