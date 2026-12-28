/**
 * `space_ai_prepare` —— **手动整理改成「先把任务说明放进会话，用户自己发」**
 * （v1.0.38，用户 2026-12-08 拍板）。
 *
 * ## 为什么需要它
 *
 * 用户原话：「点击『AI 整理』『深度整理』直接就开干了，能否跳转到会话窗口，
 * 允许用户修改提示词，允许用户停止？」
 *
 * 旧路径（`space_ai_dispatch`）点完按钮**立刻**在后台派工：提示词不可改、
 * 想停只能等它跑完（或去会话里插话）。对「整理整个知识库」这种**代价高、
 * 提示词又长**的任务，这不对。
 *
 * ## 它做什么（只有三件事）
 *
 * 1. `spaceAiRunBegin({ shallow: true })` —— 候选 / 预算 / 运行记录（**唯一真值**，
 *    与派工路径共用，不另算）；
 * 2. 组装任务说明（**唯一实现** `buildTidyPrompt`，与派工路径共用）；
 * 3. 解析 / 创建固定整理员 ⇒ 返回**会话 key** + **说明全文**。
 *
 * 它**不派工、不发消息**：渲染侧拿到后跳到整理员会话、把说明写进输入框，
 * 由用户改完点发送（发送走既有的员工会话聊天路径；停止用会话里既有的「停止」）。
 *
 * ## ⚠️ 三条纪律
 *
 * 1. **只接 manual / deep**：定时（weekly / monthly）没有人在场，仍然走 `space_ai_dispatch`。
 * 2. **运行记录在 prepare 时就建**（`space_tidy_submit` 需要 runId）⇒ 必须有**收口**：
 *    用户不发 / 中途停止 ⇒ `settleTidyRunsOnTurnEnd`（回合结束钩子）或
 *    `space_ai_run_cancel`（用户主动取消）把 running 收掉，否则会挡住下一次整理。
 * 3. **只读工具面**：prepare 给会话打「整理轮」标记 ⇒ `pi-runtime` 走 `TIDY_TOOLS`
 *    （见 `space-tidy-session.ts`）。
 *
 * @module server/commands/space-ai-prepare
 */

import { spaceAiRunBegin, spaceAiRunFinish, type SpaceAiTrigger } from './space-ai-organize';
import { spaceOrganizeScan } from './space-organize';
import { buildTidyPrompt, toRuleCovered } from './space-tidy-prompt';
import {
  ensureTidier,
  markTidySessionPrepared,
  supersedeStaleTidyRun,
  tidySessionKeyFor,
  type TidierDeps,
  type TidyTurnLiveness,
} from './space-tidy-session';
import { resolveDispatchModelPin } from '../extensions/dispatch-model-pin';
import type { RosterEmployee } from '../extensions/employee-roster';

export interface SpaceAiPrepareResult {
  ok: boolean;
  runId?: string;
  /** 任务说明全文（渲染侧写进整理员会话的输入框，用户可改）。 */
  prompt?: string;
  employeeId?: string;
  employeeName?: string;
  /** 整理员的固定会话 key（跳转入口）。 */
  employeeSessionKey?: string;
  model?: string | null;
  fileCount?: number;
  skippedCount?: number;
  createdEmployee?: boolean;
  /** 没有候选文件 ⇒ 没建运行可派，说明为空。 */
  skipped?: boolean;
  /** ⭐ 顶掉了「用户没发 / 重启遗留」的上一轮时，如实回报它的 runId。 */
  supersededRunId?: string;
  /** ⭐ 上一轮**真的在跑**（不能顶）时，如实回报它的 runId —— 面板可以据此给取消入口。 */
  blockedRunId?: string;
  error?: string;
}

/**
 * ⭐⭐ 「上一轮真的在跑」时给用户的人话（**唯一**文案；正常判定与兜底 catch 共用）。
 *
 * ⚠️ 绝不能把 `space_ai_run_begin: 已有正在进行的整理（<runId>）` 原样甩给用户
 * （真机 2026-12-08：用户看到的是内部命令名 + 一串 uuid）。
 */
const TIDY_RUN_BUSY_MESSAGE =
  '上一轮整理还在跑：请先到「整理员」会话里等它结束（或点会话里的「停止」，也可以在整理面板点「取消这轮」），再点一次。';

/** 面板显式选择的模型（FE 已把条目解析成 wire id + 模型名）。 */
interface ExplicitModel {
  provider: string;
  model: string;
  api?: string;
  baseUrl?: string;
}

function parseExplicitModel(raw: unknown): ExplicitModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const provider = typeof r.provider === 'string' ? r.provider.trim() : '';
  const model = typeof r.name === 'string' ? r.name.trim() : '';
  if (!provider || !model) return null;
  return {
    provider,
    model,
    ...(typeof r.api === 'string' && r.api.trim() ? { api: r.api.trim() } : {}),
    ...(typeof r.baseUrl === 'string' && r.baseUrl.trim() ? { baseUrl: r.baseUrl.trim() } : {}),
  };
}

export function spaceAiPrepare(
  args: Record<string, unknown>,
  inject?: {
    tidierDeps?: TidierDeps;
    roster?: () => RosterEmployee[];
    /** 「这一轮真的在跑吗」判据（测试注入；默认读 pi-runtime 的在飞回合登记表）。 */
    isTurnInFlight?: TidyTurnLiveness;
  },
): SpaceAiPrepareResult {
  const trigger = args.trigger;
  if (trigger !== 'manual' && trigger !== 'deep') {
    return {
      ok: false,
      error: `space_ai_prepare: trigger 只能是 manual / deep（定时走 space_ai_dispatch），收到 ${String(trigger)}`,
    };
  }

  try {
    // ⓪ 固定整理员（不存在 ⇒ 创建）—— 必须**先**拿到会话 key：
    //    下面要用它判断「上一轮是不是用户根本没发」。
    const { employee, created } = ensureTidier(inject?.tidierDeps);
    const employeeSessionKey = tidySessionKeyFor(employee.id);

    // ⓪-bis ⭐⭐⭐ 真机 2026-12-08 —— 上一轮**没有在飞的回合**（用户没点发送 / 应用重启后
    //   遗留的孤儿）⇒ **直接顶掉**；真在跑 ⇒ 不顶，给人话。
    //   判据是「整理员会话此刻有没有在飞的回合」，不是进程内记忆
    //   （见 space-tidy-session.ts 的 supersedeStaleTidyRun 取证）。
    const { supersededRunId, blockedRunId } = supersedeStaleTidyRun(
      employeeSessionKey,
      inject?.isTurnInFlight ? { isTurnInFlight: inject.isTurnInFlight } : undefined,
    );
    if (blockedRunId) {
      return { ok: false, error: TIDY_RUN_BUSY_MESSAGE, blockedRunId };
    }

    // ① 候选 / 预算 / 运行记录（唯一真值：spaceAiRunBegin；浅处理 = 不灌摘要）
    const begin = spaceAiRunBegin({ trigger: trigger as SpaceAiTrigger, shallow: true });
    if (begin.input.files.length === 0) {
      spaceAiRunFinish({
        runId: begin.runId,
        status: 'skipped',
        note: '没有候选文件（空间为空或没有可整理项），未派工',
      });
      return { ok: true, skipped: true, runId: begin.runId, fileCount: 0 };
    }

    // ③ 模型解析：**显式选择 > 员工配置 > CEO 记录**（与派工路径同一条规则）
    const roster = inject?.roster ? inject.roster() : [];
    const ceoRow = roster.find((e) => e.role === 'director') ?? null;
    const explicit = parseExplicitModel(args.model);
    const pin =
      explicit ??
      (resolveDispatchModelPin({
        target: employee,
        ceo: ceoRow,
        sourceModel: null,
      }) as never);

    // ④ 任务说明（唯一实现）+ 规则层已覆盖清单（避免模型重复提案）
    let ruleCovered: ReturnType<typeof toRuleCovered> = [];
    try {
      ruleCovered = toRuleCovered(spaceOrganizeScan({}).candidates);
    } catch (err) {
      // 规则层扫不出来不该拦住整理（如实降级：说明里就没有「已覆盖」那一段）
      console.warn('[space-ai-prepare] 规则层扫描失败，说明里省略「已覆盖」清单：', err);
    }
    const prompt = buildTidyPrompt({
      runId: begin.runId,
      trigger: trigger as SpaceAiTrigger,
      rootPath: begin.rootPath,
      files: begin.input.files,
      budget: begin.budget,
      model: pin?.model ?? null,
      ruleCovered,
    });

    // ⑤ 只读整理轮标记（回合结束 / 取消 / 被新一轮顶掉时清）
    markTidySessionPrepared(employeeSessionKey);

    return {
      ok: true,
      runId: begin.runId,
      prompt,
      employeeId: employee.id,
      employeeName: employee.name,
      employeeSessionKey,
      model: pin?.model ?? null,
      fileCount: begin.stats.fileCount,
      skippedCount: begin.stats.skippedCount,
      createdEmployee: created,
      ...(supersededRunId ? { supersededRunId } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // ⭐⭐ 真机 2026-12-08：这条不能原样甩给用户（它带着 runId 和内部命令名）。
    //   正常路径已经在 ⓪-bis 判掉了；这里是**竞态兜底**（判完到建运行之间又冒出一轮）。
    if (/已有正在进行的整理/.test(msg)) {
      return { ok: false, error: TIDY_RUN_BUSY_MESSAGE };
    }
    return { ok: false, error: msg };
  }
}
