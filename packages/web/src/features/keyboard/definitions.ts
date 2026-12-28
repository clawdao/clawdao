/**
 * features/keyboard/definitions.ts —— **全部快捷键的唯一真值表**
 * （v1.0.37 / plan 157）
 *
 * ## 为什么要有这张表
 *
 * 用户 2026-11-27 截图 2 要「在系统设置里加快捷键设置功能，方便查阅」。
 * ⇒ 前提是**有一个地方说得清「本 app 一共有哪些快捷键」**。
 *
 * 现状（plan 157 之前）这些键**散在四个地方**：
 * ① `hooks/useSessionShortcuts.ts`（会话三键）
 * ② `components/FileManager/index.tsx`（Cmd+P / Cmd+O）
 * ③ Rust `lib.rs` 里硬编码的 4 个全局键（**而且从来没触发过**，见 plan §3.1）
 * ④ 没有「设置页」也没有「速查表」
 *
 * ⇒ 本表把①②③全部收编；④由本表 + 设置页 + 速查弹窗补上。
 *
 * ## 两条硬规则
 *
 * 1. **新键必须先进这张表** —— 否则设置页、速查表、派发器三处会各说各话。
 * 2. **原生全局键（scope=native）** 用 `settings.shortcuts` 里**既有的**四个字段落盘
 *    （`voiceInput` / `screenshot` / `toggleOverlay` / `quickChat`）——
 *    那四个字段此前**没有任何消费者**（死配置），本 plan 把它们接上真链路。
 */

/** 快捷键分类（设置页按这个分组展示）。 */
export type ShortcutCategory = 'global' | 'navigation' | 'session' | 'workspace';

/**
 * 作用域。
 *
 * - `app`：**渲染进程内**的快捷键（页面聚焦时有效）。
 * - `native`：**Tauri 原生全局**快捷键（应用不在前台也有效）⇒ 改键要下发到 Rust。
 */
export type ShortcutScope = 'app' | 'native';

/** 一条快捷键定义。 */
export interface ShortcutDefinition {
  /** 稳定 id（落盘数据的 key） */
  id: string;
  /** 中文名（设置页 / 速查表都显示它） */
  label: string;
  /** 分类 */
  category: ShortcutCategory;
  /** 默认键（规范格式，见 `combo.ts`） */
  defaultCombo: string;
  /** 能不能改键 */
  customizable: boolean;
  /** 作用域 */
  scope: ShortcutScope;
  /** 一句话说明 */
  description?: string;
  /**
   * 原生全局键在 `AppSettings.shortcuts` 里的字段名。
   *
   * ⭐ 只有 `scope === 'native'` 的键才有这个字段 ⇒ 落盘时**不另起一份**，
   *   直接复用既有字段（免得同一件事有两个真值）。
   */
  nativeKey?: 'voiceInput' | 'screenshot' | 'toggleOverlay' | 'quickChat';
}

/** 分类的中文名（设置页分组标题）。 */
export const CATEGORY_LABELS: Record<ShortcutCategory, string> = {
  global: '全局（应用外也生效）',
  navigation: '导航',
  session: '会话',
  workspace: '空间',
};

/** 分类的展示顺序。 */
export const CATEGORY_ORDER: readonly ShortcutCategory[] = [
  'global',
  'navigation',
  'session',
  'workspace',
];

/**
 * ⭐ 全部快捷键（唯一真值）。
 */
export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  // ── 全局（原生）───────────────────────────────────────────────────
  {
    id: 'global.voice',
    label: '语音输入',
    category: 'global',
    defaultCombo: 'CmdOrCtrl+Shift+A',
    customizable: true,
    scope: 'native',
    nativeKey: 'voiceInput',
    description: '在当前输入框里开始语音输入',
  },
  {
    id: 'global.screenshot',
    label: '截图 / 识图',
    category: 'global',
    defaultCombo: 'CmdOrCtrl+Shift+S',
    customizable: true,
    scope: 'native',
    nativeKey: 'screenshot',
    description: '框选屏幕并交给 AI 识别',
  },
  {
    id: 'global.overlay',
    label: '切换悬浮窗',
    category: 'global',
    defaultCombo: 'CmdOrCtrl+Shift+O',
    customizable: true,
    scope: 'native',
    nativeKey: 'toggleOverlay',
    description: '唤出 / 收起桌面悬浮球',
  },
  {
    id: 'global.quickChat',
    label: '快速对话',
    category: 'global',
    defaultCombo: 'CmdOrCtrl+Shift+C',
    customizable: true,
    scope: 'native',
    nativeKey: 'quickChat',
    description: '不切窗口也能和 AI 说一句',
  },

  // ── 导航───────────────────────────────────────────────────────────
  {
    id: 'nav.toggleSidebar',
    label: '折叠 / 展开侧栏',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+B',
    customizable: true,
    scope: 'app',
    description: '收起左侧导航条，给内容让出空间',
  },
  {
    id: 'nav.settings',
    label: '打开系统设置',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+,',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.shortcutGuide',
    label: '快捷键速查',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+/',
    customizable: true,
    scope: 'app',
    description: '随时打开这张表看看当前生效的键',
  },
  {
    id: 'nav.view.stage',
    label: '切到「老板」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+1',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.sessions',
    label: '切到「员工」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+2',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.taskCenter',
    label: '切到「任务」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+3',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.files',
    label: '切到「空间」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+4',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.capabilities',
    label: '切到「能力」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+5',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.apps',
    label: '切到「应用」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+6',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'nav.view.discover',
    label: '切到「发现」',
    category: 'navigation',
    defaultCombo: 'CmdOrCtrl+7',
    customizable: true,
    scope: 'app',
  },

  // ── 会话（从 hooks/useSessionShortcuts.ts 收编）────────────────────
  {
    id: 'session.new',
    label: '新建会话',
    category: 'session',
    defaultCombo: 'CmdOrCtrl+N',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'session.rename',
    label: '重命名当前会话',
    category: 'session',
    defaultCombo: 'CmdOrCtrl+R',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'session.delete',
    label: '删除当前会话',
    category: 'session',
    defaultCombo: 'CmdOrCtrl+D',
    customizable: true,
    scope: 'app',
  },

  // ── 空间（从 components/FileManager/index.tsx 收编）───────────────
  {
    id: 'space.quickSwitcher',
    label: '快速切换目录',
    category: 'workspace',
    defaultCombo: 'CmdOrCtrl+P',
    customizable: true,
    scope: 'app',
  },
  {
    id: 'space.quickOpen',
    label: '快速打开文件',
    category: 'workspace',
    defaultCombo: 'CmdOrCtrl+O',
    customizable: true,
    scope: 'app',
  },
];

/** id → 定义。 */
export const SHORTCUT_BY_ID: ReadonlyMap<string, ShortcutDefinition> = new Map(
  SHORTCUT_DEFINITIONS.map((definition) => [definition.id, definition]),
);

/**
 * 原生全局键 → Tauri 事件名。
 *
 * ⭐ 这四个事件名是**前端与 Rust 之间的契约**：
 *   Rust 侧按下快捷键时 `emit(event_name)`，前端 `useNativeBridge` 监听。
 *   改这里 ⇒ 必须同步改 Rust 侧的映射（`global_shortcuts.rs`）。
 */
export const NATIVE_EVENT_NAMES: Readonly<Record<string, string>> = {
  'global.voice': 'shortcut:voice',
  'global.screenshot': 'shortcut:screenshot',
  'global.overlay': 'shortcut:overlay',
  'global.quickChat': 'shortcut:chat',
};

/** 取一个快捷键的默认键。 */
export function defaultComboOf(id: string): string | null {
  return SHORTCUT_BY_ID.get(id)?.defaultCombo ?? null;
}
