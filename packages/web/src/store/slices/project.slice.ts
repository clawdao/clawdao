/**
 * project.slice.ts — 项目 Redux Slice
 * 
 * 管理项目列表（CRUD + 本地持久化）
 * 支持从 localStorage 恢复、创建、更新、归档、删除项目
 */

import { createSlice, createSelector, type PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type { Project, CreateProjectInput, UpdateProjectInput } from '../../apps/project/types';
import {
  loadProjects,
  saveProjects,
  addDeletedPath,
  removeDeletedPath,
} from '../../apps/project/services/projectStore';
import { normalizeDirectoryPath } from '../../services/fs/pathUtils';

/** 生成 UUID */
function genId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `proj-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export interface ProjectState {
  /** 项目列表（按 updatedAt 降序） */
  projects: Project[];
  /** 当前选中的项目 ID */
  activeProjectId: string | null;
  /** 是否正在加载 */
  loading: boolean;
  /** 错误信息 */
  error: string | null;
}

/**
 * 从 localStorage 构建初始状态
 */
function buildInitialState(): ProjectState {
  const persisted = loadProjects();
  return {
    projects: persisted,
    activeProjectId: null,
    loading: false,
    error: null,
  };
}

const initialState: ProjectState = buildInitialState();

const projectSlice = createSlice({
  name: 'project',
  initialState,
  reducers: {
    /**
     * 创建新项目
     */
    createProject: {
      reducer(state, action: PayloadAction<Project>) {
        // 用户主动用同一 path 建项目 → 清掉墓碑，让它重新可用
        removeDeletedPath(action.payload.path);
        // 去重：如果同路径已存在则更新
        const existing = state.projects.findIndex(
          (p) => p.path === action.payload.path,
        );
        if (existing !== -1) {
          state.projects[existing] = {
            ...action.payload,
            updatedAt: new Date().toISOString(),
          };
        } else {
          state.projects.unshift(action.payload);
        }
        saveProjects(state.projects);
      },
      prepare(input: CreateProjectInput) {
        const now = new Date().toISOString();
        const project: Project = {
          id: genId(),
          name: input.name,
          description: input.description || '',
          // ⭐ v1.0.33 fix-17 —— **归一分隔符**再入库。
          //   旧实现硬拼 `'/'` ⇒ Windows 上存下来的是混合串
          //   `C:\Users\devuser\ClawDao\projects/测试应用`（用户实测），
          //   卡片显示难看，而且这种路径被当成**字面目录名**传给
          //   `git clone` / 解压时**会多出一层目录**。
          //   ⇒ 在**唯一入口**（prepare）归一：所有建应用的路径
          //     （弹窗 / 侧边栏 / 发现页 / 市场安装）都经过这里。
          path: normalizeDirectoryPath(input.path),
          sourceType: input.sourceType || 'local',
          sourceUrl: input.sourceUrl,
          tags: input.tags || [],
          author: input.author,
          version: input.version || '1.0.0',
          createdAt: now,
          updatedAt: now,
          pinned: false,
          status: 'active',
        };
        return { payload: project };
      },
    },

    /**
     * 更新项目信息
     */
    updateProject(state, action: PayloadAction<UpdateProjectInput>) {
      const idx = state.projects.findIndex(
        (p) => p.id === action.payload.id,
      );
      if (idx === -1) return;
      state.projects[idx] = {
        ...state.projects[idx],
        ...action.payload,
        updatedAt: new Date().toISOString(),
      };
      saveProjects(state.projects);
    },

    /**
     * 删除项目
     */
    deleteProject(state, action: PayloadAction<string>) {
      // 写墓碑：记录这条 path，防止 useProjectSync 从旧 Tauri Store 复活它
      const target = state.projects.find((p) => p.id === action.payload);
      if (target?.path) addDeletedPath(target.path);
      state.projects = state.projects.filter(
        (p) => p.id !== action.payload,
      );
      if (state.activeProjectId === action.payload) {
        state.activeProjectId =
          state.projects.length > 0 ? state.projects[0].id : null;
      }
      saveProjects(state.projects);
    },

    /**
     * 归档项目（不删除，只是隐藏）
     */
    archiveProject(state, action: PayloadAction<string>) {
      const idx = state.projects.findIndex(
        (p) => p.id === action.payload,
      );
      if (idx === -1) return;
      state.projects[idx].status = 'archived';
      state.projects[idx].updatedAt = new Date().toISOString();
      saveProjects(state.projects);
    },

    /**
     * 恢复已归档项目
     */
    unarchiveProject(state, action: PayloadAction<string>) {
      const idx = state.projects.findIndex(
        (p) => p.id === action.payload,
      );
      if (idx === -1) return;
      state.projects[idx].status = 'active';
      state.projects[idx].updatedAt = new Date().toISOString();
      saveProjects(state.projects);
    },

    /**
     * 切换置顶状态
     */
    togglePin(state, action: PayloadAction<string>) {
      const idx = state.projects.findIndex(
        (p) => p.id === action.payload,
      );
      if (idx === -1) return;
      state.projects[idx].pinned = !state.projects[idx].pinned;
      state.projects[idx].updatedAt = new Date().toISOString();
      saveProjects(state.projects);
    },

    /**
     * 设置当前激活的项目
     */
    setActiveProject(state, action: PayloadAction<string | null>) {
      state.activeProjectId = action.payload;
    },

    /**
     * 重新加载（从 localStorage 恢复）
     */
    reloadProjects(state) {
      state.projects = loadProjects();
    },

    /**
     * 批量设置项目列表（用于从远程同步后覆盖）
     */
    setProjects(state, action: PayloadAction<Project[]>) {
      state.projects = action.payload;
      saveProjects(state.projects);
    },
  },
});

export const {
  createProject,
  updateProject,
  deleteProject,
  archiveProject,
  unarchiveProject,
  togglePin,
  setActiveProject,
  reloadProjects,
  setProjects,
} = projectSlice.actions;

// ── Selectors ──────────────────────────────────────────────

/** 所有活跃项目（按置顶 + 更新时间排序） — memoize 避免每次返回新数组
 *  导致 useSelector 不必要的 rerender + Redux "Selector returned a different
 *  result" 警告。依赖 `state.project.projects` 引用；Immer 保证 slice
 * 改动时 references 变，未变时复用之前的派生结果。 */
export const selectActiveProjects = createSelector(
  (state: RootState) => state.project.projects,
  (projects) =>
    [...projects]
      .filter((p) => p.status === 'active')
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      }),
);

/** 所有归档项目 — 同样 memoize */
export const selectArchivedProjects = createSelector(
  (state: RootState) => state.project.projects,
  (projects) => projects.filter((p) => p.status === 'archived'),
);

/** 按 ID 获取项目 */
export const selectProjectById =
  (id: string) =>
  (state: RootState): Project | undefined =>
    state.project.projects.find((p) => p.id === id);

/** 当前选中的项目 */
export const selectActiveProject = (state: RootState): Project | undefined =>
  state.project.activeProjectId
    ? state.project.projects.find((p) => p.id === state.project.activeProjectId)
    : undefined;

/**
 * ⭐ v1.0.33 / plan 078 —— 当前项目的**路径**（原始值，不派生新对象）。
 *
 * 为什么单独给一个「只返回 string」的 selector：
 * `selectActiveProject` 返回的是**项目对象** ⇒ 项目对象上任何字段变化
 * （改名 / 改状态 / 改描述）都会让订阅它的组件重渲染。
 * 而聊天里的媒体内联预览只关心「相对路径该以哪个目录为基准」⇒ 只需要 path。
 * 返回原始值 ⇒ 只在 path 真的变了时才重渲染。
 */
export const selectActiveProjectPath = (state: RootState): string | null =>
  state.project.activeProjectId
    ? (state.project.projects.find((p) => p.id === state.project.activeProjectId)?.path ?? null)
    : null;

/** 项目总数 */
export const selectProjectCount = (state: RootState) =>
  state.project.projects.length;

export default projectSlice.reducer;
