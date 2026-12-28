/**
 * bossProjectGroup.ts —— 老板页「应用分组」→ 注册表 `Project` 的纯映射。
 *
 * ⭐ 批注（2026-12-13 四次）——「老板页面的『应用』类别那一行缺少针对应用的
 *   下拉按钮」：分组头要挂员工页同款的 `<ProjectActionsMenu />`，而它需要
 *   一份完整的 `Project`（id / path / pinned / status …）。
 *
 * 分组本身只带 `projectId` / `projectPath`（见 `right-panel.tsx` 的
 * `ceoProjectGroups`），这里负责把它反查成注册表里的真身：
 *   ① **path 优先** —— v1.0.35+ 起路径是磁盘上的真身，localStorage 里的
 *      项目 id 可能已失效；
 *   ② 再退回 `projectId`（老会话 / 路径漂移时的兜底）；
 *   ③ 都找不到 ⇒ `null` ⇒ 调用方**不渲染**菜单（不拿假 id 去 dispatch）。
 *
 * 纯函数、不碰 store ⇒ 可直接单测（`__tests__/bossProjectGroup.test.ts`）。
 */
import type { Project } from '../../apps/project/types';

export interface ProjectGroupRef {
  projectId: string | null;
  projectPath: string | null;
}

export function resolveGroupProject(
  group: ProjectGroupRef,
  projects: readonly Project[],
): Project | null {
  if (group.projectPath) {
    const byPath = projects.find((p) => p.path === group.projectPath);
    if (byPath) return byPath;
  }
  if (group.projectId) {
    const byId = projects.find((p) => p.id === group.projectId);
    if (byId) return byId;
  }
  return null;
}

/**
 * 按「应用是否置顶」把分组分成两桶（置顶组 / 普通组），**各自保持传入顺序**。
 *
 * ⭐ 批注（2026-12-13 七次）——「一并处理」：应用级菜单里的「置顶」dispatch 的
 *   是 `project.pinned`，员工页据此把分组提到「置顶」区；而老板页的分组是从
 *   CEO 会话的绑定推导的，过去**完全不看** `pinned` ⇒ 在老板页点「置顶」
 *   界面上一点变化都没有（与「归档任务」同一类「应用级菜单在老板页失明」）。
 *
 * 判定口径与员工页一致（`useSessionMeta.projectPins`）：
 * 只有 `pinned === true` **且** `status === 'active'` 的应用算置顶 ——
 * 已归档应用即使还带着 pinned 标记也不该占「置顶」区。
 *
 * 纯函数、不碰 store ⇒ 可直接单测（`__tests__/bossPinnedProjectGroups.test.ts`）。
 */
export function partitionGroupsByPin<T extends ProjectGroupRef>(
  groups: readonly T[],
  projects: readonly Project[],
): { pinned: T[]; unpinned: T[] } {
  const pinned: T[] = [];
  const unpinned: T[] = [];
  for (const g of groups) {
    const project = resolveGroupProject(g, projects);
    if (project?.pinned && (project.status ?? 'active') === 'active') pinned.push(g);
    else unpinned.push(g);
  }
  return { pinned, unpinned };
}
