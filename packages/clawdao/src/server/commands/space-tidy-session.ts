/**
 * `space-tidy-session.ts` —— **整理员会话的解析、只读标记与运行收口**（v1.0.38）。
 *
 * ## 为什么单独一个文件
 *
 * 三个入口都要用到同一套东西：
 * - `space_ai_dispatch`（定时：后台直接派工）；
 * - `space_ai_prepare`（手动：先把说明放进会话输入框，用户可改可停）；
 * - `pi-runtime` 的回合结束钩子（收口「用户发了但整理员没提交」的运行）。
 *
 * ⇒ 「整理员是谁 / 会话 key 是什么 / 这一轮是不是整理轮」只能有**一份**实现。
 *
 * ## ⭐ 「只读整理轮」标记（用户 2026-12-08 拍板）
 *
 * 手动路径下**用户自己点发送**，所以派工 request 里没有 `tidyMode` 可传 ——
 * 工具面收口改由**会话级标记**保证：`space_ai_prepare` 打标 ⇒
 * `pi-runtime` 算活跃工具时看到标记就走 `TIDY_TOOLS`（只读）⇒ 回合结束清标。
 *
 * ⚠️ 定时路径**不打这个标**（它在 request 里显式带 `tidyMode: true`）——
 *   否则用户在整理员会话里普通聊一句，就会把在飞的那轮整理误判成「该收口」。
 *
 * @module server/commands/space-tidy-session
 */

import { employeeCreate } from './employee';
import { readRoster, type RosterEmployee } from '../extensions/employee-roster';
import { spaceAiRunFinish } from './space-ai-organize';
import { LEGACY_EMPLOYEE_PREFIX } from '../session-identity';

/** 固定整理员的名字（解析与创建都用它；改名 ⇒ 找不到 ⇒ 再建一个新的）。 */
export const TIDY_EMPLOYEE_NAME = '整理员';

/** 整理员的 system_prompt（创建时写入；**只描述角色与工作方式**）。 */
export const TIDY_EMPLOYEE_SYSTEM_PROMPT = [
  '你是「整理员」，ClawDao 组织里专职的空间知识库整理员工。',
  '',
  '职责：对派给你的候选文件做整理审查，产出整理提案（补标签 / 建主题摘要页 /',
  '建议移入垃圾箱 / 提示断链、重复、孤立）。你**只提案、不动文件**——所有落盘都由用户在整理',
  '面板逐条确认后才发生；整理轮里你的工具面本来就只有「列 / 读 / 搜 / 提交」四个。',
  '',
  '工作方式：候选清单和提交方式都在任务说明里；**先按元数据判文件层面去留**，',
  '拿不准的再用 space_read 读内容（任务说明里有数量与字节上限）；',
  '拿不准的宁可不提；完成后必须调用 space_tidy_submit 提交（没有提案也要提交空数组），',
  '然后简短总结你的结论。',
].join('\n');

/** 整理员的**固定会话** key（历史集中在这一个会话里，用户拍板）。 */
export function tidySessionKeyFor(employeeId: string): string {
  return `${LEGACY_EMPLOYEE_PREFIX}${employeeId}`;
}

export interface TidierDeps {
  createEmployee: typeof employeeCreate;
  readRoster: typeof readRoster;
}

function defaultTidierDeps(): TidierDeps {
  return { createEmployee: employeeCreate, readRoster };
}

/**
 * 解析固定整理员；不存在 ⇒ 用 `employeeCreate` 建一个。
 *
 * ⚠️ org_id 取花名册里第一条员工的 org（跟随现有组织），空花名册 ⇒ 'default'。
 */
export function ensureTidier(
  deps: TidierDeps = defaultTidierDeps(),
): { employee: RosterEmployee; created: boolean } {
  const roster = deps.readRoster();
  const existing = roster.find((e) => e.name === TIDY_EMPLOYEE_NAME);
  if (existing) return { employee: existing, created: false };
  const orgId = roster[0]?.orgId || 'default';
  deps.createEmployee({
    input: {
      name: TIDY_EMPLOYEE_NAME,
      title: '空间知识库整理员',
      role: 'member',
      orgId,
      systemPrompt: TIDY_EMPLOYEE_SYSTEM_PROMPT,
      capabilities: ['space-tidy'],
      description: 'ClawDao 内置：空间（知识库）AI 整理的固定执行者。由整理面板派工使用。',
    },
  });
  const created = deps.readRoster().find((e) => e.name === TIDY_EMPLOYEE_NAME);
  if (!created) throw new Error('space-tidy-session: 整理员创建后仍找不到（落库异常）');
  return { employee: created, created: true };
}

/* ───────────────────────────── 只读整理轮标记 ───────────────────────────── */

/**
 * 已 `prepare`（用户还没发 / 正在跑）的整理会话。
 *
 * ⚠️ **进程内**状态：重启后标记丢失 ⇒ 那一轮退回「全工具面」。
 * 这是**如实**的取舍：标记只用来在「用户还没发」和「刚发出去」之间收紧工具面，
 * 真正的安全边界仍然由「提案必须过 `spaceAiRunFinish` 校验 + 用户逐条确认」保证。
 */
const preparedSessions = new Set<string>();

export function markTidySessionPrepared(sessionKey: string): void {
  const key = (sessionKey ?? '').trim();
  if (!key) return;
  preparedSessions.add(key);
}

export function clearTidySessionPrepared(sessionKey: string): void {
  const key = (sessionKey ?? '').trim();
  preparedSessions.delete(key);
}

export function isTidySessionPrepared(sessionKey: string | undefined | null): boolean {
  if (!sessionKey) return false;
  return preparedSessions.has(sessionKey.trim());
}

/** 清掉所有标记（取消运行时用 —— 一次最多只有一轮在飞）。 */
export function clearAllTidySessionsPrepared(): void {
  preparedSessions.clear();
}

/* ─────────────────────── 「这一轮真的在跑吗」判据 ─────────────────────── */

/**
 * ⭐⭐⭐ v1.0.38（真机 2026-12-08 09:22 → 09:23）—— 判据从「进程内记忆」换成
 * **「整理员会话此刻有没有在飞的回合」**（唯一真值：`pi-runtime.hasActivePrompt`）。
 *
 * ## 为什么必须换（真机取证）
 *
 * 上一版记的是**进程内** `preparedRuns`（这一轮 prepare 建出来的 runId + 用户发没发）。
 * 真机时间线（`logs/agent-server.log` + `kb_ai_runs` 实测）：
 *
 * - 08:42:40 旧 sidecar 启动（源码里**还没有**「顶掉」这回事）；
 * - 09:22:31 用户点「AI 整理」⇒ 建了 `running` 记录 `fcb5d30f…`，说明进了输入框，**没点发送**；
 * - 09:23:30 应用重启 ⇒ 新 sidecar 进程里 `preparedRuns` **是空的**，而 DB 里那条 `running` 还在
 *   ⇒ 再点一次：`getPreparedRun()` 返回 null ⇒ 不顶掉 ⇒ `space_ai_run_begin` 抛错
 *   ⇒ 用户只能干等 1 小时陈旧回收，或自己去点「取消这轮」。
 *
 * ⇒ 「进程内记忆」在**重启 / 旧版本建的记录**面前一律失明。
 * 而「这一轮真的在跑吗」其实只有一个权威答案：**会话上有没有在飞的 prompt**
 * （`promptEmployee` 在 `session.prompt()` 前登记、finally 清；派工路径同样登记）。
 *
 * ## 判据与安全性
 *
 * - 会话**有**在飞回合 ⇒ 真在跑 ⇒ **不顶**，让用户先停（并行两轮会让提案串）；
 * - 会话**没有**在飞回合 ⇒ 那条 `running` 必然是「用户没发」或「重启遗留的孤儿」⇒ **顶掉**；
 * - 判不出来（读不到登记表）⇒ **保守当作在跑**（宁可让用户点一次取消，也不悄悄并行两轮）。
 *
 * ⚠️ 顶掉是安全的：即使极端竞态下旧回合后来才提交，`spaceAiRunFinish` 对非 `running`
 * 的运行**直接抛错**（「已是 failed，不能重复结束」）⇒ 只会响亮失败，不会静默写坏数据。
 */
export type TidyTurnLiveness = (sessionKey: string) => boolean;

function defaultTurnLiveness(sessionKey: string): boolean {
  try {
    // ⛔ 延迟 require：pi-runtime 反向依赖本文件（工具面收口），静态 import 会成环。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { hasActivePrompt } = require('../pi-runtime') as typeof import('../pi-runtime');
    return hasActivePrompt(sessionKey) === true;
  } catch (err) {
    console.warn('[space-tidy-session] 读不到在飞回合登记表 ⇒ 保守当作「还在跑」：', err);
    return true;
  }
}

/** DB 里此刻那条 `running` 的整理运行（没有 ⇒ null）。 */
function latestRunningRunId(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb() as unknown as {
      prepare: (sql: string) => { get: (...p: unknown[]) => unknown };
    };
    const row = db
      .prepare("SELECT id FROM kb_ai_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")
      .get() as { id: string } | undefined;
    return row?.id ?? null;
  } catch (err) {
    console.warn('[space-tidy-session] 查 running 运行失败：', err);
    return null;
  }
}

/** 上一轮被顶掉时写进运行记录的原因（如实，不谎称「用户取消了」）。 */
const SUPERSEDED_REASON =
  '没有在飞的整理回合（上一轮没有发送，或应用重启后遗留），已被新一轮整理取代';

export interface SupersedeTidyRunResult {
  /** 真的被顶掉（收口成 failed）的上一轮 runId；没有 ⇒ null。 */
  supersededRunId: string | null;
  /** 上一轮**真的在跑**（不能顶）的 runId；没有 ⇒ null。 */
  blockedRunId: string | null;
}

/**
 * 新一轮 prepare 之前：**这一轮真的在跑吗**？没在跑就把上一轮顶掉。
 *
 * @param sessionKey 整理员的固定会话 key
 * @param deps.isTurnInFlight 注入判据（测试用；默认读 `pi-runtime.hasActivePrompt`）
 */
export function supersedeStaleTidyRun(
  sessionKey: string,
  deps?: { isTurnInFlight?: TidyTurnLiveness },
): SupersedeTidyRunResult {
  const runId = latestRunningRunId();
  if (!runId) return { supersededRunId: null, blockedRunId: null };

  const inFlight = (deps?.isTurnInFlight ?? defaultTurnLiveness)(sessionKey);
  if (inFlight) return { supersededRunId: null, blockedRunId: runId };

  const settled = settleTidyRunIfRunning(runId, SUPERSEDED_REASON);
  // 会话上此刻没有在飞回合 ⇒ 顺手清掉「只读整理轮」标记（它本来就该随上一轮结束）
  clearTidySessionPrepared(sessionKey);
  return { supersededRunId: settled ? runId : null, blockedRunId: null };
}

/* ───────────────────────────── 运行收口 ───────────────────────────── */

/**
 * 把「还在 running」的运行如实收口成 failed（**绝不留假成功**）。
 *
 * ⚠️ 只在 status 仍是 `running` 时动手（整理员已经提交过 ⇒ 不碰）。
 * @returns 是否真的收口了一条
 */
export function settleTidyRunIfRunning(runId: string, error?: string): boolean {
  try {
    // ⛔ 延迟 require：db.ts 的加载顺序不能被 commands 层搅乱。
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb() as unknown as {
      prepare: (sql: string) => { get: (...p: unknown[]) => unknown };
    };
    const run = db.prepare('SELECT status FROM kb_ai_runs WHERE id = ?').get(runId) as
      | { status: string }
      | undefined;
    if (!run || run.status !== 'running') return false;
    spaceAiRunFinish({
      runId,
      error: error ?? '整理员回合已结束但未调用 space_tidy_submit（没有产出提案）',
    });
    return true;
  } catch (err) {
    console.warn('[space-tidy-session] settleTidyRunIfRunning failed:', err);
    return false;
  }
}

/**
 * 回合结束钩子（`pi-runtime.promptEmployee` 的 finally 调它）。
 *
 * 只处理**被 prepare 标记过**的会话：那一轮是用户自己发的，
 * 回合结束（正常 / 抛错 / 用户点停止）就必须收口，否则运行会永远卡在 `running`
 * ⇒ 挡住下一次整理（`space_ai_run_begin` 见到 running 直接抛错）。
 */
export function settleTidyRunsOnTurnEnd(sessionKey: string | undefined | null): void {
  if (!isTidySessionPrepared(sessionKey)) return;
  clearTidySessionPrepared(sessionKey as string);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb() as unknown as {
      prepare: (sql: string) => { get: (...p: unknown[]) => unknown };
    };
    const run = db
      .prepare("SELECT id FROM kb_ai_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")
      .get() as { id: string } | undefined;
    if (!run) return;
    settleTidyRunIfRunning(run.id);
  } catch (err) {
    console.warn('[space-tidy-session] settleTidyRunsOnTurnEnd failed:', err);
  }
}

export interface SpaceAiRunCancelResult {
  ok: boolean;
  runId?: string;
  /** 取消后的状态（`failed` = 已收口；其它 = 本来就不是 running，幂等不动）。 */
  status?: string;
  error?: string;
}

/**
 * `space_ai_run_cancel` —— 用户主动取消一轮整理（**幂等**）。
 *
 * 典型场景：点了「AI 整理」但改完提示词后决定不发了；或整理员跑偏了想重来。
 * 不取消的话那条 `running` 会一直占着（最长到 1 小时的陈旧回收）。
 */
export function spaceAiRunCancel(args: Record<string, unknown>): SpaceAiRunCancelResult {
  const runId = args.runId;
  if (typeof runId !== 'string' || !runId.trim()) {
    return { ok: false, error: 'space_ai_run_cancel: runId 必须是非空字符串' };
  }
  const id = runId.trim();
  const reason =
    typeof args.reason === 'string' && args.reason.trim()
      ? args.reason.trim()
      : '用户取消了这次整理';
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMainDb } = require('../db') as typeof import('../db');
    const db = getMainDb() as unknown as {
      prepare: (sql: string) => { get: (...p: unknown[]) => unknown };
    };
    const run = db.prepare('SELECT status FROM kb_ai_runs WHERE id = ?').get(id) as
      | { status: string }
      | undefined;
    if (!run) return { ok: false, runId: id, error: `找不到运行 ${id}` };
    if (run.status !== 'running') {
      // 幂等：已经收口过 ⇒ 不动（如实回报当前状态）
      return { ok: true, runId: id, status: run.status };
    }
    spaceAiRunFinish({ runId: id, error: reason });
    clearAllTidySessionsPrepared();
    return { ok: true, runId: id, status: 'failed' };
  } catch (err) {
    return { ok: false, runId: id, error: err instanceof Error ? err.message : String(err) };
  }
}
