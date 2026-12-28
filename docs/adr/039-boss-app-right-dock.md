# ADR 039 — 老板页与会话页「应用右栏」

> **状态**: Accepted (v1.0.29 fix-01, 2026-09-10)
> **作者**: Claude Code
> **范围**: v1.0.29 增量修复与体验增强

---

## 1. 上下文

ClawDao 的老板页（`activeView === 'stage'`）和会话页（`activeView === 'sessions'`）目前共享同一个"右侧辅助栏"槽位，但只有老板页通过 `BossPreviewPanel` 提供了浏览器 / 文件夹两种预览模式，并且**会替换**会话 / 任务等 `RightPanel` 内容。会话页则完全没有任何右侧辅助。

2026-09-10 用户拍板：

- 应用右栏要成为老板页与会话页共用的新面板。
- 四个 Dock tab：当前应用、空间、终端、浏览器。
- `RightPanel` 与 `SessionSidePanel` **必须保留**，不能被 Dock 替代。
- 补充需求 R15：所有应用输出产物（URL、文件路径、目录路径）在会话消息里必须渲染成可点击链接，点击后在右侧 Dock 内浏览（不进系统浏览器或外部资源管理器）。

详细需求、状态机、组件落点见 plans/v1/v1.0.29/fix-01-boss-app-right-dock.md。

## 2. 现状与问题

| 问题 | 位置 | 风险 |
|---|---|---|
| `previewMode === null ? <RightPanel /> : <BossPreviewPanel>` 替换路径 | `main-stage.tsx:306-325` | 违反 R1（`RightPanel` 必须保留）。 |
| `PreviewMode = 'browser' | 'folder'` 不能表达 4 类独立 Dock tab | `BossPreviewPanel.tsx:40` | 需要状态机重写。 |
| `FileManager` 一份全局 `file.slice` 持有 `rootPath / currentPath / previewFile` | `file.slice.ts`、`FileManager/index.tsx:44` | 「当前应用」与「空间」同时打开会互相污染路径。 |
| `FileList` 只对 `!is_dir` 设 `draggable`，payload 走 `text/plain` + JSON | `FileList.tsx:272-285` | 文件夹不能拖；输入框可能把 JSON 当普通文本插入。 |
| ClawDao 没有内置交互终端 | `project_runtime.rs:project_open_terminal` 仅打开系统 Terminal | 终端体验割裂、不可全屏、不可编程。 |
| `App.tsx` 中 `stage` / `sessions` 是并列分支 | `App.tsx` | 共享布局需要在路由层建立，不能塞进任一页面。 |
| ChatBubble 用原生 `<a href target="_blank">` 渲染 URL | `ChatBubble.tsx` | 链接走系统浏览器或外部资源管理器，违反 R15。 |

## 3. 选项

### 选项 A：保留双模式 preview 面板，零结构改动

- 只把 `RightPanel` 嵌入 `BossPreviewPanel` 内部，让两者共存。
- 优点：工作量最小。
- 缺点：四个 Dock tab、文件 scope 隔离、内置终端、产物链接全部无法落地；与用户 R1-R15 决策全面冲突。

**否定**。

### 选项 B：把右栏变成 App 全局外框，所有页面都有

- 在 `App.tsx` 最外层加一个 Dock，所有路由右侧都出现。
- 优点：单一实现最直接。
- 缺点：能力 / 设置 / 应用 / 空间页面并不需要文件浏览和终端；强行全局化违反 R1 之外的非目标 §1.3-2。

**否定**。

### 选项 C：路由级共享布局（stage + sessions 共用），Dock 是新独立列

- 在 `App.tsx` 中仅对 `stage | sessions` 包一层 `AppDockLayout`，布局上是「旧页面 + 新 Dock 列」。
- 旧 `RightPanel` 与 `SessionSidePanel` 保留原位。
- 四个 Dock tab 各自独立内容、状态、生命周期。
- 终端由 Rust PTY/ConPTY + xterm.js 实现（参考 Codex `codex-rs/utils/pty`）。
- 文件状态按 `scope: 'current-app' | 'space'` 隔离，单一 `FileManager` 实现。
- 内部拖拽引入新 MIME `application/x-clawdao-file`，替代 `text/plain` + JSON。
- 消息中 URL / 文件路径由 `ProductLink` 渲染，点击经 `dockOpener` 在 Dock 内打开。

**采用**。

## 4. 决策

**采用选项 C**，一次性落地 R1-R15：

1. **应用右栏是新独立 UI 面板**，但本质是 `BossPreviewPanel` 的**结构性演进**，不是新增第二套浏览器 / 文件面板（避免触发 AGENTS.md "新 UI 面板必须 ADR" 的例外 — 这次 ADR 就是授权依据）。
2. **路由级共享**，不是 App 全局外框；非 stage / sessions 路由不出现 Dock。
3. **`RightPanel` 与 `SessionSidePanel` 保持原位与原行为**，不被 Dock 替代。
4. **内置终端**是 plan 的 W5 硬指标，使用 `portable-pty`（macOS/Linux PTY + Windows ConPTY），不在 ClawDao 进程内引入新语言运行时。
5. **R15 应用产物链接**与 Dock 同期落地（W1-W4 任一阶段都验收），不允许"先做 Dock 再补链接"导致链接走系统浏览器。
6. **内部拖拽**采用专用 MIME `application/x-clawdao-file`，禁用 `text/plain` + JSON 协议。
7. **单一机制约束**（plan §7.3）：右栏、文件浏览、拖拽、终端、运行管理各只有一份实现，不复制 `RightPanel` / `SessionSidePanel` / `FileManager`。
8. **`previewMode` 状态机删除**（W1 收尾），改用 `AppDockState`（open / width / tabs / activeTabId / fullscreenTabId / pendingOpen）。

## 5. 实施（plan W1-W6）

| 阶段 | 交付 | 关联文件（节选） |
|---|---|---|
| W1 | `AppDockLayout` + `AppRightDock` + `AppDockTabBar` + `appDock.slice`；删除 `previewMode` 替换 `RightPanel` 的路径 | `App.tsx`、`main-stage.tsx`、`store/slices/appDock.slice.ts` |
| W2 | `useBoundAppForDock` + `CurrentAppTab` + `SpaceTab`；`file.slice` 拆 scope | `FileManager/index.tsx`、`file.slice.ts` |
| W3 | `application/x-clawdao-file` 协议；`FileList` 拖拽；`ChatShell` 消费；`useAttachmentPicker` 内部归一化 | `services/appDock/dragPayload.ts`、`FileList.tsx`、`ChatShell.tsx` |
| W4 | `BrowserTab` 接管 `BossPreviewPanel` 的浏览器能力；`appTabs` 仍由 `App.tsx` 顶层管 | `app-dock/BrowserTab.tsx`、`App.tsx` |
| W5 | Rust `terminal_runtime`（或 `terminal/` 模块）+ `portable-pty`；`TerminalTab` + xterm.js | `src-tauri/src/terminal_runtime.rs`、`Cargo.toml`、`package.json` |
| W6 | 全量测试、文档、跨平台手测 | `docs/adr/039`、release notes |

R15 应用产物链接（plan §13）随 W1 + W2 + W4 同步落地：

- W1 引入 `appDock.slice.pendingOpen` + `dockOpener` 骨架 + `ProductLink` 占位。
- W2 完成 `CurrentAppTab` / `SpaceTab` 消费 `pendingOpen.absolutePath`。
- W4 完成 `BrowserTab` 消费 `pendingOpen.url` + `ProjectCard` 主页按钮改走 `dockOpener`。

## 6. 不做的（YAGNI）

- ❌ 把应用右栏做成 App 全局外框（B 否定）。
- ❌ 替换 `RightPanel` / `SessionSidePanel`（R1 / R13 否定）。
- ❌ 在 ClawDao 进程内嵌 Python 等新语言运行时（AGENTS.md v1.0.23+ 硬约束）。
- ❌ 引入新的 `Capability` 类型（plan §1.3-4）。
- ❌ 复用 `text/plain` + JSON 作为拖拽协议（C4 否定 + 计划 §6）。
- ❌ 终端默认启动用户任意可执行文件（只允许系统 shell，cwd canonicalize，输入不落日志）。
- ❌ 「应用启动时自动展开 Dock 打开主页」——旧 `previewMode` 自动弹的行为被新规则覆盖。
- ❌ 全局 `text/plain` 协议回退为兜底（违反 R15 拖拽约束）。
- ❌ `useAttachmentPicker` 与新内部拖拽两套并行实现（计划 §6.4 单一机制）。
- ❌ 在老板页 / 会话页之外的路由出现 Dock（违反非目标 §1.3-2）。

## 7. 验收（与 plan §12 + §13.10 合并）

### 7.1 通用

- [ ] 老板页顶部出现单个 Dock 切换按钮（替代「浏览器」「文件夹」两按钮）。
- [ ] Dock 默认收起；首次展开默认「当前应用」。
- [ ] `RightPanel` 始终保留，行为不变。
- [ ] `SessionSidePanel` 始终保留，行为不变。
- [ ] 四个 Dock tab 独立存在；`+` 菜单去重。
- [ ] 单 tab 可全屏，`Esc` 退出。
- [ ] 无应用时显示「当前没有选择应用文件夹，你可以选择或创建」。
- [ ] 有应用时显示启动 / 停止、主页、终端、详情。
- [ ] 当前应用与空间文件状态互不污染。
- [ ] 文件和文件夹都能拖到 CEO / 会话输入框，JSON 不插入 prompt。
- [ ] 终端可交互、可 resize、可全屏、可正确退出，无孤儿进程。
- [ ] 退出应用后无残留 PTY shell。
- [ ] macOS / Windows / Linux 构建与测试无新增失败。

### 7.2 R15 应用产物链接增量

- [ ] CEO / 会话消息中 URL 与绝对路径被识别为 `ProductLink`。
- [ ] 点击 `ProductLink` 唤起对应 Dock tab 并定位目标。
- [ ] Dock 收起时点击 `ProductLink` 自动展开。
- [ ] 路径归属判断按 plan §13.3 顺序；其他情况走 toast 确认。
- [ ] `ProjectCard` 主页按钮改走 `dockOpener`，与消息链接行为一致。
- [ ] 4 种路径场景（URL、当前应用内文件、空间内文件、不在任何 root）端到端手测通过。

## 8. 链接

- Plan fix-01 — 老板页与应用右栏改造
- [Codex PTY 参考（macOS / Linux / Windows）](https://github.com/openai/codex/tree/main/codex-rs/utils/pty)
- AGENTS.md v1.0.23+ 阶段允许 / 禁止（新增 UI 面板必须 ADR）

---

> 文档版本: v1 (2026-09-10)
