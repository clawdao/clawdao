/**
 * `space_ai_settings_get` / `space_ai_settings_set` / `space_ai_due` —— **L4 AI 整理的周期与频率门**
 * （plan 166 W2-6 / D12）。
 *
 * ## 为什么单独一个模块
 *
 * `space-ai-organize.ts` 只管「跑一次」；「**该不该跑**」是另一件事（用户设置 + 上次运行时间），
 * 而且它会被 cron 的每小时 tick 单独调用。放在一起会让「周期设置」与「提案校验」互相牵连
 * （该文件已贴近 800 行硬门禁）。
 *
 * ## ⚠️ 两条规矩
 *
 * 1. **频率门在服务端**：`space_ai_due` 是唯一实现，渲染侧只负责「due 就跑」
 *    （否则面板与 cron 会各算一套「到没到期」）。
 * 2. **陈旧 `running` 必须被标成失败**：进程退出 / 超时会让一条记录永远卡在 `running`，
 *    不清掉就永久挡住下一次整理。
 * 3. ⭐ **窗口起点只看自动运行**（`weekly` / `monthly`）—— 手动与 L3 深度整理（`deep`）
 *    不推后周期（W2-3）；但在飞检查覆盖**所有** trigger（手动/深度在飞时自动不跑）。
 *
 * @module server/commands/space-ai-settings
 */

import { getMainDb } from '../db';
import { nowRfc3339 } from '../time';

export const SPACE_AI_FREQUENCIES = ['weekly', 'monthly', 'off'] as const;
export type SpaceAiFrequency = (typeof SPACE_AI_FREQUENCIES)[number];
/** plan §9.1 A1：默认每月（用户可改）。 */
export const SPACE_AI_DEFAULT_FREQUENCY: SpaceAiFrequency = 'monthly';

export const SPACE_AI_WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
export const SPACE_AI_MONTHLY_MS = 30 * 24 * 60 * 60 * 1000;
/** `running` 超过这个时长就当**中断**（进程退出 / 超时），不再阻塞下一次。 */
export const SPACE_AI_RUNNING_STALE_MS = 60 * 60 * 1000;

export interface SpaceAiSettings {
  frequency: SpaceAiFrequency;
  updatedAt: string | null;
}

export interface SpaceAiDueResult {
  due: boolean;
  reason: string;
  frequency: SpaceAiFrequency;
  /** 上一次**自动**运行的开始时间（手动 / deep 不计入，见模块头规矩 3）。 */
  lastRunAt: string | null;
}

/* ───────────────────────────── 设置 ───────────────────────────── */

export function spaceAiSettingsGet(): SpaceAiSettings {
  const row = getMainDb()
    .prepare('SELECT frequency, updated_at FROM space_ai_settings WHERE id = 1')
    .get() as { frequency: string; updated_at: string } | undefined;
  if (!row) return { frequency: SPACE_AI_DEFAULT_FREQUENCY, updatedAt: null };
  const frequency = (SPACE_AI_FREQUENCIES as readonly string[]).includes(row.frequency)
    ? (row.frequency as SpaceAiFrequency)
    : SPACE_AI_DEFAULT_FREQUENCY;
  return { frequency, updatedAt: row.updated_at ?? null };
}

export function spaceAiSettingsSet(args: Record<string, unknown>): SpaceAiSettings {
  const raw = args.frequency;
  if (typeof raw !== 'string' || !(SPACE_AI_FREQUENCIES as readonly string[]).includes(raw)) {
    throw new Error(
      `space_ai_settings_set: frequency 必须是 ${SPACE_AI_FREQUENCIES.join(' / ')}，收到 ${String(raw)}`,
    );
  }
  const updatedAt = nowRfc3339();
  getMainDb()
    .prepare(
      `INSERT INTO space_ai_settings (id, frequency, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET frequency = excluded.frequency, updated_at = excluded.updated_at`,
    )
    .run(raw, updatedAt);
  return { frequency: raw as SpaceAiFrequency, updatedAt };
}

/* ───────────────────────────── 频率门 ───────────────────────────── */

/**
 * 上一次**自动**运行（`weekly` / `monthly`）—— 窗口起点只看它。
 *
 * ⭐ v1.0.38 / plan 166 W2-3：L3 深度整理（`trigger = 'deep'`）与手动运行**不算窗口起点**
 *   —— 否则用户点一次「深度整理」就会把月度窗口整整推后一个月。
 */
function lastAutoRunRow(): { started_at: string; status: string } | undefined {
  return getMainDb()
    .prepare(
      `SELECT started_at, status FROM kb_ai_runs
        WHERE trigger IN ('weekly', 'monthly')
        ORDER BY started_at DESC LIMIT 1`,
    )
    .get() as { started_at: string; status: string } | undefined;
}

/** 是否有**任何**运行在飞（含 manual / deep）—— 在飞就一律不让自动跑。 */
function anyRunningRow(): { id: string; started_at: string } | undefined {
  return getMainDb()
    .prepare("SELECT id, started_at FROM kb_ai_runs WHERE status = 'running' LIMIT 1")
    .get() as { id: string; started_at: string } | undefined;
}

/** 把卡在 `running` 的陈旧运行标成失败（进程退出 / 超时），否则会永远挡住下一次。 */
export function failStaleRunningRuns(nowMs: number): number {
  const cutoff = new Date(nowMs - SPACE_AI_RUNNING_STALE_MS).toISOString();
  const res = getMainDb()
    .prepare(
      `UPDATE kb_ai_runs
          SET status = 'failed', error = '运行中断（进程退出或超时）', finished_at = ?
        WHERE status = 'running' AND started_at < ?`,
    )
    .run(new Date(nowMs).toISOString(), cutoff);
  return Number(res.changes ?? 0);
}

/**
 * `space_ai_due` —— 当前该不该跑（**频率门在服务端**，渲染侧只负责「due 就跑」）。
 *
 * 语义照梦境 `shouldRun()`：过点就补跑（不是「只在整点跑」）。
 */
export function spaceAiDue(_args?: Record<string, unknown>): SpaceAiDueResult {
  const nowMs = Date.now();
  failStaleRunningRuns(nowMs);

  const { frequency } = spaceAiSettingsGet();
  const last = lastAutoRunRow();

  if (frequency === 'off') {
    return { due: false, reason: 'off', frequency, lastRunAt: last?.started_at ?? null };
  }
  // ⭐ 在飞检查覆盖 manual / deep（`last` 只看自动运行，查不到它们）
  const running = anyRunningRow();
  if (running) {
    return { due: false, reason: 'already-running', frequency, lastRunAt: last?.started_at ?? null };
  }
  if (!last) {
    return { due: true, reason: 'never-run', frequency, lastRunAt: null };
  }

  const lastMs = Date.parse(last.started_at);
  const window = frequency === 'weekly' ? SPACE_AI_WEEKLY_MS : SPACE_AI_MONTHLY_MS;
  if (!Number.isFinite(lastMs)) {
    // 时间戳坏掉 ⇒ 当作没跑过（fail-open 到「跑一次」，而不是永久静默）
    return { due: true, reason: 'bad-last-run-at', frequency, lastRunAt: last.started_at };
  }
  const due = nowMs - lastMs >= window;
  return {
    due,
    reason: due ? 'window-elapsed' : 'within-window',
    frequency,
    lastRunAt: last.started_at,
  };
}
