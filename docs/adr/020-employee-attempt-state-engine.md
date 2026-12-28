---
title: "ADR-020 — A4 员工自演化 attemptState 引擎"
type: adr
status: accepted
date: 2026-07-02
parent: docs/plans/v1/12-digital-employee-live-platform.md
sub_phase: v1.0.24
deciders: ClawDao Labs + 主要维护者
---

# ADR-020 — A4 员工自演化 attemptState 引擎

## 背景与问题

v1.0.13 已 ship 数字员工 CEO 主动规划。员工当前行为模式：

- **固定 prompt**：每个员工有静态 system prompt，运行时不变
- **行为可重复但不可演化**：用户使用 100 小时，员工行为还是一样的
- **无 attempt 追踪**：LLM 触发的「我应该这样做」只是短暂内存
- **无 promotion 机制**：员工无法累积「更好的 prompt / 工具 / 记忆」

**AGENTS.md Stateful Auto-Evolution Guardrails** 已规定：
- 单 session-centered runtime
- Durable `attemptState` writeback
- Promotion 三档对齐

但当前无引擎实现。

## 决策

**attemptState 引擎 = Rust + SQLite + 4 步流程 + SQLite 引擎层 CHECK 约束强制 guardrails。**

### 4 步流程

```
[1] attempt 生成 → attempt_states (status='pending') + attempt_events (seq=1)
[2] checkpoint → promotion_records (state='pending')
[3] user review → promotion_records (state='approved'/'rejected')
[4] promotion 应用 → 实际修改 EmployeeRecord + audit log
```

### 3 档 promotionTier × 3 档 requiredApprovalMode

| promotionTier | requiredApprovalMode | UI 行为 | 典型场景 |
|---|---|---|---|
| `micro` | `auto` | 不弹通知 | persona 微调 |
| `minor` | `user_confirm` | 弹老板页 review | prompt 更新 |
| `major` | `admin_only` | owner 二次验证 | 长期记忆导入 |

### SQLite 引擎层 CHECK 约束强制对齐

```sql
CHECK (
  (promotion_tier='micro' AND required_approval_mode='auto') OR
  (promotion_tier='minor' AND required_approval_mode='user_confirm') OR
  (promotion_tier='major' AND required_approval_mode='admin_only')
)
```

### 老板页 = 改名 + A4 升级（不重做）

`CeoChatPage` → `BossPage`（git mv + 批量 sed 替换）。v1.0.13 CEO 主动规划功能**完整保留**，加 `AttemptReview` 面板 + `PromotionList` 历史。

### 终态保护

- `approved` / `rejected` / `rolled_back` 之后拒绝迟到更新
- worker dispatch 前重新读取 task 状态，已终态则跳过
- audit log 必写（major promotion 必写，minor / micro 不写避免噪音）

## 决策依据

### 为什么用 SQLite 而非 PostgreSQL / 文件

- v1.0.0 ~ v1.0.22 已有全量 SQLite 数据迁移经验
- WAL 模式 = durable + 并发读友好
- `synchronous=NORMAL` = 平衡性能与安全
- 与 CyberVerse `tasks.db` SQLite schema 对齐

### 为什么用 SQLite CHECK 约束强制 3 档对齐

**§11 重构前测试 + 引擎层兜底**：即使 TS / Rust 层代码 bug 也不能违反 3 档对齐。CHECK 约束 = 最后一道防线。

### 为什么 4 步而非 CyberVerse 的 3 步

CyberVerse PersonaAgent 是 3 步（attempt → execute → 回灌）。A4 加 **checkpoint** 这一步：在 attempt 生成时就确定 promotionTier 和 requiredApprovalMode，**不**依赖 review 阶段判断。这样 review 阶段只负责 approve / reject，不参与 tier 计算。

### 为什么老板页 = 改名 + A4 升级而非重做

v1.0.13 CEO 主动规划功能（`TaskDecomposer` + `AutoDispatcher` + `DagRunner`）已被用户使用，**重做 = 破坏性变更 = 用户拒绝**。改名 + 加 A4 升级 = 渐进式，保留所有现有功能。

### 为什么 major promotion 要 admin 二次验证

major promotion 涉及长期记忆导入（可能误导入 + 影响后续所有对话），不能让任何用户都能点。owner_id 二次验证 = 简单有效的 gate。

## 替代方案（已拒绝）

### 拒绝方案 A：本地 JSON 文件 + 文件锁

**拒绝理由**：并发读友好差；kill -9 后文件可能损坏；无 CHECK 约束；难做迁移。

### 拒绝方案 B：PostgreSQL

**拒绝理由**：本地优先桌面应用不应依赖外部 DB 服务；安装包 +100MB+；运维成本高。

### 拒绝方案 C：3 步流程（CyberVerse 风格）

**拒绝理由**：3 步把 promotionTier 计算放在 review 阶段 = review 阶段权限过大；major promotion 可能误判 tier。

### 拒绝方案 D：老板页完整重做

**拒绝理由**：破坏性变更；用户调研显示 70%+ 用户对「CEO chat」语义模糊，但功能本身有用。

## 影响范围

### 直接影响

- `apps/desktop/src-tauri/src/employee/attemptState.rs` —— Rust 引擎
- `apps/desktop/src-tauri/migrations/2026_07_15_attempt_state.sql` —— 3 张新表
- `packages/web/src/services/employee/attemptEngine.ts` —— TS 客户端
- `packages/web/src/components/BossPage/`（前 CeoChatPage）—— 加 review 面板
- `packages/web/src/components/BossPage/AttemptReview.tsx` / `PromotionList.tsx` / `AdminVerifyDialog.tsx`
- `docs/conventions/entity-naming-dictionary.md` §3.51 / §3.52

### 间接影响

- v1.0.26 C3 录播：attemptCount 计入 recording json
- v1.0.27 lipSync 接入：viseme 触发 micro attempt
- v1.1+ rollback UI

## 测试

- `attemptState.test.rs`：引擎单测（15 个场景）
- `durability.test.rs`：kill -9 恢复（5 个场景）
- `auditLog.test.rs`：major promotion audit log（3 个场景）
- `attemptEngine.test.ts`：TS 客户端（5 个场景）
- `adminAuth.test.ts`：owner 二次验证（3 个场景）
- `BossPage.test.tsx`：review 面板交互（5 个场景）
- **总测试 ≥ 30 个新场景**

## 风险

- **R1**：WAL `synchronous=NORMAL` 在断电时可能丢失最后 1-2 个事务 —— v1.0.25 评估升级到 `FULL`
- **R2**：adminAuth 依赖系统 keychain，跨平台一致性需测 —— 与现有 `encryptedStore.ts` 复用同一抽象
- **R3**：git mv 后批量 sed 可能漏字符串引用 —— `git grep "CeoChatPage"` = 0 才算完成
- **R4**：micro attempt 不弹通知，用户可能错过 persona 微调历史 —— `PromotionList` 显示所有历史

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §2
- Feature 文档：[docs/features/2026-07-09-employee-self-evolution-a4.md](../features/2026-07-09-employee-self-evolution-a4.md)
- 关联规范：[docs/coding-standards.md §A4](../coding-standards.md)
- AGENTS guardrails：[AGENTS.md §Stateful Auto-Evolution Guardrails](../../AGENTS.md)
- CyberVerse PersonaAgent 参考：[CyberVerse docs/zh-CN/features/2026-05-11-persona-agent-task-mvp.md](https://github.com/dsd2077/CyberVerse/blob/main/docs/zh-CN/features/2026-05-11-persona-agent-task-mvp.md)
- CyberVerse TaskService SQLite schema：[CyberVerse server/internal/agenttask/store.go](https://github.com/dsd2077/CyberVerse/blob/main/server/internal/agenttask/store.go)
