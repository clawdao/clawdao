# AGENTS.md

> ⭐⭐⭐ **本文件是「索引 + 常驻硬约束」，不是全量手册**（2026-11-17 拆分）。
>
> ## 为什么拆分（真机事故，不是洁癖）
>
> 本文件曾膨胀到 **366KB / 232,801 字符**。而 Pi SDK 会把项目上下文文件
> **全文**注入 `system.sections.project_context`（`resource-loader.js` 的
> `loadContextFileFromDir()` 是 `readFileSync` 全文，**无任何长度上限**）
> ⇒ **每个新会话一开门就自带约 11 万 token 的固定前缀**
> ⇒ 真机实测（2026-11-17）：全新员工会话（只有 1 条 user 消息）的
> **第一轮** `usage.input = 114,893` tokens ⇒ **一次性占满 128k 窗口的 89.8%**
> ⇒ 用户报「我这是开启的新会话，怎么出现上下文达到上限？」。
>
> ⭐ 而且**压缩救不了**：SDK 压缩明确排除 system 消息
> （`compaction.js:51`）、压缩条目又把 `systemMessage` **原样复制**回去
> （`session-manager.js:895`）、ClawDao 自己的护栏也把前缀当
> `protectedPrefix` **永不裁剪**（`sdk-context-budget.ts:383`）
> ⇒ 「新建会话 / 点压缩」只是重新灌一遍同样的前缀 ⇒ 必然重现。
>
> ⇒ 现在：**常驻层留在本文件；大块内容按需分册。**
> 另外 sidecar 侧已加**注入闸门**（`context-file-gate.ts`），
> 单个上下文文件超过 24,000 字符会被截断并**明确告知模型完整版在哪**。
>
> ⭐⭐ **本文件的体积有硬预算**：超预算会让 `packages/clawdao/src/server/__tests__/agents-md-budget.test.ts`
> 变红 ⇒ **膨胀不再能悄悄溜过去**（上一轮就是因为量具写死了历史值，膨胀才一路溜到 366KB）。

## 分册索引（读哪个 / 什么时候读）

| 分册 | 内容 | 何时读 |
|---|---|---|
| [`docs/agents/global-dev-rules.md`](docs/agents/global-dev-rules.md) | **全局开发规范 §1 ~ §9**（禁硬编码 / 技能优先 / 技能目录注入 / 后台 Bun 优先 / 记忆共享 / Pi-AI 规范 / 禁第三方命名空间 / Tauri HTTP Proxy / 需求不跑偏） | **写代码前**（最常读 ⇒ 可整册读） |
| [`docs/coding-standards.md`](docs/coding-standards.md) | **代码规范唯一真值**：§1–§8 模块化 / 测试 / 命名 / 审查清单；§10 单一机制；§11 重构前测试；§12 审计；§A4 员工自演化；§13 多平台三平台审查；§14 运行稳定性 | 写代码 / 改架构 / 改 build 脚本前 |
| [`docs/agents/architecture.md`](docs/agents/architecture.md) | 架构图 / 关键 Rust 与前端模块 / 数据流 / 模块总线约定 / Agent Adapter / Agent Manifest 格式与 v2 路线 | 改架构 / 动 bus / 写 manifest 前 |
| [`docs/agents/build-and-test.md`](docs/agents/build-and-test.md) | 全部 build / lint / test / preflight / clean 命令 + build pipeline 设计要点 | 动手前先扫一眼命令 |
| [`docs/agents/cross-platform.md`](docs/agents/cross-platform.md) | JS / Rust / Tauri 三层跨平台禁止清单 + Windows 进程模型陷阱 + 图标资源嵌入 | **碰 build / 打包 / 进程 / 路径时** |
| [`docs/CHARTER.md`](docs/CHARTER.md) / [`docs/STRATEGY.md`](docs/STRATEGY.md) | 产品宪章 / 战略与阶段 | 需求与产品决策时 |
| `docs/plans/v1/`（内部档案，**不在公开仓**） | 各版本 plan（**版本号的唯一来源**） | 实施具体工作前 |

⭐ **单一机制原则**：同一条规矩**只保留一份真值**。本文件里凡属「细则」一律**只指向、不复制**
⇒ 发现本文件与 `coding-standards.md` 说法冲突时，**以 `coding-standards.md` 为准**并顺手修掉本文件的副本。

⭐ **写代码前至少读 `global-dev-rules.md` + `coding-standards.md`** —— 那几条是硬约束
（违反 §1 硬编码 / §2 技能优先 / §8 Tauri HTTP Proxy 会直接返工）。

---

## 🚫 不可协商的铁律

### 版本号铁律（2026-09-16 用户指定，无例外）

**版本号只有一个来源：`docs/plans/v1/` 下的目录名。**（plan 档案存于内部仓，不在公开仓；公开仓的版本归属以本文件版本表与 `docs/release-notes/` 为准。）归属哪个版本，就看工作对应的 plan 落在 `v1.0.XX/` 哪个文件夹里。

- **AI 不得自行发明版本号**。不按「下一个大版本」「上一版 +0.0.1」推断，不从 `package.json` 的 `-rc` 后缀外推，不造 `v1.0.34+` 这种「未来版本」。
- commit message / release notes / 文档里的 `vX.Y.Z` **必须**等于对应 plan 所在目录名。
- 跨版本的工作拆开写，别用一个号盖住。
- **落版前必须统一**：`package.json` / `tauri.conf.json` / git tag / 文档里的版本号对齐到同一个 plan 目录。
- 有疑问就**先查 plan 目录再写**，查不到就问用户，不要猜。

⚠️ **标注「实际值」的字段一律 `grep '"version"'` 现查**，不要照抄本文件（此处曾长期漂移：写着 `1.0.31` /「正在开发 = v1.0.32」，而它点名的文件当时已经是 `1.0.33`）。
当前代码版本：**`1.0.38`**（`package.json` + `apps/desktop/package.json` + `packages/web/package.json` + `packages/clawdao/package.json` + `tauri.conf.json` + `Cargo.toml`）。
**正在开发 = v1.0.38**（plan 166~169 落在 `docs/plans/v1/v1.0.38/`；plan 147~162 落在 `docs/plans/v1/v1.0.37/`；plan 135~146 落在 `docs/plans/v1/v1.0.36/`；plan 122~134 落在 `docs/plans/v1/v1.0.35/`）。
⚠️ **`git tag vX.Y.Z` 不要自己执行**（会触发 release workflow 真上传产物）。

### 活跃版本线（别混）

| 线 | 状态 | 内容 |
|---|---|---|
| **v1.0.41** | 方案态（未实施） | 客服数字替身 —— 官方**用户身份平面**（lark-cli / dws / wecom-cli）+ bot 应答面（plan 198；plan 125 自 v1.0.35 迁入本线） |
| **v1.0.38** | 进行中 | **当前开发版** —— 空间知识库 / MCP 加固与清理 / 空间清理与产物归档 / 亿检链 MCP 修订工具（plan 166~169） |
| v1.0.37 | 进行中（已发版；tag 打在 2026-11-30 的版本 bump 提交上，tag 之后的 3 个 publish 修复仍归本线） | 语音输入重做 / 重复派工终止 + 员工提问可见性 / 大文件预览闸门 / 亿检链官方 MCP / 能力中心改版 / 右键菜单 + 快捷键 / 记忆与梦境链路（plan 147~162） |
| v1.0.36 | 进行中（已发版；tag 打在 plan 141，tag 之后的修复仍归本线） | 桌面端 fs 命令原生 IPC / 会话绑定磁盘真身 / SSE 连接治理 + 派工跨会话隔离 / 派工回报后台唤醒 等（plan 135~137、145~146） |
| v1.0.35 | 进行中（发布说明已写，待落版） | 定时任务 / 任务中心 / 客服员工 / 通知收敛 等（plan 122~134） |
| v1.0.34 | 进行中 | 事件管道 / 传输通道 / 崩溃取证 / 弹窗审计（080~121 + fix-54 / fix-118 已 ship） |
| v1.0.33 | 已 ship | 可观测性 + 产物验收（fix-21 ~ fix-43） |
| v1.0.32 | 进行中 | 官方 LLM 网关 / 套餐 Token 计费 / 数字员工主线 / 验收门槛 059 |
| v1.0.31 | 已 ship | 免服务端 dev 模式 + 视觉能力透传 |
| v1.0.30 | 进行中，未收尾 | 沙箱 + 执行硬化（plan 056 / 058 / 060） |

⭐ 逐条实施记录（每个 fix 的取证与教训）在内部档案仓的 `version-status-history.md`（不在公开仓）。

### 并行会话工作流纪律（2026-10-24 实测踩坑，plan 070 §11.5）

**本仓库常被多个会话/进程同时改** ⇒ 两条纪律：

1. ⭐ **未跟踪的新文件是脆弱的** —— 实测新建的 3 个 sidecar 文件被并行进程删掉（同期别的未跟踪文件却留着）⇒ **做完一个阶段就提交**，别攒着攒着被清掉（重建一遍 = 半小时）。
2. ⭐ **测试红时先排除「撞上别人正在写的文件」** —— 实测同一次实现，web 全量先后出现 **9 fail → 1 fail → 0**（半成品文件被读到了），而**单跑那个文件是通过的** ⇒ 判据：**单跑 + 复跑全量**，两次都红才是真红。

### 量具纪律（2026-10-24 / 2026-11-17 实测）

- ⭐ **量具不许写死历史值** —— `packages/web/scripts/measure-production-prompt.ts` 曾把 `SDK_PROJECT_CONTEXT = 17_149` 写死，而 `AGENTS.md` 之后膨胀到 233K 它还报「✅ 达标」⇒ **量具对真实膨胀完全失明**。所有预算 / 体积判据必须**现读真文件**。
- ⭐ **守卫不能依赖「两次调用恰好跨过毫秒边界」** —— 要比较「时间无关的不变量」，**自己造时间差**（假时钟），不要祈祷机器慢。
- ⭐ **读源码的守卫必须先剥注释再匹配** —— 否则守卫恒绿、变异直接漏过（本仓已踩同款坑 3 次）。
- ⭐ **量具只证明它声称的那件事** —— 变异必须还原；ABAB 要控制变量。
- ⭐ **判据不能与被测对象共用同一个可能出错的口径** —— 量具自己就是被测对象时，错误互相抵消 ⇒ 全绿。

### Development Workflow（v1.0.27+ 强化）

`dev` 分支是**唯一长期保留源**。任何新功能 / 修复 / 重构都直接在 dev 上开发，最多开一个 ephemeral 分支，处理完成**立即**合并回 dev 并删除远端分支。

- ❌ **禁止**：开 `fix/*` / `feat/*` / `refactor/*` 等长寿命分支（哪怕 push 上去）停留超过一个工作时段不合并。
- ❌ **禁止**：「本地开 N 个 fix 分支，每个都有 stash / WIP commit，最后 cherry-pick / rebase 救火」。
- ❌ **禁止**：把 working tree 改动（untracked / modified）留到下次会话；stash 只用于临时中断，**不**用作工作区。
- ❌ **禁止**：本会话的修改散落在多个未合并分支上。
- ✅ **要求**：`dev` 是默认 checkout；工作完成（含 commit + push）后**立即**合并回 dev，远端已合并的分支删掉。
- ✅ **要求**：session 结束前 working tree clean（`git status` 不显示 untracked / modified）。
- ✅ **要求**：AI agent 在 ClawDao 工作时默认 checkout dev，**不主动开 fix 分支**（除非用户明确要求）。

**为什么是硬约束**：频繁切换分支不会让工作更安全，只会让工作**散落**在多个未合并分支上 ⇒ ① 难合并（各自跟 dev 演进，冲突窗口大）② 难追溯（commit hash 散落，squash merge 后原作者归属丢失）③ 难回滚（跨 session 容易丢）④ 历史污染（远端残留已合并分支，`git fetch` 噪音大）。
（2026-08-17 v1.0.27 ship 期间的真实事故记录在内部档案仓的 `version-status-history.md`。）

---

## 项目速览

### 定位与术语（v1.0.29+ 战略升维）

**一个软件，顶一屋子 SaaS —— 自己长出来的数字员工赚钱系统。**
ClawDao 是 meta 软件（「创造工具的工具」），在用户电脑上「长」出 AI 团队，按需配出客服 / 直播 / 编码 / 内容等员工 —— 不交月租、不写代码、装的越久越懂业务。

- **应用（application / project）** = ClawDao 的一等公民。物理上是本地文件夹 + `.clawdao/project.json` 元数据；自带 AI 员工、知识库、对话历史、数字人配置、工作流。**取代早期「工作间 / Workspace」术语**。
- **Agent（员工）** = 入驻应用的具体执行者（Codex / Claude Code / OpenClaw / 自研 agent 都是 Agent）。
- **Skill（技能）** = 员工手里的能力（写代码 / 查文档 / 读图 / 总结 / 翻译 / 网页搜索等）。
- **Service（服务）** = 应用可调用的本地服务（Pi Gateway / Toolbox / 自定义 MCP server）。
- **Provider（大脑）** = 员工的 LLM 来源（35+ Provider）。

代码层 `project_runtime` / `project_status` / `packages/web/src/apps/project/` 等内部命名**保留英文 project**（避免破坏 IPC / Tauri command 兼容性）；UI / 对外文案用「应用」。

**始终统领开发的是 4 个根本文档**（见 [`docs/CHARTER.md`](docs/CHARTER.md)）：STRATEGY.md / AGENTS.md / coding-standards.md / entity-naming-dictionary.md。修改这 4 份 = 阶段切换，其他文档都是派生的。

### 技术栈

- **Shell**：Tauri 2.0（Rust）+ React 19 + TypeScript 5.7 + Tailwind CSS
- **Agent Engine**：`@earendil-works/pi-coding-agent`（Pi AI 编程底座，26 个内置 Provider）
- **Sidecar**（Bun）：agent-server `:5291` / toolbox `:5292` / Pi Gateway `:18790`
- **Database**：SQLite 本地优先（WAL mode）
- **Voice**：Web Speech API / Whisper / FunASR（STT）+ Edge TTS / CosyVoice / GPT-SoVITS（TTS）
- **Avatar**：**v1.0.27 起 VRM / Live2D 已一次性删除**（单一机制）⇒ 唯一路径是 B2 真实视频输出（LiveAct 远程服务 via clawdao-live-studio，PyTorch + GPU；ClawDao 端只做 gRPC client + WebCodecs 渲染，lipSync 抽象复用）
- **Extension**：Agent SDK + MCP support + 嵌入式服务（manifest.json）+ Skills（SKILL.md）
- **Provider Catalog**：35+ LLM providers（7 自研 + 26 Pi 内置 + 2 第三方）

### 目录地图

```
clawdao/
├── apps/desktop/            # Tauri 壳 + React 前端（src/ + src-tauri/ + scripts/）
├── packages/
│   ├── web/                 # React 前端主体（features/ + stage/ + services/ + components/）
│   ├── clawdao/             # Bun sidecar：agent-server / toolbox / 会话与路由（src/server/）
│   ├── shared-types/        # 跨端 TS 类型
│   ├── shared-utils/        # 跨端工具
│   ├── agent-sdk/           # 第三方 agent 接入 SDK
│   ├── im-gateway-generic/  # 通用 IM 适配器（飞书 / 微信…）
│   └── ddn-client-hub/      # ddn-hub 客户端
├── registry/agents/         # 内置 Agent YAML manifest
├── scripts/                 # 仓库级脚本（preflight / check-doc-links / build-*）
└── docs/                    # 文档（见上方分册索引）
```

### 常用命令

```bash
yarn install
yarn dev                     # Vite；桌面端 yarn dev:desktop
yarn typecheck               # 各 workspace 类型检查
yarn test                    # ⚠️ 全量门禁（**收尾 / CI** 用；日常别跑 —— 见下方「测试规范」）
yarn preflight:check         # 只检查 stale dist（改了 src 没打包时用）
yarn preflight:dev           # 重建 stale dist + sidecar 同步
yarn build:desktop           # 桌面端构建（mac / win / linux 全架构见分册）
```

⭐ 完整命令清单（`build:*` 全架构 / `release` / `clean` / `preflight` 全部子命令）与 build pipeline 设计要点
见 [`docs/agents/build-and-test.md`](docs/agents/build-and-test.md)。
⭐ **改了 `packages/clawdao/src/server/` 或 `packages/im-gateway-generic/src/` 后必须让 sidecar 重建再联调**，否则测的是旧 dist。

### 端口与关键环境变量（2026-11-17 实测更正）

| 组件 | 端口 | 说明 |
|---|---|---|
| agent-server（Bun sidecar） | **5291** | `PORT` 可覆盖；桌面端托管的前端也走这里 |
| toolbox（Bun sidecar） | **5292** | dev 形态下 gateway 也占用它 |
| openclaw server-runtime / IM gateway | **18790** | ⚠️ 旧文档里的总线服务旧名已废，以本表为准 |
| Agent 实例端口 | 40000 起动态分配 | 无固定端口 |

```bash
CLAWDAO_APP_DATA_DIR=...        # 数据目录（代码里最常用）
CLAWDAO_CONFIG_HOME=...         # 配置目录（models.json 等）
PORT=5291                       # agent-server 端口
CLAWDAO_CWD_ALLOW_ROOTS=...     # cwd 白名单（Windows 用 ';' 分隔）
CLAWDAO_COMPACT_TARGET_RATIO=... # 上下文压缩目标比
PI_OFFLINE=1                    # 离线模式
```

⚠️ `CLAWDAO_CWD_ALLOW_ANY=1` 在 **release 构建里直接抛错**（cwd 边界是硬约束）。
⚠️ 旧的 `AIRI_PORT` / `DAOCALW_REGISTRY_URL` **已死**（全仓零引用）—— registry URL 现在是代码常量
`DEFAULT_REGISTRY_URL`，见 `packages/web/src/apps/project/services/projectDiscovery.ts`。

### 测试规范（细则见 coding-standards §5）

- **测试放哪**：与被测文件同目录（`*.test.ts` / `*.test.tsx`），集成测试进 `__tests__/integration/`。
- **怎么跑（日常：只跑受影响的范围）**：sidecar `cd packages/clawdao && bun test ./src/path/to/x.test.ts`（⚠️ 路径**必须带 `./` 前缀**，否则报 "did not match any test files"）；前端 `cd packages/web && yarn vitest run <文件路径>`。
- **sidecar 依赖不由根 `yarn install` 装**（plan 191：它已移出 workspaces，否则 yarn 会顺着 `node_modules` 符号链接剪掉 `deps/node_modules`）⇒ 新克隆 / 改过依赖后先跑一次 **`yarn setup:sidecar`**。细则见 [`build-and-test.md`](docs/agents/build-and-test.md#sidecar-依赖不归-yarn-管plan-191)。
- **⭐ 全量是「门禁」，不是「日常验证」**：`bun test src` / `yarn test` 只在**收尾与 CI** 跑。
  真机教训（v1.0.39 / plan 190）：一单「几个文件的改动」跑了 **15 分钟以上**，
  其中 **90% 的时间**花在连跑三次全量测试套件上 ⇒ **日常先跑受影响的文件，全量留给门禁**。
- **什么时候必须写测试**：任何**新功能 / 修复 / 重构**都要有覆盖其行为的测试（coding-standards §11 重构前测试）。
- **判据**：现有测试全绿作为基线；重构后覆盖率不下降；纯函数优先单测（可直接调用，不起会话）。
- **红了先别急着改**：先单跑那个文件，再复跑全量 —— 两次都红才是真红（并行会话纪律）。

---

## 硬约束速查（细则一律在 `docs/coding-standards.md`）

### 单一机制原则（coding-standards §10）

**任何机制在整个代码库中只能有 1 个真实实现位置。** 发现重复实现 ⇒ 收敛，不并存。
（v2.11 审计识别过的 P0 例：3 套调度系统并存 / Bus N+1 连接 / Provider 注入分散 / MCP 空壳 / legacy `agentHubSlice` 与 `employee.slice.ts` 并存 —— 细节见档案。）

### 重构前测试（coding-standards §11）

**任何模块被结构性改动前，必须先有覆盖其行为的测试。** 最低要求：公开行为有单元 / 集成测试；现有测试全绿作为基线；重构后覆盖率不下降。

### Stateful Auto-Evolution Guardrails（v1.0.24 A4 强化）

- **单 session-centered runtime**：不要引入并行执行或 promotion 状态机。
- **durable `attemptState` writeback`：修改 auto-evolution / execution-growth / knowledge-intake 时，**每个 attempt 必须落 SQLite**，保证 `kill -9` 之后能从 WAL 恢复。
- **3 档 `promotionTier` 严格对齐 `requiredApprovalMode`**：`micro → auto`（不弹通知）/ `minor → user_confirm`（弹老板页 review）/ `major → admin_only`（owner_id 二次验证 + audit log）。
- **终态保护**：`approved` / `rejected` / `rolled_back` 之后拒绝迟到更新；worker dispatch 前重新读取 task 状态；audit log 必写 attempt_id + reviewer_id + reviewed_at + review_note。
- 实体字典见 [`docs/conventions/entity-naming-dictionary.md`](docs/conventions/entity-naming-dictionary.md) §3.51（attemptState / promotionTier / promotionState / requiredApprovalMode）；细则见 coding-standards §A4。

### 多平台三平台审查（coding-standards §13）

ClawDao 必须同时支持 macOS / Linux / Windows。**只在一种 OS 上验证通过 ⇒ 视为未完成。**
改到 §13.2「多平台影响面」的代码 ⇒ **必须**在 PR / commit 里附「影响面分析」4 列表（平台 / 调用路径 / 验证方式 / 行为变化）；本机不在的平台至少做静态分析 + 引用点 grep，并标注「⚠ 未在本机验证，请该平台 reviewer 复测」；遇到的 pre-existing 失败必须**单独说明**，不许扫到地毯下。
JS / Rust / Tauri 三层禁止清单、Windows 进程模型陷阱、图标资源嵌入 ⇒ [`docs/agents/cross-platform.md`](docs/agents/cross-platform.md)。

### 命名空间与硬编码（global-dev-rules §1 / §7）

禁硬编码关键逻辑；**严禁残留第三方项目命名空间**；后台优先 Bun 服务；本地模型桥接**始终用 Tauri HTTP Proxy**（禁浏览器 fetch）⇒ 细则见 [`docs/agents/global-dev-rules.md`](docs/agents/global-dev-rules.md)。

### 代码风格与组织（coding-standards §1 ~ §8）

模块化按**功能职责边界**拆（不按行数）；依赖方向 `shared → features → app`（不可违反）；TS 编译选项（`strict` / `noUnusedLocals` / ESM / ES2022）、imports 分组、typed error、factory / repository 模式、测试 4 层级与文件位置、文档 4 条要求、PR 审查清单 ⇒ **细则与示例全在 `docs/coding-standards.md`**，本文件不复制。
⭐ ⚠️ **行数口径以 `coding-standards.md` §1 为准**（v1.1 起是**强制阈值**：TS > 800 / Rust > 1200 CI 硬阻断）—— 本文件此前那份「非硬性限制」的副本已删（它与真值**已经漂移**）。

### ❌ 禁区（这些不许做 —— 汇总自上面各节，便于一次扫过）

> ⛔ **这是摘要，不是新规定**：每条的**细则以上面各节 / 指向的分册为准**；两者冲突时**以细则为准**。
> （同类机制在仓库里只留一份真值 —— 本表只是导航，不得当作第二份真值来改。）

| 禁区 | 出处 |
|---|---|
| 🚫 **自造版本号**（`v1.0.34+` 这类「未来版本」） | 版本号铁律 |
| 🚫 **开长寿命 `fix/*` 分支**、把改动留在未合并分支上 | Development Workflow |
| 🚫 **把 working tree 改动留到下次会话**（未跟踪文件会被并行进程删） | 并行会话纪律 |
| 🚫 **硬编码关键逻辑**、残留第三方项目命名空间 | global-dev-rules §1 / §7 |
| 🚫 **本地模型桥接用浏览器 fetch**（必须走 Tauri HTTP Proxy） | global-dev-rules §8 |
| 🚫 **同一机制写两份**（细则只留一份真值，其余只指向） | coding-standards §10 |
| 🚫 **无测试保护的结构性重构** | coding-standards §11 |
| 🚫 **只在一种 OS 上验证就当完成**（必须附「影响面分析」4 列表） | coding-standards §13 |
| 🚫 **引入微信第三方协议号 / puppet**（PadLocal / Gewechat / WeChatFerry 等）做个人号或群机器人 —— **违反微信安全中心社区准则**；官方通道只有 iLink（**仅私聊**），群场景走**企微智能机器人 / 飞书应用机器人** | plan 125 §6.4（2026-11-17 用户拍板） |
| 🚫 **私自 `git tag` / 改版本号**（会触发 release workflow 真上传产物） | 版本号铁律 |
| 🚫 **擅自改动与当前任务无关的内容、原有格式与备注**（发现别的问题单列报告） | global-dev-rules §9.1 |


---

## 查档

- **方案库**：`docs/solutions/`（内部档案，不在公开仓）—— 过去问题的解法（按类别组织）。
- **plan**：`docs/plans/v1/`（内部档案，不在公开仓）—— 版本号的唯一来源。
- **ADR**：[`docs/adr/`](docs/adr/) ｜ **架构**：[`docs/architecture/`](docs/architecture/) ｜ **约定**：[`docs/conventions/`](docs/conventions/)
