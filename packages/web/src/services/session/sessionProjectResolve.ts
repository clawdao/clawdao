/**
 * `services/session/sessionProjectResolve.ts` —— **会话 → 应用**的唯一归一化口径。
 *
 * ## 为什么需要它（v1.0.33 / fix-53）
 *
 * 用户在「多 Agent 会话」页截图反馈（2026-10-31）：
 * 「该会话没有自动分组，该会话应该放在 clawdao 的应用分组之下才对」。
 *
 * 根因是**四份来源各写各的**，谁也没读过别人的：
 *
 * | 来源 | 谁写 | 旧代码有没有读 |
 * |---|---|---|
 * | 前端 Tauri Store `sessionProjects`（path） | 用户手动「归入当前应用」 | ✅ 只有它 |
 * | sidecar `sessions/ceo/session-projects.json`（projectPath / projectId） | CEO 切应用 | ❌（`/api/sessions` 只给 CEO 行带，且前端不读） |
 * | 会话实际 `cwd` | sidecar 建会话时 | ❌ |
 * | 员工会话 | —— | ❌ 连机会都没有 |
 *
 * ⇒ sidecar 建的会话（派工 / 定时任务）在前端一律 `projectId: null`
 * ⇒ 侧栏落到「任务」（loose）分组。
 *
 * ## 归一化顺序（谁更「真」谁靠前）
 *
 * ```
 * ① 前端 Store 的 persistedPath   —— 用户亲手归的组，最高优先
 * ② 后端 projectPath              —— sidecar 的显式绑定（路径是磁盘真身）
 * ③ 后端 projectId（且应用还在）  —— 显式绑定但只有 uuid（旧格式）
 * ④ 后端 cwd                      —— 推断兜底：任务就跑在这个应用目录里
 * ```
 *
 * ⚠️ ④ 排最后：显式绑定优先于推断；但派工建的任务会话常常**只有 cwd**
 *   （sidecar 没能继承绑定，或历史会话从没绑过）⇒ 这一档正是
 *   「按应用 Project 分组显示」真正落地的原因。
 *
 * @module services/session/sessionProjectResolve
 */

/** 后端 `/api/sessions` 行里与「归属哪个应用」相关的字段。 */
export interface SessionProjectSource {
  projectId?: string | null;
  projectPath?: string | null;
  cwd?: string | null;
}

/**
 * 路径归一：分隔符统一 + 去掉尾部斜杠。
 *
 * ⚠️ 与侧写 `employee-roster.samePath` 同口径（那边还做了小写化，
 * 这里保留大小写，由 `lookupProjectIdByPath` 再做一次小写兜底）。
 */
export function normalizeProjectPath(path: string | null | undefined): string {
  if (!path) return '';
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * 建「项目路径 → 项目 id」索引（含小写别名）。
 *
 * 为什么要小写别名：macOS 默认大小写不敏感，用户/系统给出的同一路径
 * 可能大小写不同（`/Users/devuser/Documents` vs `/users/devuser/documents`）；
 * 但 Linux 是大小写敏感的 ⇒ 精确键优先，小写只做**兜底**。
 */
export function indexProjectsByPath(
  projects: ReadonlyArray<{ id: string; path: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of projects) {
    const norm = normalizeProjectPath(p.path);
    if (!norm || !p.id) continue;
    map.set(norm, p.id);
    const lower = norm.toLowerCase();
    if (!map.has(lower)) map.set(lower, p.id);
  }
  return map;
}

/** 按路径查项目 id（精确 → 小写兜底 → `null`）。 */
export function lookupProjectIdByPath(
  index: Map<string, string>,
  path: string | null | undefined,
): string | null {
  const norm = normalizeProjectPath(path);
  if (!norm) return null;
  return index.get(norm) ?? index.get(norm.toLowerCase()) ?? null;
}

/**
 * 解析一个会话应该归到哪个应用。
 *
 * @param persistedPath   前端 Store 里持久化的项目**路径**（用户手动归组）
 * @param backend         `/api/sessions` 的这一行
 * @param pathToProjectId `indexProjectsByPath()` 的产物
 * @param knownProjectIds 当前**仍存在**的应用 id 集合（后端 projectId 的闸门）
 */
export function resolveProjectIdForSession(opts: {
  persistedPath?: string | null;
  backend?: SessionProjectSource | null;
  pathToProjectId: Map<string, string>;
  knownProjectIds: Set<string>;
}): string | null {
  const { persistedPath, backend, pathToProjectId, knownProjectIds } = opts;
  const fromPersisted = lookupProjectIdByPath(pathToProjectId, persistedPath);
  if (fromPersisted) return fromPersisted;
  if (!backend) return null;
  const fromProjectPath = lookupProjectIdByPath(pathToProjectId, backend.projectPath);
  if (fromProjectPath) return fromProjectPath;
  const id = typeof backend.projectId === 'string' ? backend.projectId : null;
  if (id && knownProjectIds.has(id)) return id;
  return lookupProjectIdByPath(pathToProjectId, backend.cwd);
}
