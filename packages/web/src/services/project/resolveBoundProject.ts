/**
 * services/project/resolveBoundProject.ts — v1.0.30 收尾
 *
 * 「会话 / CEO 会话绑定的到底是哪个应用」的唯一解析入口（coding-standards
 * §10 单一机制）。以前同一个问题有两套实现：
 *
 *   - `ceo-chat.tsx` —— 先按 `projectPath` 找，再按 `projectId` 兜底（v1.0.30 改）
 *   - `useBoundAppForDock` —— 只按 `projectId` 找（还停在 v1.0.29）
 *
 * 两者对「锁定过的旧会话」给出的答案可以不同：项目列表是 localStorage
 * `clawdao.projects.v1`，UUID 会因为清缓存 / `createProject` 去重 / 旧的
 * Tauri Store 迁移而重新生成；而 CEO 会话绑定的 `projectPath` 是磁盘真身
 * （`sessions/ceo/session-projects.json`）。于是出现用户看到的分裂态：
 *
 *   输入框 chip 显示 `clawdao-wechat-agent 🔒`（按 path 解析成功）
 *   右侧栏 FileManager 却显示「当前没有选择应用文件夹」（按 id 解析失败）
 *
 * 磁盘上的 `session-projects.json` 里同一个 path 挂着两个不同 UUID 就是这条
 * 链路的现场证据，所以解析顺序固定为 **path 优先 → id 兜底**。
 */
import { pathBasename } from '../../utils/pathBasename';

/** 一条「会话 ↔ 应用」绑定。任一字段可能缺失（旧数据 / 未绑定）。 */
export interface ProjectBinding {
  /** UUID。app handle —— localStorage 项目列表一清就废。 */
  projectId?: string | null;
  /** 绝对路径。磁盘真身 —— localStorage 被清空后仍可用（v1.0.30+）。 */
  projectPath?: string | null;
}

/** 去掉结尾的路径分隔符，避免 `/a/b/` 与 `/a/b` 判为两个项目。 */
export function normalizeProjectPath(path: string): string {
  return path.replace(/[\\/]+$/, '') || path;
}

/** 解析只需要 `id` / `path` 两个字段，所以入参是结构化最小类型 —— 调用方
 * 手上常常是 Redux 里 `{ id, path }[]` 这样的内联 state 形状，不要求它
 * 是完整的 `Project`。`name` 是可选的：有就优先用它（列表里的项目名），
 * 没有就退回 path 的 basename。 */
type ProjectRef = { id: string; path: string; name?: string };

/** 按绝对路径找项目。找不到返回 `null`（不用 `undefined`，调用方只需判空）。 */
export function findProjectByPath<T extends ProjectRef>(
  projects: ReadonlyArray<T> | null | undefined,
  path: string | null | undefined,
): T | null {
  if (!path || !projects?.length) return null;
  const want = normalizeProjectPath(path);
  return projects.find((p) => normalizeProjectPath(p.path) === want) ?? null;
}

/** 按 UUID 找项目。 */
export function findProjectById<T extends ProjectRef>(
  projects: ReadonlyArray<T> | null | undefined,
  id: string | null | undefined,
): T | null {
  if (!id || !projects?.length) return null;
  return projects.find((p) => p.id === id) ?? null;
}

/**
 * 解析一条绑定对应的项目：**path 优先，id 兜底**。
 *
 * 任何一个字段命中即返回；两个都没命中返回 `null`（= 该绑定指向的应用已不在
 * 项目列表里，调用方应继续走自己的下一级 fallback，而不是硬造一个 Project）。
 */
export function resolveBoundProject<T extends ProjectRef>(
  projects: ReadonlyArray<T> | null | undefined,
  binding: ProjectBinding | null | undefined,
): T | null {
  if (!binding) return null;
  return (
    findProjectByPath(projects, binding.projectPath) ??
    findProjectById(projects, binding.projectId)
  );
}

/**
 * ⭐⭐⭐ v1.0.36 / plan 136 —— 绑定的**显示名**（「磁盘真身」这一路此前从未兑现）。
 *
 * ## 为什么需要它
 *
 *   `resolveBoundProject` 在**项目列表里找不到**那个应用时返回 `null`
 *   （刻意不硬造一个 Project，见上面的注释）⇒ 调用方拿不到名字 ⇒ 一路回落
 *   「全局 activeProjectId」⇒ **旧会话的锁定目录被显示成当前应用**
 *   （用户 2026-11-20 实测：`openmotion` 的旧会话显示成当前应用）。
 *
 *   而绑定里的 `projectPath`（磁盘真身，`sessions/ceo/session-projects.json`）
 *   **不依赖项目列表** ⇒ 列表没命中时，用它的 basename 兜底。
 *
 * ## 解析顺序（与 `resolveBoundProject` 同源，不新增第二套口径）
 *
 *   ① 列表命中（path 优先 → id 兜底）⇒ 用项目的 `name`，空则用 path 的 basename
 *   ② 列表没命中、但绑定里有 `projectPath` ⇒ 用 path 的 basename
 *   ③ 都没有 ⇒ `undefined`（调用方按自己的规则回落）
 *
 * @returns 显示名；③ 时为 `undefined`。
 */
export function resolveBoundProjectLabel<T extends ProjectRef>(
  projects: ReadonlyArray<T> | null | undefined,
  binding: ProjectBinding | null | undefined,
): string | undefined {
  if (!binding) return undefined;

  const hit =
    findProjectByPath(projects, binding.projectPath) ??
    findProjectById(projects, binding.projectId);
  if (hit) {
    const name = (hit.name ?? '').trim();
    if (name) return name;
    return pathBasename(hit.path) || undefined;
  }

  // ⭐ 列表里没有这个项目 ⇒ 用**磁盘真身**兜底（不回落「当前应用」）。
  const diskPath = (binding.projectPath ?? '').trim();
  if (diskPath) return pathBasename(diskPath) || undefined;
  return undefined;
}
