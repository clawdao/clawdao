# ClawDao v1.0.29 发版说明（系列汇总）

> **汇总范围**：v1.0.29 系列全部发布文档 —— `v1.0.29.47` / `v1.0.29` / `fix-01` / `fix-02`
> **汇总日期**：2026-09-12
> **配套**：[CHANGELOG.md](../../CHANGELOG.md) · [docs/release.md](../release.md)

---

## 一句话总结

v1.0.29 系列三件事：**CEO 会话不再被 26MB 历史拖垮**（自动压缩 + token 实时统计 + 一键归档）、**自动更新不再单点失败**（S3 挂了自动切 GitHub Pages 镜像）、**老板页右栏升级为路由级共享的「应用右栏」**（4 tab，含内置交互终端——终端入口因 hang 暂缓启用）。

## 版本时间线

| 版本 | 日期 | 主题 | 状态 |
|---|---|---|---|
| v1.0.29.47 | 2026-09-07 | CEO 压缩 + token 统计 + AskUserQuestion + 26MB 归档 | ✅ ship |
| v1.0.29 | 2026-09-09 | 自动更新双镜像 fallback + 签名校验 + 发版流水线加固 | ✅ ship |
| v1.0.29 fix-01 | 2026-09-10 | 应用右栏 App Right Dock + 内部拖拽协议 | ✅ ship |
| v1.0.29 fix-02 | 2026-09-10 | 终端启动 hang 修复（修完又暂缓入口） | ⏸ 代码在，UI 入口注释掉 |

---

## 1. v1.0.29.47 — CEO 会话压缩与归档（2026-09-07）

> Plan 047 + 048 收尾。解决的问题：26MB CEO 历史全量喂给 LLM，模型越来越慢且答非所问。

### 新功能

| 功能 | 说明 |
|---|---|
| **自动压缩** | 上下文超模型窗口 70% 自动折叠早期条目（实测 125k → 18k tokens，省 ~85%）。每个 turn 提交前估算 JSONL 字符数 ÷4；压缩失败**从不**让 turn 失败；Settings → Advanced → Auto-compact（默认开） |
| **Token 统计 Pill** | 输入框上方常驻单行条，每 5s 刷新。`<50% 充足` / `50-70% 注意` / `70-99% 接近上限` / `≥100% 即将溢出`。点击弹手动压缩确认框 |
| **手动压缩** | 确认后调 `POST /api/sessions/:key/compact-now`，返回实际压缩比例，上下文立即重载 |
| **AskUserQuestion 工具** | Claude Code 同款：单选立即提交 / 多选确认 / 可填 Other；**5 分钟超时自动放行**。IM 桥接列为 v1.0.30 候选 |
| **CEO 历史归档** | Settings → 数据 →「归档 CEO 历史」：`clawdao.ceoChat.sessions.v1` → `clawdao.ceoChat.archive.v1`（26MB → 1MB，省 96%），重启后可一键恢复。**不点不压**，原始数据保留 |

### 修复

| Bug | Root Cause |
|---|---|
| 26MB 污染 LLM | 双重 localStorage 持久化 + sidecar JSONL 无界增长 + Redux `messages.slice(-20)` 是死代码（没真发送） |
| 每次 dispatch 序列化 26MB | Plan 048 W6 删除 `persistCeoChatState` 订阅 |
| sidecar 压缩永不触发 | Plan 047 W3 补 `maybeAutoCompact` 钩子 |
| 单条 bash 输出 30MB+ 卡死 LLM | `truncateToolResultIfNeeded`（16KB 截断 / 8KB head） |

### 改动与测试

- **Sidecar**：`auto-compact.ts`、`tool-result-truncation.ts`、`token-count.ts`、`extensions/ask-user-question.ts`（新）+ `launcher.ts` 2 条路由 + `pi-runtime.ts` 钩子
- **Desktop**：`tokenUsage.slice`、`ceoChat.archive`、`tokenUsageBridge`、`TokenUsageStrip`、`CompactConfirmModal`（新）；删 `ceoChat.slice` 持久化 108 行 + `store/index.ts` 订阅
- **测试**：sidecar 31 pass（bun:test）+ desktop 29 pass（vitest）

### 未完成（移至 v1.0.30+）

P0 `create_orchestration` 多员工并行（10h）· P1 AskUserQuestion 跨 IM 桥接（8h）· P2 LLM 真摘要 · P3 压缩后分发 · P4 i18n · P5 员工评分卡（进 plan 049）

---

## 2. v1.0.29 — 自动更新双镜像 fallback（2026-09-09）

### 2.1 自动更新不再单点失败 🛡️（最大变更）

9 月初 S3 `ddn.net` 镜像故障，所有现役客户端**集体断更**。现在双通道：

- **主**：S3 ddn.net（不变）
- **备**：GitHub Pages `clawdao.github.io/clawdao-releases`（内容同步）

切换全自动无感知：S3 挂 → 切 GH Pages；S3 恢复 → 自动切回。安装包下载链接同样双通道。技术细节见 [3-multi-mirror-setup.md](../guides/releases/3-multi-mirror-setup.md)。

### 2.2 升级签名检查更严格 🔐

自动更新走 minisign 签名验证。之前私钥被改写 / CI 私钥与仓库 pubkey 错位**编译期不查、运行时静默拒绝**。现在编译前校验 4 处是否为同一对，**对不上直接 fail**：

1. `tauri.conf.json` 内嵌公钥 2. 仓库 `updater_key.pub` 3. 本地 dev `updater_key`（gitignored） 4. CI 的 `UPDATER_KEY_B64`

### 2.3 rc1 dry-run 暴露的 6 个 build 问题（全修）

| # | 问题 | 修法 |
|---|---|---|
| 1 | Mac x86_64 cross-compile 挂 | 只编本机架构（arm64 Mac 编 arm64） |
| 2 | Windows minisign 硬编码 `/tmp` | 改 Node 跨平台 API |
| 3 | Linux 缺 `libasound2-dev` | 加进 CI apt 列表 |
| 4 | CI 密钥是 4 行原始文本非 base64 | 编译前主动校验格式，fail-fast（不再抛莫名的 "Invalid padding"） |
| 5 | 上传全 404 | CI 补 `CLAWDAO_S3_ENDPOINT` 默认 ddn.net |
| 6 | `CLAWDAO_RELEASES_APP_ID` 设成 secret | 改 variable + CI 顶层 pre-flight job，**5 秒列出所有缺/错配置** |

### 2.4 本地发布工具

`yarn release` 现在同时推 S3 + GH Pages 镜像，需在 `.env.production.local` 加 `CLAWDAO_GH_RELEASES_TOKEN`（与 CI 同一个 GH App 私钥 PEM）。

### 2.5 这次没改什么（避免误会）

CLI 命令一字不变（`yarn build` / `build:mac` / `build:win` / `build:linux` / `upload-release` / `generate-manifest`）· Tauri client 协议不变 · SQLite schema 100% 向后兼容 · 无新依赖。

> 两次踩坑：2026-08-16 一次"重构"把仓库 pubkey 换成 Key B 却没同步 CI 私钥 → v1.0.26 客户端装不上 v1.0.27（这次做成编译前必检）；2026-09-08 rc1 撞 S3 故障拖 5 天才发（这次做成双通道，下次最多 1 天）。

---

## 3. v1.0.29 fix-01 — 应用右栏 App Right Dock（2026-09-10）

把老板页 / 会话页的「浏览器 / 文件夹」双模式右栏，演进为**路由级共享**的 App Right Dock：W0-W6 全部完成，Plan §12 R1-R20 全绿。

### 架构

| 项 | 内容 |
|---|---|
| 共享布局 | 老板页 + 会话页共用 `AppDockLayout`；设置 / 空间 / 应用 / 能力等路由**完全不显示** Dock |
| 外壳 | `AppRightDock`（宽度拖动 / 收起 / 全屏 / Esc / pendingOpen 自动展开）+ `AppDockTabBar` + `DockToggleButton` |
| 状态机 | `appDock.slice`：`open / width / tabs / activeTabId / fullscreenTabId / pendingOpen`；宽度持久化 localStorage，**启动必收起**；`pendingOpen` 5s 过期防老事件劫持 |

### 4 个 Dock Tab

| Tab | 实现 |
|---|---|
| `current-app` | `useBoundAppForDock` + 启动/停止/主页/终端/详情 + FileManager(scope='current-app') |
| `space` | FileManager(scope='space')，与左侧文件页共享同一 scope |
| `browser` | 接管 BossPreviewPanel：多 tab + iframe + BoundAppLauncher |
| `terminal` | Rust `portable-pty` + xterm.js 交互终端 — **UI 入口已暂缓，见第 4 节** |

### 关键机制

- **文件 scope 隔离**：`file.slice` 拆 `scopes.{space, current-app}`，互不污染；旧 bare-string action 写法 fallback 到 activeScope（向后兼容）
- **R15 应用产物链接**：CEO / 会话消息里的 URL / 绝对路径渲染为 `ProductLink`，点击**强制走右侧 Dock**；归属顺序 `current-app` → `space` → 系统 fallback（toast 确认未实现，目前静默给 space tab 兜底）
- **内部拖拽协议** `application/x-clawdao-file`（替换 `text/plain` + JSON）：修两个旧 bug —— ① 文件夹拖不动 ② JSON payload 可能被插进 prompt。文件夹落库时 inline walk（200 文件 / 6 层 + 截断提示）
- **终端 Rust 侧**：`terminal_runtime.rs`，4 commands（`terminal_create/write/resize/kill`）+ 3 events（`terminal:output` base64 / `terminal:exit` / `terminal:error`），Drop 与 app exit 均 `kill_all`，无 orphan shell

### 验收

- **新增测试** 85+；**全量回归** 240 文件 / 2360 passed / 52 skipped / 1 failed + 1 error（`task-processor` 与 `useCeoChat.busyRetry`，**W1 baseline 已存在的 pre-existing**）；`yarn typecheck` 干净
- **跨平台**：macOS 编译通过 + build 干净；Windows ConPTY / Linux native PTY 留给 release 流程真机手测

### 已知缺口

1. `terminal_snapshot`（bounded 回放）未实现，当前靠 component lifecycle 维持终端在 DOM
2. Windows / Linux 真机手测待做（[multi-platform-vm-dev.md](../guides/multi-platform-vm-dev.md)）
3. `BossPreviewPanel.tsx` 保留但无引用，确认无新入口后可删
4. R15 系统 fallback 的 toast 确认未实现

---

## 4. v1.0.29 fix-02 — 终端启动 hang 修复（2026-09-10）

> **当前状态：DEFERRED**。「应用右栏 → 终端」按钮和 `onOpenTerminal` 处理器**已注释掉**；Rust PTY runtime / Tauri command / 前端 hook / 文档全部保留，恢复只需去掉注释。

### 问题与根因

点终端按钮 → UI 死锁 **~18.88s**，macOS spindump 报 `Event: hang`。根因在 `terminal_runtime.rs`：`std::env::vars()` 把父进程全部 env 继承给子 shell，而 Tauri 2 macOS sandbox 的 env 含 `__CF_*` / `DYLD_*` / `__XPC_*` / `_NS*` 保留变量 → 内核 turnstile 互锁（主线程 spawn 等待 ↔ PTY reader）。

裸进程 cargo 复现脚本（`/tmp/repro-pty-hang/`）spawn 仅 0.8ms 不 hang → 印证是 **sandbox × 主线程 × env 继承**的组合条件。

### 双层修法

- **A. env_clear + 白名单**：只透传 `PATH / HOME / USER / SHELL / LANG / TERM / TMPDIR / SSH_AUTH_SOCK` 等 ~24 个变量（抄 Codex `codex-rs/utils/pty/src/pty.rs:165`）
- **B. spawn 异步化**：主线程只插 `Starting` 占位并立即返回，后台线程跑 openpty + spawn，完成后 emit `terminal:ready` / `terminal:spawn-failed`；`Starting` 期间 write/resize 返回 `NotReady`。**IPC 形状不变**，前端 hook 仅新增可选 `onPtyReady` callback

### 限制

仅在 macOS 26.6.2 验证；容器（Docker / OrbStack）内 PTY 行为不在范围；无障碍相关不在范围。

---

## 升级建议

- **普通用户：什么都不用做**。v1.0.x 客户端会自动更新到 v1.0.29（走新的双通道，主备任一挂了另一个顶上）。
- **国内网络访问 GH Pages 受限**：fallback 是 GH Pages，必要时可在设置里手动选"只用 S3 主通道"——但只有 GH Pages 也挂了才需要；S3 正常时默认走 S3。
- **企业 / 内部部署**：镜像可自建，让 Tauri 2 客户端的 `endpoints[]` 指向内部镜像即可，见 [3-multi-mirror-setup.md](../guides/releases/3-multi-mirror-setup.md)。
- **无破坏性变更**：store shape 兼容旧版；SQLite 向后兼容；`clawdao.ceoChat.sessions.v1` 的 26MB 数据保留直至用户主动归档；无新依赖；升级后首次启动 sidecar 会自动重建 dist。

## 配套文档

| 你想看… | 文档 |
|---|---|
| 代码级变更明细 | [CHANGELOG.md](../../CHANGELOG.md) |
| 自动更新机制原理 | [1-auto-updater-local-debugging.md](../guides/releases/1-auto-updater-local-debugging.md) |
| 完整发布流程 + 双镜像布局 | [2-build-and-release.md](../guides/releases/2-build-and-release.md) · [3-multi-mirror-setup.md](../guides/releases/3-multi-mirror-setup.md) |
| 日常发版操作手册（rc / final / rollback） | [4-release-process.md](../guides/releases/4-release-process.md) |
| CEO 压缩方案与决策 | [ADR-037](../adr/037-ceo-compaction-strategy.md) · Plan 047 · Plan 048 |
| 应用右栏方案与决策 | [ADR-039](../adr/039-boss-app-right-dock.md) · Plan fix-01 · Plan fix-02 |
| 事故复盘 | 2026-09-07 CEO session history |
