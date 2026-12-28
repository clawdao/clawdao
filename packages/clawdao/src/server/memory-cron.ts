/**
 * src/memory-cron.ts — Pi Gateway internal cron for the memory subsystem.
 *
 * Distinct from `cron-service.ts` (which schedules user-facing tasks). This
 * file runs the four system-internal jobs the memory redesign needs:
 *
 *   - **daily-consolidate** (03:00 local) — Runs the daily LLM consolidator
 *     skill via ScriptRunner. Dedup + decay + KB-promotion proposals.
 *
 *   - **evict-expired** (04:00 local) — Deletes memories whose `expires_at`
 *     has passed. Light-weight; runs even when the consolidator is skipped.
 *
 *   - **session-extract-sweep** (every 30 minutes) — Branch C of the P0 #1
 *     review-followup. Asks the renderer to look at all sessions, find those
 *     whose `lastExtractedAt < lastMessageTime` AND `now - lastMessageTime
 *     > 30 minutes`, and run extraction on them. The actual extraction lives
 *     in the renderer (where state.session.sessions is); we just emit the
 *     bus event to trigger it.
 *
 *   - **dreaming-tick** (hourly at :07) — v1.0.28 Dreaming pipeline trigger.
 *     The gateway only ticks; the renderer-side orchestrator
 *     (`services/memory/dreaming/orchestrator.ts`) applies the shouldRun
 *     gate (user frequency setting + last run time) and drives the
 *     Light → REM → Deep phases. Hourly cadence keeps missed runs cheap to
 *     catch up (drain semantics) without the gateway needing dynamic cron.
 *
 * Background: these crons are intentionally *internal* — they should not
 * appear in the user-visible scheduled-task UI. They live in the Pi Gateway
 * so they fire whenever the gateway is up, regardless of whether the Tauri
 * desktop window is open.
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-001-feat-memory-system-redesign.md
 * (Phase 5 M5.1 + Flow 6 daily consolidation), with P0 #1 + P0 #2 follow-ups
 * from the multi-persona review on 2026-06-13.
 */

import { Cron } from 'croner';
import { busPublish } from './ws-bus';
import { runScript } from './script-runner';

// ── Config ─────────────────────────────────────────────────────────────────

/**
 * The bus topic the renderer subscribes to for memory-related triggers.
 * Mirrors the `clawdao:memory:cron` SSE channel that
 * `services/memory/cronBridge.ts` (renderer side) listens on.
 */
const MEMORY_CRON_TOPIC = 'clawdao:memory:cron';

interface CronSpec {
  name: string;
  schedule: string;
  description: string;
  job: () => Promise<void>;
}

let running = false;
const cronInstances: Cron[] = [];

// ── Job implementations ────────────────────────────────────────────────────

/**
 * Daily consolidation — runs `runDailyConsolidation` via the renderer.
 *
 * We don't run consolidation inside the gateway because it needs the renderer
 * to apply LLM proposals (memoryManager.delete/update lives in the renderer,
 * not the gateway). Instead, the gateway emits a bus event; renderer
 * subscribes and acts.
 */
async function runDailyConsolidate(): Promise<void> {
  console.log('[memory-cron] daily-consolidate: emitting trigger');
  busPublish(MEMORY_CRON_TOPIC, {
    type: 'memory:consolidate-daily',
    timestamp: new Date().toISOString(),
    payload: null,
  });
}

/**
 * Evict expired memories — also delegated to the renderer (Tauri SQLite
 * lives behind invoke; the gateway doesn't have a direct DB handle).
 */
async function runEvictExpired(): Promise<void> {
  console.log('[memory-cron] evict-expired: emitting trigger');
  busPublish(MEMORY_CRON_TOPIC, {
    type: 'memory:evict-expired',
    timestamp: new Date().toISOString(),
    payload: null,
  });
}

/**
 * Session-extract sweep (P0 #1 branch C).
 *
 * Renderer-side handler scans all sessions, picks those with new content
 * since their last extraction and at least 30 minutes idle, and runs
 * onSessionEnd extraction on each.
 */
async function runSessionExtractSweep(): Promise<void> {
  console.log('[memory-cron] session-extract-sweep: emitting trigger');
  busPublish(MEMORY_CRON_TOPIC, {
    type: 'memory:session-extract-sweep',
    timestamp: new Date().toISOString(),
    payload: null,
  });
}

/**
 * Dreaming tick (v1.0.28). Pure trigger — no business logic in the gateway.
 * The renderer's dreaming orchestrator owns the shouldRun gate and the
 * three-phase pipeline.
 */
async function runDreamingTick(): Promise<void> {
  console.log('[memory-cron] dreaming-tick: emitting trigger');
  busPublish(MEMORY_CRON_TOPIC, {
    type: 'memory:dreaming-tick',
    timestamp: new Date().toISOString(),
    payload: null,
  });
}

// ── Job table ──────────────────────────────────────────────────────────────

/**
 * ⭐ v1.0.38 / plan 166 W1-2 —— 空间索引兜底刷新（**内部** job，不进用户可见的定时任务 UI）。
 *
 * 动态 import：memory-cron 在 boot 早期就被载入，而 space-watcher 依赖 commands/*
 * （要 DB 就绪）⇒ 静态 import 会把整条命令链拖进启动路径。
 */
async function runSpaceIndexRefresh(): Promise<void> {
  const { ensureSpaceWatcherOnCurrentRoot, triggerSpaceIndexScan } = await import('./space-watcher');
  ensureSpaceWatcherOnCurrentRoot(); // 根变了 / 之前没挂上 ⇒ 补挂
  triggerSpaceIndexScan('cron');
}

/**
 * ⭐ v1.0.38 / plan 166 W2-5 —— 记忆 ↔ 知识库链接的失效清理（**内部** job）。
 *
 * 动态 import：与 `space-index-refresh` 同款理由 —— memory-cron 在 boot 早期载入，
 * 而校验模块要 DB 就绪。
 *
 * ⚠️ 它**不会**因为「枚举不到文档」而删链接（`mklink_verify` 内部 fail-closed），
 * 所以这个 job 可以放心地每 6 小时跑一次。
 */
async function runKbLinkVerify(): Promise<void> {
  const { mklinkVerifyAll } = await import('./commands/kb-link-verify');
  const results = mklinkVerifyAll();
  const removed = results.reduce((n, r) => n + r.removed, 0);
  const skipped = results.filter((r) => r.skipped).length;
  if (removed > 0 || skipped > 0) {
    console.log(
      `[memory-cron] kb-link-verify: ${results.length} 个库，删除失效链接 ${removed} 条，跳过 ${skipped} 个库`,
    );
  }
}

/**
 * ⭐ v1.0.38 / plan 166 W2-1 —— 持久化知识图谱的定期重建（**内部** job）。
 *
 * 图是派生数据（真值在 `kb_file_index` 与 `memory_kb_links`），整表重建成本与索引规模同阶。
 * 动态 import：与 `space-index-refresh` 同款理由（memory-cron 在 boot 早期载入）。
 */
/**
 * ⭐ v1.0.38 / plan 166 W2-6 —— 空间 L4 AI 整理的**唤醒**（**内部** job）。
 *
 * ⚠️ **只是触发器**：频率门在 sidecar（`space_ai_due`：每周 / 每月 / 关闭 + 上次运行时间），
 * 凭据与落盘在渲染侧（与 `dreaming-tick` 同款）⇒ **应用关闭时不会跑**，
 * 下次打开时靠「过点补跑」语义补上。
 */
async function runSpaceAiTick(): Promise<void> {
  console.log('[memory-cron] space-ai-tick: emitting trigger');
  busPublish(MEMORY_CRON_TOPIC, {
    type: 'space:ai-organize-tick',
    timestamp: new Date().toISOString(),
    payload: null,
  });
}

async function runKgSync(): Promise<void> {
  const { kgSync } = await import('./commands/space-kg');
  const r = kgSync();
  console.log(
    `[memory-cron] kg-sync: ${r.fileNodes} 文件节点 / ${r.memoryNodes} 记忆节点 / ${r.edges} 边`,
  );
}

const JOBS: CronSpec[] = [
  {
    name: 'daily-consolidate',
    // 03:00 every day — chosen for low-traffic hour. Crontab format
    // (minute hour day month weekday).
    schedule: '0 3 * * *',
    description: 'Run the daily memory consolidator (dedup + decay + KB promotion)',
    job: runDailyConsolidate,
  },
  {
    name: 'evict-expired',
    schedule: '0 4 * * *',
    description: 'Delete memories whose expires_at has passed',
    job: runEvictExpired,
  },
  {
    name: 'session-extract-sweep',
    // Every 30 minutes — frequent enough that no idle session is more than
    // ~30 minutes from being learned from; light enough that the renderer
    // can debounce per-session within the handler.
    schedule: '*/30 * * * *',
    description: 'Find idle sessions with new content; trigger extraction',
    job: runSessionExtractSweep,
  },
  {
    name: 'space-index-refresh',
    // 每 10 分钟 —— **兜底**：watcher 漏事件 / 机器睡眠 / 空间根未挂载 / 平台不支持
    // 递归监听时，索引仍然会被追上。扫描是增量的（没变的文件只 stat），很便宜。
    schedule: '*/10 * * * *',
    description: 'Incrementally refresh the space file index (watcher fallback)',
    job: runSpaceIndexRefresh,
  },
  {
    name: 'kg-sync',
    // 每 15 分钟（:13，避开整点）—— 图是派生数据，跟在索引刷新（*/10）后面。
    schedule: '13 */15 * * *',
    description: 'Rebuild the persistent knowledge graph (files + memories)',
    job: runKgSync,
  },
  {
    name: 'kb-link-verify',
    // 每 6 小时（:23，避开整点）—— 链接失效是低频事件，且校验是纯 SQL、很便宜。
    schedule: '23 */6 * * *',
    description: 'Verify memory↔KB links; clean stale ones (plan 166 W2-5)',
    job: runKbLinkVerify,
  },
  {
    name: 'space-ai-tick',
    // 每小时（:41，避开整点与其它 job）—— 固定 tick 只是唤醒；
    // 真正的频率门在 `space_ai_due`（用户设的周期 + 上次运行时间）。
    schedule: '41 * * * *',
    description: 'Hourly wakeup for the space L4 AI organize pipeline (plan 166 W2-6)',
    job: runSpaceAiTick,
  },
  {
    name: 'dreaming-tick',
    // Hourly at :07 — avoids the top-of-hour herd. The renderer gates on the
    // user's frequency setting, so the fixed hourly tick is only a wakeup;
    // missed ticks are caught up via the bus drain on next app open.
    schedule: '7 * * * *',
    description: 'Hourly wakeup for the Dreaming memory-consolidation pipeline',
    job: runDreamingTick,
  },
];

// ── Lifecycle ──────────────────────────────────────────────────────────────

/**
 * Start the internal memory crons. Idempotent — calling twice does nothing.
 * The gateway entry point (`pi-gateway.ts`) calls this once at boot.
 */
export function startMemoryCron(): void {
  if (running) return;
  running = true;
  for (const spec of JOBS) {
    try {
      const c = new Cron(spec.schedule, { name: spec.name, paused: false }, () => {
        spec.job().catch((err) => {
          console.error(`[memory-cron] ${spec.name} failed:`, err);
        });
      });
      cronInstances.push(c);
      console.log(`[memory-cron] registered '${spec.name}' (${spec.schedule}) — ${spec.description}`);
    } catch (err) {
      console.error(`[memory-cron] failed to register '${spec.name}':`, err);
    }
  }
  console.log(`[memory-cron] started with ${cronInstances.length}/${JOBS.length} jobs`);
}

/** Stop all internal memory crons. Idempotent. */
export function stopMemoryCron(): void {
  for (const c of cronInstances) {
    try { c.stop(); } catch { /* swallow */ }
  }
  cronInstances.length = 0;
  running = false;
  console.log('[memory-cron] stopped');
}

/**
 * Trigger a job by name immediately. Used by `/api/memory/cron/run` for
 * manual testing without waiting for the schedule.
 */
export async function runMemoryCronByName(name: string): Promise<{ success: boolean; error?: string }> {
  const spec = JOBS.find((j) => j.name === name);
  if (!spec) return { success: false, error: `Unknown memory cron: ${name}` };
  try {
    await spec.job();
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** List registered memory crons (for `/api/memory/cron/list`). */
export function listMemoryCrons(): Array<{ name: string; schedule: string; description: string; nextRun: string | null }> {
  return JOBS.map((spec, i) => {
    const c = cronInstances[i];
    let nextRun: string | null = null;
    try {
      const next = c?.nextRun();
      nextRun = next ? next.toISOString() : null;
    } catch {
      nextRun = null;
    }
    return { name: spec.name, schedule: spec.schedule, description: spec.description, nextRun };
  });
}

// `runScript` is intentionally imported but not used directly above — kept
// available so future jobs can call into the script registry without an
// extra import line. Avoids the "unused import" lint by re-exporting it.
export { runScript };
