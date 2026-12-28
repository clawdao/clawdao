/**
 * features/keyboard/useShortcutAction.ts —— 组件注册自己的快捷键动作
 * （v1.0.37 / plan 157）
 *
 * 用法：
 *
 * ```tsx
 * useShortcutAction('session.new', handleCreateSession, !!activeSessionId);
 * ```
 *
 * ⭐ 第三个参数 `enabled` 决定「这条动作此刻有没有实现」：
 *   例如会话面板没打开时，`session.new` 就**不该**有实现
 *   （按 Cmd+N 不该凭空造一个没有落点的会话）。
 */
import { useEffect, useRef } from 'react';
import { registerShortcutHandler } from './actions';

/**
 * 注册（或注销）一个快捷键动作。
 *
 * @param id 快捷键 id
 * @param handler 处理函数
 * @param enabled 是否生效（默认 `true`）
 */
export function useShortcutAction(
  id: string,
  handler: () => void,
  enabled: boolean = true,
): void {
  useEffect(() => {
    if (!enabled) return;
    return registerShortcutHandler(id, handler);
  }, [id, handler, enabled]);
}

/**
 * 一次注册**多个**动作。
 *
 * ⭐ 为什么要有这个：React 的规则不允许在 `map` / `for` 里调 Hook
 *   ⇒ 组件想注册 10 个动作时，不能写 `arr.forEach(useShortcutAction)`。
 *
 * @param handlers id → 处理函数
 */
export function useShortcutActions(handlers: Readonly<Record<string, () => void>>): void {
  // 内容放 ref、注册放 effect ⇒ 组件每次渲染新建的字面量对象不会导致重注册，
  // 而 handler 始终是**最新**的那一份。
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const signature = Object.keys(handlers).sort().join('|');

  useEffect(() => {
    const unregisters = Object.entries(handlersRef.current).map(([id, handler]) =>
      registerShortcutHandler(id, handler),
    );
    return () => {
      for (const unregister of unregisters) unregister();
    };
  }, [signature]);
}
