# features/keyboard —— 快捷键（统一注册表 + 设置 + 速查）

> 归属：**v1.0.37** / plan **157**
> 触发：用户 2026-11-27 截图 2（账号菜单里标了一个「快捷键」的位置）
> 目标：「**在系统设置里添加快捷键设置功能**，并在标注位置加快捷键入口，**方便查阅**」

## 功能边界

| 能做 | 不能做（不在本特性范围） |
|---|---|
| 一张**唯一真值表**说明本 app 一共有哪些快捷键 | 不做「自定义任意快捷键」（用户只能改**已存在**的那些） |
| 改键（录制按键）→ 落盘 → 立刻生效 | 不做快捷键的导入/导出 |
| 随时打开**速查表**（账号菜单 › 快捷键） | 不做系统级的全局热键接管（原生那 4 个除外，它们本来就是） |
| 把原先散在四处的快捷键**收编**到一处 | 不保留任何「第二套派发器」 |

## 模块地图

| 文件 | 职责 |
|---|---|
| `definitions.ts` | ⭐ **唯一真值表**（id / 名称 / 分类 / 默认键 / 能否改 / 作用域）+ `NATIVE_EVENT_NAMES`（前后端契约） |
| `combo.ts` | 组合键的解析 / 规范化 / 匹配 / 展示（`CmdOrCtrl+Shift+A`） |
| `actions.ts` | 动作处理器注册表（谁实现谁注册；没实现 ⇒ 静默不做事） |
| `useShortcutAction.ts` | 组件注册自己的动作（单个 / 一批） |
| `useGlobalShortcuts.ts` | ⭐ **全局派发器**（`window` 上一个 `keydown` 监听） |
| `useShortcutBindings.ts` | 绑定的读写（落盘口径） |
| `useNativeShortcutSync.ts` | 把原生全局键的绑定**下发到 Rust** |
| `GlobalShortcuts.tsx` | 派发器 + 同步的**唯一挂载点**（在 `main.tsx`） |
| `ShortcutRecorder.tsx` | 改键用的按键捕获控件 |
| `ShortcutGuideModal.tsx` | 速查弹窗（账号菜单入口） |
| `KeyboardShortcutsTab.tsx`（在 `components/SettingsPanel/`） | 「系统设置 › 快捷键」页 |

## ⭐ 格式（唯一）

`CmdOrCtrl+Shift+A`、`CmdOrCtrl+,`、`CmdOrCtrl+/`、`CmdOrCtrl+1`

选这个格式是因为**原生全局快捷键必须原样交给 Rust**
（`tauri-plugin-global-shortcut` 的 `HotKey::from_str` 就是这个语法）
⇒ 前端表 / 落盘数据 / Rust 侧三处**不会漂移**。

## 平台差异（两套修饰键语义，不是一套公式套两边）

| 概念 | macOS | Windows / Linux |
|---|---|---|
| `CmdOrCtrl` | ⌘ | Ctrl |
| `Ctrl` | ⌃ | Ctrl |
| `Meta` | ⌘（不单独用） | Win |

匹配用**精确比较**（所有修饰位都要一致）⇒ ⌘⌥A **不**命中 ⌘A。

## 落盘分两处（有意为之）

| 作用域 | 落在哪 | 为什么 |
|---|---|---|
| `native`（原生全局） | `AppSettings.shortcuts.<voiceInput\|screenshot\|toggleOverlay\|quickChat>` | 这四个字段**本来就存在**，此前**没有任何消费者**（死配置）；复用它们 ⇒ 不另起一份真值 |
| `app`（应用内） | `AppSettings.keyboardShortcuts[id]` | 新字段（**Optional** ⇒ 旧持久化数据不受影响） |

写入口只有 `updateSettings`（redux）⇒ store 订阅自动落盘（plan 150 收敛过的唯一出口）。

## ⭐ 收编的旧快捷键

| 旧位置 | 旧键 | 新 id |
|---|---|---|
| `hooks/useSessionShortcuts.ts`（**已删除**） | ⌘N / ⌘R / ⌘D | `session.new` / `session.rename` / `session.delete` |
| `components/FileManager/index.tsx`（手写 `keydown`） | ⌘P / ⌘O | `space.quickSwitcher` / `space.quickOpen` |
| Rust `lib.rs`（硬编码，且**从来没触发过**） | ⌘⇧A/S/O/C | `global.voice` / `global.screenshot` / `global.overlay` / `global.quickChat` |

## 派发规则

1. 只管**应用内**快捷键（原生那 4 个由 Rust 派发）；
2. 事件已被别的处理器 `preventDefault` ⇒ 让位；
3. 用户正在输入框里打字 ⇒ **不抢**（白名单：`nav.shortcutGuide` / `nav.settings`）；
4. 命中但没有组件注册 handler ⇒ **静默不做事**（不报错、不弹窗）。

## 依赖

- `services/navigation.ts`（「打开设置 → 某 tab」的唯一通道）
- `services/tauri.ts`（`invokeNative` 下发原生绑定）
- `store/settingsSlice.ts`（`updateSettings` ⇒ 自动落盘）
- Rust：`apps/desktop/src-tauri/src/global_shortcuts.rs`

## 相关计划

- `docs/plans/v1/v1.0.37/157-context-menu-and-keyboard-shortcuts.md`
