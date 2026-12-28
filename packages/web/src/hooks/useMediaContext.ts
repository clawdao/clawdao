/**
 * useMediaContext.ts — 聊天里媒体内联预览需要的**环境上下文**。
 *
 * 只有三件东西：
 * ① 相对路径的候选基准（当前应用路径 / 空间根路径）
 * ② Dock 归属判断所需的同样两个路径（「在 Dock 打开」要复用
 *    `openProductTarget` 的归属判定）
 * ③ 一个**一定能拿到**的 dispatch（「在 Dock 打开」要派发 addTab/requestOpen）
 *
 * ⭐⭐ 为什么不用 `useAppSelector` / `useAppDispatch`：
 *   `<ChatBubble />` 会被**裸渲染**（单测里没有任何 Provider）⇒ 那两个 hook
 *   会抛「could not find react-redux context value」⇒ **既有 20+ 个 ChatBubble
 *   测试会一起炸**。
 *   ⇒ 这里改用 `ReactReduxContext` **探测**：有 Provider 就用它的 store，
 *     没有就退回**应用 store 单例**（`store/index.ts` 导出的那个 ——
 *     `dockOpener.ts` 早就在用它读 dock 宽度，先例已有）。
 *   ⇒ 附带好处：**不做 redux 订阅** ⇒ 长会话里上百个气泡不会因为
 *     store 变化而重渲染（ChatBubble 是 React.memo 包着的）。
 *
 * ⭐ 为什么用 `getState()` 而不是订阅：
 *   这两个路径**极少变**（切项目 / 切空间）⇒ 每次渲染读一次最新值就够了，
 *   而订阅会让「路径一变 → 整屏气泡重渲染」⇒ 得不偿失。
 */

import { useContext, useMemo } from 'react';
import { ReactReduxContext } from 'react-redux';
import type { Dispatch, AnyAction } from 'redux';
import { store as appStore } from '../store';
import { selectActiveProjectPath } from '../store/slices/project.slice';
import { selectFileRootPath } from '../store/slices/file.slice';
import type { RootState } from '../store';

export interface MediaContext {
  /** 当前应用（项目）目录 —— 相对路径的第一候选基准。 */
  appPath: string | null;
  /** 空间根目录 —— 相对路径的第二候选基准。 */
  spaceRootPath: string | null;
  /** 候选基准（按优先级排列）。 */
  baseDirs: string[];
}

/** 当前 redux store（Provider 优先，否则应用 store 单例）。 */
function currentStore(): { getState: () => RootState; dispatch: Dispatch<AnyAction> } {
  const ctx = useContext(ReactReduxContext);
  if (ctx) return ctx.store as unknown as { getState: () => RootState; dispatch: Dispatch<AnyAction> };
  return appStore as unknown as { getState: () => RootState; dispatch: Dispatch<AnyAction> };
}

export function useMediaContext(): MediaContext {
  const store = currentStore();
  const state = store.getState();
  const appPath = selectActiveProjectPath(state);
  const spaceRootPath = selectFileRootPath(state);
  const baseDirs = useMemo(
    () => [appPath, spaceRootPath].filter((p): p is string => !!p),
    [appPath, spaceRootPath],
  );
  return { appPath, spaceRootPath, baseDirs };
}

/**
 * 一个**一定能拿到**的 dispatch。
 *
 * 同上：没有 Provider 时退回应用 store 单例（`openProductTarget` 派发的
 * `addTab` / `requestOpen` 落到哪个 store，取决于哪个 store 才是真正在跑的那个
 * —— 生产环境两者是同一个）。
 */
export function useSafeDispatch(): Dispatch<AnyAction> {
  const store = currentStore();
  return store.dispatch;
}
