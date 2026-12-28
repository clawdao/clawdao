/**
 * utils/editableTarget.ts —— 「这个落点是不是可编辑的文本」判据（**唯一**）
 *
 * ## 为什么要单独一个文件
 *
 * 两处都要这个判据：
 * ① `features/contextMenu/editOps.ts` —— 右键菜单的复制 / 粘贴 / 全选落在哪
 * ② `features/keyboard/useGlobalShortcuts.ts` —— 用户正在打字时**不抢**快捷键
 *
 * ⇒ 两处各写一份就是**两套机制**（coding-standards §10）⇒ 收敛到这里。
 */

/** 这些 `input` 类型没有可编辑的文本。 */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'range',
  'color',
]);

/** 是不是 `<input>` / `<textarea>` 这类**文本控件**（值是字符串，有 selectionStart）。 */
export function isTextInputElement(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  if (element.tagName === 'TEXTAREA') return true;
  if (element.tagName !== 'INPUT') return false;
  return !NON_TEXT_INPUT_TYPES.has((element as HTMLInputElement).type.toLowerCase());
}

/**
 * 这个元素能不能编辑文本。
 *
 * ⚠️ `SELECT` 不算 —— 它没有可编辑的文本。
 */
export function isEditableElement(element: Element | null): boolean {
  if (!element) return false;
  if (isTextInputElement(element)) return true;
  return element instanceof HTMLElement && element.isContentEditable === true;
}

/**
 * 事件落点是不是「正在编辑文本的地方」。
 *
 * @param target 事件目标（`event.target`）
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target) return false;
  if (!(target instanceof HTMLElement)) return false;
  if (isTextInputElement(target)) return true;
  return target.isContentEditable === true;
}