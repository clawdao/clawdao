/**
 * services/space/spaceAiClassify —— **L2 轻量分类在渲染进程的唯一出口**（plan 166 W2-3）。
 *
 * ## 契约（sidecar `commands/space-ai-classify.ts`）
 *
 * | 命令 | 参数 | 返回 |
 * |---|---|---|
 * | `space_ai_l2_get` | 无 | `{ enabled, updatedAt }` |
 * | `space_ai_l2_set` | `{ enabled }` | `{ enabled, updatedAt }` |
 * | `space_ai_classify_status` | 无 | `{ enabled, total, classified, pending, excluded, lastRun }` |
 * | `space_ai_classify_begin` | `{ trigger }` | `{ runId \| null, reason?, input: { files }, stats, budget }` |
 * | `space_ai_classify_finish` | `{ runId, items?, model?, tokensUsed?, error?, status? }` | `{ runId, status, saved, dropped }` |
 * | `space_ai_classify_runs_list` | `{ limit? }` | `{ runs }` |
 *
 * ## ⚠️ 四条纪律
 *
 * 1. **默认关**：L2 要调模型；用户没开就不许自己跑（`enabled && pending > 0` 是 cron 的唯一判据）。
 * 2. **没凭据就不 begin**（不是先 `begin` 再记 `skipped`）—— 与 L4 同款：
 *    空跑会堆垃圾行、把「上一次运行」推后。
 * 3. **`tokensUsed` 缺失就不传**（不是传 0）：上游不回报消耗是常态。
 * 4. **返回值必须校验**（`guards.ts`）；第二个 `invoke` 参数必须是**对象字面量**
 *    （传变量会被 sidecar 的命令参数契约守卫整个漏掉）。
 *
 * @module services/space/spaceAiClassify
 */

import { invoke } from '../tauri';
import { scriptRunner, type ScriptOutput } from '../scriptRunner';
import type { LlmCredentials } from '../memory/llmCredentials';
import { asArray, asRecord, asString } from './guards';

export type SpaceAiClassifyTrigger = 'manual' | 'auto';

export interface SpaceAiL2Settings {
  enabled: boolean;
  updatedAt: string | null;
}

export interface SpaceAiClassifyExcluded {
  final: number;
  empty: number;
  tempArtifact: number;
  ratedUseless: number;
  unhashable: number;
}

export interface SpaceAiClassifyRun {
  id: string;
  trigger: string;
  status: string;
  model: string | null;
  /** `null` = 上游没回报消耗（**不是** 0）。 */
  tokensUsed: number | null;
  fileCount: number;
  skippedCount: number;
  savedCount: number;
  droppedCount: number;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SpaceAiClassifyStatus {
  enabled: boolean;
  total: number;
  classified: number;
  pending: number;
  excluded: SpaceAiClassifyExcluded;
  lastRun: SpaceAiClassifyRun | null;
}

export interface SpaceAiClassifyInputFile {
  path: string;
  title: string;
  headings: string[];
  tags: string[];
  excerpt: string;
}

export interface SpaceAiClassifyBegin {
  /** `null` = 没建运行（`reason` 说明为什么）。 */
  runId: string | null;
  reason?: string;
  input: { files: SpaceAiClassifyInputFile[] };
  stats: { fileCount: number; skippedCount: number };
  budget: {
    maxFiles: number;
    excerptChars: number;
    summaryChars: number;
    maxHeadings: number;
    maxTags: number;
    maxOutputTokens: number;
  };
}

export interface SpaceAiClassifyOutcome {
  /**
   * 是否真的建了一次运行（`false` = 没开 / 没候选 / 已有运行在飞 / 没凭据 / `begin` 失败）。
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

function toRun(r: Record<string, unknown>, what: string): SpaceAiClassifyRun {
  return {
    id: asString(r.id, 'runs[].id', what),
    trigger: asString(r.trigger, 'runs[].trigger', what),
    status: asString(r.status, 'runs[].status', what),
    model: typeof r.model === 'string' ? r.model : null,
    tokensUsed: typeof r.tokensUsed === 'number' ? r.tokensUsed : null,
    fileCount: Number(r.fileCount ?? 0),
    skippedCount: Number(r.skippedCount ?? 0),
    savedCount: Number(r.savedCount ?? 0),
    droppedCount: Number(r.droppedCount ?? 0),
    error: typeof r.error === 'string' ? r.error : null,
    startedAt: asString(r.startedAt, 'runs[].startedAt', what),
    finishedAt: typeof r.finishedAt === 'string' ? r.finishedAt : null,
  };
}

function toExcluded(raw: unknown, what: string): SpaceAiClassifyExcluded {
  const e = asRecord(raw, `${what}.excluded`);
  return {
    final: Number(e.final ?? 0),
    empty: Number(e.empty ?? 0),
    tempArtifact: Number(e.tempArtifact ?? 0),
    ratedUseless: Number(e.ratedUseless ?? 0),
    unhashable: Number(e.unhashable ?? 0),
  };
}

export async function fetchL2Settings(): Promise<SpaceAiL2Settings> {
  const what = 'space_ai_l2_get';
  const r = asRecord(await invoke<unknown>('space_ai_l2_get', {}), what);
  return { enabled: r.enabled === true, updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null };
}

export async function setL2Enabled(enabled: boolean): Promise<SpaceAiL2Settings> {
  const what = 'space_ai_l2_set';
  const r = asRecord(await invoke<unknown>('space_ai_l2_set', { enabled }), what);
  return { enabled: r.enabled === true, updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null };
}

export async function fetchClassifyStatus(): Promise<SpaceAiClassifyStatus> {
  const what = 'space_ai_classify_status';
  const r = asRecord(await invoke<unknown>('space_ai_classify_status', {}), what);
  return {
    enabled: r.enabled === true,
    total: Number(r.total ?? 0),
    classified: Number(r.classified ?? 0),
    pending: Number(r.pending ?? 0),
    excluded: toExcluded(r.excluded, what),
    lastRun: r.lastRun ? toRun(asRecord(r.lastRun, `${what}.lastRun`), what) : null,
  };
}

export async function fetchClassifyRuns(limit?: number): Promise<SpaceAiClassifyRun[]> {
  const what = 'space_ai_classify_runs_list';
  // ⭐ 两个显式调用点（不传 limit 就别传这个键）—— 第二个参数必须是对象字面量
  const r = asRecord(
    limit === undefined
      ? await invoke<unknown>('space_ai_classify_runs_list', {})
      : await invoke<unknown>('space_ai_classify_runs_list', { limit }),
    what,
  );
  return asArray<Record<string, unknown>>(r.runs, 'runs', what).map((x) => toRun(x, what));
}

export type ScriptRunnerDep = (
  name: string,
  input: Record<string, unknown>,
  options?: { timeoutMs?: number },
) => Promise<ScriptOutput<unknown>>;

export interface RunSpaceAiClassifyOptions {
  trigger: SpaceAiClassifyTrigger;
  resolveLlm: () => LlmCredentials | null;
  /** 注入脚本调用（测试用）；默认走 `scriptRunner.run`。 */
  runScript?: ScriptRunnerDep;
}

/** 模块级单飞：同一时刻只允许一次分类（cron tick 与手动按钮可能撞上）。 */
let inFlight = false;

export function __resetSpaceAiClassifyInFlightForTests(): void {
  inFlight = false;
}

/**
 * 跑一次 L2 分类：begin → 脚本调模型 → finish（逐条校验入库）。
 *
 * **没凭据就不 begin**（见模块头纪律 2）；**任何一步失败都要 `finish` 收口**，
 * 否则那条 `running` 会一直挡路（只有 1 小时后 `failStaleClassifyRuns` 才清）。
 */
export async function runSpaceAiClassify(
  opts: RunSpaceAiClassifyOptions,
): Promise<SpaceAiClassifyOutcome> {
  if (inFlight) return { ran: false, reason: 'already-running' };

  const creds = opts.resolveLlm();
  if (!creds) return { ran: false, reason: 'no-llm-credentials' };

  inFlight = true;
  let runId: string | null = null;
  try {
    const b = asRecord(
      await invoke<unknown>('space_ai_classify_begin', { trigger: opts.trigger }),
      'space_ai_classify_begin',
    );
    const beginRunId = typeof b.runId === 'string' && b.runId ? b.runId : null;
    if (!beginRunId) {
      return { ran: false, reason: typeof b.reason === 'string' ? b.reason : 'begin-failed' };
    }
    runId = beginRunId;
    const input = asRecord(b.input, 'space_ai_classify_begin.input');
    const files = asArray<SpaceAiClassifyInputFile>(
      input.files,
      'input.files',
      'space_ai_classify_begin',
    );
    const budget = asRecord(b.budget, 'space_ai_classify_begin.budget');

    const runner: ScriptRunnerDep =
      opts.runScript ?? ((name, input2, options) => scriptRunner.run(name, input2, options));
    const out = await runner(
      'space-ai-classify',
      {
        files,
        // ⭐ 预算原样透传：脚本按它截断（sidecar 是唯一真值）
        budget: {
          maxHeadings: Number(budget.maxHeadings ?? 8),
          maxTags: Number(budget.maxTags ?? 8),
          excerptChars: Number(budget.excerptChars ?? 400),
          maxOutputTokens: Number(budget.maxOutputTokens ?? 2000),
        },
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
        await invoke<unknown>('space_ai_classify_finish', {
          runId,
          error: out.error ?? '脚本执行失败',
          model: creds.model ?? null,
        }),
        'space_ai_classify_finish',
      );
      return {
        ran: true,
        runId,
        status: asString(r.status, 'status', 'space_ai_classify_finish'),
        saved: 0,
        error: out.error ?? '脚本执行失败',
      };
    }

    const data = (out.data ?? {}) as {
      items?: unknown[];
      usage?: { totalTokens?: number } | null;
      notes?: string;
      /** ⭐ 脚本解析不出模型输出时回它 ⇒ 这次运行**失败**（与 L4 同款）。 */
      error?: string;
    };
    const items = Array.isArray(data.items) ? data.items : [];
    // ⚠️ 上游没回报消耗 ⇒ **不传** tokensUsed（sidecar 落 NULL），不传 0
    const tokensUsed =
      data.usage && typeof data.usage.totalTokens === 'number' ? data.usage.totalTokens : null;
    const model = creds.model ?? null;

    // ⭐⭐ 解析失败 ⇒ 记成 failed 并**保留已消耗的 token**；以前会写成「成功 + 0 条」。
    const parseError =
      typeof data.error === 'string' && data.error.trim() ? data.error.trim() : null;
    if (parseError) {
      // ⭐ 两个显式调用点（有没有 tokensUsed）—— 第二个参数必须是对象字面量
      const failed = asRecord(
        tokensUsed === null
          ? await invoke<unknown>('space_ai_classify_finish', { runId, error: parseError, model })
          : await invoke<unknown>('space_ai_classify_finish', {
              runId,
              error: parseError,
              model,
              tokensUsed,
            }),
        'space_ai_classify_finish',
      );
      return {
        ran: true,
        runId,
        status: asString(failed.status, 'status', 'space_ai_classify_finish'),
        saved: 0,
        tokensUsed,
        error: parseError,
      };
    }
    // ⭐ 两个显式调用点（有没有 tokensUsed）—— 第二个参数都必须是对象字面量
    const r = asRecord(
      tokensUsed === null
        ? await invoke<unknown>('space_ai_classify_finish', { runId, items, model })
        : await invoke<unknown>('space_ai_classify_finish', { runId, items, model, tokensUsed }),
      'space_ai_classify_finish',
    );
    return {
      ran: true,
      runId,
      status: asString(r.status, 'status', 'space_ai_classify_finish'),
      saved: Number(r.saved ?? 0),
      dropped: asArray<{ index: number; reason: string }>(
        r.dropped,
        'dropped',
        'space_ai_classify_finish',
      ),
      tokensUsed,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (runId === null) return { ran: false, reason: 'begin-failed', error: message };
    try {
      await invoke<unknown>('space_ai_classify_finish', { runId, error: message });
    } catch {
      /* 收口也失败 ⇒ 只能等 `failStaleClassifyRuns`（1 小时）兜底，不吞掉原始错误 */
    }
    return { ran: true, runId, status: 'failed', saved: 0, error: message };
  } finally {
    inFlight = false;
  }
}

/**
 * cron tick 入口：**开关与候选数都在服务端**（`space_ai_classify_status`），
 * 这里只负责「开着且有候选就跑」。
 */
export async function maybeRunSpaceAiClassify(
  opts: Omit<RunSpaceAiClassifyOptions, 'trigger'>,
): Promise<SpaceAiClassifyOutcome> {
  const status = await fetchClassifyStatus();
  if (!status.enabled) return { ran: false, reason: 'disabled' };
  if (status.pending <= 0) return { ran: false, reason: 'no-candidates' };
  return runSpaceAiClassify({ ...opts, trigger: 'auto' });
}
