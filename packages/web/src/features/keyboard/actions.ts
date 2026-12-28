/**
 * features/keyboard/actions.ts —— 快捷键**动作处理器**注册表
 * （v1.0.37 / plan 157）
 *
 * ## 为什么是「注册表」而不是「一个大 switch」
 *
 * 动作的实现分散在不同组件里（会话面板才有「新建会话」；
 * 空间页才有「快速切换目录」）。派发器不该知道这些组件的存在。
 *
 * ⇒ 谁实现了这个动作，谁在挂载时把 handler 注册进来：
 *
 * ```tsx
 * useShortcutAction('session.new', handleCreateSession, !!activeSessionId);
 * ```
 *
 * ## 没注册怎么办
 *
 * **静默不做事** —— 例如会话面板没挂载时按 Cmd+N 不该报错、
 * 更不该弹「未知动作」。这与 `useSessionShortcuts` 的老行为一致
 * （老实现靠 `enabled` 开关）。
 */

/** 动作处理函数。 */
export type ShortcutHandler = () => void;

/** id → handler。 */
const handlers = new Map<string, ShortcutHandler>();

/**
 * 注册一个动作处理器。
 *
 * @param id 快捷键 id（见 `definitions.ts`）
 * @param handler 处理函数
 * @returns 注销函数
 */
export function registerShortcutHandler(id: string, handler: ShortcutHandler): () => void {
  handlers.set(id, handler);
  return () => {
    // ⭐ 只删「还是我这一条」的 —— 同一个 id 被重新注册后，
    //   旧组件卸载时不能把新组件的 handler 一起带走。
    if (handlers.get(id) === handler) {
      handlers.delete(id);
    }
  };
}

/** 这个动作当前有没有实现。 */
export function hasShortcutHandler(id: string): boolean {
  return handlers.has(id);
}

/**
 * 执行一个动作。
 *
 * @returns 是否真的执行了（没有实现 ⇒ `false`）
 */
export function runShortcutHandler(id: string): boolean {
  const handler = handlers.get(id);
  if (!handler) return false;
  try {
    handler();
  } catch (error) {
    console.error(`[keyboard] 快捷键动作 "${id}" 执行失败:`, error);
    return false;
  }
  return true;
}

/** 当前已注册的动作 id（调试 / 测试用）。 */
export function listShortcutHandlers(): readonly string[] {
  return Array.from(handlers.keys());
}

/** 清空注册（**仅测试用**）。 */
export function clearShortcutHandlers(): void {
  handlers.clear();
}
