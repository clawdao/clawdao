/**
 * dispatch-launch.ts —— v1.0.39 / plan 177：**真正启动一单派工**（从 `dispatch-to-employee.ts` 拆出）。
 *
 * ## 为什么拆
 *
 * ① `dispatch-to-employee.ts` 已经 797 行（仓内硬门槛 800）⇒ **拆分而非豁免**；
 * ② ⭐ plan 177 引入了**异步排队**：派工工具在「满员」时必须**立刻返回**，
 *    而「真正启动」这件事要推迟到有空位时再跑 ⇒ 启动段必须是一个**可独立调用的闭包**，
 *    而不是散在工具 `execute()` 尾巴上的一段顺序代码。
 *
 * ## 契约
 *
 * - `dispatchId` 由调用方给（排队时 CEO 已经拿到它了）⇒ 启动时**必须**沿用。
 * - 启动**不 await 员工回合**（`startAsyncDispatch` 内部不 await）⇒ CEO 回合不被占死。
 * - 槽位由调用方在**同步**阶段占（见 `dispatch-queue.ts` 的契约），本模块只负责干活。
 *
 * @module server/extensions/dispatch-launch
 */

import type { RosterEmployee } from './employee-roster';
import { samePath } from './employee-roster';
import { startAsyncDispatch, type AsyncDispatchHandle } from './dispatch-async';
import { beginDispatchTaskSession } from './dispatch-task-session';
import { registerAskQuestionOrigin } from './ask-question-origin';
import { resolveDispatchModelPin } from './dispatch-model-pin';
import { appendHandoffInstruction } from './dispatch-report-summary';
import { recordDispatch } from './dispatch-metrics';

/** 启动一单派工需要的输入。 */
export interface LaunchDispatchInput {
  /** 本单 id（排队时已分配 ⇒ 必须沿用）。 */
  dispatchId: string;
  /** 发起派工的会话（CEO topic）。 */
  sessionKey: string;
  /** 真正执行的那个员工（冲突阶梯可能改派）。 */
  effectiveTarget: RosterEmployee;
  /** 任务正文。 */
  task: string;
  /** 补充上下文（可空）。 */
  contextText: string;
  /** 这一单实际的工作目录（冲突阶梯解出来的）。 */
  cwd?: string;
  /** 发起会话绑定的应用（任务会话归属用）。 */
  sourceProject: { projectId?: string; projectPath?: string } | null;
  /** 发起会话当前实际模型（模型 pin 的第三级）。 */
  sourceModel?: { provider: string; id: string } | null;
  /** CEO 那条 director 记录（模型 pin 的第二级）。 */
  director: RosterEmployee | null;
  /** ⭐ plan 177 —— 任务正文指纹（写进快照 ⇒ 取代判据用）。 */
  taskFingerprint: string;
  deps: {
    promptEmployee: Parameters<typeof startAsyncDispatch>[0]['deps']['promptEmployee'];
    resolveProjectByPath?: (path: string) => { projectId?: string; projectPath?: string } | null;
    bindSessionProject?: (
      sessionKey: string,
      project: { projectId?: string; projectPath?: string },
    ) => Promise<boolean>;
  };
  /** 整个后台回合结束时回调（调用方在这里释放槽位 + 排下一个队）。 */
  onSettled: (report: { dispatchId: string }) => void;
}

/**
 * ⭐ 真正启动一单派工。
 *
 * ⚠️ **不 await 员工回合**：`startAsyncDispatch` 立刻返回手柄。
 */
export async function launchDispatch(input: LaunchDispatchInput): Promise<AsyncDispatchHandle> {
  const { effectiveTarget } = input;

  // ⭐ v1.0.35 / plan 128 —— 追加**交接稿尾注**（只约束「最后一段怎么写」）。
  const composed = appendHandoffInstruction(
    input.contextText ? `${input.task}\n\n补充上下文：\n${input.contextText}` : input.task,
  );

  // ⭐ fix-53 —— **一单一会话 + 归到应用**。
  const taskSession = await beginDispatchTaskSession({
    employeeId: effectiveTarget.id,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    sourceProject: input.sourceProject,
    ...(input.deps.resolveProjectByPath
      ? { resolveProjectByPath: input.deps.resolveProjectByPath }
      : {}),
    samePath,
    ...(input.deps.bindSessionProject ? { bindSessionProject: input.deps.bindSessionProject } : {}),
  });
  const employeeSessionKey = taskSession.employeeSessionKey;

  // ⭐⭐⭐ v1.0.37 / plan 147 —— 登记「这个员工任务会话是谁派出来的」（弹窗多投用）。
  registerAskQuestionOrigin(employeeSessionKey, {
    originSessionKey: input.sessionKey,
    employeeId: effectiveTarget.id,
    ...(taskSession.project?.projectId ? { projectId: taskSession.project.projectId } : {}),
    ...(taskSession.project?.projectPath ? { projectPath: taskSession.project.projectPath } : {}),
  });

  // ⭐⭐⭐ v1.0.33 / fix-52 —— 执行模型三级解析（员工显式 → CEO → 发起会话）。
  const modelPin = resolveDispatchModelPin({
    target: effectiveTarget,
    ceo: input.director,
    sourceModel: input.sourceModel ?? null,
  });
  if (modelPin) {
    console.log(
      `[dispatch-to-employee] model pin for ${effectiveTarget.id}: ` +
        `${modelPin.provider}/${modelPin.model} (source=${modelPin.source})`,
    );
  } else {
    console.warn(
      `[dispatch-to-employee] no model pin for ${effectiveTarget.id} — ` +
        'will fall back to the sidecar default (员工未配置且 CEO 记录为空)',
    );
  }

  // ⭐ A7 度量：派工**已发生** + **在途**（员工会话 → CEO 回合的归因映射）。
  recordDispatch(input.sessionKey, effectiveTarget.id, employeeSessionKey);

  return startAsyncDispatch({
    dispatchId: input.dispatchId,
    sessionKey: input.sessionKey,
    employeeId: effectiveTarget.id,
    employeeName: effectiveTarget.name,
    employeeSessionKey,
    ...(taskSession.project?.projectId ? { projectId: taskSession.project.projectId } : {}),
    ...(taskSession.project?.projectPath ? { projectPath: taskSession.project.projectPath } : {}),
    taskFingerprint: input.taskFingerprint,
    request: {
      prompt: composed,
      sessionId: taskSession.sessionId,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      tools: [],
      // ⭐⭐ fix-42 —— **排队语义**（目标正在跑时排队而不是抛「Agent is already processing」）。
      streamingBehavior: 'followUp',
      ...(modelPin
        ? {
            modelProvider: modelPin.provider,
            modelName: modelPin.model,
            strictModelPin: true,
          }
        : {}),
    },
    deps: {
      promptEmployee: input.deps.promptEmployee,
      publish: (topic, event) => {
        // ⛔ 延迟 require：ws-bus ↔ extensions 之间不能有加载期依赖。
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { busPublish } = require('../ws-bus') as typeof import('../ws-bus');
        busPublish(topic, event as never);
      },
      persist: async (sessionKey, _report, text) => {
        // ⭐ 落进 CEO 会话 ⇒ **重载后回报仍在**（只走 bus 的话重启就没了）。
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { appendSessionCustomMessage } = require('../pi-runtime') as typeof import('../pi-runtime');
        await appendSessionCustomMessage(sessionKey, 'dispatch-report', text);
      },
      onSettled: (report) => input.onSettled(report),
      // ⭐⭐⭐ v1.0.39 / plan 190 ③c —— 派工超时时**中止员工会话**。
      //
      //   ⚠️ 为什么必须有：墙钟到了只是「这一单不再等」，
      //   但员工那个回合**还在后台跑**（还在烧 token、还在改文件）⇒ 必须显式中止。
      //
      //   ⛔ 延迟 require：pi-runtime ↔ extensions 之间不能有加载期依赖（同上）。
      abortEmployeeSession: async (employeeSessionKey) => {
        if (!employeeSessionKey) return;
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { cancelActivePrompt } = require('../pi-runtime') as typeof import('../pi-runtime');
        await cancelActivePrompt(employeeSessionKey, '派工超时，已自动收口');
      },
    },
  });
}
