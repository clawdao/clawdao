# ClawDao 发版节奏：v1.0.23 ~ v1.0.27

> 本文件记录 ClawDao 数字员工实时直播平台阶段（v1.0.23 → v1.0.27）的发版节奏、
> 每版关键交付物、ADR 关联、以及已知遗留（v1.0.27 cleanup 的 7 处后续工作）。
>
> 创建日期：2026-08-14 · 作者：Codex

## 1. 时间线总览

```
v1.0.22 ship ───
               │
               ▼  2026-07-02：阶段切换，进入数字员工实时直播平台阶段
   ┌──────────────────────────────────────────────────────────┐
   │ v1.0.23 Provider 4 能力（1 周）                            │
   │ v1.0.24 员工 A4 自演化（1 周）                              │
   │ v1.0.25 舞台 B2 真实视频（2 周）→ 2026-08-13 改归 clawdao-   │
   │         live-studio（ADR-028）                              │
   │ v1.0.26 直播 C3 录播（1 周）→ 2026-08-13 改归 clawdao-live-  │
   │         studio（ADR-028）                                  │
   │ v1.0.27 VRM/Live2D 清理（3 天）                            │
   └──────────────────────────────────────────────────────────┘
               │
               ▼ 2026-08-13：ADR-028 落地（B2/C3 改归 live-studio）
   ┌──────────────────────────────────────────────────────────┐
   │ v1.0.26 重排：员工智能内核线（B1/B2/B3/B4）+ 运行时线（C1） │
   └──────────────────────────────────────────────────────────┘
               │
               ▼ 2026-08-14：v1.0.26 ship（B4-E 提交 `f80d3fde`）
```

## 2. 每版关键交付物

### v1.0.23 Provider 4 能力（omni / embedding / tts / asr）

- **ADR**：[docs/adr/019-provider-4-capabilities.md](adr/019-provider-4-capabilities.md)
- **Feature**：[docs/features/2026-07-02-provider-4-capabilities.md](features/2026-07-02-provider-4-capabilities.md)
- **关键改动**：`providerCatalog` schema 加 `capabilities` 字段，4 capability 复用现有 Provider 字段扩展
- **验证**：7 provider × 4 capability 配置加载正确

### v1.0.24 员工 A4 自演化（attemptState 引擎 + 老板页升级）

- **ADR**：[docs/adr/020-employee-attempt-state-engine.md](adr/020-employee-attempt-state-engine.md)
- **Feature**：[docs/features/2026-07-09-employee-self-evolution-a4.md](features/2026-07-09-employee-self-evolution-a4.md)
- **关键改动**：`session_goals` / `goal_continuation_deferrals` SQLite 表 + `goal_store.rs` +
  `goal_accounting.rs` + `GoalService.ts` + `GoalContinuation.ts` + `GoalPanel` UI
- **遗留**（v1.0.26 关闭）：durability 测试（kill -9 + WAL）+ `auditLog.rs` + `adminAuth.ts` +
  `AdminVerifyDialog.tsx` + `attempt_state` 测试补齐 3 → 15

### v1.0.25 舞台 B2 真实视频（LiveAct）

- **ADR（partially-superseded）**：[docs/plans/v1/v1.0.26/021-liveact-remote-service.md → docs/adr/030-liveact-remote-service.md](adr/030-liveact-remote-service.md)
- **ADR（accepted，覆盖）**：docs/plans/v1/v1.0.26/028-live-studio-extraction.md
- **Feature**：[docs/features/2026-07-16-photo-driven-stage-b2.md](features/2026-07-16-photo-driven-stage-b2.md)
- **关键改动**：B2 改归 `~/Documents/projects/Hub/clawdao-live-studio/`（ADR-028）；
  ClawDao 主仓只留薄 StagePanel 壳 + lipSync 抽象
- **状态**：✅ shipped as v1.0.22 后 patch v1.0.25（live-studio 仓库已 A1~A4）

### v1.0.26 直播 C3 录播 + 员工智能内核收尾

#### A 线（clawdao-live-studio 仓库，独立项目）

- **A1~A4**：live-studio 仓库搭建 + B2 舞台迁移 + C3 录播实现 + ClawDao 薄壳
- **状态**：✅ shipped（独立 git 仓）

#### B 线（ClawDao 主仓）

- **B1 plan 29 Goal System（Stage 0~5）**：✅ shipped（11 个 commit）
- **B2 plan 30 Todo List（Stage A~D）**：✅ shipped（4 个 commit）
- **B3 plan 31 自动编排（Stage A~F）**：✅ shipped（7 个 commit）
- **B4 plan 32 安全控制（Stage A~E）**：✅ shipped（5 个 commit）
  - Stage E 提交：`f80d3fde` —— 审计日志 + 文档

#### C 线（运行时打包，正交）

- **C1 plan 33（Phase 2/3/4/6）**：✅ shipped（提交 `1baa44d1`）
  - Phase 2：agent-server `runtimeRegistry` + `projectRunner` + 6 个 endpoint
  - Phase 3：Settings UI `RuntimesTab`（列 `/api/runtimes` + 启用开关 + 重新下载）
  - Phase 4：跨平台 manifest 校验（31 个 bun:test）
  - Phase 6：应用页面（ProjectCard + AppRunnerModal 已由 Rust project_runtime 满足）
- **遗留**：Phase 5 收尾（L1 settings reset 跳过 runtimes + migration.rs 跳过 bin/ +
  字典加 python 条目 —— 留 v1.0.27 commit）

### v1.0.27 VRM/Live2D 清理

- **ADR**：[docs/adr/023-vrm-live2d-removal.md](adr/023-vrm-live2d-removal.md)
- **Feature**：[docs/features/2026-08-06-vrm-live2d-removal.md](features/2026-08-06-vrm-live2d-removal.md)
- **Check 脚本**：`scripts/check-v1027-cleanup.sh`（CI 硬阻断）
- **v1.0.26 收尾已做（70%）**：
  - ✅ 删 11 个 VRM/Live2D 文件（`AvatarPanel/`、`videoAvatar/`、`avatar/VRMStage.tsx`、
    `avatar/Live2DStage.tsx`、`services/avatar/live2dZipLoader.ts`）
  - ✅ stub `presetModels.ts`（空数组，保持 import 不破）
  - ✅ 注释 sanitize（`StageErrorBoundary.tsx` / `SubtitleBubble.tsx` / `useModelUrl.ts`）
  - ✅ ADR 重命名（021 → 030-liveact-remote-service，022 → 031-recording-workspace）
  - ✅ `check-v1027-cleanup.sh` 路径更新
  - ✅ `package.json` 移除 6 个 3D 依赖（`@pixiv/three-vrm` / `@react-three/fiber` /
    `three` / `pixi.js` / `pixi-live2d-display` / `jszip` / `@types/three`）
- **v1.0.27 后续 commit 待做（30%）**：
  - ❌ 3 个大文件改写（3126 行）：`OverlayAvatar.tsx` (1006) + `spotlight-area.tsx`
    (459) + `CharacterSettingsModal.tsx` (1594) —— 删除 `'vrm' | 'live2d' | 'real' | 'none'`
    联合类型，删除 lazy import，删除 vrm/live2d 渲染分支
  - ❌ 联动改：`App.tsx` + `OnboardingWizard.tsx` + `sessionSlice.ts` +
    `sessionSlice.test.ts` + `services/character.ts` —— 把 `'vrm' | 'live2d'`
    字面量收敛为 `'real' | 'none' | 'legacy'`
  - ❌ `yarn.lock` 同步移除 6 依赖
  - ❌ 跑 `bash scripts/check-v1027-cleanup.sh` 期望 PASS 36/36

### v1.0.27 收尾批 — Plan 038（037 收尾）

> 这条与上面 VRM/Live2D 清理**正交**——038 收的是 037 plan 的尾巴
>（统一大模型管理在执行中识别但有意推迟的遗留项），不是 3D 资源清理。

- **Plan**：docs/plans/v1/v1.0.27/038-post-037-cleanup.md
- **范围**：P0 测试基线 / P1.1 KB embedding 设置面 / P1.2 provider 表单 / P1.2.1 远程模型
  说明 / P1.3 ModelPicker 改判 / P2.1 pi-gateway 重命名 / P2.4 旧 sessions 迁移 / P2.5
  CEO 模型 pin 注入 / 文档收口
- **9 commits**（按时间序，2026-08-22 一天内 ship）：
  | hash | 内容 |
  |------|------|
  | `79f654c1` | **P2.1** refactor：renderer adapter `pi-gateway.ts` → `agent-server.ts`（11 处 caller 跟进） |
  | `ac6b9c5d` | **P2.4** feat(agent-server)：旧 `~/.clawdao/sessions/` 一次性迁移合并（`migrateLegacySessionsDir`，4/4 bun test） |
  | `67d7bfbb` | **P1.1** refactor(desktop)：KB embedding 设置面迁入 `models.json` + `activeModelByCapability`（含 dispatch.ts `resolveEmbedTarget`、`noEmbedEntryError`、死测试清理） |
  | `eaa35212` | **P2.5** feat(stage)：CEO system prompt 注入当前 model pin（修复 `657b23b2` 根因：sidecar 重建时 pin 不落 `model_change` JSONL → LLM 误报身份） |
  | `6b81eb0d` | **P0** fix(desktop+ci)：14 pre-existing 测试修复（capabilities 长度 / `vi.fn().mockImplementation(arrow)` 改 function / 跟随 037 命名更新）+ mac bundle 路径 bug |
  | `f9665094` | **P1.2** ui(desktop)：API Key 字段加凭证落点 hint（**方案 3**：仅 label hint，零行为变化） |
  | `862deb49` | **P1.2.1 / P1.3 改判** ui：远程模型加使用说明 + ModelPicker 顶部 `⚠ DO NOT DELETE` banner |
  | `00709dfa` | **P1.3 收尾** chore：6 处 `pi-gateway` 注释统一改写 `agent-server` |
  | `9e71d162` | **收口** docs(plan 038)：plan 文档同步成实际落地与改判 |
- **改判路径**（用户 2026-08-22 拍板）：
  - **P1.2**：3 候选（form 内 sub-section / 独立 API 凭证 tab / 仅 label hint）→ 选方案 3。
    理由：cloud apiKey 在 plan 037 v3 已统一走 `providerAuth / auth.json`，UI 拆分属于 UX
    重构，与「不收 apiKey」分层。一行文案改动 + 零行为变化，对客户端设置面足够。
  - **P1.3**：原「ModelPicker 删除 + 注释清理」 → 改判「**保留待用** + 注释清理」。
    理由：「这是很多应用都有的组件，后期可能复用」（model marketplace / 老板页 toolbar
    / 团队成员模型切换面板等）。文件保留，顶部加「⚠ DO NOT DELETE」banner 防随手 `git rm`。
- **未做 / 遗留**：
  - **P2.3**（entries store.bin → SQLite）—— plan 标"可选 / 先做成本评估"，跳过；v1.1+ 备选
  - **1 个 pre-existing 测试 fail**（`task-processor.test.ts` `vi.getTimerCount() === 1` 假阳性）——
    dev 分支 2530a5e0 干净状态同样 fail，与 038 无关，单独修
  - **Rust Tauri command `pi_gateway_start` 命名**（`src-tauri/src/commands/pi_gateway.rs`）——
    P2.1 范围只动 renderer adapter，Rust command name 改名是另一回事（涉及 `lib.rs` /
    `embedded.rs` 多处），单独开 plan
  - **`clawdao_embedding_config` 字面量保留 2 处**：`embedding.ts:7` 文档注释 +
    `LEGACY_EMBEDDING_CONFIG_KEY` 迁移锚点常量（设计内的 §2 P1.1 收口项，038 后用户的
    旧配置一次性幂等迁移走 auth.json，新代码不再写该 key）
- **验收**：tsc 0 错；renderer `vitest run --globals` 1809 pass / 1 fail（pre-existing
  flake）；sidecar `bun test migrateLegacySessionsDir.test.ts` 4/4 pass
- **详情**：Plan 038 §4 验收表
  + §5 实际执行结果

### v1.0.33 npm CLI + Gateway 重构：浏览器成为一等公民

> **状态**：🟡 功能面 ship，**未打 tag**（2026-10-23）。
> **详情**：[RELEASE-NOTES-v1.0.33](release-notes/RELEASE-NOTES-v1.0.33.md)

- **产品形态转折**：从「Tauri 桌面应用」变成「**一个 npm 包 + 一条命令 + 浏览器即用**」
  ⇒ `npm i -g @clawdao/clawdao` → `clawdao gateway start` → 浏览器打开即完整客户端；
  Tauri 退化为**可选壳**（`.msi` 打包线保留）。
  ⇒ 依据 [ADR-046](adr/046-browser-deploy-rust-free-architecture-review.md) +
  plan 076（34 个工作包）
  + [STRATEGY.md §0 的 2026-10-21 战略升维](STRATEGY.md)（根本文档已同步，版本号不变）
- **Rust 从业务层退役**：384 → **81** 条命令（**-25,440 行 / -64.8%**）；
  核心服务进 `packages/clawdao`（= npm 发布包），前端进 `packages/web`；
  toolbox 进程整体删除（端点并入 sidecar ⇒ 安全面收紧）
- **dev 运行时统一为 Bun**：原先那条 node bundle **从未成功过**（静默退出 0）⇒ 删掉后
  `yarn dev:desktop` 第一次真正拿到后端
- **功能零丢失有据**：功能对账表 零「无去向」行；
  A2（web 模式命令覆盖率）= **100%（280/280）**
- **可观测性最小闭环**（plan 061）：审计日志首次有**轮转 / 上限 / 保留期**；
  Rust panic **同步落盘**（`panic = "abort"` 下 fire-and-forget 必丢）；
  行为埋点接入既有 tracker（`session` / `page` / `app_switch` 五类）
- **18 个 hotfix 批次**（fix-09 ~ fix-22）：Windows 装不上、浏览器形态点了没反应、
  语音文字进不了框、模型 404、长任务被 360 秒砍、CI 长期红着……
- **门禁**：web 4,270 / sidecar 1,208 / Rust 122 / desktop 421 全绿；doc-links 断链 0；
  mac 三架构**真跑过**（arm64 / x64 / universal，`lipo` 实测双架构）

## 3. 已 ship 版本汇总

| 版本 | 关键主题 | 提交数 | 关键 ADR |
|------|---------|--------|----------|
| v1.0.0 ~ v1.0.22 | 13 个 patch sub-phase（含数字员工 / 多模态 / Agent 生态 / 质量可观测性） | — | ADR-001 ~ 018 |
| v1.0.23 | Provider 4 capability | — | ADR-019 |
| v1.0.24 | 员工 A4 自演化（attemptState + 老板页升级） | — | ADR-020 |
| v1.0.25 | 舞台 B2 真实视频 → clawdao-live-studio | A1~A4 | ADR-030（partially-superseded）+ ADR-028 |
| v1.0.26 | 直播 C3 录播 + 员工智能内核（B1/B2/B3/B4）+ 运行时打包（C1） | 27+ | ADR-028（accepted）+ 5 个 plan |
| v1.0.27 | VRM/Live2D 清理（70% 完成，30% 待后续 commit）+ **037 收尾批（Plan 038，9 commits ✅ shipped）** | 9 | ADR-023 + plan 038 |
| v1.0.28 ~ v1.0.32 | ux 修复 / 应用市场 URL 导入 / Goal 与编排 / 官方 LLM 网关 + 套餐 Token | — | ADR-041 ~ ADR-045 |
| **v1.0.33** | **npm CLI + Gateway 重构（浏览器一等公民）+ 可观测性最小闭环** | **160** | **ADR-046** + plan 076 / 061 |

## 4. v1.0.28+ 候选

- **OSS / S3 分享**：v1.0.26 C3 只支持本地 `file://`；v1.1+ 计划
- **C2 多端点推流**（LiveKit / RTMP）：v1.1+ 计划
- **应用市场「发现」页大封面卡片样式**（plan 33 §6.3 截图 4）：v1.0.27+ 候选
- **clawdao-live-studio 端到端集成测试**：v1.0.27+ 候选

## 5. ADR 关联总表

| ADR | 标题 | 状态 |
|-----|------|------|
| [019](adr/019-provider-4-capabilities.md) | Provider 4 能力 | accepted |
| [020](adr/020-employee-attempt-state-engine.md) | 员工 attemptState 引擎 | accepted |
| [021](adr/021-multi-platform-vm-dev.md) | 多平台 VM 开发方案（v1.0.24） | accepted |
| [023](adr/023-vrm-live2d-removal.md) | VRM/Live2D 移除（v1.0.27） | accepted |
| 028 | B2/C3 改归 clawdao-live-studio | accepted |
| [029](adr/029-goal-architecture.md) | Goal System 架构（v1.0.26 B1） | accepted |
| [030](adr/030-liveact-remote-service.md) | LiveAct 远程服务（v1.0.25，部分被 028 取代） | partially-superseded |
| [031](adr/031-recording-workspace.md) | Recording Workspace（v1.0.26 C3，部分被 028 取代） | partially-superseded |

## 6. v1.0.x 子阶段「禁止/允许」约束快照

> 完整版见 [AGENTS.md](../AGENTS.md)。本节只列 v1.0.23+ 阶段切换要点。

### 允许

- 修改 4 个根本文档（STRATEGY / AGENTS / coding-standards / entity-naming-dictionary）
- 引入新 §A4 / §B2 / §C3 / §S1 到 `coding-standards.md`
- 引入新实体到 `entity-naming-dictionary.md`（本次新增 9 个：老板页 / LiveAct /
  liveact-server / 真实视频输出 / attemptState / promotion / 录播 / 直播工作区 /
  安全模式 / 安全规则 / 审批 / 审计日志）
- 改 `providerCatalog` schema（加 `capabilities` 字段，不引入新 Capability 类型）
- 改 attemptState 引擎（v1.0.24 新增 SQLite 表 + Rust 模块）
- 改 liveact_client / VideoRecorder —— 但 v1.0.25+ 改归 clawdao-live-studio
- 引入多平台 VM 开发方案（v1.0.24）：`scripts/check-build-env.mjs` + `vm-bootstrap.{sh,ps1}`
- `git rm` VRM / Live2D / 4 preset 资源（v1.0.27 一次性删干净）

### 禁止

- 修改 agent-sdk 协议 / 总线 server-runtime 接口
- 在没有测试保护下做结构性重构
- 引入新语言运行时（B2 不在 ClawDao 进程内嵌 Python，走远程服务 → clawdao-live-studio）
- 引入新 Provider / Model / Capability 类型
- 引入新 UI 面板且没有 ADR（老板页 = 改名升级，不算新面板）
- 跳过 A4 guardrails：单 session-centered runtime、durable attemptState writeback、promotion 三档对齐
- 跳过 v1.0.0 ~ v1.0.22 已 ship 的 1419 测试基线
