/**
 * space-ai-dispatch —— `space_ai_dispatch` 命令：把一轮空间 AI 整理
 * **派给「整理员」员工**在真实会话里执行（plan 166 §4.29，S2/S3）。
 *
 * ## 为什么改走派工（用户 2026-12-07 拍板，方案 C 混合）
 *
 * 旧路径（`space-ai-organize.mjs` 脚本直接调 LLM）是**黑盒**：提示词、
 * 模型输出、失败原因全都不可见。改走派工后：
 * - **手动**（manual / deep）：整理员会话流式可见、可插话；
 * - **定时**（weekly / monthly）：后台跑，不弹窗；跑完往 CEO 会话
 *   落一条「员工回报」摘要（`scheduled: true` 时 persist）。
 *
 * ## 单一机制（三条，全都承重）
 *
 * 1. **候选清单与预算**：唯一真值是 `spaceAiRunBegin`（web 脚本路径
 *    也调它）⇒ 这里不重算「哪些文件进本轮」。
 * 2. **提案校验与落库**：唯一真值是 `spaceAiRunFinish`（整理员通过
 *    `space_tidy_submit` 工具提交 ⇒ 工具内部调它）⇒ 这里不校验提案。
 * 3. **员工解析 / 创建**：复用 `employeeCreate` 命令（与面板建员工
 *    同一条落库路径）⇒ 不另写 INSERT。
 *
 * ## 收口保证
 *
 * 整理员回合结束时（成功 / 失败 / 抛错）都会检查运行记录：
 * 还是 `running` ⇒ 如实记成 `failed`（error = 回报错误或
 * 「没有提交提案」）——**绝不留假成功**（真机教训：解析失败曾假装
 * 「整理完成、什么都没有」）。
 *
 * @module server/commands/space-ai-dispatch
 */

import { spaceAiRunBegin, spaceAiRunFinish, type SpaceAiTrigger } from './space-ai-organize';
import { spaceOrganizeScan } from './space-organize';
import { employeeCreate } from './employee';
import { readRoster, type RosterEmployee } from '../extensions/employee-roster';
import { resolveDispatchModelPin } from '../extensions/dispatch-model-pin';
import { startAsyncDispatch, type AsyncDispatchDeps } from '../extensions/dispatch-async';
import type { DispatchPromptRequest, DispatchPromptResponse } from '../extensions/dispatch-types';
import { LEGACY_EMPLOYEE_PREFIX } from '../session-identity';
import type { EmployeePromptRequest } from '../pi-runtime';
// ⭐ v1.0.38 —— 任务说明与整理员会话的唯一实现（派工与 prepare 共用，不许各写一份）
import { buildTidyPrompt, toRuleCovered } from './space-tidy-prompt';
import {
  ensureTidier as ensureTidierShared,
  settleTidyRunIfRunning,
  TIDY_EMPLOYEE_NAME,
  TIDY_EMPLOYEE_SYSTEM_PROMPT,
  tidySessionKeyFor,
} from './space-tidy-session';

// ⭐ 既有 import 面不破（测试与别处从本文件取这些名字）
export { TIDY_EMPLOYEE_NAME, TIDY_EMPLOYEE_SYSTEM_PROMPT };
export { buildTidyPrompt as buildTidyDispatchPrompt } from './space-tidy-prompt';
export { ensureTidier } from './space-tidy-session';

/** 派工命令的可注入依赖（全部给默认实现 ⇒ 测试可整组替换）。 */
export interface SpaceAiDispatchDeps {
  promptEmployee: (
    employeeId: string,
    req: DispatchPromptRequest,
  ) => Promise<DispatchPromptResponse>;
  publish: (topic: string, event: Record<string, unknown>) => void;
  persistReport: (sessionKey: string, text: string) => void | Promise<void>;
  createEmployee: typeof employeeCreate;
  readRoster: typeof readRoster;
}

function defaultDeps(): SpaceAiDispatchDeps {
  return {
    // ⛔ 延迟 require：commands 层不能在加载期拽进 pi-runtime / ws-bus。
    promptEmployee: (employeeId, req) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { promptEmployee } = require('../pi-runtime') as typeof import('../pi-runtime');
      // ⭐ 与 pi-runtime 内部（:879）同款桥接：wire 面是 DispatchPromptRequest
      return promptEmployee(employeeId, req as unknown as EmployeePromptRequest);
    },
    publish: (topic, event) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { busPublish } = require('../ws-bus') as typeof import('../ws-bus');
      busPublish(topic, event as never);
    },
    persistReport: (sessionKey, text) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { appendSessionCustomMessage } = require('../pi-runtime') as typeof import('../pi-runtime');
      return appendSessionCustomMessage(sessionKey, 'dispatch-report', text) as unknown as void;
    },
    createEmployee: employeeCreate,
    readRoster,
  };
}

export interface SpaceAiDispatchResult {
  ok: boolean;
  dispatchId?: string;
  runId?: string;
  employeeId?: string;
  employeeName?: string;
  /** 整理员的**固定会话** key（历史集中在这一个会话里，用户拍板）。 */
  employeeSessionKey?: string;
  model?: string | null;
  fileCount?: number;
  skippedCount?: number;
  scheduled?: boolean;
  /** 本次是否新建了整理员（首次运行会建）。 */
  createdEmployee?: boolean;
  /** 没有候选文件 ⇒ 没派工，运行记成 skipped。 */
  skipped?: boolean;
  error?: string;
}

/** 面板显式选择的模型（FE 已把条目解析成 wire id + 模型名）。 */
interface ExplicitModel {
  provider: string;
  model: string;
  api?: string;
  baseUrl?: string;
}

/** 解析 args.model（不存在 / 形状不完整 ⇒ null = 走员工/CEO 兜底解析）。 */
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

/**
 * `space_ai_dispatch` —— 派工入口。
 *
 * args:
 * - `trigger`: manual / deep（手动）或 weekly / monthly（定时）
 * - `originSessionKey`: 发起方会话 key（手动 = 当前 CEO 会话；定时 = CEO 会话，
 *   回报摘要落这里 —— 仅 `scheduled: true` 时落）
 * - `scheduled`: true ⇒ 定时链路（跑完给 CEO 会话落摘要回报）
 */
export function spaceAiDispatch(
  args: Record<string, unknown>,
  inject?: Partial<SpaceAiDispatchDeps>,
): SpaceAiDispatchResult {
  const deps: SpaceAiDispatchDeps = { ...defaultDeps(), ...inject };
  const trigger = args.trigger;
  if (typeof trigger !== 'string' || !['manual', 'deep', 'weekly', 'monthly'].includes(trigger)) {
    return { ok: false, error: `space_ai_dispatch: trigger 必须是 manual/deep/weekly/monthly，收到 ${String(trigger)}` };
  }
  const originSessionKey = args.originSessionKey;
  if (typeof originSessionKey !== 'string' || !originSessionKey.trim()) {
    return { ok: false, error: 'space_ai_dispatch: originSessionKey 必须是发起方会话 key（CEO 会话）' };
  }
  const scheduled = args.scheduled === true;

  try {
    // ① 候选清单 / 预算 / 运行记录（唯一真值：spaceAiRunBegin）
    //    ⭐ v1.0.38：浅处理预算（不灌摘要、按收益排序）—— 与 prepare 共用同一档
    const begin = spaceAiRunBegin({ trigger, shallow: true });
    if (begin.input.files.length === 0) {
      spaceAiRunFinish({
        runId: begin.runId,
        status: 'skipped',
        note: '没有候选文件（空间为空或没有可整理项），未派工',
      });
      return {
        ok: true,
        skipped: true,
        runId: begin.runId,
        fileCount: 0,
        scheduled,
      };
    }

    // ② 固定整理员（不存在 ⇒ 创建）
    const { employee, created } = ensureTidierShared({
      createEmployee: deps.createEmployee,
      readRoster: deps.readRoster,
    });

    // ③ 模型解析：**显式选择 > 员工配置 > CEO 记录**。
    //    （会话当前模型这一级不适用：发起方是面板，不是 CEO 回合。）
    //    显式选择来自整理面板的模型下拉（FE 已把条目解析成 wire id + 模型名），
    //    本地 / 自定义 provider 带 api + baseUrl 兜底（pi-ai 合成模型用）。
    const ceoRow = deps.readRoster().find((e) => e.role === 'director') ?? null;
    const explicit = parseExplicitModel(args.model);
    const pin =
      explicit ??
      (resolveDispatchModelPin({ target: employee, ceo: ceoRow, sourceModel: null }) as never);

    // ④ 任务说明（**唯一实现** buildTidyPrompt；与 prepare 共用）
    let ruleCovered: ReturnType<typeof toRuleCovered> = [];
    try {
      ruleCovered = toRuleCovered(spaceOrganizeScan({}).candidates);
    } catch (err) {
      console.warn('[space-ai-dispatch] 规则层扫描失败，说明里省略「已覆盖」清单：', err);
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

    // ⑤ 异步派工（不 await 回合；回报经 publish / persist 通道走）
    const employeeSessionKey = tidySessionKeyFor(employee.id);
    const dispatchDeps: AsyncDispatchDeps = {
      promptEmployee: async (employeeId, req) => {
        try {
          const res = await deps.promptEmployee(employeeId, req);
          // 收口：回合结束（成功或业务失败）⇒ 运行还没被提交就记 failed
          settleTidyRunIfRunning(begin.runId, res?.success === false ? res.error ?? undefined : undefined);
          return res;
        } catch (err) {
          // 收口：回合抛错 ⇒ 同样如实记 failed，然后把错误继续上抛
          settleTidyRunIfRunning(begin.runId, err instanceof Error ? err.message : String(err));
          throw err;
        }
      },
      publish: deps.publish,
      // ⭐ 只在定时链路落 CEO 摘要（用户拍板：手动=会话可见即可，不发 CEO）
      ...(scheduled ? { persist: (sessionKey: string, _report: unknown, text: string) => deps.persistReport(sessionKey, text) } : {}),
      // ⭐⭐⭐ v1.0.39 / plan 190 ③c —— 墙钟超时 ⇒ **中止整理员会话**。
      //
      //   ⚠️ 整理员是**只读整理轮**（tools 被裁到只剩列/读/搜/提交），
      //   但它仍会烧 token ⇒ 超时后必须显式中止，否则后台继续跑。
      //
      //   ⛔ 延迟 require：pi-runtime ↔ commands 之间不能有加载期依赖。
      abortEmployeeSession: async (key) => {
        if (!key) return;
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { cancelActivePrompt } = require('../pi-runtime') as typeof import('../pi-runtime');
        await cancelActivePrompt(key, '派工超时，已自动收口');
      },
    };
    const handle = startAsyncDispatch({
      sessionKey: originSessionKey.trim(),
      employeeId: employee.id,
      employeeName: employee.name,
      employeeSessionKey,
      request: {
        prompt,
        // ⭐ 整理员的**固定会话**（一单一会话的例外：历史集中好找，用户拍板）；
        //   并发第二轮会经 streamingBehavior='followUp' 排队。
        streamingBehavior: 'followUp',
        tools: [],
        // ⭐⭐ v1.0.38 —— **只读整理轮**（用户 2026-12-08 拍板）：
        //   工具面只留「列 / 读 / 搜 / 提交」，写 / 删 / bash 一律不在场。
        //   旧实现只在提示词里写「只提案」，但 request 不传 capabilityIds ⇒ 全工具面。
        tidyMode: true,
        ...(pin ? { modelProvider: pin.provider, modelName: pin.model, strictModelPin: true } : {}),
        // ⭐ 面板显式选了本地 / 自定义 provider ⇒ 带协议与端点兜底
        ...(explicit?.api ? { modelApi: explicit.api } : {}),
        ...(explicit?.baseUrl ? { modelBaseUrl: explicit.baseUrl } : {}),
      },
      deps: dispatchDeps,
    });

    return {
      ok: true,
      dispatchId: handle.dispatchId,
      runId: begin.runId,
      employeeId: employee.id,
      employeeName: employee.name,
      employeeSessionKey,
      model: pin?.model ?? null,
      fileCount: begin.stats.fileCount,
      skippedCount: begin.stats.skippedCount,
      scheduled,
      createdEmployee: created,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), scheduled };
  }
}
