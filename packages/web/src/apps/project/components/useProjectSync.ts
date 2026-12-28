/**
 * useProjectSync — 项目同步桥接（v1.0.23 统一到 projectSlice）
 *
 * 在 ProjectsPage 挂载时从旧 Tauri Store 中迁移已有项目数据到 projectSlice。
 * 这是一次性迁移桥接。之后 ProjectDirSelector 会直接操作 projectSlice，
 * 此 hook 仅负责把用户已有的旧数据兜底迁移过来。
 *
 * 读取源：
 * - Tauri Store key `sessionProjects`：会话→项目路径映射（旧 useSessionMeta 写入）
 * - Tauri Store key `projectCwd`：当前活动项目路径（旧 ProjectDirSelector 写入）
 * - Tauri Store key `projectRecents`：最近项目路径列表（旧 ProjectDirSelector 写入）
 *
 * 写入目标：
 * - Redux projectSlice（localStorage key: clawdao.projects.v1）
 */

import { useEffect, useMemo, useRef } from 'react';
import { useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '../../../store';
import { createProject, setActiveProject } from '../../../store/slices/project.slice';
import { loadDeletedPaths } from '../services/projectStore';
import { pathBasename } from '../../../utils/pathBasename';
import type { CreateProjectInput } from '../types';

const ACTIVE_PROJECT_KEY = 'projectCwd';
const PROJECTS_KEY = 'sessionProjects';
const RECENTS_KEY = 'projectRecents';
/** 一次性迁移完成标记：迁移跑过后不再读取旧 Tauri Store keys（§10 单一路径） */
const MIGRATION_DONE_KEY = 'clawdao.projects.legacy-migrated.v1';

/**
 * 从 Tauri Store 读取路径，检测是否已同步到 projectSlice
 */
async function getStalePaths(): Promise<{ paths: Set<string>; activePath?: string }> {
  const paths = new Set<string>();
  let activePath: string | undefined;

  try {
    const { Store } = await import('@tauri-apps/plugin-store');
    const store = await Store.load('settings.json');

    // 1. sessionProjects 中的所有路径
    const sessionProjects = await store.get(PROJECTS_KEY);
    if (sessionProjects && typeof sessionProjects === 'object') {
      for (const v of Object.values(sessionProjects as Record<string, string>)) {
        if (typeof v === 'string' && v.trim()) paths.add(v.trim());
      }
    }

    // 2. recents 中的所有路径
    const recents = await store.get(RECENTS_KEY);
    if (Array.isArray(recents)) {
      for (const p of recents) {
        if (typeof p === 'string' && p.trim()) paths.add(p.trim());
      }
    }

    // 3. 当前 active projectCwd
    const active = await store.get(ACTIVE_PROJECT_KEY);
    if (typeof active === 'string' && active.trim()) {
      activePath = active.trim();
      paths.add(activePath);
    }
  } catch {
    /* Tauri Store 不可用时静默 */
  }

  return { paths, activePath };
}

export function useProjectSync(dispatch: AppDispatch): void {
  const synced = useRef(false);
  // ponytail: read projectSlice ONCE on first mount so the migration
  // loop can dedupe by path against the EXISTING entries — otherwise
  // createProject's reducer overwrites each path with a fresh UUID,
  // orphaning every Session.projectId that referenced the old entry.
  // Without this check, every visit to the 项目 tab rolls new IDs and
  // wipes the sidebar's project tags after coming back.
  // ⚠️ 2026-11-03 —— selector **不许**现算 `new Set(...)`：
  //   每次调用都新建一个引用 ⇒ react-redux 的快照比对（`Object.is`）永远判定
  //   「变了」⇒ **任何** store 变化都会触发重渲染（React #185 的放大器之一）。
  //   ⇒ 只取**稳定引用**，派生集合挪到渲染期用 useMemo 做。
  const projectList = useSelector((state: RootState) => state.project?.projects);
  const existingPaths = useMemo(
    () =>
      new Set<string>(
        (projectList ?? []).map((p: { path: string }) => p.path),
      ),
    [projectList],
  );

  useEffect(() => {
    if (synced.current) return;
    synced.current = true;

    // 一次性迁移：跑过即标记，之后每次进页面不再读旧 Tauri Store keys
    try {
      if (localStorage.getItem(MIGRATION_DONE_KEY) === '1') return;
    } catch { /* localStorage 不可用时继续迁移 */ }

    (async () => {
      const { paths, activePath } = await getStalePaths();
      try {
        localStorage.setItem(MIGRATION_DONE_KEY, '1');
      } catch { /* ignore */ }
      if (paths.size === 0) return;

      // 用户主动删除过的 path 不再复活（根因修复）
      const tombstone = loadDeletedPaths();

      let didCreate = false;
      for (const p of paths) {
        // Skip paths already in projectSlice — they have stable ids that
        // Session.projectId references; replacing them would orphan
        // every session bound to the old UUID.
        if (existingPaths.has(p) || tombstone.has(p)) continue;
        // v1.0.30 — the previous `p.split('/').pop() || p.split('\\').pop() || p`
        // pattern returned the WHOLE path on Windows because backslash
        // paths have a single `'/'`-split element. Result: the
        // migrated `Project.name` was the full absolute path, and the
        // 3 UI surfaces that show project name (CurrentAppHeader /
        // CreateProjectMenu list / ProjectDirSelector) rendered paths.
        // `pathBasename` handles both separators correctly.
        const name = pathBasename(p) || p;
        const input: CreateProjectInput = {
          name,
          description: '',
          path: p,
          sourceType: 'local',
        };
        dispatch(createProject(input));
        didCreate = true;
      }

      // 恢复活动项目
      if (activePath) {
        // 需要等上面 dispatch 完成，延迟一帧再设置
        setTimeout(() => {
          // 从刚刚写入的 slice 中找
          const state = (dispatch as any).__store?.getState?.() as any;
          if (state?.project?.projects) {
            const project = state.project.projects.find((p: any) => p.path === activePath);
            if (project) dispatch(setActiveProject(project.id));
          }
        }, didCreate ? 100 : 0);
      }
    })();
  }, [dispatch, existingPaths]);
}
