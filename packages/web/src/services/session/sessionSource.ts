/**
 * sessionSource.ts —— ⭐ 会话**来源标注**的唯一判据（2026-12-11 · 用户批注）
 *
 * ## 为什么需要它
 *
 * 用户批注：「把承接单和定时任务处理清楚，让它们在执行的时候更加清晰」。
 * 执行会话与用户自己聊的会话混在同一个侧栏列表里 ⇒ 用户分不清
 * 「这条是我开的对话」还是「这是定时任务 / 承接单自己跑出来的」。
 *
 * ## 判据（**只认已落地的两种来源**，不猜）
 *
 * | 来源 | 判据 | 出处 |
 * |---|---|---|
 * | 承接单 | 会话 id 以 `managed-` 开头（`<publicNo>` 后可带 12 位 hex 的 `execId`） | `managed-issues/employee.ts` `managedSessionIdOf()` |
 * | 定时任务 | ① 会话 id 形如 `task-<uuid>-<runId>`（侧写会话）；② 或标题以 `定时 · ` 开头（前端建的执行会话） | `taskQueue.slice.ts` / `cronBridge.helpers.ts` |
 *
 * ⚠️ **不认** `issue-<publicNo>`（issue-agent 认领链路，不是托管承接单），
 * 也不认任何 `dispatch` 派工会话 —— 派工是会话内临时子任务，不属于任务中心。
 *
 * ## 单一机制
 *
 * - 定时会话的**标题前缀**只有一份真值（`SCHEDULED_SESSION_TITLE_PREFIX`），
 *   建会话的一方（`taskQueue.slice.ts`）与认来源的一方（本文件）共用它；
 * - 认 key 走 `sessionKeyIdOf`（前端会话 key 的唯一归一入口），
 *   **不**用 `legacyEmployeeTopic`（那是员工级 topic，同员工所有任务会话都撞同一个 key）。
 *
 * @module services/session/sessionSource
 */
import { sessionKeyIdOf } from './sessionIdentity';

/** 定时任务执行会话的标题前缀（建会话与认来源**共用这一份**）。 */
export const SCHEDULED_SESSION_TITLE_PREFIX = '定时 · ';

/** 承接单会话 id 前缀（`managedSessionIdOf()` 的 `managed-`）。 */
const MANAGED_PREFIX = 'managed-';

/**
 * 每次执行的 `execId` 后缀：`randomUUID().replace(/-/g,'').slice(0,12)`
 * ⇒ **12 位小写十六进制**（见 `managed-issues/execution.ts` `beginManagedRun`）。
 */
const MANAGED_EXEC_SUFFIX = /-[0-9a-f]{12}$/;

/**
 * 定时任务**侧写**会话 id：`task-<scheduledTaskId(uuid)>-<runId>`
 * （`taskQueue.slice.ts`：`task-${scheduledTaskId}-${runId}`；`runId` = `generateId()`
 *   = `<base36 时间戳>-<6 位 base36>`）。
 *
 * ⚠️ 刻意**写死 UUID + runId 两段**而不是 `^task-`：宁可漏标（还有标题前缀这条兜底），
 * 也不能把别的会话误标成「定时」——误标会让用户以为某条对话是自动跑的。
 */
const SCHEDULED_TASK_SESSION_ID =
  /^task-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[a-z0-9]+-[a-z0-9]{6}$/;

/** 会话来源（`null` = 用户自己开的对话 / 派工会话 / 认不出来）。 */
export type SessionSource =
  | { kind: 'managed'; publicNo: string }
  | { kind: 'scheduled' };

/** 来源徽标文案（**唯一一份**，列表别各写一套）。 */
export const SESSION_SOURCE_LABEL: Record<SessionSource['kind'], string> = {
  managed: '承接单',
  scheduled: '定时',
};

/**
 * 定时任务执行会话在列表里的**标题文案**（2026-12-12 用户批注）。
 *
 * 批注原文：「这个是定时任务，显示定时任务+日期标题 是不是更好点」。
 * 原来这类会话的标题是任务指令原文（`定时 · 读一遍今天的日报…`）
 * ⇒ 一屏七八条全是长句子，分不清是哪一次跑出来的。
 */
export const SCHEDULED_SESSION_TITLE = '定时任务';

/**
 * 判定一个会话的来源。
 *
 * @param session 只需要 `id` / `title`（列表期正文未水合 ⇒ **不能**依赖 `messages`）。
 */
export function resolveSessionSource(
  session: { id?: string | null; title?: string | null } | null | undefined,
): SessionSource | null {
  if (!session) return null;
  const sid = sessionKeyIdOf(session.id) ?? '';

  if (sid.startsWith(MANAGED_PREFIX)) {
    const rest = sid.slice(MANAGED_PREFIX.length);
    if (!rest) return null;
    // `managed-CL-3-ab12cd34ef56` ⇒ `CL-3`；历史形态 `managed-CL-3` ⇒ `CL-3`。
    return { kind: 'managed', publicNo: rest.replace(MANAGED_EXEC_SUFFIX, '') || rest };
  }

  if (SCHEDULED_TASK_SESSION_ID.test(sid)) return { kind: 'scheduled' };

  if ((session.title ?? '').trim().startsWith(SCHEDULED_SESSION_TITLE_PREFIX)) {
    return { kind: 'scheduled' };
  }

  return null;
}

/** 两位补零（`9` → `09`）。 */
const pad2 = (n: number) => String(n).padStart(2, '0');

/** 三段式标题的分隔符（`定时任务 · <标题> · MM-DD HH:mm`）。 */
const TITLE_SEP = ' · ';

/**
 * 切标题用的前缀（去掉尾部空格）。
 *
 * ⚠️ 这里只影响「怎么切」，**不影响「是不是定时会话」的判据**（那仍看
 * `SCHEDULED_SESSION_TITLE_PREFIX` 原文）。先用 trim 掉尾部空格的前缀切，
 * 是为了让 `定时 · 每日简报` / `定时 ·  简报` / 只剩前缀的 `定时 · ` 都能切干净
 * （否则标题先 trim 就不再 `startsWith('定时 · ')`，前缀会漏到标题里去）。
 */
const TITLE_PREFIX_FOR_SPLIT = SCHEDULED_SESSION_TITLE_PREFIX.trim();

/** 会话创建时刻 ⇒ `MM-DD HH:mm`；解析不出来 ⇒ `null`（不编时间）。 */
function formatRunStartedAt(raw: string | null | undefined): string | null {
  const text = raw ?? '';
  const d = text ? new Date(text) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 定时任务执行会话的**标题**：`定时任务 · <标题> · MM-DD HH:mm`（2026-12-12 用户批注）。
 *
 * 批注原文：「最好是：定时任务+标题+时间」。三段分别是：
 * 1. 固定来源标注 `定时任务`（`SCHEDULED_SESSION_TITLE`，唯一真值）；
 * 2. 任务标题 —— 会话 title 去掉 `SCHEDULED_SESSION_TITLE_PREFIX` 后剩下的描述；
 *    会话 title 是人**手动改过**的名字（没有那个前缀）时就原样用它
 *    ⇒ 手动改名仍带「定时任务」来源标注，中间段显示用户起的名字；
 * 3. 时间 `MM-DD HH:mm`，取会话**创建**时刻（＝这一次执行的开始时间）。
 *
 * 降级（不编内容）：
 * - 标题为空 / 只剩空白 ⇒ 省略中间段 ⇒ `定时任务 · MM-DD HH:mm`；
 * - 时间解析不出来 ⇒ `定时任务 · <标题>`；
 * - 两个都没有 ⇒ 只给 `定时任务`。
 *
 * @param session 只需要 `title` / `createdAt`（列表期正文未水合）。
 */
export function resolveScheduledSessionTitle(
  session: { title?: string | null; createdAt?: string | null } | null | undefined,
): string {
  const name = (session?.title ?? '').trim();
  const heading = name.startsWith(TITLE_PREFIX_FOR_SPLIT)
    ? name.slice(TITLE_PREFIX_FOR_SPLIT.length).trim()
    : name;
  const stamp = formatRunStartedAt(session?.createdAt);

  return [SCHEDULED_SESSION_TITLE, heading, stamp].filter(Boolean).join(TITLE_SEP);
}
