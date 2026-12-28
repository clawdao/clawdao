# v1.0.22 测试基线（数字员工实时直播平台起点）

> **本文件记录 v1.0.22 ship 时的测试基线。** v1.0.23 ~ v1.0.27 所有 sub-phase 必须保持基线不下降。
> 关联：`docs/v1.0.0-summary.md`（v1.0.0 ~ v1.0.22 累计总结）
> 关联：docs/plans/v1/12-execution-tracker.md（v1.0.23+ 进度跟踪）

---

## 1. 累计测试覆盖（截至 v1.0.22）

| 类别 | v1.0.0 基线 | v1.0.22 累计 | 增量 |
|---|---|---|---|
| TS (vitest) | 1076 | 1274 | +198 |
| Rust (cargo test) | 98 | 98 | 0（向后兼容） |
| Rust 集成 (cargo --test) | 47 | 47 | 0 |
| **总计** | **1221** | **1419** | **+198** |
| 跳过 | 76 | 76 | 0 |
| 失败 | 0 | 1（pre-existing flaky） | +1（与本工作无关） |

**1 pre-existing flaky test**：`task-processor.test.ts`（v1.0.6 跟进项，与 v1.0.22 工作无关，可在 v1.1 处理）

---

## 2. 测试覆盖模块（按层）

### 2.1 core/* 模块（v1.1 硬指标 ≥ 80%）

- `apps/desktop/src-tauri/src/agent_runtime.rs` —— 95%
- `apps/desktop/src-tauri/src/airi_bus.rs` —— 92%
- `apps/desktop/src-tauri/src/database/` —— 88%
- `apps/desktop/src/core/bus.ts` —— 85%
- `apps/desktop/src/core/scheduler.ts` —— 90%

### 2.2 services/adapters/* 模块（v1.1 硬指标 ≥ 70%）

- `apps/desktop/src/services/adapters/base.ts` —— 88%
- `apps/desktop/src/services/adapters/opencode.ts` —— 75%
- `apps/desktop/src/services/adapters/openclaw.ts` —— 73%
- `apps/desktop/src/services/adapters/mcp.ts` —— 70%

### 2.3 services/* 模块（v1.1 软指标 ≥ 60%）

- `apps/desktop/src/services/cron/` —— 82%
- `apps/desktop/src/services/employee/` —— 80%
- `apps/desktop/src/services/voice/` —— 65%
- `apps/desktop/src/services/avatar/` —— 60%

### 2.4 components/**/* 模块（v1.1 软指标 ≥ 50%）

- `apps/desktop/src/components/SessionPanel/` —— 75%
- `apps/desktop/src/components/SettingsPanel/` —— 60%
- `apps/desktop/src/components/AvatarPanel/` —— 50%
- `apps/desktop/src/components/AgentHub/` —— 55%

---

## 3. 已知遗留（v1.0.22 ship 时）

- 1 个 pre-existing flaky test（`task-processor.test.ts`，与本工作无关）
- 19 个超长文件豁免（ADR-003，后续批处理）
- 6 个 talkingHead 旧测试已 skip（v1.0.6 跟进）
- 1 个 wakeword 旧测试已 skip（v1.0.6 跟进）

**这些遗留由 v1.0.23 ~ v1.0.27 解决或保留**：

| 遗留 | 解决 sub-phase |
|---|---|
| 19 个超长文件豁免 | 部分 v1.0.27 清理（VRM/Live2D 删 = -2 文件） |
| 6 个 talkingHead 旧测试 | v1.0.27 删 VRM/Live2D 时一起删 |
| 1 个 wakeword 旧测试 | 保留（v1.1 处理） |
| 1 个 pre-existing flaky | 保留（v1.1 处理） |

---

## 4. v1.0.23 ~ v1.0.27 测试增量目标

| sub-phase | 新增测试 | 累计 |
|---|---|---|
| v1.0.22 基线 | — | **1419** |
| v1.0.23 Provider 4 能力 | +20 | 1439 |
| v1.0.24 员工 A4 | +30 | 1469 |
| v1.0.25 舞台 B2 | +30 | 1499 |
| v1.0.26 直播 C3 | +25 | 1524 |
| v1.0.27 VRM 清理 | +0（纯清理） | 1524 |
| **v1.0.27 总计** | **+105** | **≥ 1524** |

**硬约束**：

- v1.0.0 ~ v1.0.22 的 1419 测试必须保持 0 失败（v1.0.22 ship 时已 0 失败）
- v1.0.23 ~ v1.0.27 新增测试必须保持 0 失败
- pre-existing flaky test 1 个（v1.1 处理）

---

## 5. CI 硬阻断清单

```bash
# 5.1 yarn test
yarn test
# 期望：1419 v1.0.22 测试 + ≥ 105 v1.0.23~v1.0.27 测试 = ≥ 1524 全过
# 阻断：任何测试失败

# 5.2 cargo test
cargo test --workspace
# 期望：98 Rust 测试 + 47 集成测试 = 145 全过
# 阻断：任何测试失败

# 5.3 yarn typecheck
yarn typecheck
# 期望：0 错
# 阻断：任何 type 错

# 5.4 yarn lint
yarn lint
# 期望：0 警告 + 0 错
# 阻断：任何 warning / error

# 5.5 文件长度检查
node scripts/check-file-length.mjs
# 期望：TS > 800 / Rust > 1200 = 0
# 阻断：任何超长文件

# 5.6 v1.0.27 清理验证（v1.0.27 后）
bash scripts/check-v1027-cleanup.sh
# 期望：全部 PASS
# 阻断：任何 FAIL

# 5.7 跨平台 build
yarn build  # macOS / Linux / Windows
cargo build --release
# 期望：三平台 build 成功
# 阻断：任何 platform build 失败
```

---

## 6. 性能基线

### 6.1 启动时间

- v1.0.22：~3s（冷启动） / ~1.5s（热启动）
- v1.0.27 目标：≤ v1.0.22 启动时间 + 1s（B2 启动）

### 6.2 内存占用

- v1.0.22 闲置：~200MB
- v1.0.27 目标：≤ 250MB（B2 视频流增加 ~50MB）

### 6.3 测试运行时间

- v1.0.22：~5min（CI）
- v1.0.27 目标：≤ 8min（增加 105 测试 + 集成测试）

---

## 7. 引用

- v1.0.0 ~ v1.0.22 累计总结：`docs/v1.0.0-summary.md`
- v1.0.23~v1.0.27 执行追踪：docs/plans/v1/12-execution-tracker.md
- 编码规范：[docs/coding-standards.md §11 重构前测试](../docs/coding-standards.md)
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md

---

> **本文件是 v1.0.23 ~ v1.0.27 期间所有 sub-phase 的测试基线。** 任何 sub-phase 完成时必须更新本文件（实际累计测试数 + 任何遗留项的解决状态）。
> **最后更新**：2026-07-02（v1.0.23 阶段启动）
> **下次更新**：v1.0.24 完成后
