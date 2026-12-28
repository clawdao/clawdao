/**
 * `server/session-project-binding.ts` —— **会话 → 应用绑定**的纯函数层。
 *
 * ## 为什么单独成模块
 *
 * `pi-runtime.ts` 不能在隔离单测里 import（它 → `db.ts` → `node:sqlite`），
 * 而「哪一行会话该归到哪个应用」是**必须被行为级测试覆盖**的规则
 * （fix-53 的两个用户批注之一就是它算错了）。⇒ 按 `session-file.ts` 的
 * 同一先例：把纯规则搬出来，`pi-runtime` 只负责读文件与拼装。
 *
 * ## fix-53 修的是什么
 *
 * `listAllSessionsFromDisk()` 原先只在 `sessions/ceo/` 的扫描分支里填
 * `projectId` / `projectPath` ⇒ **员工的会话**（顶层 `employee:*.jsonl`）
 * 即使绑定表里有记录，返回的行也恒为 `null` ⇒ 前端只能落到「任务」分组。
 *
 * 用户 2026-10-31：「该会话应该放在 clawdao 的应用分组之下才对」。
 *
 * @module server/session-project-binding
 */

/** 一条应用绑定（`sessions/ceo/session-projects.json` 的值）。 */
export interface SessionProjectBinding {
  projectId?: string;
  projectPath?: string;
}

/** 需要补绑定的会话行（只约束用到的字段）。 */
export interface SessionProjectRow {
  sessionId?: string;
  legacyId?: string;
  projectId?: string | null;
  projectPath?: string | null;
}

/** 路径归一：分隔符统一 + 去尾部斜杠 + 小写（与 `employee-roster.samePath` 同口径）。 */
export function normalizeBindingPath(path: string | null | undefined): string {
  if (!path) return '';
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * 按**目录**反查应用绑定（绑定表的逆查）。
 *
 * 用途：派工要为任务会话决定「归到哪个应用」，最可靠的判据是任务实际
 * 跑在哪个目录 —— 绑定表里已经有该目录的 `{projectId, projectPath}`
 * ⇒ 直接复用，不必再建一份「项目注册表」。
 *
 * ⚠️ 只做逐字路径比较（归一后），**不做前缀匹配**：子目录 ≠ 这个应用。
 */
export function findProjectBindingByPath(
  map: Record<string, SessionProjectBinding>,
  path: string | null | undefined,
): SessionProjectBinding | null {
  const target = normalizeBindingPath(path);
  if (!target) return null;
  for (const bound of Object.values(map)) {
    if (!bound?.projectPath) continue;
    if (normalizeBindingPath(bound.projectPath) !== target) continue;
    return bound;
  }
  return null;
}

/**
 * 给**每一行**会话补上应用绑定（**幂等**：已有值的行一个字都不改）。
 *
 * 查表键的兼容性（与 `listAllSessionsFromDisk` 的历史一致）：
 *   ① `sessionId`（= JSONL header.id；v1.0.32 之后新会话与 key 同源）
 *   ② `legacyId`（迁移前的文件主干 / key 里的 sessionId 段）
 *
 * @returns 补完绑定的行（原地修改 + 返回同一个数组引用）
 */
export function applyProjectBindings<T extends SessionProjectRow>(
  rows: T[],
  map: Record<string, SessionProjectBinding>,
): T[] {
  for (const row of rows) {
    if (row.projectId || row.projectPath) continue;
    const bySessionId = row.sessionId ? map[row.sessionId] : undefined;
    const byLegacyId = row.legacyId ? map[row.legacyId] : undefined;
    const bound = bySessionId ?? byLegacyId;
    if (!bound) continue;
    if (bound.projectId) row.projectId = bound.projectId;
    if (bound.projectPath) row.projectPath = bound.projectPath;
  }
  return rows;
}
