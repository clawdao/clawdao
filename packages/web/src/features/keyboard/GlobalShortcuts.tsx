/**
 * features/keyboard/GlobalShortcuts.tsx —— 全局快捷键能力的**唯一挂载点**
 * （v1.0.37 / plan 157）
 *
 * ## 为什么单独一个组件
 *
 * 派发器必须**常驻**：
 * - `App.tsx` 在 onboarding / overlay 等状态下会**早 return** ⇒ 挂在 App 里
 *   会被一起卸载 ⇒ 用户在那些界面按快捷键没反应。
 * - `main.tsx` 在 Provider 内、App 外 ⇒ 永远在挂。
 *
 * ⇒ 派发器（`useGlobalShortcuts`）与原生同步（`useNativeShortcutSync`）
 *   一起挂在这里。
 *
 * ## 它渲染什么
 *
 * 什么都不渲染（`null`）—— 它只是两个 Hook 的宿主。
 */
import React from 'react';
import { useGlobalShortcuts } from './useGlobalShortcuts';
import { useNativeShortcutSync } from './useNativeShortcutSync';

export const GlobalShortcuts: React.FC = () => {
  useGlobalShortcuts();
  useNativeShortcutSync();
  return null;
};

export default GlobalShortcuts;
