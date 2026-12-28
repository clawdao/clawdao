/**
 * features/contextMenu/editOps.ts —— 右键菜单的基础编辑操作（v1.0.37 / plan 157）
 *
 * ## 用户要的是什么
 *
 * 截图 1 的诉求原话：「比如全选、复制、粘贴等常用操作」。
 * ⇒ 这些操作**必须真的生效**，不能是「点了没反应」的摆设。
 *
 * ## 三条落点规则（复制/剪切/全选各有一个落点，按优先级取）
 *
 * | 操作 | ① 优先 | ② 其次 | ③ 最后 |
 * |---|---|---|---|
 * | 复制 | 当前选区文本 | 聚焦输入框的 value | 右键目标元素的文本 |
 * | 剪切 | 聚焦的可编辑元素里有选区 | — | — |
 * | 全选 | 聚焦的可编辑元素 | 页面声明的 `selectAllTarget` | 右键目标元素的文本 |
 *
 * ## 降级必须可见
 *
 * 粘贴读不到剪贴板时（WKWebView / WebView2 的权限差异）**不许静默失败**：
 * 先试 `navigator.clipboard.readText()` ⇒ 再试 `document.execCommand('paste')`
 * ⇒ 都不行就返回 `clipboard-denied`，由宿主弹出可见提示。
 */
import { isEditableElement, isTextInputElement } from '../../utils/editableTarget';

/** 一次编辑操作的结果。 */
export type EditOpResult =
  | { ok: true }
  | { ok: false; reason: 'no-target' | 'clipboard-denied' | 'empty' | 'unsupported' };

const OK: EditOpResult = { ok: true };

/* ── 元素判定 ────────────────────────────────────────────────────────── */

/**
 * 这个元素能不能编辑**文本**。
 *
 * ⭐ 判据**不在这里另写一份** —— 与 `features/keyboard` 共用
 *   `utils/editableTarget.ts`（两处各写一份就是两套机制）。
 */
export function isTextEditable(element: Element | null): boolean {
  return isEditableElement(element);
}

/** 是不是 `<input>` / `<textarea>` 这类**文本控件**（值是字符串，有 selectionStart）。 */
function isTextControl(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return isTextInputElement(element);
}

/**
 * 找到「当前该被编辑的那个元素」。
 *
 * 顺序：聚焦的可编辑元素 → 右键目标本身 → 选区所在的可编辑祖先 →
 * 页面声明的 `pasteTarget`。
 */
export function resolveEditable(target: HTMLElement | null, pasteTarget?: HTMLElement | null): HTMLElement | null {
  // ⚠️ `document.activeElement` 的类型是 `Element | null`（不是 HTMLElement）⇒ 要窄化。
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (active instanceof HTMLElement && isTextEditable(active)) return active;
  if (isTextEditable(target)) return target;

  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  const anchor = selection?.anchorNode;
  if (anchor) {
    const node: Element | null =
      anchor instanceof Element ? anchor : (anchor as Partial<Element>).parentElement ?? null;
    const editableAncestor = node?.closest<HTMLElement>(
      '[contenteditable="true"], input, textarea',
    );
    if (editableAncestor && isTextEditable(editableAncestor)) return editableAncestor;
  }

  if (pasteTarget && isTextEditable(pasteTarget)) return pasteTarget;
  return null;
}

/* ── 剪贴板 ──────────────────────────────────────────────────────────── */

/** 当前选区文本（空选区 ⇒ 空串）。 */
export function currentSelectionText(): string {
  if (typeof window === 'undefined') return '';
  return window.getSelection()?.toString() ?? '';
}

/**
 * 写剪贴板。
 *
 * 主路：`navigator.clipboard.writeText`（桌面 WebView 可用）。
 * 降级：临时 textarea + `document.execCommand('copy')`（老内核也能走）。
 */
export async function writeClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    console.warn('[contextMenu] navigator.clipboard.writeText 失败，走 execCommand 降级:', error);
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch (error) {
    console.error('[contextMenu] 写剪贴板失败:', error);
    return false;
  }
}

/** 读剪贴板文本；读不到返回 `null`（**不抛**）。 */
export async function readClipboardText(): Promise<string | null> {
  try {
    const text = await navigator.clipboard.readText();
    return text ?? null;
  } catch (error) {
    console.warn('[contextMenu] navigator.clipboard.readText 失败:', error);
    return null;
  }
}

/* ── 输入注入 ────────────────────────────────────────────────────────── */

/**
 * 给**受控** React 输入框写值。
 *
 * ⚠️ 必须走原型上的 setter：直接 `el.value = x` 会被 React 的
 *   「值快照」机制判成「没变」⇒ `onChange` 不触发 ⇒ 界面不更新。
 */
function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(element, value);
  } else {
    element.value = value;
  }
}

/** 把文本插到文本控件的光标处（并派发 `input` 让 React 收到）。 */
function insertIntoTextControl(element: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? start;
  const next = element.value.slice(0, start) + text + element.value.slice(end);
  setNativeValue(element, next);
  try {
    element.setSelectionRange(start + text.length, start + text.length);
  } catch {
    // 某些 input type（如 number）不支持 setSelectionRange —— 不影响写入。
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 把文本插到 contenteditable 的光标处。 */
function insertIntoContentEditable(element: HTMLElement, text: string): boolean {
  element.focus();
  try {
    return document.execCommand('insertText', false, text);
  } catch (error) {
    console.error('[contextMenu] insertText 失败:', error);
    return false;
  }
}

/* ── 选区操作 ────────────────────────────────────────────────────────── */

/** 选中某个元素里的全部文本。 */
function selectContentsOf(element: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection) return false;
  const range = document.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/* ── 对外操作 ────────────────────────────────────────────────────────── */

/**
 * 复制：选区 → 输入框选区/值 → 右键目标文本。
 */
export async function copyFromContext(target: HTMLElement | null): Promise<EditOpResult> {
  const selectionText = currentSelectionText();
  if (selectionText.trim()) {
    return (await writeClipboard(selectionText)) ? OK : { ok: false, reason: 'clipboard-denied' };
  }

  const editable = resolveEditable(target);
  if (editable && isTextControl(editable)) {
    // ⚠️ `<input>` / `<textarea>` 的选区**不在** document selection 里
    //   （`window.getSelection()` 对它们恒为空）⇒ 必须自己读 selectionStart/End。
    const start = editable.selectionStart ?? 0;
    const end = editable.selectionEnd ?? start;
    const selected = end > start ? editable.value.slice(start, end) : editable.value;
    if (!selected) return { ok: false, reason: 'empty' };
    if (end <= start) editable.select();
    return (await writeClipboard(selected)) ? OK : { ok: false, reason: 'clipboard-denied' };
  }

  const targetText = readVisibleText(target);
  if (targetText) {
    return (await writeClipboard(targetText)) ? OK : { ok: false, reason: 'clipboard-denied' };
  }

  return { ok: false, reason: 'empty' };
}

/**
 * 读元素的可见文本。
 *
 * ⚠️ `innerText` 在 **jsdom 里不存在**（老 WebView 也有差异）⇒ 必须回退到
 *   `textContent`，否则「复制右键目标」在测试环境里恒为空。
 */
function readVisibleText(element: HTMLElement | null): string {
  if (!element) return '';
  const raw = typeof element.innerText === 'string' ? element.innerText : element.textContent;
  return (raw ?? '').trim();
}

/**
 * 剪切：只对「聚焦的可编辑元素里有选区」有意义。
 */
export async function cutFromContext(target: HTMLElement | null): Promise<EditOpResult> {
  const editable = resolveEditable(target);
  if (!editable) return { ok: false, reason: 'no-target' };

  // ⚠️ 文本控件与 contenteditable 的「选区」是**两套**：
  //   文本控件看 selectionStart/End；contenteditable 看 document selection。
  if (isTextControl(editable)) {
    const start = editable.selectionStart ?? 0;
    const end = editable.selectionEnd ?? start;
    if (end <= start) return { ok: false, reason: 'empty' };

    const selected = editable.value.slice(start, end);
    if (!(await writeClipboard(selected))) {
      return { ok: false, reason: 'clipboard-denied' };
    }

    const next = editable.value.slice(0, start) + editable.value.slice(end);
    setNativeValue(editable, next);
    try {
      editable.setSelectionRange(start, start);
    } catch {
      // 某些 input type 不支持 setSelectionRange —— 不影响写入。
    }
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    return OK;
  }

  const selectionText = currentSelectionText();
  if (!selectionText) return { ok: false, reason: 'empty' };

  if (!(await writeClipboard(selectionText))) {
    return { ok: false, reason: 'clipboard-denied' };
  }

  // contenteditable：删掉选区（execCommand('delete') 会作用在当前选区上）
  try {
    document.execCommand('delete');
    return OK;
  } catch (error) {
    console.error('[contextMenu] 删除选区失败:', error);
    return { ok: false, reason: 'unsupported' };
  }
}

/**
 * 粘贴：读剪贴板 → 插进当前可编辑元素。
 *
 * ⚠️ 读不到剪贴板时降级 `document.execCommand('paste')`（直接让内核粘），
 *   仍不行 ⇒ `clipboard-denied`（宿主负责给用户可见提示）。
 */
export async function pasteIntoContext(
  target: HTMLElement | null,
  pasteTarget?: HTMLElement | null,
): Promise<EditOpResult> {
  const editable = resolveEditable(target, pasteTarget);
  if (!editable) return { ok: false, reason: 'no-target' };

  editable.focus();

  const text = await readClipboardText();
  if (text != null) {
    if (text === '') return OK;
    if (isTextControl(editable)) {
      insertIntoTextControl(editable, text);
      return OK;
    }
    if (insertIntoContentEditable(editable, text)) return OK;
    return { ok: false, reason: 'unsupported' };
  }

  // 降级：让内核自己粘（部分 WebView 只认这条路）
  try {
    if (document.execCommand('paste')) return OK;
  } catch (error) {
    console.warn('[contextMenu] execCommand(paste) 失败:', error);
  }
  return { ok: false, reason: 'clipboard-denied' };
}

/**
 * 全选：聚焦的可编辑元素 → 页面声明的 `selectAllTarget` → 右键目标文本。
 */
export function selectAllInContext(
  target: HTMLElement | null,
  selectAllTarget?: HTMLElement | null,
): EditOpResult {
  const editable = resolveEditable(target);
  if (editable) {
    if (isTextControl(editable)) {
      editable.select();
      return OK;
    }
    return selectContentsOf(editable) ? OK : { ok: false, reason: 'unsupported' };
  }

  if (selectAllTarget) {
    return selectContentsOf(selectAllTarget) ? OK : { ok: false, reason: 'unsupported' };
  }

  if (target) {
    return selectContentsOf(target) ? OK : { ok: false, reason: 'unsupported' };
  }

  return { ok: false, reason: 'no-target' };
}

/** 能不能撤销（只有 contenteditable 有脚本化的 undo）。 */
export function canUndo(target: HTMLElement | null): boolean {
  const editable = resolveEditable(target);
  if (!editable || isTextControl(editable)) return false;
  try {
    return document.queryCommandEnabled('undo');
  } catch {
    return false;
  }
}

/** 撤销。 */
export function undoInContext(target: HTMLElement | null): EditOpResult {
  if (!canUndo(target)) return { ok: false, reason: 'unsupported' };
  try {
    document.execCommand('undo');
    return OK;
  } catch (error) {
    console.error('[contextMenu] 撤销失败:', error);
    return { ok: false, reason: 'unsupported' };
  }
}

/** 能不能重做。 */
export function canRedo(target: HTMLElement | null): boolean {
  const editable = resolveEditable(target);
  if (!editable || isTextControl(editable)) return false;
  try {
    return document.queryCommandEnabled('redo');
  } catch {
    return false;
  }
}

/** 重做。 */
export function redoInContext(target: HTMLElement | null): EditOpResult {
  if (!canRedo(target)) return { ok: false, reason: 'unsupported' };
  try {
    document.execCommand('redo');
    return OK;
  } catch (error) {
    console.error('[contextMenu] 重做失败:', error);
    return { ok: false, reason: 'unsupported' };
  }
}

/** 右键落点上的链接（`target.closest('a[href]')`）。 */
export function linkAt(target: HTMLElement | null): string | null {
  if (!target) return null;
  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  return anchor?.href ?? null;
}
