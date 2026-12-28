/**
 * useSessionMeta — 会话侧栏元数据（v1.0.23 统一到 projectSlice）
 *
 * 管理置顶会话和会话↔项目关联。
 *
 * 重构变更：
 * - `projects` 改为从 Redux `selectActiveProjects` 获取
 * - `sessionProjects` 旧映射已废弃：改用 `Session.projectId` 字段
 * - 不再读写 Tauri Store 中的 `sessionProjects` key
 *
 * 兼容性：`assignActiveProject` 仍然写入 Tauri Store 中的
 * `sessionProjects` 以保持 ceo-chat-service.ts 和 pi.ts 的
 * 向后兼容，但优先推荐直接设置 Session.projectId。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../../store';
import { useAppDispatch } from '../../store/hooks';
import { selectActiveProjects, selectActiveProject } from '../../store/slices/project.slice';
import { archiveOrphanSessions } from '../../store/sessionSlice';

const PINS_KEY = 'sessionPins';

async function loadStore() {
  const { Store } = await import('@tauri-apps/plugin-store');
  return Store.load('settings.json');
}

export interface SessionMeta {
  /** 置顶会话 ID 列表 */
  pins: string[];
  /** 置顶项目路径集合（从 projectSlice 中 project.pinned=true 推导） */
  projectPins: Set<string>;
  /** 会话→项目路径映射（从 Redux 和 Session.projectId 推导） */
  projects: Record<string, string>;
  /** 切换会话置顶状态 */
  togglePin: (id: string) => void;
  /** 切换项目置顶状态 */
  toggleProjectPin: (projectId: string) => void;
  /** 为新会话关联当前活动项目 */
  assignActiveProject: (id: string) => Promise<void>;
  /** 移除会话的项目关联 */
  removeProject: (id: string) => void;
}

export function useSessionMeta(): SessionMeta {
  const dispatch = useAppDispatch();
  const [pins, setPins] = useState<string[]>([]);
  const activeProject = useSelector(selectActiveProject);
  const allProjects = useSelector(selectActiveProjects);
  const sessions = useSelector((state: RootState) => state.session.sessions);
  // v1.0.28 bug 026 — 只看 status==='active' 的 project，作为孤儿判定
  // 的有效集合。和 `selectActiveProjects` 完全对齐，避免一处用 active
  // 一处用 "all" 出现判定漂移。
  // v1.0.27-pi perf（会话页卡死修复）— 之前这里每次 render 都新建 Set，
  // 导致下方 useEffect 的依赖 activeProjectIds 引用每次变化、archiveOrphanSessions
  // 在每次 render 后都 dispatch 一次（thunk 内部 getState + 扫描全部 sessions）。
  // 用 useMemo 固定引用：只有 project 数组真正变化时才重算。
  const allProjectsState = useSelector((state: RootState) => state.project?.projects);
  const activeProjectIds = useMemo(
    () =>
      new Set(
        (allProjectsState ?? [])
          .filter((p) => (p.status ?? 'active') === 'active')
          .map((p) => p.id),
      ),
    [allProjectsState],
  );

  // 从 Redux sessions 推导 projects 映射
  const projects: Record<string, string> = {};
  for (const session of sessions) {
    if (session.projectId && activeProjectIds.has(session.projectId)) {
      const project = allProjects.find((p) => p.id === session.projectId);
      if (project) {
        projects[session.id] = project.path;
      }
    }
  }

  // v1.0.28 bug 026 — 孤儿归档扫描。两个时机：
  //   1. sessions 第一次进入 Redux 之后（启动兜底）
  //   2. activeProjectIds 变化之后（项目删除 / 归档触发增量扫）
  // 扫描是幂等的（archiveSessions reducer 内部跳过重复标记），
  // 重复调不会引发 useSelector rerender storm。
  useEffect(() => {
    if (sessions.length === 0) return;
    void dispatch(archiveOrphanSessions({}));
    // 我们刻意只依赖 sessions.length + activeProjectIds —— sessions
    // 引用变化太频繁（每条 addMessage 都会变），会让扫描循环跑死。
  }, [sessions.length, activeProjectIds, dispatch]);

  // 加载 pins
  useEffect(() => {
    (async () => {
      try {
        const store = await loadStore();
        const p = await store.get(PINS_KEY);
        if (Array.isArray(p)) setPins(p.filter((x): x is string => typeof x === 'string'));
      } catch {
        /* Tauri Store unavailable — skip */
      }
    })();
  }, []);

  const togglePin = useCallback((id: string) => {
    setPins((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      void (async () => {
        try {
          const store = await loadStore();
          await store.set(PINS_KEY, next);
          await store.save();
        } catch {
          /* best-effort */
        }
      })();
      return next;
    });
  }, []);

  /**
   * 为新创建的 session 关联当前活动项目。
   * 写两处：
   * 1. Tauri Store sessionProjects（保持 ceo-chat-service 和 pi adapter 兼容）
   * 2. 也在调用方设置 Session.projectId
   */
  const assignActiveProject = useCallback(
    async (id: string) => {
      // 从 Redux projectSlice 直接读取活跃项目
      let projPath: string | undefined;
      let projId: string | undefined;
      try {
        const { store } = await import('../../store');
        const state = store.getState() as {
          project: { activeProjectId: string | null; projects: Array<{ id: string; path: string }> }
        };
        projId = state.project?.activeProjectId ?? undefined;
        if (projId) {
          const p = state.project?.projects?.find((p: any) => p.id === projId);
          if (p) projPath = p.path;
        }
      } catch { /* fall through */ }
      if (!projPath || !projId) return;

      // 1. 写 Tauri Store sessionProjects（保持 ceo-chat-service / pi adapter 兼容）
      try {
        const store = await loadStore();
        const key = 'sessionProjects';
        const existing = await store.get(key);
        const map = (existing && typeof existing === 'object' ? existing : {}) as Record<string, string>;
        map[id] = projPath;
        await store.set(key, map);
        await store.save();
      } catch { /* best-effort */ }
    },
    [],
  );

  // 从 projectSlice 获取置顶项目
  const allProjs = useSelector((state: RootState) => (state as any).project?.projects ?? []);
  const projectPins = new Set<string>(
    (allProjs as Array<{ pinned: boolean; status: string; path: string }>)
      .filter((p) => p.pinned && p.status === 'active')
      .map((p) => p.path)
  );

  const toggleProjectPin = useCallback(
    async (projectId: string) => {
      // 动态 import 避免循环依赖
      const { store } = await import('../../store');
      const state = store.getState() as { project: { activeProjectId: string | null; projects: Array<{ id: string; pinned: boolean }> } };
      const p = state.project?.projects?.find((p: any) => p.id === projectId);
      if (!p) return;
      // dispatch togglePin action
      const { togglePin: toggleProjectPinAction } = await import('../../store/slices/project.slice');
      store.dispatch(toggleProjectPinAction(projectId));
    },
    [],
  );

  const removeProject = useCallback(
    async (id: string) => {
      try {
        const store = await loadStore();
        const key = 'sessionProjects';
        const existing = await store.get(key);
        const map = (existing && typeof existing === 'object' ? existing : {}) as Record<string, string>;
        delete map[id];
        await store.set(key, map);
        await store.save();
      } catch {
        /* best-effort */
      }
    },
    [],
  );

  return { pins, projectPins, projects, togglePin, toggleProjectPin, assignActiveProject, removeProject };
}
