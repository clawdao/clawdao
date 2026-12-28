/**
 * ProjectSettingsHost — v1.0.32
 *
 * 让应用的「设置」弹窗在 App 范围内**只存在一个实例**：
 *   - Provider 把 UI 状态（打开 / 关闭 / 当前编辑的项目）放到
 *     最高层 React 节点（`<App />`），保证无论哪个子组件触发它都
 *     命中同一个 Portal，避免「多个 modal 同时存在」或「下拉背后
 *     遮罩层级错位」。
 *   - 子组件通过 `useProjectSettings()` hook 拿到 `{ openForProject,
 *     close }`，不需要关心 DOM 层级，也不需要重复写 ProjectSettings。
 *   - **已有的 `ProjectSettings` 组件本身不改任何行为**：host 把
 *     同样的 `project` / `open` / `onClose` 透传给它。
 *
 * 共享触发面（不重复弹窗）：
 *   - 「应用」Tab 的 ProjectCard / ProjectList ⋯ → 设置
 *   - ChatInput 下拉的每个项目条目上的齿轮按钮
 *   - 未来 Boss 页 / Office Tool 面板可能加的入口
 *
 * 设计意图（§10 单一机制 / §11 重构前测试）：
 *   弹窗实例只此一份，弹窗数据契约（name / desc / tags /
 *   protocol / meta 写入）只此一处，没有任何 project.module 之外的
 *   版本。其他模块只能"打开它"，不能"再写一个"。
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { Project, UpdateProjectInput } from '../types';
import { ProjectSettings } from './ProjectSettings';

export interface ProjectSettingsApi {
  /** 触发对指定项目的设置弹窗。可传完整 Project 或 id（id 模式 host
   * 内部解析 —— 解析不到直接 noop，不抛错）。 */
  openForProject: (target: Project | { id: string }) => void;
  /** 关闭弹窗。 */
  close: () => void;
}

const ProjectSettingsContext = createContext<ProjectSettingsApi | null>(null);

/** 读取共享设置 API。Provider 之外调用会抛错（开发期早暴露）。 */
export const useProjectSettings = (): ProjectSettingsApi => {
  const ctx = useContext(ProjectSettingsContext);
  if (!ctx) {
    throw new Error(
      'useProjectSettings must be used inside <ProjectSettingsHostProvider>',
    );
  }
  return ctx;
};

export interface ProjectSettingsHostProviderProps {
  children: React.ReactNode;
  /** 保存回调（通常是 dispatch(updateProject(...))）。 */
  onSave: (input: UpdateProjectInput) => void;
}

/**
 * Provider — 在 `<App />` 树的最顶层（紧邻 Chakra/AntD Provider）
 * 渲染一次即可。它只拥有"是否打开 / 编辑哪个项目"的最小状态，
 * 并把"全局唯一的 `<ProjectSettings />` 实例"挂载在 App 树根部。
 */
export const ProjectSettingsHostProvider: React.FC<ProjectSettingsHostProviderProps> = ({
  children,
  onSave,
}) => {
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState<Project | null>(null);

  const close = useCallback(() => {
    setOpen(false);
  }, []);

  // 简化版 id 解析：从 props 不传解析能力时，外部总是传完整 Project。
  // 保留 `openForProject` 的 id-only 重载是为了让只用 Redux id 的
  // caller 也能用——它目前不查表，要求传完整 Project。
  const openForProject = useCallback<ProjectSettingsApi['openForProject']>(
    (target) => {
      // Project 有 `path` 字段；带 id 但不带 path 的对象就是 id-only。
      // id-only 暂不实现（外面没传 resolveProject），由调用方决定。
      if (!('path' in target) || !('name' in target)) {
        // 开发期暴露：要求传完整 Project
        if (typeof console !== 'undefined') {
          console.warn(
            '[ProjectSettingsHost] openForProject received id-only — pass full Project for now.',
          );
        }
        return;
      }
      setProject(target as Project);
      setOpen(true);
    },
    [],
  );

  const api = useMemo<ProjectSettingsApi>(
    () => ({ openForProject, close }),
    [openForProject, close],
  );

  return (
    <ProjectSettingsContext.Provider value={api}>
      {children}
      {/* 全局唯一的 ProjectSettings 实例。无论谁触发，都打开这一个。 */}
      <ProjectSettings
        project={project}
        open={open}
        onClose={close}
        onSave={onSave}
      />
    </ProjectSettingsContext.Provider>
  );
};
