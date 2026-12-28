# ADR-046: 浏览器部署架构 —— npm CLI + Gateway + 容器沙箱（单机本地）

> **状态**: 📋 审查结论 v2（目标形态已由用户明确，v1 的多租户假设作废）
> **日期**: 2026-10-21（v2 重写）
> **作者**: Mavis
> **触发**: 用户实测浏览器端报 `[tauri/web] Failed to reach Agent服务 at http://127.0.0.1:18791`；追问能否全迁 Node/Bun、脱离 Rust、浏览器可部署；随后明确目标形态 —— **类似 openclaw：整个应用就是一个 npm 包，命令行启动 gateway 即可在本地用浏览器跑；Tauri/Electron 只是打包和简化命令的壳**。
> **范围**: 架构评估。不含实施计划（落地版本号待按 `docs/plans/v1/` 目录规则指定）。

---

## 0. 结论

### 0.1 一句话

**目标形态可行，而且仓里已经有现成参照物（vendored openclaw）。真正的主体工作量不是「把 Rust 搬到 Node」，而是「把 agent 的执行面关进容器」。**

### 0.2 三个关键判断

| 判断 | 依据 |
|---|---|
| ✅ **openclaw 就是目标形态的样板，仓里已有** | `vendors/openclaw/` 实测：`bin: {"openclaw":"openclaw.mjs"}`、`engines: {node: ">=22.19.0"}`、纯 npm 包零 Rust；`openclaw gateway --port 18789`；`dist/control-ui/` 内置 Web UI 由 gateway 提供；bash 工具走 **`docker exec`**，容器硬化参数实测为 `--cap-drop --memory --memory-swap --network --pids-limit --read-only --user -v` |
| ✅ **单机本地 ⇒ 多租户那一大块工作直接消失** | 不用给 30+ 张表加 `user_id`、不用做 JWT 多用户身份、不用每租户 config root、不用租户路由端口分配。ADR-046 v1 §5 的 P0 第 5/6/7 条全部作废 |
| 🔴 **但容器沙箱是全新且最大的工作项，仓里没有** | 现有的 `core/sandbox/per_project.rs`（ADR-042）是**进程级**隔离（`setsid` + `setrlimit`，macOS/Linux/Windows 三 impl），**不隔离文件系统、不隔离网络**；`docker/manager.rs` 只服务数字人 Duix（`docker ps --filter name=duix-avatar` + `nvidia-smi`），**不是通用沙箱设施** |

### 0.3 规模（全部实测，已修正 v1 的两处误报）

| 层 | 体量 | 关键事实 |
|---|---|---|
| Rust `src-tauri/src/` | **39,841 行** | **384** 个 `#[command]`（`#[tauri::command]` 167 + `#[command]` 简写 218 —— 只抓全限定写法会漏一半） |
| sidecar `agent-server/src/` | **15,702 行** | Hono + Bun，**63** 条路由（**51** 带鉴权 / **12** 无） |
| 前端 `packages/web/src/` | **252,037 行** | **447** 个 `invoke()` 调用点 / **291** 个唯一命令 / **129** 个文件 |
| `packages/` | **6 个 npm 包** | `agent-sdk` / `im-gateway-generic` / `im-gateway-wechaty` / `shared-types` / `shared-utils` / `ddn-client-hub` —— **发布 npm 包的骨架已经有了** |
| 根 `package.json` | — | `name: "clawdao"`、`workspaces: ["apps/*","packages/*"]`、**无 `bin`** |

---

## 1. 目标架构

### 1.1 openclaw 参照（实测，非推测）

```
npm install -g openclaw@latest
openclaw onboard                    # 初始化配置与工作区
openclaw gateway --port 18789       # 起 gateway
openclaw gateway status / stop      # 生命周期
openclaw agent --message "..."      # 命令行走 agent
```

| 特征 | 实测证据 |
|---|---|
| 纯 npm 包，无 Rust / 无 Electron | `package.json`: `bin:{openclaw:"openclaw.mjs"}` / `type:module` / `main:dist/index.js` / `engines:{node:">=22.19.0"}` |
| CLI 自带 Node 版本自检与自重启 | `openclaw.mjs` 检查 `MIN_NODE_MAJOR=22` / `MIN_NODE_MINOR=19`，必要时以 `OPENCLAW_COMPILE_CACHE_DISABLED=1` 重启（Node 24.15 编译缓存死锁规避） |
| gateway 自带 Web UI | `dist/control-ui/assets/index-*.js` —— UI 由 gateway 提供，非独立前端服务 |
| bash 工具走容器 | `dist/bash-tools.shared-*.js:32` —— `Builds \`docker exec\` arguments while preserving container PATH behavior`；容器创建在 `dist/docker-*.js` |
| 容器硬化 | `--cap-drop` `--memory` `--memory-swap` `--network` `--pids-limit` `--read-only` `--user` `-v` + seccomp profile |
| 工具级沙箱策略 | README:175 —— `allow bash/process/read/write/edit/sessions_*`；`deny browser/canvas/nodes/cron/discord/gateway` |
| 环境变量清洗 | `dist/sanitize-env-vars-*.js` —— 子进程 env 白名单 |
| 配置/凭据分离 | `docs/auth-credential-semantics.md` 独立成篇 |

### 1.2 ClawDao 目标形态

```
npm install -g @clawdao/clawdao

clawdao onboard          # 初始化 ~/.clawdao、检测 Node/Bun、检测 Docker、跑迁移
clawdao gateway          # 起 gateway（Node/Bun）→ 托管 UI + API → 打开浏览器
clawdao gateway status|stop|restart
clawdao desktop          # 可选：拉起 Tauri 壳（托盘 / 浮窗 / 全局快捷键 / 自动更新）
```

**分层职责**：

```
┌──────────────────────────────────────────────────────────┐
│ 浏览器 (SPA)  ── 同源 HTTP ──┐                            │
└─────────────────────────────┼────────────────────────────┘
                              ▼
┌──────────────────────────────────────────────────────────┐
│ Gateway (Node/Bun, 单进程单端口)                          │
│  · 静态托管前端 dist/            ← 消灭 CORS             │
│  · /api/* 全部业务路由                                     │
│  · SQLite (node:sqlite)          ← 数据层                │
│  · 容器编排（起/停 sandbox 容器）                          │
└───────────┬──────────────────────┬───────────────────────┘
            │ 宿主 FS(用户主动)      │ docker exec（agent 面）
            ▼                      ▼
┌───────────────────┐   ┌──────────────────────────────────┐
│ 宿主: ~/ClawDao   │   │ Sandbox 容器                       │
│ · 项目文件         │   │ · Pi runtime 的 bash/read/write/edit│
│ · 用户技能         │   │ · MCP servers                      │
│ · SQLite / 产物    │   │ · project 进程 / PTY              │
└───────────────────┘   │ · --read-only + --cap-drop ...    │
                        └──────────────────────────────────┘
```

**Tauri/Electron 的最终职责**：只剩「原生体验增强」，不是必需组件。

| 保留 | 理由 |
|---|---|
| 系统托盘 + 菜单 | 浏览器无托盘；后台常驻靠托盘 |
| 透明置顶浮窗（数字员工浮层） | `windows/overlay.rs` 的 `always_on_top + transparent + skip_taskbar` 浏览器无对应 API |
| 全局快捷键 | `shortcut.rs`，浏览器只能页面内 `keydown` |
| Updater + 原生安装包 | `commands/updater.rs` 445 行；用户不愿用浏览器装应用时提供 `.dmg` / `.msi` |
| 深链 `clawdao://` | 应用市场网页点安装 → 唤起桌面端 |
| 关窗握手 | `lifecycle.rs`（浏览器侧退化为 `beforeunload`） |

**砍掉**：所有业务逻辑、数据层、进程管理、端口分配 —— 全部迁 Node/Bun。

### 1.3 四项决策（2026-10-21 用户拍板）

| # | 决策 | 落地要点 |
|---|---|---|
| 1 | **容器粒度** —— 整机一个常驻 + 按项目切 cwd/挂载（同 openclaw） | 一个 sandbox 容器常驻，`docker exec` 复用；切项目 = 切 `cwd` + 切 rw 挂载点，**不新建容器** |
| 2 | **无 Docker 降级** —— 同 openclaw | openclaw 实测：`sandbox.mode` 默认 `off`；`backend` 可选 `docker`/`bwrap`；无 Docker 时 `openclaw doctor` 主动警告「Docker is required for sandbox mode to function」并给出显式降级命令 `openclaw config set agents.defaults.sandbox.mode off`。⇒ ClawDao 对应 `sandbox.mode = off \| all \| danger \| host \| non-main \| none`（默认 `off`），**无 Docker 时 doctor 提示 + 显式降级，不做静默降级** |
| 3 | **分发** —— CLI/gateway 为默认，Tauri 可选，但**保留 .msi 打包线** | `clawdao gateway` 是默认入口；`clawdao desktop` 拉起 Tauri 壳；Windows 继续出 `.msi`（用户习惯） |
| 4 | **包名** —— `@clawdao/clawdao`，与 `packages/` 现有 6 包同族 | CLI 命令名 = `clawdao`（npm `bin` 字段）；包名 = `@clawdao/clawdao`；核心主程序放 `packages/clawdao/`（**yarn v1 要求根 `private:true` ⇒ 发布包必须是 workspace 成员** ⇒ 只能在 `packages/` 下） |
| 5 | **前端 → `packages/web/` 一并处理，不延后** | 前端与核心必须同仓闭环；过渡方案会形成 `packages → apps` 反向依赖，方向是反的 |
| 6 | ⭐ **保持 Bun 现状，不做 Bun → Node 重构** | sidecar 继续跑 Bun（`Bun.serve` / `Bun.spawn` 三处不动）⇒ 派生新问题：npm 包怎么保证有 Bun（按平台拆 `optionalDependencies` 捆绑 / `engines.bun` + doctor 提示 / postinstall 下载） |
| 7 | ⭐ **`clawdao agent` 要完整能力，不缩水** | 完整 = 与前端同一套 `/api/*` + 每一轮字段全透传 + **审批闸门 / ask-user-question 两条交互回路在 CLI 里都有通道**（漏一条 agent 就会中途卡死）。完整清单见 plan 076 §3.4 |
| 8 | ⭐ **打包流程 + Windows 兼容 + 功能零丢失，一个都不能退** | 判定靠「功能对账表」：384 个 Rust command + 291 个前端命令 + 63 条 sidecar 路由逐条登记去向，无「静默消失」 |
| 9 | ⭐ **toolbox 整体删除**，端点并入 sidecar | 实测：8 个端点里前端**只真的调 1 个**（`/proxy/fetch-binary`）。它是独立 Bun 进程 + 独立端口，为 1 个端点常驻 ⇒ 无独立价值。搬进 sidecar 后还**收紧安全面**（toolbox 无鉴权 → sidecar 有 `authMiddleware`） |

> ⚠️ **版本号不写死**：按 AGENTS.md 铁律，`@clawdao/clawdao` 的版本必须等于其归属的 `docs/plans/v1/v1.0.XX/` 目录名。发布前对齐，不在此预设。

### 1.4 目标代码结构

**核心判断：当前最大的结构问题是「核心主程序物理住在 Tauri 里」。**
`packages/clawdao/` 里放的是 **15,702 行核心服务源码**，而 `resources/` 在 Tauri 语义里是「打包资源」——npm 包无法从那里发布。

#### 目标布局

```
packages/
  clawdao/              @clawdao/clawdao        ← ★ 核心主程序（CLI + gateway + agent-server + toolbox）
    bin/clawdao.mjs         CLI 入口（onboard / gateway / desktop / status / stop / doctor）
    src/
      cli/                  命令行实现
      server/               ← 原 agent-server/src/（15.7k 行）
        routes/             按域拆（当前 launcher.ts 已 2,100+ 行，撞 800 行硬阻断）
        db/                 node:sqlite 封装
        sandbox/            ← 容器执行器（新增）
        tools/              Pi 集成
      toolbox/              ← 原 apps/desktop/scripts/toolbox/src/toolbox.ts（524 行）
    manifest.json           保留现有服务清单约定（Tauri 打包仍消费）
    web/dist/               前端产物（构建期从 @clawdao/web 拷入）
  web/                  @clawdao/web            ← 前端（React/Vite）
  agent-sdk/            @clawdao/agent-sdk
  ddn-client-hub/       @clawdao/ddn-client-hub
  im-gateway-generic/   @clawdao/im-gateway-generic
  im-gateway-wechaty/   @clawdao/im-gateway-wechaty
  shared-types/         @clawdao/shared-types
  shared-utils/         @clawdao/shared-utils
apps/
  desktop/              @clawdao/desktop        ← ★ 只剩 Tauri 壳
    src-tauri/
      src/                    Rust 39.8k → 裁至 ~3.9k（tray/overlay/shortcut/lifecycle/updater/paths）
      resources/embedded/     ← **从「源码位置」翻转为「构建产物位置」**（CI 生成，不入库）
    tauri.conf.json
    capabilities/
```

#### 7 条结构性决策与理由

| # | 决策 | 理由 / 证据 |
|---|---|---|
| 1 | **核心主程序 → `packages/clawdao/`** | npm 包必须能独立 `npm pack`。`packages/` 已有 6 个同族包，根 `workspaces: ["apps/*","packages/*"]` 已覆盖。`git mv` 保历史 |
| 2 | **`resources/embedded/` 语义翻转** —— 从源码位置变构建产物位置 | 今天 `resources/embedded/agent-server/src/` 是源码。改后 CI 从 `packages/clawdao/` 拷过去。**连带要改三处**：`build.rs:stage_embedded_binaries()`（现拷 `resources/embedded/agent-server/bin/bun.exe`）、`tauri.conf.json` 的 `bundle.resources`、Rust `services/embedded.rs:find_manifest_path()` 的 dev 向上查找逻辑 |
| 3 | **Rust 最终不应认识 agent-server 源码位置** | 它只该认识「已安装的 npm 包路径」或「打包资源路径」。否则 Tauri 与 npm 两条分发线又耦合回一起 |
| 4 | **toolbox → `packages/clawdao/src/toolbox/`** | 它本就是独立 Node 服务，却藏在 `apps/desktop/scripts/`（那目录语义是「桌面端构建脚本」）。它只被 agent-server 调用 ⇒ 放进主程序比独立包省事 |
| 5 | **前端 → `packages/web/`（S1 一并做，不延后）** | `@clawdao/clawdao` 要托管前端，两者必须同仓同 build；前端留在 `apps/` 下会形成 **packages → apps 的反向依赖**。⚠️ 代价大：252k 行 + vite/vitest/tsconfig/playwright 全套配置迁移。⭐ **用户 2026-10-21 拍板「一并处理」** ⇒ **不做过渡方案**（过渡会形成反向依赖，方向是反的） |
| 6 | **Tauri webview 改加载 `http://127.0.0.1:18791`**（而非本地 dist + IPC） | ⭐ **这条价值最大**：浏览器模式与桌面模式**同一条代码路径**，`isTauriMode()` 从「业务分流」降级为「原生能力可用性探测」。直接消灭 ADR-046 v1 §6 列的 15 个 web 缺口 —— 不再是两套行为，而是**一种行为 + 原生增强可选** |
| 7 | **Bun → Node（B1）** | 剩余 Bun 专属 API 仅 3 处：`launcher.ts:2142` `Bun.serve`（→ `@hono/node-server`）、`projectRunner.ts:238` `Bun.spawn`、`pi-runtime.ts:3744` `Bun.spawn`（后两者 → `child_process.spawn`）。`node:sqlite` 已是 Node 兼容（本机 Node v24.21.0 实测无 flag 可用）。**收益**：npm 包只需 `engines: node`，**不必捆绑平台相关二进制**（现在 `setup-embedded-services.cjs` 要下载 Bun 并处理 win/mac/linux × 多架构）。Tauri 打包线则自行捆绑运行时，**与 npm 线解耦** |

#### 迁移分两步（风险可控）

| 步 | 内容 | 动量 |
|---|---|---|
| **S1（必须）** | 核心主程序 + toolbox 移出 Tauri → `packages/clawdao/`；**前端一并迁到 `packages/web/`**（用户拍板，不延后）；Rust 三处路径解耦；Bun→Node；`@clawdao/clawdao` 可 `npm pack` | 大（252k 行前端路径迁移 + 核心迁移） |
| **S2（后续）** | Tauri webview 改加载 gateway ⇒ 两种形态同一条代码路径 | 小（改加载源 + 等待 gateway ready） |

#### 附带观察

- 现有 6 个包版本号分散（`agent-sdk 0.2.0` / `ddn-client-hub 0.1.0` / `im-gateway-* 2.6.0` / `shared-* 0.2.0-beta`）—— 与「统一 monorepo 版本」的惯例不符，但不在本次范围内。
- `coding-standards.md` §10「单一机制原则」已明确「任何一种机制只能有 1 个真实实现位置」—— 本文 §6 列的 9 组双实现并存**违反自家规范**，结构重组时应一并收敛。

---

## 2. 单机本地重算：多租户工作量的移除

v1 审查按「远程多租户」假设列了一批 P0。**单机本地目标下，其中一部分直接作废**：

| v1 中的阻塞项 | 单机本地下 | 说明 |
|---|---|---|
| schema 30+ 张表加 `user_id`/`tenant_id`/`owner_id` | ❌ **不需要** | 一个用户一个库 |
| 每租户独立 config root（`~/.clawdao` 分片） | ❌ **不需要** | 单机单用户天然隔离 |
| JWT / 多用户身份 / session 体系 | ❌ **不需要** | 单 token 即可 |
| 每租户容器编排 / 租户网络命名空间 | 🔄 **降级为单容器** | 一个长期 sandbox 容器 |
| 反向代理 + 租户路由（端口分配） | ❌ **不需要** | 单端口单源 |
| `BroadcastChannel` 加 user id | ❌ **不需要** | 单用户 |
| Pi session key 加租户前缀 | ❌ **不需要** | 单用户 |
| 每用户独立 Pi 进程 | ❌ **不需要** | 单用户 |
| **CORS `origin:'*'`** | ✅ **自动消失** | 单源托管后前端与 API 同源，不需要 CORS |
| **12 条路由无鉴权** | 🔶 **降级** | 单用户 + 同源 + 仍需防 CSRF/DNS-rebinding（见 §3.3） |
| **全机共享 Bearer token** | 🔶 **降级** | 仍是共享 token，但只需防「本机恶意网页」而非「跨租户越权」 |
| **`execute_agent_command` 任意执行** | 🔴 **仍需解决** | 容器沙箱 |
| **`read_file_bytes_unrestricted` 任意读** | 🔴 **仍需解决** | 见 §3.2 —— 但可用 `path_guard.rs` 收敛到 `~/ClawDao` |

**净效果**：v1 §5 里 24 条阻塞项，**7 条完全消失、4 条大幅降级、13 条保留或加重**。

---

## 3. 容器沙箱：主体工作项

### 3.1 边界判定（关键，且有实测支撑）

**实测事实**：agent 的工具面**已经和前端的 fs 命令天然分离**。

| 面 | 归属 | 证据 |
|---|---|---|
| Pi 原生工具 `read` / `write` / `edit` / `bash` | **容器** | `pi-runtime.ts:1030` — `_customTools` **NOT passed to SDK**，由 Pi 原生工具接管；`pi-runtime.ts:1151` 绑 `cwd`；`cwd.ts` `validateCwd()` 做边界校验；`pi-runtime.ts:1226` 仅在 Windows 无 Git Bash 时追加 `createPowerShellTool` |
| MCP servers（第三方 stdio 进程） | **容器** | `pi-runtime.ts:3744` `Bun.spawn({env})` 起 stdio server |
| project 进程（`project_start`） | **容器** | `project_runtime.rs:236` 已接 ADR-042 的 `PerProjectSandbox` |
| 终端 PTY | **容器** | `terminal_runtime.rs:691-725` |
| 前端文件管理器（浏览/读写项目目录） | **宿主** | 用户主动操作，是产品功能，不是 agent 面 |
| SQLite / 产物 / 用户技能 | **宿主** | 需要宿主 fs |
| LLM 网关 / 模型目录 / 凭据 | **宿主** | `~/.clawdao/auth.json`、`models.json` |

⇒ **容器只装「agent 面」，不装整个网关**。这是把迁移量压下来的关键判断 —— 前端那 291 条命令里绝大多数（员工/组织/目标/编排/记忆/知识库）**都是宿主侧数据层操作，不需要进容器**。

### 3.2 ⚠️ 现存缺口：`cwd.ts` 的 symlink 逃逸

`cwd.ts` 的 `validateCwd()` 用 `path.resolve()` 而**不是 `realpath()`**：

```ts
const resolved = resolve(trimmed);        // 只做词法归一，不解析 symlink
...
const roots = allowedCwdRoots();
if (roots.length > 0) {
  const ok = roots.some((root) => resolved === resolve(root) || resolved.startsWith(resolve(root) + sep));
```

⇒ 允许根目录内放一个指向 `/etc` 或 `~/.ssh` 的 symlink，`resolve()` **不会发现**，`startsWith` 检查会放行 ⇒ **allow-list 可被 symlink 绕过**。

而且 `CLAWDAO_CWD_ALLOW_ANY=1` 是**全局逃生舱**（`cwd.ts` 第 2 条规则），一旦被设，`CLAWDAO_CWD_ALLOW_ROOTS` 完全失效。

**容器化前必须先修**（否则容器的挂载边界会被 symlink 穿透）：
1. `resolve()` → `realpathSync.native()`（对已存在的路径）；不存在的路径先 `mkdir` 再 `realpath`
2. allow-list 比较也用 `realpath` 归一后的路径
3. `CLAWDAO_CWD_ALLOW_ANY` 改为「仅 dev 构建可用」，production 构建直接编译期剔除（对齐 ADR-058 的 dev bypass 思路，但**这次要更严** —— ADR-042 的 `CLAWDAO_SANDBOX_BYPASS=1` 只挡 sandbox，不挡 cwd allow-list）

### 3.3 单机本地仍需的安全面（不是多租户，是 CSRF）

本地 gateway 监听 `127.0.0.1`，但**本机任意网页都能向 `http://127.0.0.1:<port>` 发请求**（浏览器不会阻止跨源 POST，除非服务端校验）。这是「本地服务被恶意网页利用」的经典面。

| 攻击 | 缓解 |
|---|---|
| 恶意网页发 `POST /api/tauri/execute_agent_command` | ① 单源托管后同源策略拦掉大部分；② 服务端校验 `Origin`/`Sec-Fetch-Site`；③ `Host` 头白名单（防 DNS rebinding） |
| SSE token 走 query 泄漏到日志 | 改 HttpOnly cookie（单源后可行） |
| `origin:'*'` CORS | 单源后不需要 CORS，**直接删掉 `cors()` 中间件** |

### 3.4 容器的具体形态（对标 openclaw）

openclaw 实测用的 flag：`--cap-drop` `--memory` `--memory-swap` `--network` `--pids-limit` `--read-only` `--user` `-v` + seccomp。

ClawDao 对应设计：

| 项 | 设计 | 理由 |
|---|---|---|
| 镜像 | 单一 sandbox 镜像（含 bash/git/node/python + 常用 CLI） | agent 工具箱需要 |
| 挂载 | 只挂 `~/ClawDao/projects/<projectId>/` 到 `/workspace`（rw）+ 必要的 `~/.clawdao` 只读片段 | `--read-only` 根 + 精确 rw 挂载 |
| 网络 | `--network none`（默认）或 `--network clawdao-egress`（白名单出口） | agent 不该能任意访问内网/云 metadata |
| 资源 | `--memory` / `--memory-swap` / `--pids-limit` | 防 fork bomb / OOM |
| 能力 | `--cap-drop ALL`（保留必要的） | |
| 用户 | `--user 1000:1000` | 不用 root |
| 执行 | `docker exec` 进已在跑的容器（不是每次 `docker run`） | openclaw 同款 —— 容器常驻，exec 复用，session 状态不丢 |
| 生命周期 | gateway 启 ⇒ 容器起；gateway 停 ⇒ 容器停 | |

> ⚠️ **跨平台**：`docker exec` 需要 Docker daemon。Windows 上依赖 Docker Desktop / WSL2；macOS 上依赖 Docker Desktop 或 colima。**这是 CLI-first 形态最大的分发摩擦点** —— 需要一条「无 Docker 降级路径」（回到 ADR-042 的进程级 sandbox，明确标注为降级模式）。

---

## 4. 单端口单源（消灭 CORS 与硬编码）

### 4.1 现状问题

| 问题 | 证据 |
|---|---|
| CORS `origin:'*'` + `allowHeaders:['Content-Type','Authorization']` | `launcher.ts:201-210` |
| 5 处硬编码 `http://127.0.0.1:18791` | `services/tauri.ts:58`（模块级常量）、`cronBridge.ts:44`、`cronRegistrationService.ts:31`、`RuntimesTab.tsx:89,125`（`scriptRunner.ts:39` 有可覆盖 setter） |
| `getGatewayUrl()` 缓存 hostname 默认回落到 127.0.0.1 | `services/http/gatewayService.ts:280-284` |
| Vite 无 proxy | `vite.config.ts:409-417` 的 `server` 块只有 `host/port/strictPort/watch` |
| 12 条路由无 `authMiddleware` | 实测 63 条路由中 51 条带鉴权 |

### 4.2 单源后自动消失的问题

- ✅ **CORS 整个不需要** —— 前端与 API 同源 ⇒ 删掉 `cors()` 中间件
- ✅ **5 处硬编码全消失** —— 改相对路径 `/api/...`，浏览器同源解析
- ✅ **`origin:'*'` 攻击面消失**
- ✅ **token 可走 HttpOnly cookie** —— 不再需要前端 `localStorage['pi_gateway_token']`（当前 `gatewayService.ts:63,81`）

### 4.3 静态托管的可行性（已核实）

| 事实 | 证据 |
|---|---|
| sidecar 目前**没有**静态托管 | `grep serveStatic` 在 `agent-server/src/` 零命中 |
| 但 Hono 4.7 自带 `hono/serve-static` | `package.json` `hono: ^4.7.11` |
| 前端 web 产物已存在 | `apps/desktop/dist/{index.html, assets/}`；`build:web` 脚本已在（`VITE_MODE=web vite build`） |
| **SPA fallback 很简单** | 前端**没有** client-side router（`createBrowserRouter`/`BrowserRouter`/`HashRouter` 全仓零命中），只有 `App.tsx:1837` 一个 `window.location.pathname === '/overlay'` 特例 ⇒ 只需 fallback `/overlay` → `index.html` |
| registry 资源也要一起托管 | `apps/desktop/dist/registry/agents/` |

### 4.4 端口与自启

| 项 | 设计 |
|---|---|
| 默认端口 | 18791（沿用，避免与 18790 server-runtime 冲突 —— `launcher.ts:11-16` 已注明） |
| 端口冲突 | `services/embedded.rs:481` 已有 `is_port_in_use(port)` 僵尸端口回收逻辑，可移植到 CLI |
| token | 沿用 `~/.clawdao/agent-server.token`（0600），但**改为 cookie 下发**而非前端 localStorage |
| 开机自启 | `openclaw onboard --install-daemon` 同款（launchd / systemd / Windows Task Scheduler） |
| 打开浏览器 | CLI 启动后 `open`/`xdg-open`/`start` |

---

## 5. 44 个绕过集中抽象的文件

**实测修正**（v1 沿用了子 agent 的 17，错了）：50 个文件 import 了 `@tauri-apps/api/core`，其中 **45 个真调用 `invoke`**（排除 `services/tauri.ts` 抽象层本身）⇒ **44 个文件绕过集中 IPC，web 模式必挂**。

典型：`services/{goal/GoalService,orchestration/orchestrationService,skillMdLoader,storage,workspace,piRuntimeManager,cron/store,skills/*,mcp/tauri-bridge,project/*,http/{gatewayService,sidecarPost},llm/tauriFetch,knowledgeBase/*,imChannel/port,appDock/dockOpener}.ts` + `store/slices/*` + `components/{KnowledgeBase/*,SettingsPanel/*,common/CreateProjectMenu,SessionPanel/NewProjectMenu,settings/AuditLogTab,LegacyDataMigrationDialog}.tsx` + `apps/project/{components/ProjectCard,services/{performProjectDelete,projectMeta}}`。

⇒ 建议**脚本化一次性替换 + 加守卫防回潮**（例如 lint 规则：生产代码禁止直接 import `@tauri-apps/api/core`）。

---

## 6. Rust ↔ sidecar 双实现并存（迁移时必须收敛）

| # | Rust 侧 | sidecar 侧 | 风险 |
|---|---|---|---|
| 1 | `project_runtime.rs` **1,229 行** | `src/projectRunner.ts` **316 行** + `launcher.ts:2046-2088` 五条路由 | **完全平行**。两套端口探测、两套状态源。Rust 有 shell injection validator + `PerProjectSandbox`（ADR-042），TS 版**无沙箱无 validator** ⇒ **容器化时必须收敛到一套，且容器版必须继承 validator** |
| 2 | `commands/scheduled_task.rs` `calculate_next_run`（`chrono` + `Local` 时区） | `src/cron-service.ts` `computeNextRun`（`croner` + 服务器时区） | **两套排期数学**，跨时区必算错 |
| 3 | `core/paths.rs` 101 行 | `src/paths.ts` 90 行 | 文件头注释明写「keep in sync」，env 行为已漂移 |
| 4 | `commands/skills.rs` 855 行 | `src/tauri-fallback.ts:16-48` | TS 版**丢了路径校验** ⇒ 直接让 sidecar 接管会引入**越权读文件回归** |
| 5 | `core/bus.rs` + `commands/bus.rs` | `src/ws-bus.ts` 352 + `bus-event-log.ts` 428 + `/api/sse/:topic` | 三个消息系统并存，去重只在 Rust 侧 |
| 6 | `plugins/mcp.rs` 505 行 | `/api/mcp/tools`（**恒返回 `{tools:[],total:0}` 占位**） | Rust 管生命周期、TS 管目录 ⇒ 状态分裂 |
| 7 | `database/mod.rs` 661 行 `clawdao.db`（sqlx） | `src/db.ts` 131 行 `agent-server.db`（`node:sqlite`） | **两个不同 DB 文件**，数据域被切成两半，迁移时必须重新划界 |
| 8 | `agent_runtime.rs:321-346` `detect_agent`（`which`/`where` + PATH 扫描） | `src/runtimeRegistry.ts` 173 行 | 能力重叠 |
| 9 | `port_allocator.rs` 193 行 | `projectRunner.ts` + `runtimeRegistry.ts` manifest 端口 | **两套端口分配策略** |

---

## 7. 工作分解（单机本地 + 容器沙箱）

> 每步可独立验证、可独立停止。**W0~W6 在新目录结构下执行**（见 §1.4）；结构迁移 S1 是 W5 的前置。

### S1 — 结构迁移（**W5 的前置**，~1~2 周）
- `git mv packages/clawdao/ → packages/clawdao/`（保历史）
- `git mv apps/desktop/scripts/toolbox/src/ → packages/clawdao/src/toolbox/`
- `resources/embedded/` 语义翻转成构建产物位置；连带改 `build.rs:stage_embedded_binaries()`、`tauri.conf.json` 的 `bundle.resources`、Rust `services/embedded.rs:find_manifest_path()`
- Rust 侧改为按「已安装 npm 包路径」或「打包资源路径」定位，**不再向上找源码目录**

### W0 — 修断链（零前端改动，~2 天）
把 `launcher.ts:1782` 的转发目标从「不存在的 `18792/tauri/*`」改成 sidecar 自己的 handler registry。
**不动前端任何一行**，web 模式从「7 条可用」变成「可用数量由后端实现决定」。
⚠️ 扩 registry 时**必须同时**把 `commands/fs.rs:29-88` 的 `resolve_path` 越界防护搬到 TS，否则是安全回归。

### B1 — Bun → Node（**S1 的前置**，~3 天）
- `launcher.ts:2142` `Bun.serve` → `@hono/node-server`
- `projectRunner.ts:238`、`pi-runtime.ts:3744` `Bun.spawn` → `child_process.spawn`
- `node:sqlite` 已兼容（本机 Node v24.21.0 实测无 flag）
- 收益：npm 包只需 `engines: node`，不必捆绑平台相关二进制
- ⚠️ `engines` 下限待验证：`node:sqlite` 在 Node 22.5 需 `--experimental-sqlite`，本机未在 Node 22 上实测（`scripts/migrate-sessions.cjs:15` 的用法暗示当时按「需 flag」处理）

### W1 — 单源化（~1 周）
- Gateway 挂 `hono/serve-static` 托管 `dist/`，fallback `/overlay` → `index.html`
- 前端 5 处硬编码 → 相对路径；`getGatewayUrl()` 收敛到相对路径
- **删掉 `cors()` 中间件**；token 改 HttpOnly cookie
- 补 12 条无鉴权路由的 `authMiddleware` + `Origin`/`Host` 校验
- 44 个绕过文件改 import（脚本化 + 守卫）

### W2 — 容器沙箱（**主体，~3~4 周**）
- sandbox 镜像（基线 `bookworm-slim`）+ `docker exec` 执行器，flag 对标 openclaw：`--cap-drop --memory --memory-swap --network --pids-limit --read-only --user -v`
- **整机一个常驻容器**，切项目 = 切 `cwd` + 切 rw 挂载点（不新建容器）
- Pi runtime 的 bash/read/write/edit 路径接容器
- MCP server 移入容器
- project 进程 / PTY 移入容器，**继承 ADR-042 的 shell injection validator**
- **先修 `cwd.ts` 的 symlink 逃逸 + 收紧 `CLAWDAO_CWD_ALLOW_ANY`**
- `sandbox.mode` 语义（默认 `off`）；无 Docker 时 `doctor` 主动提示 + 给显式降级命令，**不做静默降级**

### W3 — 数据层搬迁（~2 周）
`db_*` 33 + `kb_*` 15 + `goal_*` 12 + `orchestration_*` 10 + `memv2_*` 24 + `employee_*`/`org_*`。
`migrations.rs`（1,718 行）抽成 SQL 文件两端共用。**单机本地 ⇒ 不需要加租户维度**，工作量比 v1 估计低。

### W4 — 进程与外部依赖收敛（~2 周）
`project_*` 收敛到一套、`mcp_*` 收敛到容器、`im_*` 迁 Node、`scheduled_task_*` cron 持久化、`proxy_http_request*` 收敛到 toolbox。

### W5 — npm 包与 CLI（~1 周）
- `packages/clawdao/package.json` 加 `bin: { clawdao: "./bin/clawdao.mjs" }`
- `clawdao onboard|gateway|desktop|status|stop|doctor`
- `manifest.json`（agent-server 已有完整服务清单：bin/runtimes/env/healthcheck/ports/lifecycle/routes）转成 npm 包的安装与运行逻辑
- 开机自启（launchd/systemd/Task Scheduler）
- Docker 依赖检测与提示
- 版本号按 plan 目录对齐后再 publish

### W6 — 壳化收尾（~1 周）
Rust 裁剪到 ~3,900 行；托盘/浮窗/快捷键/updater 在 web 模式**条件隐藏**（不是造 HTTP 等价物）。

### S2 — 前端独立成 `@clawdao/web`（**可延后，~1~2 周**）
前端 252k 行 + vite/vitest/tsconfig/playwright 全套配置迁移。收益：`@clawdao/clawdao` 与前端同仓同 build，无 packages→apps 反向依赖。过渡期可用 `prepack` 从 `apps/desktop` 构建，但**方向是反的**，只当过渡。

---

## 8. 未验证 / 风险

1. **纯静态只读调查**，未运行任何测试或构建。
2. `node:sqlite` 能否完整承接 `memories_v2` 的 **FTS5** 查询（`Cargo.toml` 引入 `unicode-segmentation`）—— **未测**。
3. `store.bin`（Tauri Store 二进制，46 KB）/ `settings.json` 内部格式**未逆向** —— 需换成 JSON / KV 后端。
4. `pi-coding-agent` 1.3.0 SDK 自身的多实例 / 隔离能力**未验证**（只看了本仓封装层）。
5. **Docker 依赖的分发摩擦未量化** —— macOS/Windows 上 Docker Desktop 是重依赖，openclaw 也面临同一问题但其 bash 沙箱可能可降级；ClawDao 的 agent 工具**强依赖 bash**，降级路径必须做扎实。
6. `docker/manager.rs`(370) / `voice/` / `aigc/easy_server.rs`(1,048) 未逐行读。
7. 浏览器 per-origin HTTP/1.1 6 连接上限 vs SSE 多 topic —— 浏览器部署可能比 Tauri 更早撞墙（`services/http/sidecarPost.ts:1-25` 已记录 WKWebView 6 连接上限问题）。单源托管后**同源连接池共享**，风险更高。
8. `docker exec` 的 TTY / 交互式 PTY 兼容性（`docker exec -it` 需要伪终端分配）—— 未验证与 Bun 的 `Bun.spawn` 能否配合。
9. 前端 291 个命令的**实际调用频率**未统计 —— 迁移优先级可能与 §7 顺序有出入。

---

## 9. 遗留决策（§1.3 已决 4 项，此处为剩余待确认项）

| # | 决策 | 影响 | 状态 |
|---|---|---|---|
| 1 | 容器粒度 | 整机常驻 vs 一项目一容器 | ✅ **已决**：整机常驻 + 按项目切 cwd/挂载 |
| 2 | 无 Docker 降级 | 砍工具集 vs 退回进程级 | ✅ **已决**：同 openclaw —— `sandbox.mode` 默认 `off`，无 Docker 时 doctor 提示 + 显式降级命令，不静默降级 |
| 3 | Tauri 是否默认分发 | — | ✅ **已决**：CLI/gateway 默认，Tauri 可选，保留 .msi 线 |
| 4 | npm 包名 | — | ✅ **已决**：`@clawdao/clawdao`，CLI 命令 `clawdao` |
| 5 | **前端是否独立成 `@clawdao/web`** | S1 过渡（反向依赖）vs S2 彻底解耦 | ⏳ **待定**：建议 S2 做，但排在核心主程序可发布之后 |
| 6 | **sandbox.mode 的取值集合与默认** | openclaw 是 `off\|all\|danger\|host\|non-main\|none`（默认 `off`） | ⏳ **待定**：ClawDao 是否照搬同一组语义，还是简化为 `off\|container` 两档 |
| 7 | **Tauri webview 加载 gateway 还是本地 dist** | 加载 gateway ⇒ 两种模式同路径（本文推荐）；加载 dist ⇒ 保留 IPC 双通道 | ⏳ **待定**：推荐加载 gateway，但需评估 Tauri 启动时序（webview 早于 gateway 就绪） |
| 8 | **容器镜像基线** | openclaw 用 `openclaw-sandbox:bookworm-slim`；ClawDao 需要 bash/git/node/python + 常用 CLI | ⏳ **待定**：自建镜像 vs 复用 openclaw sandbox 镜像（若 openclaw 镜像已含足够工具，可省一套镜像维护） |
| 9 | **6 个包的版本统一策略** | 现有 0.1.0 / 0.2.0 / 0.2.0-beta / 2.6.0 分散 | ⏳ **本次范围外** |

---

## 10. 相关文档

- **vendored openclaw**（本仓内实物参照）：`apps/desktop/src-tauri/target/debug/embedded/agent-server/vendors/openclaw/` —— `package.json` / `openclaw.mjs` / `dist/docker-*.js` / `dist/control-ui/` / `docs/`
- plan `062-dev-runtime-no-server-mode`（v1.0.31，已 ship）—— 免服务端 dev 模式的既有结论
- plan `060-w2-exec-hardening`（v1.0.30）—— shell injection validator + `fs:scope` deny 列表
- [ADR-042](042-per-project-sandbox.md) —— PerProjectSandbox（**进程级**，容器化后是降级路径）
- [ADR-041](041-audit-log-rate-limit.md) —— 审计与限流
- [ADR-034](034-airi-bus-bounded-responsibility.md) —— AIRI 总线职责边界
- [ADR-033](033-tauri2-csp-nonce-override-unsafe-inline.md) —— Tauri 2 CSP 配置（改 `tauri.conf.json` 时必读）
