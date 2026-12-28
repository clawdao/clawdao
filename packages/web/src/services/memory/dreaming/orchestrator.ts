/**
 * services/memory/dreaming/orchestrator.ts — 梦境编排器（v1.0.28 U2）。
 *
 * 链路：Pi Gateway `dreaming-tick`（每小时 :07）→ cronBridge → runDreaming()。
 * gateway 只发 tick，不含业务逻辑；本模块持有：
 *
 *   1. shouldRun 门：用户频率设置 + 上次真正执行时间（dream_runs 中
 *      status != 'skipped' 的最新行）。「过点补跑」——应用未打开错过的
 *      时点，下次打开 drain 后补跑。
 *   2. Light 阶段（确定性）：聚合 memory_recall_events + memories_v2 →
 *      三重 taint 门 → subject+predicate 去重 → 候选写入
 *      dream_runs.signals_json。
 *   3. REM 阶段（U4）：调 dreaming-reflect 脚本做主题聚类反思 + 逐条
 *      relevance/richness 评分，并追加一条 DREAMS.md 日记条目（格式
 *      拼装见 diary.ts）。无凭证 / 空候选 / LLM 失败 → skipped 记原因。
 *   4. Deep 阶段（U3 打分门 + U5 晋升执行）：6 信号加权打分过阈值门 →
 *      IM provenance 确认门分流（imRecallCount>0 → needs_user_confirm，
 *      不自动写回）→ 其余过门候选走 promotion.ts（preimage 安全闸 +
 *      LLM 重写 + 校验 + 写回）。
 *
 * 幂等：运行中途崩溃（kill -9）后下次 tick 重入——发现 status='running'
 * 的过期运行（>2h）时从其 phase 检查点续跑，不新建运行、不重复晋升。
 *
 * 所有失败收敛进 dream_runs.error，不抛出（cronBridge 的 handler 不弹窗、
 * 不阻断其他 memory cron 事件）。
 */

import { memoryManager } from '../manager';
import { memoryStorage } from '../storage';
import { loadSettings } from '../../settings';
import { cryptoId } from '../utils/id';
import { scriptRunner, type ScriptOutput } from '../../scriptRunner';
import type { SemanticMemory } from '../types';
import type { DreamRunRecord, RecallStatRecord } from '../storage/wire';
import type { LlmCredentials } from '../llmCredentials';
import { scoreCandidate } from './scoring';
import { formatDiaryEntry, appendDreamsEntry, type DreamDiarySections } from './diary';
import {
  runDreamPromotion,
  type DreamPromotionInput,
  type DreamPromotionOutcome,
} from './promotion';
import {
  DEFAULT_DREAMING_SETTINGS,
  type DreamCandidate,
  type DreamFrequency,
  type DreamRemScore,
  type DreamRunSignals,
  type DreamingSettings,
} from './types';

/** dreaming-reflect 脚本的输出形状（REM 阶段）。 */
export interface DreamReflectOutput {
  themes: string[];
  scores: Record<string, DreamRemScore>;
  diary: DreamDiarySections | null;
  notes?: string;
}

// ── 依赖注入（测试用）─────────────────────────────────────────────────────

export interface DreamingDeps {
  now?: () => number;
  loadDreamingSettings?: () => Promise<DreamingSettings>;
  listMemories?: () => Promise<SemanticMemory[]>;
  recallStats?: (since: string | null) => Promise<RecallStatRecord[]>;
  insertRun?: (run: DreamRunRecord) => Promise<void>;
  updateRun?: (run: DreamRunRecord) => Promise<void>;
  latestExecutedRun?: () => Promise<DreamRunRecord | null>;
  /** REM/Deep 的 LLM 凭证解析；null = 无启用 LLM 配置（阶段 skipped）。 */
  resolveLlm?: () => LlmCredentials | null;
  /** REM 阶段的脚本调用（默认 scriptRunner.run('dreaming-reflect')）。 */
  runReflect?: (input: Record<string, unknown>) => Promise<ScriptOutput<DreamReflectOutput>>;
  /** DREAMS.md 追加（默认 diary.appendDreamsEntry，落 ~/.clawdao/DREAMS.md）。 */
  appendDreamDiary?: (entry: string) => Promise<void>;
  /** Deep 阶段的晋升执行（默认 promotion.runDreamPromotion）。 */
  runPromotion?: (input: DreamPromotionInput) => Promise<DreamPromotionOutcome>;
}

type FullDeps = Required<Omit<DreamingDeps, 'resolveLlm'>> & Pick<DreamingDeps, 'resolveLlm'>;

async function resolveDeps(deps: DreamingDeps): Promise<FullDeps> {
  return {
    now: deps.now ?? (() => Date.now()),
    loadDreamingSettings:
      deps.loadDreamingSettings ??
      (async () => (await loadSettings()).dreaming ?? DEFAULT_DREAMING_SETTINGS),
    listMemories: deps.listMemories ?? (() => memoryManager.listAll()),
    recallStats: deps.recallStats ?? ((since) => memoryStorage.recallStats(since)),
    insertRun: deps.insertRun ?? ((run) => memoryStorage.insertDreamRun(run)),
    updateRun: deps.updateRun ?? ((run) => memoryStorage.updateDreamRun(run)),
    latestExecutedRun: deps.latestExecutedRun ?? (() => memoryStorage.latestExecutedDreamRun()),
    resolveLlm: deps.resolveLlm,
    runReflect:
      deps.runReflect ?? ((input) => scriptRunner.run('dreaming-reflect', input)),
    appendDreamDiary: deps.appendDreamDiary ?? ((entry) => appendDreamsEntry(entry)),
    runPromotion:
      deps.runPromotion ?? ((input) => runDreamPromotion(input)),
  };
}

// ── shouldRun 门（纯函数）──────────────────────────────────────────────────

const HOUR_MS = 3_600_000;
const EVERY_6H_MS = 6 * HOUR_MS;

/**
 * 是否到期应跑。语义为「过点补跑」：
 *   - 时点类频率（nightly-3am / midnight / twice-daily / weekly-sunday）：
 *     取 ≤ now 的最近排程时点，lastRunAt 早于它即应跑（从未跑过 → true）。
 *   - 间隔类频率（every-6h）：距上次运行 ≥ 6h。
 *   - enabled=false → 恒 false。
 */
export function shouldRun(
  nowMs: number,
  settings: DreamingSettings,
  lastRunAtMs: number | null,
): boolean {
  if (!settings.enabled) return false;

  if (settings.frequency === 'every-6h') {
    if (lastRunAtMs === null) return true;
    return nowMs - lastRunAtMs >= EVERY_6H_MS;
  }

  const slot = mostRecentSlotMs(nowMs, settings.frequency);
  if (slot === null) return false;
  return lastRunAtMs === null || lastRunAtMs < slot;
}

/** ≤ now 的最近排程时点（本地时间），ms 时间戳。时点类频率专用。 */
function mostRecentSlotMs(nowMs: number, frequency: DreamFrequency): number | null {
  const now = new Date(nowMs);
  switch (frequency) {
    case 'nightly-3am':
      return latestDailySlot(now, 3);
    case 'midnight':
      return latestDailySlot(now, 0);
    case 'twice-daily':
      // 03:00 与 15:00 两个时点，取较近者
      return Math.max(latestDailySlot(now, 3), latestDailySlot(now, 15));
    case 'weekly-sunday': {
      // 本周日 03:00；若今天就是周日但未到 3 点，回退到上周日
      const d = new Date(now);
      d.setHours(3, 0, 0, 0);
      d.setDate(d.getDate() - d.getDay()); // 回退到周日（getDay: 0=Sunday）
      if (d.getTime() > nowMs) d.setDate(d.getDate() - 7);
      return d.getTime();
    }
    case 'every-6h':
      return null; // 间隔类在 shouldRun 里单独处理
  }
}

/** 今天 hour:00；若 now 还未到该点则取昨天 hour:00。 */
function latestDailySlot(now: Date, hour: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 1);
  return d.getTime();
}

// ── 三重 taint 门（纯函数）─────────────────────────────────────────────────

/** 结构性排除的低质量 provenance 来源（R5）。 */
const TAINTED_SOURCES: ReadonlySet<string> = new Set(['auto_sync', 'dev_seed']);

/**
 * 候选排除规则（计划「provenance taint 门（三重排除）」）：
 *   1. source ∈ {auto_sync, dev_seed} —— 名册复制 / 假数据不入梦
 *   2. SESSION scope —— 会话临时上下文不该升全局（§5.3）
 *   3. 已 promotedAt 且窗口内无新召回信号 —— 防「复习噪音」重复入梦
 */
export function isTainted(memory: SemanticMemory, stat: RecallStatRecord | undefined): boolean {
  if (TAINTED_SOURCES.has(memory.source)) return true;
  if (memory.scope === 'session') return true;
  if (memory.promotedAt) {
    const lastRecalled = stat?.last_recalled_at ?? null;
    if (!lastRecalled || lastRecalled <= memory.promotedAt) return true;
  }
  return false;
}

// ── Light 阶段：信号聚合（确定性）─────────────────────────────────────────

/** content 截断上限（REM 输入长度预算）。 */
const SNIPPET_MAX = 200;

/**
 * 聚合候选：recall 事件统计 ⋈ live 记忆 → taint 门 → subject+predicate
 * 去重。窗口内至少有 1 次召回的记忆才成为候选（零信号记忆不入梦）。
 */
export function aggregateCandidates(
  memories: SemanticMemory[],
  stats: RecallStatRecord[],
): DreamCandidate[] {
  const statsById = new Map(stats.map((s) => [s.memory_id, s]));

  // 去重分组：subject+predicate 都有值的按键合并（组内取信号最强者）；
  // 缺键的记忆各自独立成组（不能与无关记忆互相吞掉）。
  const groups = new Map<string, DreamCandidate>();
  for (const m of memories) {
    const stat = statsById.get(m.id);
    if (!stat || stat.recall_count < 1) continue;
    if (isTainted(m, stat)) continue;

    const candidate: DreamCandidate = {
      memoryId: m.id,
      subject: m.subject ?? null,
      snippet: m.content.slice(0, SNIPPET_MAX),
      recallCount: stat.recall_count,
      uniqueQueryCount: stat.unique_query_count,
      lastRecalledAt: stat.last_recalled_at,
      accessCount: m.accessCount,
      importanceScore: m.importanceScore,
      imRecallCount: stat.im_recall_count ?? 0,
    };
    const key =
      m.subject && m.predicate ? `${m.subject}::${m.predicate}` : `id:${m.id}`;
    const existing = groups.get(key);
    if (!existing || compareCandidates(candidate, existing) > 0) {
      groups.set(key, candidate);
    }
  }
  return Array.from(groups.values());
}

/** 组内 keeper 判定：recall 次数 > unique query 数 > 最近召回。 */
function compareCandidates(a: DreamCandidate, b: DreamCandidate): number {
  if (a.recallCount !== b.recallCount) return a.recallCount - b.recallCount;
  if (a.uniqueQueryCount !== b.uniqueQueryCount) return a.uniqueQueryCount - b.uniqueQueryCount;
  return (a.lastRecalledAt ?? '').localeCompare(b.lastRecalledAt ?? '');
}

// ── 运行编排 ───────────────────────────────────────────────────────────────

/** status='running' 超过此时长视为崩溃残留，重入续跑。 */
const STALE_RUN_MS = 2 * HOUR_MS;

/** 并发保护：同一渲染进程内多个 tick 不并发跑梦境。 */
let inFlight = false;

/**
 * 一次梦境 tick 的完整处理。永不抛出——所有失败收敛进 dream_runs.error。
 * 返回写入的 run 记录（gate-skip 也会落行）；并发重入时返回 null。
 */
export async function runDreaming(deps: DreamingDeps = {}): Promise<DreamRunRecord | null> {
  if (inFlight) return null;
  inFlight = true;
  try {
    try {
      return await runDreamingInner(deps);
    } catch (err) {
      // 建行/读设置阶段的失败没有 run 行可收敛——只记日志，不上抛
      // （cronBridge 的 handler 不弹窗、不阻断其他 memory cron 事件）。
      console.warn('[dreaming] tick failed before run creation:', err);
      return null;
    }
  } finally {
    inFlight = false;
  }
}

async function runDreamingInner(deps: DreamingDeps): Promise<DreamRunRecord | null> {
    const d = await resolveDeps(deps);
    const nowMs = d.now();
    const nowIso = new Date(nowMs).toISOString();

    const settings = await d.loadDreamingSettings();
    const lastExecuted = await d.latestExecutedRun();
    const lastRunAtMs = lastExecuted ? Date.parse(lastExecuted.started_at) : null;

    // ── shouldRun 门 ────────────────────────────────────────────────────
    if (!shouldRun(nowMs, settings, Number.isFinite(lastRunAtMs) ? lastRunAtMs : null)) {
      const skipRun: DreamRunRecord = {
        id: `dream-${cryptoId()}`,
        started_at: nowIso,
        finished_at: nowIso,
        phase: 'gate',
        status: 'skipped',
        signals_json: JSON.stringify({
          gate: {
            reason: settings.enabled ? 'not_due' : 'disabled',
            frequency: settings.frequency,
          },
        } satisfies DreamRunSignals),
        preimage_json: null,
        error: null,
      };
      await d.insertRun(skipRun);
      return skipRun;
    }

    // ── 崩溃续跑：上次运行卡在 running 且已过期 → 复用该行续跑 ──────────
    let run: DreamRunRecord;
    const staleRunning =
      lastExecuted &&
      lastExecuted.status === 'running' &&
      nowMs - Date.parse(lastExecuted.started_at) > STALE_RUN_MS;
    if (staleRunning) {
      run = lastExecuted;
    } else {
      run = {
        id: `dream-${cryptoId()}`,
        started_at: nowIso,
        finished_at: null,
        phase: 'light',
        status: 'running',
        signals_json: '{}',
        preimage_json: null,
        error: null,
      };
      await d.insertRun(run);
    }

    try {
      const signals: DreamRunSignals = safeParseSignals(run.signals_json);
      // Light 窗口 = 上次 executed 运行的 started_at 之后的新事件（严格大于，
      // 见 dream_recall_stats）。续跑时窗口已落在 signals_json 里，原样沿用
      // （检查点幂等——不重复消费同一批事件）。
      const effectiveSince = staleRunning
        ? (signals.window?.since ?? null)
        : lastExecuted
          ? lastExecuted.started_at
          : null;

      // ── Light 阶段（确定性，重入安全）─────────────────────────────────
      if (run.phase === 'gate' || run.phase === 'light') {
        const [memories, stats] = await Promise.all([
          d.listMemories(),
          d.recallStats(effectiveSince),
        ]);
        const candidates = aggregateCandidates(memories, stats);
        signals.window = { since: effectiveSince, until: nowIso };
        signals.light = {
          status: 'done',
          candidateCount: candidates.length,
          candidates,
          finishedAt: new Date(d.now()).toISOString(),
        };
        run.phase = 'rem';
        run.signals_json = JSON.stringify(signals);
        await d.updateRun(run);
      }

      // ── REM 阶段（U4：LLM 主题反思 + 逐条评分 + DREAMS.md 日记）───────
      if (run.phase === 'rem') {
        const finishedAt = new Date(d.now()).toISOString();
        const llm = d.resolveLlm?.() ?? null;
        const candidates = signals.light?.candidates ?? [];
        if (!llm) {
          signals.rem = { status: 'skipped', reason: 'no_llm_credentials', finishedAt };
        } else if (candidates.length === 0) {
          signals.rem = { status: 'skipped', reason: 'no_candidates', finishedAt };
        } else {
          const date = new Date(d.now()).toISOString().slice(0, 10);
          const res = await d.runReflect({
            candidates,
            date,
            provider: llm.provider,
            model: llm.model,
            apiKey: llm.apiKey,
            baseUrl: llm.baseUrl,
            api: llm.api,
          });
          if (!res.success || !res.data) {
            // LLM 失败 / 返回非 JSON：优雅降级，不阻断下次运行
            signals.rem = {
              status: 'skipped',
              reason: res.error ?? res.data?.notes ?? 'reflect_failed',
              finishedAt,
            };
          } else {
            // 日记落盘失败不阻断阶段完成——只记 diaryAppended=false
            let diaryAppended = false;
            if (res.data.diary) {
              try {
                await d.appendDreamDiary(formatDiaryEntry(date, res.data.diary));
                diaryAppended = true;
              } catch (err) {
                console.warn('[dreaming] DREAMS.md append failed (non-fatal):', err);
              }
            }
            signals.rem = {
              status: 'done',
              themes: res.data.themes,
              scores: res.data.scores,
              diaryAppended,
              finishedAt,
            };
          }
        }
        run.phase = 'deep';
        run.signals_json = JSON.stringify(signals);
        await d.updateRun(run);
      }

      // ── Deep 阶段（U3 打分门 + IM 确认门 + U5 晋升执行）────────────────
      if (run.phase === 'deep') {
        const finishedAt = new Date(d.now()).toISOString();
        const llm = d.resolveLlm?.() ?? null;
        const candidates = signals.light?.candidates ?? [];
        if (!llm) {
          signals.deep = { status: 'skipped', reason: 'no_llm_credentials', finishedAt };
        } else if (candidates.length === 0) {
          signals.deep = { status: 'skipped', reason: 'no_candidates', finishedAt };
        } else {
          const remScores = signals.rem?.scores ?? {};
          const scored = candidates.map((c) => ({
            candidate: c,
            result: scoreCandidate(
              {
                recallCount: c.recallCount,
                uniqueQueryCount: c.uniqueQueryCount,
                lastRecalledAt: c.lastRecalledAt,
                accessCount: c.accessCount,
                relevance: remScores[c.memoryId]?.relevance ?? 0,
                conceptualRichness: remScores[c.memoryId]?.richness ?? 0,
              },
              d.now(),
            ),
          }));
          const passed = scored.filter((s) => s.result.passed);
          // IM provenance 确认门（prompt injection 防线）：provenance 可追溯
          // 到 IM 渠道外部消息的候选，过门也不自动写回——落 needs_user_confirm
          // 队列（signals_json），等 U6 UI 用户确认后才执行。
          const imGated = passed.filter((s) => s.candidate.imRecallCount > 0);
          const promotable = passed.filter((s) => s.candidate.imRecallCount === 0);

          let promotion: DreamPromotionOutcome | null = null;
          if (promotable.length > 0) {
            promotion = await d.runPromotion({
              runId: run.id,
              runStartedAt: run.started_at,
              candidates: promotable.map((s) => s.candidate),
              llm,
              // 铁律：preimage 先于任何写操作落盘（promotion.ts 在任何
              // 记忆写回之前 await 这个回调）。
              persistPreimage: async (preimageJson) => {
                run.preimage_json = preimageJson;
                await d.updateRun(run);
              },
            });
          }

          signals.deep = {
            status: 'done',
            scoredCount: scored.length,
            passedCount: passed.length,
            promoted: promotion?.promotedIds ?? [],
            needsUserConfirm: imGated.map((s) => ({
              memoryId: s.candidate.memoryId,
              snippet: s.candidate.snippet,
              score: s.result.score,
            })),
            promotion: promotion
              ? { status: promotion.status, reason: promotion.reason, error: promotion.error }
              : { status: 'skipped', reason: 'no_passed_candidates' },
            finishedAt,
          };
        }
        run.signals_json = JSON.stringify(signals);
      }

      run.status = 'success';
      // 晋升安全闸失败（校验拒绝 / 执行错误）不使整轮失败，但按计划在
      // dream_runs.error 留痕（preimage 已存、零写回）。
      if (signals.deep?.promotion?.status === 'failed') {
        run.error = signals.deep.promotion.error ?? 'promotion failed';
      }
      run.finished_at = new Date(d.now()).toISOString();
      await d.updateRun(run);
      return run;
    } catch (err) {
      // 阶段失败：记录错误，不阻塞下次运行（检查点幂等——下次 tick 续跑）。
      run.status = 'failed';
      run.error = err instanceof Error ? err.message : String(err);
      run.finished_at = new Date(d.now()).toISOString();
      await d.updateRun(run).catch(() => {});
      return run;
    }
}

function safeParseSignals(json: string): DreamRunSignals {
  try {
    return JSON.parse(json) as DreamRunSignals;
  } catch {
    return {};
  }
}
