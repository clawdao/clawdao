/**
 * features/keyboard/useGlobalShortcuts.ts —— **全局**快捷键派发器
 * （v1.0.37 / plan 157）
 *
 * ## 它取代了什么
 *
 * ① `hooks/useSessionShortcuts.ts`（会话三键）—— 本 plan **删除**该文件。
 * ② `components/FileManager/index.tsx` 里手写的 `keydown` 监听（Cmd+P / Cmd+O）。
 *
 * ⇒ 派发只有**这一个**入口（coding-standards §10）。
 *
 * ## 派发规则
 *
 * 1. 命中的是**应用内**快捷键（`scope === 'app'`）—— 原生全局键由 Rust 侧派发。
 * 2. 事件已被别的处理器 `preventDefault` ⇒ 让位。
 * 3. 用户正在输入框里打字 ⇒ **不抢**（除非该键在白名单里）——
 *    沿用 `useSessionShortcuts` 的老规矩：宁可少触发，也不要吃掉用户的输入。
 * 4. 命中但**没有组件注册 handler** ⇒ 静默不做事（不报错）。
 */
import { useEffect, useRef } from 'react';
import { hasShortcutHandler, runShortcutHandler } from './actions';
import { matchesCombo } from './combo';
import { SHORTCUT_DEFINITIONS } from './definitions';
import { useShortcutBindings } from './useShortcutBindings';
import { isEditableTarget } from '../../utils/editableTarget';

/**
 * 「正在打字时也照常触发」的快捷键 id。
 *
 * ⭐ 只有这两个是**查看 / 打开**类动作（不改变用户正在写的东西）⇒ 允许。
 */
const ALWAYS_ALLOWED_WHILE_TYPING: ReadonlySet<string> = new Set([
  'nav.shortcutGuide',
  'nav.settings',
]);

/**
 * 挂载全局快捷键派发器（**整个 app 只挂一次**）。
 */
export function useGlobalShortcuts(): void {
  const { bindings } = useShortcutBindings();
  const bindingsRef = useRef(bindings);
  bindingsRef.current = bindings;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      const isTyping = isEditableTarget(event.target);

      for (const definition of SHORTCUT_DEFINITIONS) {
        if (definition.scope !== 'app') continue;

        const combo = bindingsRef.current[definition.id];
        if (!combo) continue;

        if (isTyping && !ALWAYS_ALLOWED_WHILE_TYPING.has(definition.id)) continue;
        if (!matchesCombo(event, combo)) continue;
        // ⭐ 没有实现 ⇒ 什么都不做（不报错、不弹窗）
        if (!hasShortcutHandler(definition.id)) continue;

        event.preventDefault();
        runShortcutHandler(definition.id);
        return;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
}
