# features/contextMenu —— 各 Tab 页面的右键菜单

> 归属：**v1.0.37** / plan **157**
> 触发：用户 2026-11-27 截图 1（全局右键菜单只有 `Reload` / `Inspect Element`）
> 目标：「**扫描各个 Tab 页面，在它们的页面内部注册基础的右键菜单**
> （比如全选、复制、粘贴等常用操作）」

## 功能边界

| 能做 | 不能做（不在本特性范围） |
|---|---|
| 每个 Tab 页面**自己**注册右键菜单（页面自有项） | 不做「全局万能菜单」（那样拿不到页面语义：文件名 / 任务 / 员工 / 会话） |
| 自动追加**基础编辑项**（撤销/重做/剪切/复制/粘贴/全选/复制链接） | 不做自定义菜单项的拖拽排序 / 分组编辑器 |
| 复制 / 剪切 / 粘贴 / 全选**真的生效** | 不做跨应用粘贴（只在本 app 的剪贴板协议内） |
| 菜单不出屏（右下角夹取） | 不做菜单项的图标自定义上传 |

## 模块地图

| 文件 | 职责 |
|---|---|
| `types.ts` | 契约：`ContextMenuItem` / `ContextMenuSpec` / `ContextMenuContext`（**不含 React 类型** ⇒ `services/` 层也能引用） |
| `registry.ts` | ⭐ 注册表：页面注册 + **按 DOM 深度**解析「这次右键算谁的菜单」 |
| `editOps.ts` | 基础编辑操作的**实现**（复制/剪切/粘贴/全选/撤销/重做/复制链接） |
| `baseItems.ts` | 基础项的组装（禁用态是**算出来的**，不是猜的） |
| `usePageContextMenu.ts` | 页面注册 Hook（根元素换了会自动重新注册） |
| `ContextMenuHost.tsx` | ⭐ **唯一宿主**（挂在 `main.tsx`，Provider 内 / App 外） |

## ⭐ 单一机制（coding-standards §10）

本特性**取代**了旧的三套并行实现：

| 旧实现 | 处置 |
|---|---|
| `components/AppContextMenu.tsx`（全局只有 Reload/Inspect） | **删除** ⇒ 演进成 `ContextMenuHost.tsx` |
| `components/FileManager/FileOperations/ContextMenu.tsx` | 保留（那是「右键某个文件」的对象级菜单，与页面级菜单不重叠） |
| `features/org-editor/components/NodeContextMenu.tsx` | 保留（节点级菜单；宿主遇到 `defaultPrevented` 会**让位**给它） |

⇒ 宿主只有一个、注册只有一处、基础项只有一份实现。

## ⭐ 命中判据：根元素的 DOM 深度

页面注册时必须交出自己的**根元素**：

```tsx
const rootRef = useRef<HTMLDivElement>(null);
usePageContextMenu(rootRef, { id: 'space', items: [...] });
return <div ref={rootRef}>…</div>;
```

解析规则：**所有包含落点的注册里，取根元素 DOM 深度最大的那个**。

- 两个根元素都包含落点 ⇒ 它们必然嵌套 ⇒ 深的那个更具体 ✓
- ⛔ **不是「后注册的赢」** —— 两个 FileManager（`space` / `current-app` scope）
  会互相抢菜单 ⇒ id 必须带 scope（`files.${scope}`）。

## 基础编辑项的三个落点

| 操作 | ① 优先 | ② 其次 | ③ 最后 |
|---|---|---|---|
| 复制 | 当前选区文本 | 聚焦输入框的选区/值 | 右键目标元素的文本 |
| 剪切 | 聚焦的可编辑元素里有选区 | — | — |
| 全选 | 聚焦的可编辑元素 | 页面声明的 `selectAllTarget` | 右键目标元素的文本 |

⚠️ `<input>` / `<textarea>` 的选区**不在** `window.getSelection()` 里
⇒ 文本控件走 `selectionStart/End`，contenteditable 走 document selection。

## 降级必须可见

粘贴读不到剪贴板时（WKWebView / WebView2 的权限差异）：
`navigator.clipboard.readText()` ⇒ `document.execCommand('paste')` ⇒ 都不行就
返回 `clipboard-denied`，宿主**弹可见提示**（「系统拒绝了剪贴板访问，请直接按 ⌘V」）。
**不许静默失败**。

## 已注册的页面

| 页面 | 菜单 id | 页面自有项 |
|---|---|---|
| 老板（对话） | `stage` | 复制本页文本 |
| 任务中心 | `taskCenter` | 复制本页文本 |
| 员工（会话） | `sessions` | 新建会话 / 复制本页文本 |
| 空间 | `files.${scope}` | 新建文件 / 新建文件夹 / 刷新 |
| 能力 | `capabilities` | 复制本页文本 |
| 知识库 | `knowledge` | 复制本页文本 |
| 应用 | `apps` | 复制本页文本 |
| 发现 | `discover` | 复制本页文本 |
| 系统设置 | `settings` | 复制本页文本 |

## 依赖

- `utils/editableTarget.ts`（可编辑判定 —— 与 `features/keyboard` **共用一份**）
- `services/tauri.ts`（`toggle_devtools`）

## 相关计划

- `docs/plans/v1/v1.0.37/157-context-menu-and-keyboard-shortcuts.md`
