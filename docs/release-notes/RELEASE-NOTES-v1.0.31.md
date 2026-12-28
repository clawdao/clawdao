# v1.0.31 — Dev runtime 收敛 + Vision P0 修复

> **状态**: ✅ 已 ship（2026-09-21 收口，`1.0.31-rc1` → `1.0.31`）
> **承接**: plan 062 + plan 062 spike + plan 064

---

## 高层变化

v1.0.31 是**开发体验稳定性 + LLM 能力透传**收口版。围绕两条主线：

1. **dev runtime 收敛**（plan 062）—— 18790 owner 转移 Tauri、toolbox dev gate、退出 dialog 与信号处理
2. **vision capability P0 修复**（plan 064）—— MiniMax-M3 catalog miss 兜底 + pre-prompt re-pin fail loud

二次攻关 backlog（plan 051/052/053 收尾缺口 + plan 059 用户层验收）按 2026-09-21 plan 整理，迁回 `v1.0.32/` 当下一版入口（详见末尾「已知缺口 → v1.0.32」）。

---

## 1. dev runtime 收敛（plan 062）

### 1.1 18790 owner 转移（W1.1 A2，commit `ab36d6db`）

- Tauri 主进程接管 `@proj-airi/server-runtime` 子进程的 spawn + readiness probe + 关闭清理
- `dev-server.mjs` 删 §4.5 的 18790 spawn / kill / health-check 段（511 行 → 约 300 行）
- `DaoModuleBus` 的 WS client API 不变；外部 `AIRI_URL=ws://127.0.0.1:18790/ws` 契约零改动
- 决策依据：spike 报告 §3 A1/A2 对比 —— A2 风险/收益比更优；A1（Rust 内嵌兼容 hub）5-8 天 + 集成测试的代价，当前收益不抵

### 1.2 toolbox dev gate（W1.2，commit `1a14a145`）

- `try_start_toolbox()` 在 dev 不再启动 18792（生产不变）
- Vite middleware 接 `/api/toolbox/*`：prod 缺的 3 个端点（`/proxy/fetch` / `/ffmpeg/convert` / `/ffmpeg/probe`）明确返回 501
- `start-toolbox.mjs` / `stop-toolbox.mjs` + `toolbox:*` 脚本审计后删除
- 退出日志不再误导 dev 用户执行 `yarn toolbox:start`

### 1.3 退出 dialog 与信号处理（W1.1.4）

- Tauri 主进程拦截 `SIGINT` / `SIGTERM` / `SIGHUP` → `exit(0)`（commit `a1b63c40`）
- 退出确认 dialog 总是弹（即使无未保存状态）+ 横向布局重做（commit `4d85c2d3`）

### 1.4 验证口径

- `lsof -nP -iTCP:18792 -sTCP:LISTEN` dev 模式为空
- `curl http://127.0.0.1:43140/api/toolbox/health` → `mode: vite-middleware`
- 18790 单一 owner（Tauri），IM 登录 / 回复 / module announce / 重连恢复均通过集成测试

---

## 2. vision capability P0 修复（plan 064，commit `d1217e81`）

### 2.1 根因

用户在老板页上传图片 + 让员工「识别这张图」 → LLM 看不到像素、`read` 工具报 `model does not support images`。**不是 MiniMax-M3 不支持图像，是 ClawDao agent-server 在 3 个位置主动阉割 vision 能力**：

- `pre-prompt re-pin` 静默兜底（`pi-runtime.ts:1555-1572`）
- `synthesizeModel` 默认 `input: ['text']`（`pi-chat-utils.ts:32-49`）
- `VISION_CAPABILITY_PATCH` 只覆盖 M2.x，未含 M3（`pi-chat-utils.ts:71-80`）

### 2.2 修复

1. **扩 `VISION_CAPABILITY_PATCH` 加 M3 条目**：让 catalog miss + 第三方 endpoint 合成路径都收敛到 `input: [..., 'image']`
2. **`promptEmployee` pre-prompt re-pin 失败 fail loud**：注入 `<system-warning>` 到 prompt + 详细日志；LLM 看到能力漂移提示后能告诉用户「环境异常」而非假装看到了图
3. **新增 unit test**：`promptEmployeeFailLoud.test.ts` 验证 warning block 注入

### 2.3 验证

- agent-server 单测 83 pass / 27 known-skip / 0 fail
- `bin/launcher.js` 重建
- `describe.skip` 上加 TODO 注释指向 plan 064（integration test 解 skip 留到独立 plan，bun sqlite 超本 plan scope）

---

## 3. 计划整理（2026-09-21）

将「v1.0.30 二次攻关 backlog」从 `v1.0.31/` 迁回 `v1.0.32/`：

| 计划 | 原归属 | 现归属 | 理由 |
|---|---|---|---|
| 051 shared-infrastructure | v1.0.31 | v1.0.32 | §0.1 6 项缺口（audit 落盘/扩展、轮转策略）未闭 |
| 052 employee-template-publish | v1.0.31 | v1.0.32 | Templates tab 已删，入口散落 + 实机验收未跑 |
| 053 ceo-orchestration-real | v1.0.31 | v1.0.32 | C-2/C-3 UI 已被 v1.0.34 cleanup 删，等价替代需确认 + 真并行验收未做 |
| 059 w1-acceptance-gate | v1.0.31 | v1.0.32 | 用户层 8 场景 ×2 + 可用性评分未跑 |

`v1.0.31/` 当前仅留 3 份本版本实际 ship 的 plan：062 / 062-spike / 064。

---

## 4. 版本号铁律

`1.0.31-rc1` → `1.0.31`。

`sync-version` ✅ 0 drift：`apps/desktop/package.json` / `apps/desktop/src-tauri/Cargo.toml` / `apps/desktop/src-tauri/tauri.conf.json` + backup / 根 `package.json`。

---

## 已知缺口 → v1.0.32 backlog

| # | 缺口 | 计划 |
|---|---|---|
| 1 | Audit 覆盖率仅 2.7%（10/378 命令） + 落盘未验证 | 051 §0.1 A-1/A-2 |
| 2 | `process_registry.rs` 未接 audit + rate_limit 单点 | 051 §0.1 A-3/A-4 |
| 3 | Audit 无轮转 / 上限 / 保留策略 | 051 §0.1 A-5 |
| 4 | Templates tab 入口已删，模板 UI 实机未跑 | 052 §0.1 B-1/B-3 |
| 5 | CEO 多员工并行实机验收 | 053 §0.1 C-4/C-5 |
| 6 | 用户层 8 场景 ≥16 次验收 + 可用性 ≥4/5 | 059 A/B/C |
| 7 | 可观测性 master plan（40KB 文档，无 ship commit） | 061 |
| 8 | artifact chip smoke 待用户跑 | 063 |
| 9 | 官方 LLM 网关 + 100 万 Token 套餐（纯设计稿，待评审） | 065 |
| 10 | `resolvePinnedModel` integration test 解 skip（bun sqlite 限制） | 推迟到独立 plan |

---

## 决策摘要

- **D-1**：v1.0.31 收口只收 ship 的工作；二次攻关缺口迁 v1.0.32（避免 rc 拖到 GA 加塞改造）
- **D-2**：18790 A2 优先，A1 仅在用户明确要求「必须减进程数」时启动（spike §3）
- **D-3**：vision fail loud 而非 fail silent（避免 LLM 在能力漂移时假装看到图）
- **D-4**：版本号唯一来源 = plan 目录名（AGENTS.md 铁律）；1.0.31-rc1 → 1.0.31 由 `sync-version` 验证
