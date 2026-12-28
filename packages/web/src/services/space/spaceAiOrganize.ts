/**
 * services/space/spaceAiOrganize —— **L4 AI 整理在渲染进程的唯一出口**（plan 166 W2-6）。
 *
 * ## 契约（sidecar `commands/space-ai-organize.ts` / `space-ai-settings.ts` / `space-ai-apply.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_ai_settings_get` | 无 | `{ frequency, updatedAt }` |
 * | `space_ai_settings_set` | `{ frequency }` | `{ frequency, updatedAt }` |
 * | `space_ai_due` | 无 | `{ due, reason, frequency, lastRunAt }` |
 * | `space_ai_run_begin` | `{ trigger }` | `{ runId, rootPath, trigger, input: { files }, stats, budget }` |
 * | `space_ai_run_finish` | `{ runId, proposals?, tokensUsed?, model?, note?, error?, status? }` | `{ runId, status, saved, dropped }` |
 * | `space_ai_runs_list` | `{ limit? }` | `{ runs }` |
 * | `space_ai_proposals_list` | `{ runId?, status? }` | `{ proposals }` |
 * | `space_ai_proposal_decide` | `{ proposalId, decision }` | 提案行 |
 * | `space_ai_proposal_apply` | `{ proposalId }` | `{ proposalId, status, changed, result, proposal }` |
 *
 * ## ⚠️ 四条纪律
 *
 * 1. **只出提案，不落盘**：这里**不写任何文件**；应用提案走 `applyAiProposal`
 *    （用户点了「接受」之后），真正的写盘在 sidecar（有边界校验 + 全有或全无）。
 * 2. **频率门在服务端**：`fetchAiDue()` 是唯一判据 —— 渲染侧**不许**自己算「到没到期」。
 * 3. **`tokensUsed` 缺失就不传**（不是传 0）：上游不回报消耗是常态，
 *    传 0 会把「没拿到数据」伪装成「没消耗」。
 * 4. **返回值必须校验**（`guards.ts`）。
 *
 * ## 为什么模型调用在渲染侧发起
 *
 * 与梦境 / 记忆合并同款：cron 只发 bus 事件，**凭据在渲染侧的模型 store**，
 * 脚本（`space-ai-organize.mjs`）在 sidecar 里跑并回调 `/api/llm/chat`。
 * ⚠️ 代价：**应用关闭时不会跑**（下次打开靠「过点补跑」补上）—— UI 必须如实写明。
 *
 * @module services/space/spaceAiOrganize
 */

import { invoke } from '../tauri';
import { scriptRunner, type ScriptOutput } from '../scriptRunner';
import type { LlmCredentials } from '../memory/llmCredentials';
import { asArray, asRecord, asString } from './guards';

export type SpaceAiFrequency = 'weekly' | 'monthly' | 'off';
export type SpaceAiTrigger = 'manual' | 'weekly' | 'monthly' | 'deep';
export type SpaceAiDecision = 'ignored' | 'acknowledged';

export interface SpaceAiSettings {
  frequency: SpaceAiFrequency;
  updatedAt: string | null;
}

export interface SpaceAiDue {
  due: boolean;
  reason: string;
  frequency: SpaceAiFrequency;
  lastRunAt: string | null;
}

export interface SpaceAiRun {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  /** `null` = 上游没回报消耗（**不是** 0）。 */
  tokensUsed: number | null;
  fileCount: number;
  skippedCount: number;
  finalCount: number;
  proposalCount: number;
  droppedCount: number;
  appliedCount: number;
  error: string | null;
  note: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SpaceAiProposal {
  id: string;
  runId: string;
  kind: string;
  /** 服务端真值：能不能一键应用（渲染侧**不许**自己按 kind 判断）。 */
  actionable: boolean;
  status: string;
  title: string;
  reason: string;
  files: string[];
  payload: Record<string, unknown>;
  result: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface SpaceAiInputFile {
  path: string;
  title: string;
  summary: string;
  headings: string[];
  tags: string[];
  links: string[];
  rating: string | null;
  maturity: string;
  readOnly: boolean;
  /** ⭐ v1.0.38 浅处理元数据（sidecar `spaceAiRunBegin` 原样带上）。 */
  size: number;
  ageDays: number;
  tempDir: boolean;
  inLinks: number;
  outLinks: number;
}

export interface SpaceAiRunBegin {
  runId: string;
  rootPath: string;
  trigger: SpaceAiTrigger;
  input: { files: SpaceAiInputFile[] };
  stats: { fileCount: number; finalCount: number; skippedCount: number };
  /**
   * ⭐ 输入预算（sidecar `budgetForTrigger` 的唯一真值）—— **原样透传给脚本**，
   * 渲染侧不重算、不写死（否则 deep 的宽预算会被脚本的旧常量削回去）。
   */
  budget: {
    mode: 'standard' | 'deep';
    maxFiles: number;
    summaryChars: number;
    maxHeadings: number;
    maxLinks: number;
    maxTags: number;
    maxOutputTokens: number;
  };
}

export interface SpaceAiApplyResult {
  proposalId: string;
  status: string;
  changed: string[];
  result: string;
  proposal: SpaceAiProposal;
}

export interface SpaceAiRunOutcome {
  /**
   * 是否真的建了一次运行（`false` = 频率门挡住 / 已有运行在飞 / 没凭据 / `begin` 失败）。
   * `reason` 给出原因码（服务端 `space_ai_due` 的 reason，或本模块的
   * `already-running` / `no-llm-credentials` / `begin-failed`）。
   */
  ran: boolean;
  reason?: string;
  runId?: string;
  status?: string;
  saved?: number;
  dropped?: Array<{ index: number; reason: string }>;
  tokensUsed?: number | null;
  error?: string;
}

function asFrequency(raw: unknown, what: string): SpaceAiFrequency {
  if (raw !== 'weekly' && raw !== 'monthly' && raw !== 'off') {
    throw new Error(`${what} returned an invalid frequency field (${String(raw)})`);
  }
  return raw;
}

function toRun(r: Record<string, unknown>): SpaceAiRun {
  return {
    id: asString(r.id, 'runs[].id', 'space_ai_runs_list'),
    trigger: asString(r.trigger, 'runs[].trigger', 'space_ai_runs_list'),
    status: asString(r.status, 'runs[].status', 'space_ai_runs_list'),
    model: typeof r.model === 'string' ? r.model : null,
    tokensUsed: typeof r.tokensUsed === 'number' ? r.tokensUsed : null,
    fileCount: Number(r.fileCount ?? 0),
    skippedCount: Number(r.skippedCount ?? 0),
    finalCount: Number(r.finalCount ?? 0),
    proposalCount: Number(r.proposalCount ?? 0),
    droppedCount: Number(r.droppedCount ?? 0),
    appliedCount: Number(r.appliedCount ?? 0),
    error: typeof r.error === 'string' ? r.error : null,
    note: typeof r.note === 'string' ? r.note : null,
    startedAt: asString(r.startedAt, 'runs[].startedAt', 'space_ai_runs_list'),
    finishedAt: typeof r.finishedAt === 'string' ? r.finishedAt : null,
  };
}

function toProposal(r: Record<string, unknown>, what: string): SpaceAiProposal {
  return {
    id: asString(r.id, 'proposals[].id', what),
    runId: asString(r.runId, 'proposals[].runId', what),
    kind: asString(r.kind, 'proposals[].kind', what),
    actionable: r.actionable === true,
    status: asString(r.status, 'proposals[].status', what),
    title: asString(r.title, 'proposals[].title', what),
    reason: typeof r.reason === 'string' ? r.reason : '',
    files: asArray<string>(r.files, 'proposals[].files', what),
    payload:
      r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
        ? (r.payload as Record<string, unknown>)
        : {},
    result: typeof r.result === 'string' ? r.result : null,
    createdAt: asString(r.createdAt, 'proposals[].createdAt', what),
    decidedAt: typeof r.decidedAt === 'string' ? r.decidedAt : null,
  };
}

export async function fetchAiSettings(): Promise<SpaceAiSettings> {
  const what = 'space_ai_settings_get';
  const r = asRecord(await invoke<unknown>('space_ai_settings_get', {}), what);
  return {
    frequency: asFrequency(r.frequency, what),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}

export async function setAiFrequency(frequency: SpaceAiFrequency): Promise<SpaceAiSettings> {
  const what = 'space_ai_settings_set';
  const r = asRecord(await invoke<unknown>('space_ai_settings_set', { frequency }), what);
  return {
    frequency: asFrequency(r.frequency, what),
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}

export async function fetchAiDue(): Promise<SpaceAiDue> {
  const what = 'space_ai_due';
  const r = asRecord(await invoke<unknown>('space_ai_due', {}), what);
  return {
    due: r.due === true,
    reason: asString(r.reason, 'reason', what),
    frequency: asFrequency(r.frequency, what),
    lastRunAt: typeof r.lastRunAt === 'string' ? r.lastRunAt : null,
  };
}

export async function fetchAiRuns(limit?: number): Promise<SpaceAiRun[]> {
  const what = 'space_ai_runs_list';
  // ⭐ 两个显式调用点（不传 limit 就别传这个键）—— 第二个参数必须是对象字面量，
  //    传变量会被 sidecar 的命令参数契约守卫整个漏掉（等于不查）。
  const r = asRecord(
    limit === undefined
      ? await invoke<unknown>('space_ai_runs_list', {})
      : await invoke<unknown>('space_ai_runs_list', { limit }),
    what,
  );
  return asArray<Record<string, unknown>>(r.runs, 'runs', what).map(toRun);
}

export async function fetchAiProposals(
  filter: { runId?: string; status?: string } = {},
): Promise<SpaceAiProposal[]> {
  const what = 'space_ai_proposals_list';
  // 不筛 ⇒ 传 null（sidecar 把非字符串当「不过滤」）—— 保持单一显式调用点
  const r = asRecord(
    await invoke<unknown>('space_ai_proposals_list', {
      runId: filter.runId ?? null,
      status: filter.status ?? null,
    }),
    what,
  );
  return asArray<Record<string, unknown>>(r.proposals, 'proposals', what).map((p) =>
    toProposal(p, what),
  );
}

export async function decideAiProposal(
  proposalId: string,
  decision: SpaceAiDecision,
): Promise<SpaceAiProposal> {
  const what = 'space_ai_proposal_decide';
  const r = asRecord(
    await invoke<unknown>('space_ai_proposal_decide', { proposalId, decision }),
    what,
  );
  return toProposal(r, what);
}

/** 应用一条提案（**用户点了「接受」之后**）。仅提示的提案会被 sidecar 拒绝。 */
export async function applyAiProposal(proposalId: string): Promise<SpaceAiApplyResult> {
  const what = 'space_ai_proposal_apply';
  const r = asRecord(await invoke<unknown>('space_ai_proposal_apply', { proposalId }), what);
  return {
    proposalId: asString(r.proposalId, 'proposalId', what),
    status: asString(r.status, 'status', what),
    changed: asArray<string>(r.changed, 'changed', what),
    result: asString(r.result, 'result', what),
    proposal: toProposal(
      asRecord(r.proposal, `${what}.proposal`),
      what,
    ),
  };
}

export type ScriptRunnerDep = (
  name: string,
  input: Record<string, unknown>,
  options?: { timeoutMs?: number },
) => Promise<ScriptOutput<unknown>>;

/* ── 整理面板的模型偏好（demo v2：「与当前会话相同，点击可换」） ──
 * 默认 = 设置里启用的默认 LLM 条目；用户在下拉框换过就记住。
 * 放服务层而不是组件里：面板源码守卫不许碰 localStorage（决定持久化的单一机制）。 */

const TIDY_MODEL_KEY = 'clawdao:space:tidyModelId';

export function getPreferredTidyModelId(): string | null {
  try {
    return localStorage.getItem(TIDY_MODEL_KEY);
  } catch {
    return null;
  }
}

export function setPreferredTidyModelId(id: string): void {
  try {
    localStorage.setItem(TIDY_MODEL_KEY, id);
  } catch {
    /* 存不上就下次回默认 —— 不值得为它报错 */
  }
}

export interface RunSpaceAiOptions {
  trigger: SpaceAiTrigger;
  resolveLlm: () => LlmCredentials | null;
  /** 注入脚本调用（测试用）；默认走 `scriptRunner.run`。 */
  runScript?: ScriptRunnerDep;
}

/** 模块级单飞：同一时刻只允许一次整理（cron tick 与手动按钮可能撞上）。 */
let inFlight = false;

export function __resetSpaceAiInFlightForTests(): void {
  inFlight = false;
}

/**
 * 跑一次 L4 整理：begin → 脚本调模型 → finish（逐条校验入库）。
 *
 * ## 两条硬规矩
 *
 * 1. **没凭据就不建运行记录**（不是先 `begin` 再记 `skipped`）。
 *    为什么：cron 每小时 tick 一次，没配模型时每 tick 都会堆一条 `skipped`，
 *    而 `space_ai_due` 把「上一次运行」当窗口起点 ⇒ **空跑会把真正的整理推迟一整个周期**。
 *    前置检查 ⇒ 不产生垃圾行，用户配好模型后的下一个 tick 就会真跑。
 * 2. **任何一步失败都要 `run_finish`**（包括 `begin` 之后抛异常）：
 *    否则那条 `running` 记录会一直挂着 —— 只有 1 小时后 `failStaleRunningRuns`
 *    才会清掉，而期间 `space_ai_due` 一直回 `already-running`，整理被彻底挡住。
 */
export async function runSpaceAiOrganize(opts: RunSpaceAiOptions): Promise<SpaceAiRunOutcome> {
  if (inFlight) return { ran: false, reason: 'already-running' };

  const creds = opts.resolveLlm();
  if (!creds) return { ran: false, reason: 'no-llm-credentials' };

  inFlight = true;
  let runId: string | null = null;
  try {
    const b = asRecord(
      await invoke<unknown>('space_ai_run_begin', { trigger: opts.trigger }),
      'space_ai_run_begin',
    );
    runId = asString(b.runId, 'runId', 'space_ai_run_begin');
    const input = asRecord(b.input, 'space_ai_run_begin.input');
    const files = asArray<SpaceAiInputFile>(input.files, 'input.files', 'space_ai_run_begin');
    // ⭐ 预算原样透传（`mode` 决定脚本用哪份 skill）
    const rawBudget = asRecord(b.budget, 'space_ai_run_begin.budget');
    const budget = {
      mode: rawBudget.mode === 'deep' ? ('deep' as const) : ('standard' as const),
      maxFiles: Number(rawBudget.maxFiles ?? 120),
      summaryChars: Number(rawBudget.summaryChars ?? 160),
      maxHeadings: Number(rawBudget.maxHeadings ?? 5),
      maxLinks: Number(rawBudget.maxLinks ?? 8),
      maxTags: Number(rawBudget.maxTags ?? 8),
      maxOutputTokens: Number(rawBudget.maxOutputTokens ?? 4000),
    };

    const runner: ScriptRunnerDep =
      opts.runScript ?? ((name, input2, options) => scriptRunner.run(name, input2, options));
    const out = await runner(
      'space-ai-organize',
      {
        files,
        budget,
        provider: creds.provider,
        model: creds.model,
        apiKey: creds.apiKey,
        baseUrl: creds.baseUrl,
        api: creds.api,
      },
      { timeoutMs: 5 * 60_000 },
    );

    if (!out.success) {
      const r = asRecord(
        await invoke<unknown>('space_ai_run_finish', {
          runId,
          error: out.error ?? '脚本执行失败',
          model: creds.model ?? null,
        }),
        'space_ai_run_finish',
      );
      return {
        ran: true,
        runId,
        status: asString(r.status, 'status', 'space_ai_run_finish'),
        saved: 0,
        error: out.error ?? '脚本执行失败',
      };
    }

    const data = (out.data ?? {}) as {
      proposals?: unknown[];
      usage?: { totalTokens?: number } | null;
      notes?: string;
      /**
       * ⭐ 脚本解析不出模型输出时回它（v1.0.38 / plan 166 §6 判据 8 真机取证）：
       * 这次运行**失败**，不是「整理完了但没有提案」。
       */
      error?: string;
    };
    const proposals = Array.isArray(data.proposals) ? data.proposals : [];
    // ⚠️ 上游没回报消耗 ⇒ **不传** tokensUsed（sidecar 落 NULL），不传 0
    const tokensUsed =
      data.usage && typeof data.usage.totalTokens === 'number' ? data.usage.totalTokens : null;
    const note = typeof data.notes === 'string' && data.notes.trim() ? data.notes : null;
    const model = creds.model ?? null;

    // ⭐⭐ 解析失败 ⇒ 记成 failed，**并保留已消耗的 token**（模型真跑了，钱真花了）。
    //   以前这里会当成「成功 + 0 条提案」写进去 ⇒ 用户看到「整理完成、什么都没有」。
    const parseError = typeof data.error === 'string' && data.error.trim() ? data.error.trim() : null;
    if (parseError) {
      // ⭐ 两个显式调用点（有没有 tokensUsed）—— 第二个参数都必须是对象字面量
      const failed = asRecord(
        tokensUsed === null
          ? await invoke<unknown>('space_ai_run_finish', { runId, error: parseError, model })
          : await invoke<unknown>('space_ai_run_finish', {
              runId,
              error: parseError,
              model,
              tokensUsed,
            }),
        'space_ai_run_finish',
      );
      return {
        ran: true,
        runId,
        status: asString(failed.status, 'status', 'space_ai_run_finish'),
        saved: 0,
        tokensUsed,
        error: parseError,
      };
    }

    // ⭐ 两个显式调用点（有没有 tokensUsed）—— 第二个参数都必须是对象字面量，
    //    传变量 / 用展开会被 sidecar 的命令参数契约守卫整个漏掉（等于不查）。
    const r = asRecord(
      tokensUsed === null
        ? await invoke<unknown>('space_ai_run_finish', { runId, proposals, model, note })
        : await invoke<unknown>('space_ai_run_finish', {
            runId,
            proposals,
            model,
            note,
            tokensUsed,
          }),
      'space_ai_run_finish',
    );
    const dropped = asArray<{ index: number; reason: string }>(
      r.dropped,
      'dropped',
      'space_ai_run_finish',
    );
    return {
      ran: true,
      runId,
      status: asString(r.status, 'status', 'space_ai_run_finish'),
      saved: Number(r.saved ?? 0),
      dropped,
      tokensUsed,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (runId === null) {
      // `begin` 就没成 ⇒ 压根没有 running 记录要收口
      return { ran: false, reason: 'begin-failed', error: message };
    }
    try {
      await invoke<unknown>('space_ai_run_finish', { runId, error: message });
    } catch {
      /* 收口也失败 ⇒ 只能等 `failStaleRunningRuns`（1 小时）兜底，不吞掉原始错误 */
    }
    return { ran: true, runId, status: 'failed', saved: 0, error: message };
  } finally {
    inFlight = false;
  }
}

