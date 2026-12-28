/**
 * features/keyboard/combo.ts —— 组合键的解析 / 规范化 / 匹配 / 展示
 * （v1.0.37 / plan 157）
 *
 * ## 规范格式（**唯一**）
 *
 * `CmdOrCtrl+Shift+A`、`CmdOrCtrl+,`、`CmdOrCtrl+/`、`CmdOrCtrl+1`
 *
 * ⭐ 选这个格式是因为**原生全局快捷键必须原样交给 Rust**
 *   （`tauri-plugin-global-shortcut` 的 `HotKey::from_str` 就是这个语法），
 *   一套格式 ⇒ 前端表 / 落盘数据 / Rust 侧三处**不会漂移**。
 *
 * ## 平台差异
 *
 * | 概念 | macOS | Windows / Linux |
 * |---|---|---|
 * | `CmdOrCtrl` | ⌘ | Ctrl |
 * | `Ctrl` | ⌃ | Ctrl |
 * | `Meta` | ⌘（同 ⌘，不单独用） | Win |
 *
 * ⚠️ 匹配用**精确比较**（所有修饰位都要一致）：
 *   ⌘⌃A 不该命中 `CmdOrCtrl+A` —— 否则用户按错键也会触发。
 */

/** 解析后的组合键。 */
export interface ParsedCombo {
  /** 主修饰键（mac=⌘ / 其它=Ctrl） */
  primary: boolean;
  /** 独立的 Ctrl（mac=⌃ / 其它=Ctrl） */
  ctrl: boolean;
  /** 独立的 Meta（其它平台=Win 键） */
  meta: boolean;
  shift: boolean;
  alt: boolean;
  /** 主键（归一化后：大写字母 / 数字 / 符号 / 具名键） */
  key: string;
}

/** 主键归一化后的合法集合（**必须**是 Rust `HotKey::from_str` 也认的那批）。 */
export const SUPPORTED_KEYS: readonly string[] = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
  ...'0123456789'.split(''),
  ',', '.', '/', ';', "'", '[', ']', '-', '=', '`', '\\',
  'Enter', 'Escape', 'Space', 'Tab', 'Delete', 'Backspace',
  'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
];

/** 当前是不是 macOS（决定 `CmdOrCtrl` 展开成 ⌘ 还是 Ctrl）。 */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

/**
 * 解析组合键字符串。
 *
 * @returns 解析结果；格式不认识 ⇒ `null`
 */
export function parseCombo(combo: string): ParsedCombo | null {
  if (!combo) return null;
  const tokens = combo.split('+').map((token) => token.trim()).filter(Boolean);
  if (tokens.length === 0) return null;

  const parsed: ParsedCombo = {
    primary: false,
    ctrl: false,
    meta: false,
    shift: false,
    alt: false,
    key: '',
  };

  for (const token of tokens) {
    switch (token.toLowerCase()) {
      case 'cmdorctrl':
      case 'commandorcontrol':
      case 'cmdorcontrol':
        parsed.primary = true;
        break;
      case 'cmd':
      case 'command':
      case 'super':
        parsed.meta = true;
        break;
      case 'ctrl':
      case 'control':
        parsed.ctrl = true;
        break;
      case 'shift':
        parsed.shift = true;
        break;
      case 'alt':
      case 'option':
        parsed.alt = true;
        break;
      default:
        if (parsed.key) return null; // 只能有一个主键
        parsed.key = normalizeKeyToken(token);
        break;
    }
  }

  if (!parsed.key) return null;
  return parsed;
}

/** 归一化一个主键 token（`a` → `A`；`comma` → `,`）。 */
function normalizeKeyToken(token: string): string {
  const upper = token.toUpperCase();
  if (upper.length === 1) return upper;
  const alias: Record<string, string> = {
    COMMA: ',',
    PERIOD: '.',
    SLASH: '/',
    SEMICOLON: ';',
    QUOTE: "'",
    BRACKETLEFT: '[',
    BRACKETRIGHT: ']',
    MINUS: '-',
    EQUAL: '=',
    BACKQUOTE: '`',
    BACKSLASH: '\\',
    ESC: 'Escape',
    ESCAPE: 'Escape',
    RETURN: 'Enter',
    SPACEBAR: 'Space',
    DEL: 'Delete',
    PGUP: 'PageUp',
    PGDN: 'PageDown',
    UP: 'ArrowUp',
    DOWN: 'ArrowDown',
    LEFT: 'ArrowLeft',
    RIGHT: 'ArrowRight',
  };
  return alias[upper] ?? upper;
}

/**
 * 这个组合键是不是我们（以及 Rust 侧）认识的。
 */
export function isSupportedCombo(combo: string): boolean {
  const parsed = parseCombo(combo);
  if (!parsed) return false;
  return SUPPORTED_KEYS.includes(parsed.key);
}

/**
 * 从键盘事件里取出「组合键字符串」（规范格式）。
 *
 * @returns 组合键；纯修饰键 / 不认识的主键 ⇒ `null`
 */
export function comboFromEvent(event: KeyboardEvent): string | null {
  if (event.isComposing) return null;

  const key = normalizeEventKey(event.key);
  if (!key) return null;

  const mac = isMacPlatform();
  const parts: string[] = [];

  if (mac) {
    if (event.metaKey) parts.push('CmdOrCtrl');
    if (event.ctrlKey) parts.push('Ctrl');
  } else {
    if (event.ctrlKey) parts.push('CmdOrCtrl');
    if (event.metaKey) parts.push('Meta');
  }
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  parts.push(key);

  return parts.join('+');
}

/** 事件里的 `event.key` → 归一化主键（不认识 ⇒ `null`）。 */
function normalizeEventKey(key: string): string | null {
  if (!key) return null;
  // 纯修饰键本身不算一次「按下」
  if (['Shift', 'Control', 'Alt', 'Meta', 'OS', 'CapsLock', 'AltGraph', 'Fn'].includes(key)) {
    return null;
  }
  if (key === ' ') return 'Space';
  if (key.length === 1) return key.toUpperCase();
  const upper = key.toUpperCase();
  if (SUPPORTED_KEYS.includes(upper)) return upper;
  return null;
}

/**
 * 这个事件是不是命中了给定的组合键（**精确**比较所有修饰位）。
 *
 * ⭐ 平台差异的坑：
 *   - macOS 上 `CmdOrCtrl` 与 `Cmd` **都**是 ⌘；`Ctrl` 才是独立的 ⌃。
 *   - Windows / Linux 上 `CmdOrCtrl` 与 `Ctrl` **都**是 Ctrl；`Meta` 才是 Win 键。
 *   ⇒ 「这个平台上有几个不同的修饰键」是不一样的 ⇒ 不能一套公式套两边。
 */
export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parsed = parseCombo(combo);
  if (!parsed) return false;

  const mac = isMacPlatform();

  if (mac) {
    // mac：⌘（primary / meta 都指它）与 ⌃（ctrl）是**两个不同的键**
    const wantMeta = parsed.primary || parsed.meta;
    if (wantMeta !== event.metaKey) return false;
    if (parsed.ctrl !== event.ctrlKey) return false;
  } else {
    // 其它平台：Ctrl（primary / ctrl 都指它）与 Win（meta）是**两个不同的键**
    const wantCtrl = parsed.primary || parsed.ctrl;
    if (wantCtrl !== event.ctrlKey) return false;
    if (parsed.meta !== event.metaKey) return false;
  }

  if (parsed.shift !== event.shiftKey) return false;
  if (parsed.alt !== event.altKey) return false;

  const key = normalizeEventKey(event.key);
  return key !== null && key === parsed.key;
}

/**
 * 展示用的键位文本。
 *
 * - macOS：`⌘⇧A`
 * - 其它：`Ctrl+Shift+A`
 */
export function formatCombo(combo: string, mac: boolean = isMacPlatform()): string {
  const parsed = parseCombo(combo);
  if (!parsed) return combo;

  if (mac) {
    const parts: string[] = [];
    if (parsed.primary || parsed.meta) parts.push('⌘');
    if (parsed.ctrl) parts.push('⌃');
    if (parsed.alt) parts.push('⌥');
    if (parsed.shift) parts.push('⇧');
    parts.push(parsed.key);
    return parts.join('');
  }

  const parts: string[] = [];
  if (parsed.primary || parsed.ctrl) parts.push('Ctrl');
  if (parsed.meta) parts.push('Win');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  parts.push(parsed.key);
  return parts.join('+');
}

/**
 * 规范化用户输入（设置页里手输 / 从事件捕获）成规范格式。
 *
 * @returns 规范格式；不认识 ⇒ `null`
 */
export function normalizeCombo(input: string): string | null {
  const parsed = parseCombo(input);
  if (!parsed) return null;

  const parts: string[] = [];
  if (parsed.primary) parts.push('CmdOrCtrl');
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.meta) parts.push('Meta');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  parts.push(parsed.key);
  return parts.join('+');
}
