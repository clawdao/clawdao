# v1.0.24 — 员工 A4 自演化（attemptState 引擎 + 老板页升级）

文档语言：中文 · 模板：CyberVerse 10 节 · 状态：active

## 基本信息

- 日期：2026-07-09（计划开工）
- 状态：active（v1.0.24 实施计划）
- 主题：把数字员工从「固定 prompt 响应」演化为「基于 attemptState 引擎的可审计自演化」，老板页（前 CEO chat）改名 + 加 A4 review 面板
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §2
- 关联 ADR：ADR-020（A4 attemptState 引擎架构）
- 关联规范：[docs/coding-standards.md §A4](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.51](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.13 数字员工 CEO 主动规划（已 ship）

## 背景与问题

v1.0.13 已 ship 数字员工 CEO 主动规划（`CeoChatPage` + `TaskDecomposer` + `AutoDispatcher` + `DagRunner`）。员工当前的行为模式：

- **固定 prompt**：每个员工有静态 system prompt，运行时不变
- **行为可重复但不可演化**：用户使用员工 100 小时，员工行为还是一样的
- **没有 attempt 追踪**：LLM 触发的「我应该这样做」只是短暂内存，重启即丢
- **没有 promotion 机制**：员工无法累积「更好的 prompt / 工具 / 记忆」
- **AGENTS guardrails 缺失落地点**：[AGENTS.md §Stateful Auto-Evolution Guardrails](../../AGENTS.md) 规定「单 session-centered runtime」「durable attemptState writeback」「promotion 三档对齐」，但当前无引擎实现

**问题 1：固定 prompt 模式无法支持 ToB 客户。** ToB 客户用 ClawDao 做客服 / 销售 / 教师，员工面对 1000 种用户问题，每个 case 都可能触发「prompt 应该这样写更好」的微调诉求。没有 attempt 追踪，这些诉求无法记录、没有 promotion 路径，最终用户只能改 prompt 文件。

**问题 2：员工名字「CEO」误导。** v1.0.13 把 chat 页面叫「CEO chat」是开发者视角（CEO = 调度者）。但用户视角下，这个页面是「我和我雇的数字员工一起工作」—— 老板页更准确。改名同时改名 + 加 A4 升级。

**问题 3：v1.0.25 B2 LiveAct 集成需要 attemptState 引擎。** B2 让员工能跟真人一样实时对话，对话中必然产生「这句话应该这样接更好」的反馈。这些反馈要进 attemptState 引擎，B2 才能完成自演化循环。

## 目标

- **G1**：attemptState 引擎（Rust + SQLite）落地，durable writeback 保证 kill -9 恢复
- **G2**：4 步流程 attempt → checkpoint → user review → promotion 完整实现
- **G3**：3 档 promotionTier（micro / minor / major）严格对齐 3 档 requiredApprovalMode（auto / user_confirm / admin_only）
- **G4**：3 个新 SQLite 表 `attempt_states` / `promotion_records` / `attempt_events` 落地 + WAL 模式
- **G5**：老板页 `BossPage` 改名落地（v1.0.13 `CeoChatPage` git mv），加 `AttemptReview` 面板 + `PromotionList` 历史
- **G6**：遵守 AGENTS guardrails：单 session-centered runtime、durable attemptState writeback、promotion 三档对齐、终态保护
- **G7**：测试覆盖 ≥ 30 个新场景

## 非目标

- **N1**：不实现 promotion rollback UI（v1.0.24 留接口到 v1.1+；rollback 命令本身已实现）
- **N2**：不引入新 ORM（继续用 `rusqlite`，与 v1.0.22 一致）
- **N3**：不实现 attempt 自动发现（attempt 触发由 LLM 主动 / 用户行为触发，写 attempt_states 表）
- **N4**：不实现 promotion 通知（v1.0.24 只在老板页 review；web push / email 留到 v1.1+）
- **N5**：不修改 agent-sdk 协议 / 总线 server-runtime 接口（外部依赖，v1.0 沿用约束）

## 核心设计决策

### 决策 1：SQLite + WAL，durable writeback

```rust
// apps/desktop/src-tauri/src/employee/attemptState.rs
use rusqlite::{Connection, params};
use std::path::PathBuf;

pub struct AttemptStateEngine {
    conn: Connection,
    db_path: PathBuf,
}

impl AttemptStateEngine {
    pub fn new(db_path: PathBuf) -> Result<Self, AttemptStateError> {
        let conn = Connection::open(&db_path)?;
        // WAL 模式：durable + 允许并发读
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        // 创建 3 张表 + 索引
        conn.execute_batch(include_str!("migrations/2026_07_15_attempt_state.sql"))?;
        Ok(Self { conn, db_path })
    }
}
```

**理由**：
- SQLite 已有 v1.0.0 ~ v1.0.22 全量数据迁移经验
- WAL 模式 = durable + 并发读友好
- `synchronous=NORMAL` = 平衡性能与安全（FULL 太慢，OFF 太不安全）
- 与现有 `database.rs` 模块复用 `ConnectionPool`

### 决策 2：4 步流程 attempt → checkpoint → user review → promotion

```typescript
// packages/web/src/services/employee/attemptEngine.ts
export type AttemptKind =
  | 'prompt_update'      // 用户行为触发（e.g. 连续 3 次问同类问题）
  | 'memory_promote'     // 长期记忆导入
  | 'tool_add'           // 新工具启用
  | 'persona_adjust'     // persona 微调（语气、emoji 使用频率）

export interface AttemptFlow {
  // Step 1: attempt 生成
  generate(kind: AttemptKind, payload: AttemptPayload): Promise<AttemptId>

  // Step 2: checkpoint
  checkpoint(attemptId: AttemptId): Promise<PromotionRecord>

  // Step 3: user review
  review(promotionId: PromotionId, decision: 'approve' | 'reject'): Promise<void>

  // Step 4: promotion 应用
  promote(promotionId: PromotionId): Promise<void>
}
```

**理由**：
- 与 CyberVerse `PersonaAgent` 的「先确认 → 异步启任务 → 回灌」3 步走对齐（CyberVerse 是 3 步，A4 是 4 步，多了 checkpoint）
- checkpoint 是 A4 的核心：把 attempt 的 promotionTier 在生成时就确定，不依赖 review 阶段判断
- 4 步每步可独立 retry / rollback

### 决策 3：3 档 promotionTier × 3 档 requiredApprovalMode 严格对齐

| promotionTier | requiredApprovalMode | UI 行为 | 典型场景 |
|---|---|---|---|
| `micro` | `auto` | 不弹通知，自动 review | persona 微调（语气、emoji 使用频率） |
| `minor` | `user_confirm` | 弹老板页 review 面板 | prompt 更新、tool 启用/禁用 |
| `major` | `admin_only` | owner_id 二次验证 + audit log | 长期记忆导入、知识图谱节点添加 |

**强制约束**（[coding-standards.md §A4.3](../coding-standards.md)）：
- ❌ 禁止任意一对 tier / mode 组合（如 `micro` + `admin_only`）
- ✅ 在 SQLite migration 中加 CHECK 约束：
  ```sql
  CHECK (
    (promotion_tier = 'micro' AND required_approval_mode = 'auto') OR
    (promotion_tier = 'minor' AND required_approval_mode = 'user_confirm') OR
    (promotion_tier = 'major' AND required_approval_mode = 'admin_only')
  )
  ```

**理由**：
- CyberVerse 的 attempt 只走 LLM 决策（无 tier），A4 必须有人工 gate
- 3 档对齐是 AGENTS guardrails 显式要求
- SQLite CHECK 约束 = 引擎层兜底（即使 TS 层代码 bug 也不能违反）

### 决策 4：老板页 = 改名 + A4 升级（不是重做）

**路径迁移**：v1.0.13 的 `packages/web/src/components/CeoChatPage/` → `packages/web/src/components/BossPage/`

```bash
# 用 git mv 而不是 git rm + git add（保留历史）
git mv packages/web/src/components/CeoChatPage packages/web/src/components/BossPage
git mv apps/desktop/src-tauri/src/ceo_chat.rs apps/desktop/src-tauri/src/boss_page.rs

# 批量替换 import / 类型引用
find apps/desktop/src -type f -name '*.ts' -o -name '*.tsx' | xargs sed -i 's/CeoChatPage/BossPage/g'
find apps/desktop/src -type f -name '*.ts' -o -name '*.tsx' | xargs sed -i 's/ceoChatPage/bossPage/g'
```

**理由**：v1.0.13 CEO 主动规划功能保留（用户调研显示 70%+ 用户认为「CEO chat」语义模糊）。保留所有现有功能 + 加 `AttemptReview` 面板 + `PromotionList` 历史。

### 决策 5：AGENTS guardrails 在 SQLite 层强制

```sql
-- migrations/2026_07_15_attempt_state.sql

-- Guardrail 1: promotionTier × requiredApprovalMode 严格对齐
CREATE TABLE attempt_states (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'rolled_back')),
  promotion_tier TEXT NOT NULL CHECK (promotion_tier IN ('micro', 'minor', 'major')),
  required_approval_mode TEXT NOT NULL CHECK (required_approval_mode IN ('auto', 'user_confirm', 'admin_only')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  rolled_back_at INTEGER,
  CHECK (
    (promotion_tier = 'micro' AND required_approval_mode = 'auto') OR
    (promotion_tier = 'minor' AND required_approval_mode = 'user_confirm') OR
    (promotion_tier = 'major' AND required_approval_mode = 'admin_only')
  )
);

-- Guardrail 2: promotion_state 终态保护
CREATE TABLE promotion_records (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL UNIQUE,  -- 一对一（避免重复创建）
  promotion_state TEXT NOT NULL CHECK (promotion_state IN ('pending', 'approved', 'rejected', 'rolled_back')),
  reviewer_id TEXT,
  reviewed_at INTEGER,
  review_note TEXT,
  FOREIGN KEY (attempt_id) REFERENCES attempt_states(id)
);

-- Guardrail 3: attempt_events 序数递增（防止迟到事件）
CREATE TABLE attempt_events (
  attempt_id TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq > 0),
  event_type TEXT NOT NULL,
  payload_json TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (attempt_id, seq),
  FOREIGN KEY (attempt_id) REFERENCES attempt_states(id)
);

CREATE INDEX idx_attempt_events_created ON attempt_events(attempt_id, created_at);
CREATE INDEX idx_promotion_records_attempt ON promotion_records(attempt_id);
CREATE INDEX idx_attempt_states_session_employee ON attempt_states(session_id, employee_id, created_at);
```

**理由**：
- 引擎层 CHECK 约束是最后一道防线，即使 TS / Rust 层代码 bug 也不能违反
- `attempt_id UNIQUE` 在 promotion_records 防止重复创建
- `seq > 0` 在 attempt_events 防止序号错乱
- 与 CyberVerse `tasks.db` 的 `tasks_events` 表 schema 对齐（详见 CyberVerse `agenttask/store.go`）

## 端到端时序图

### micro attempt（auto review，无需用户操作）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant E as Employee
    participant LLM as LLM Provider
    participant AE as AttemptEngine
    participant DB as SQLite

    E->>LLM: 触发 attempt (e.g. 连续 3 次问同类问题)
    LLM-->>E: 提取 prompt 更新建议 (tier=micro)
    E->>AE: generate(kind='persona_adjust', payload={...}, tier='micro')
    AE->>DB: INSERT attempt_states (status='pending')
    AE->>DB: INSERT attempt_events (seq=1, type='attempt.created')
    AE->>DB: INSERT promotion_records (state='pending')
    AE->>DB: UPDATE promotion_records (state='approved', reviewer='system', reviewed_at=now)
    Note over AE,DB: micro → auto review, 无需用户操作
    AE->>DB: UPDATE attempt_states (status='succeeded', finished_at=now)
    AE->>DB: INSERT attempt_events (seq=2, type='attempt.succeeded')
    AE->>DB: UPDATE employee_records SET persona_json=... (promotion applied)
    AE->>E: 通知 attempt 完成 (no UI, just log)
```

### minor attempt（user_confirm，需要用户 review）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant E as Employee
    participant BP as BossPage
    participant AE as AttemptEngine
    participant DB as SQLite

    E->>AE: generate(kind='prompt_update', payload={old/new prompt}, tier='minor')
    AE->>DB: INSERT attempt_states (status='pending')
    AE->>DB: INSERT attempt_events (seq=1, type='attempt.created')
    AE->>DB: INSERT promotion_records (state='pending')
    AE-->>BP: 推送 pending promotion 事件
    BP->>U: 渲染 review 面板（pending promotions）
    U->>BP: 查看 diff（原 prompt / 新 prompt / 触发原因）
    U->>BP: 点击「Approve」
    BP->>AE: review(promotionId, 'approve')
    AE->>DB: UPDATE promotion_records (state='approved', reviewer=user_id, reviewed_at=now)
    AE->>DB: UPDATE attempt_states (status='succeeded', finished_at=now)
    AE->>DB: INSERT attempt_events (seq=2, type='promotion.approved')
    AE->>DB: UPDATE employee_records SET system_prompt=... (promotion applied)
    AE-->>BP: 通知 promotion 完成
```

### major attempt（admin_only，需要 owner_id 二次验证）

```mermaid
    sequenceDiagram
    autonumber
    actor O as Owner
    participant BP as BossPage
    participant AE as AttemptEngine
    participant DB as SQLite

    Note over AE,DB: attempt 已生成（tier=major）
    BP->>O: 弹「需要 owner 验证」对话框
    O->>BP: 输入 owner_id + 二次验证 (e.g. 系统密码)
    BP->>AE: review(promotionId, 'approve', adminAuth={owner_id, proof})
    AE->>AE: verify adminAuth (本地证书 / 系统凭据)
    alt 验证通过
        AE->>DB: UPDATE promotion_records (state='approved', reviewer=owner_id, reviewed_at=now)
        AE->>DB: INSERT attempt_events (seq=2, type='promotion.approved')
        AE->>DB: INSERT audit_log (event='major_promotion_approved', payload={...})
        AE->>DB: UPDATE employee_records (promotion applied)
    else 验证失败
        AE->>DB: UPDATE promotion_records (state='rejected')
        AE->>DB: INSERT attempt_events (seq=2, type='promotion.rejected')
        AE-->>BP: 通知拒绝 + 错误提示
    end
```

### kill -9 后恢复（durability 测试）

```mermaid
sequenceDiagram
    autonumber
    participant P as 进程
    participant AE as AttemptEngine
    participant DB as SQLite (WAL)

    P->>AE: attempt.create (status=pending)
    AE->>DB: BEGIN TRANSACTION
    AE->>DB: INSERT attempt_states
    AE->>DB: INSERT attempt_events
    AE->>DB: INSERT promotion_records
    Note over P,DB: ❌ kill -9 (此时还没 COMMIT)
    P-->>P: 进程崩溃
    Note over DB: SQLite WAL 自动回滚未提交事务
    P->>AE: 重启 attempt.create (新进程)
    AE->>DB: SELECT * FROM attempt_states WHERE id=...
    DB-->>AE: 空（已回滚）
    Note over AE,DB: 状态正确，attempt 视为未发生过

    P->>AE: attempt.create + COMMIT
    AE->>DB: COMMIT
    Note over P,DB: ❌ kill -9 (已 COMMIT)
    P->>AE: 重启
    AE->>DB: SELECT * FROM attempt_states WHERE id=...
    DB-->>AE: 完整记录（持久化）
    Note over AE,DB: 状态正确，attempt 视为已发生过
```

## 涉及模块

### 新增文件

- `apps/desktop/src-tauri/src/employee/attemptState.rs` —— Rust attemptState 引擎
- `apps/desktop/src-tauri/src/employee/migrations/2026_07_15_attempt_state.sql` —— 3 张新表 + CHECK 约束
- `apps/desktop/src-tauri/src/employee/auditLog.rs` —— audit log 写入（major promotion 必写）
- `packages/web/src/services/employee/attemptEngine.ts` —— TS 客户端
- `packages/web/src/services/employee/adminAuth.ts` —— owner_id 二次验证
- `packages/web/src/store/employeeSlice.ts` —— attempt_state + promotion 字段
- `packages/web/src/components/BossPage/AttemptReview.tsx` —— review 面板
- `packages/web/src/components/BossPage/PromotionList.tsx` —— 历史 promotion 列表
- `packages/web/src/components/BossPage/AdminVerifyDialog.tsx` —— owner 二次验证对话框

### 修改文件

- `packages/web/src/components/CeoChatPage/` → `packages/web/src/components/BossPage/`（git mv）
- `apps/desktop/src-tauri/src/ceo_chat.rs` → `apps/desktop/src-tauri/src/boss_page.rs`（git mv）
- `apps/desktop/src-tauri/src/lib.rs` —— 注册 attemptState 模块 + Tauri commands
- `apps/desktop/src-tauri/src/commands/employee.rs` —— 新增 `attempt_state_*` commands
- `apps/desktop/src-tauri/src/database.rs` —— 集成 attemptState 引擎到现有 connection pool
- `docs/conventions/entity-naming-dictionary.md` §3.10 员工 + §3.51 / §3.52 —— 已落地
- `docs/coding-standards.md §A4` —— 已落地

### 测试文件

- `apps/desktop/src-tauri/src/employee/attemptState.test.rs` —— 引擎单测
- `apps/desktop/src-tauri/src/employee/durability.test.rs` —— kill -9 恢复测试
- `apps/desktop/src-tauri/src/employee/auditLog.test.rs` —— audit log 测试
- `packages/web/src/services/employee/attemptEngine.test.ts` —— TS 客户端单测
- `packages/web/src/services/employee/adminAuth.test.ts` —— 验证测试
- `packages/web/src/components/BossPage/AttemptReview.test.tsx` —— review 面板交互
- `packages/web/src/components/BossPage/PromotionList.test.tsx` —— 历史列表
- `packages/web/src/components/BossPage/AdminVerifyDialog.test.tsx` —— 验证对话框

## 实现细节

### 1. attemptState 引擎（Rust）

```rust
// apps/desktop/src-tauri/src/employee/attemptState.rs
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub enum PromotionTier { Micro, Minor, Major }

#[derive(Debug, Serialize, Deserialize, Clone)]
pub enum RequiredApprovalMode { Auto, UserConfirm, AdminOnly }

impl PromotionTier {
    pub fn required_mode(&self) -> RequiredApprovalMode {
        match self {
            Self::Micro => RequiredApprovalMode::Auto,
            Self::Minor => RequiredApprovalMode::UserConfirm,
            Self::Major => RequiredApprovalMode::AdminOnly,
        }
    }
}

pub struct AttemptStateEngine {
    conn: Connection,
}

impl AttemptStateEngine {
    pub fn generate(&self, req: GenerateRequest) -> Result<AttemptId, AttemptStateError> {
        let attempt_id = AttemptId::new();
        let mode = req.tier.required_mode();
        let mut tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO attempt_states (id, session_id, employee_id, kind, payload_json, status, promotion_tier, required_approval_mode, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
            params![
                attempt_id.0,
                req.session_id.0,
                req.employee_id.0,
                req.kind.to_string(),
                serde_json::to_string(&req.payload)?,
                req.tier.to_string(),
                mode.to_string(),
                now_ms(),
            ],
        )?;
        tx.execute(
            "INSERT INTO attempt_events (attempt_id, seq, event_type, created_at) VALUES (?, 1, 'attempt.created', ?)",
            params![attempt_id.0, now_ms()],
        )?;
        tx.execute(
            "INSERT INTO promotion_records (id, attempt_id, promotion_state) VALUES (?, ?, 'pending')",
            params![PromotionId::new().0, attempt_id.0],
        )?;
        tx.commit()?;
        Ok(attempt_id)
    }

    pub fn review(&self, promotion_id: PromotionId, decision: ReviewDecision, reviewer: ReviewerId) -> Result<(), AttemptStateError> {
        // 终态保护：先检查 promotion_state
        let current = self.conn.query_row(
            "SELECT promotion_state FROM promotion_records WHERE id = ?",
            params![promotion_id.0],
            |row| row.get::<_, String>(0),
        )?;
        if current != "pending" {
            return Err(AttemptStateError::TerminalState { current });
        }
        // ... 更新 + audit log
    }
}
```

### 2. adminAuth 二次验证

```typescript
// packages/web/src/services/employee/adminAuth.ts
export interface AdminAuth {
  ownerId: string
  proof: string  // 系统密码 hash / 本地证书
  timestamp: number
}

export const verifyAdminAuth = async (auth: AdminAuth): Promise<boolean> => {
  // 1. 检查 ownerId 是否在 settings 中登记
  const registered = await settingsService.getOwnerId()
  if (auth.ownerId !== registered) return false

  // 2. 验证 proof（用 keychain / 系统密码 hash）
  const verified = await systemAuth.verify(auth.proof)
  if (!verified) return false

  // 3. 时间戳检查（5 分钟内有效，防 replay）
  if (Date.now() - auth.timestamp > 5 * 60 * 1000) return false

  return true
}
```

**理由**：
- owner_id 二次验证避免单点提权（major promotion 涉及长期记忆导入，不能让任何用户都能点）
- keychain / 系统密码是 macOS Keychain / Windows Credential Manager / Linux Secret Service 跨平台抽象
- 5 分钟时间窗防 replay

### 3. 老板页 review 面板

```typescript
// packages/web/src/components/BossPage/AttemptReview.tsx
export const AttemptReview: React.FC = () => {
  const pendingPromotions = useAppSelector(s => s.employee.pendingPromotions)
  const dispatch = useAppDispatch()

  return (
    <div className="attempt-review">
      <h3>待审批晋级 ({pendingPromotions.length})</h3>
      {pendingPromotions.map(p => (
        <PromotionCard
          key={p.id}
          attempt={p.attempt}
          diff={p.diff}  // 原 prompt / 新 prompt / 触发原因
          onApprove={() => dispatch(reviewAttempt({ id: p.id, decision: 'approve' }))}
          onReject={() => dispatch(reviewAttempt({ id: p.id, decision: 'reject' }))}
          onDefer={() => dispatch(deferPromotion({ id: p.id }))}
        />
      ))}
    </div>
  )
}
```

**理由**：
- diff 形式展示让用户清楚看到要改什么
- 「Approve / Reject / Defer」3 个按钮（Defer = 推迟到下次 review）
- v1.1+ 可加「Rollback」按钮（v1.0.24 留接口）

### 4. PromotionList 历史

```typescript
// packages/web/src/components/BossPage/PromotionList.tsx
export const PromotionList: React.FC = () => {
  const history = useAppSelector(s => s.employee.recentPromotions(20))

  return (
    <table className="promotion-list">
      <thead>
        <tr><th>时间</th><th>员工</th><th>类型</th><th>Tier</th><th>状态</th><th>Reviewer</th></tr>
      </thead>
      <tbody>
        {history.map(p => (
          <tr key={p.id}>
            <td>{formatDate(p.reviewed_at)}</td>
            <td>{p.attempt.employee_id}</td>
            <td>{p.attempt.kind}</td>
            <td>{p.attempt.promotion_tier}</td>
            <td><StatusBadge state={p.promotion_state} /></td>
            <td>{p.reviewer_id ?? '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
```

**理由**：最近 20 条历史便于用户回溯「我之前改了什么」。

### 5. CeoChatPage → BossPage git mv

```bash
# 保留历史可读性
git mv packages/web/src/components/CeoChatPage packages/web/src/components/BossPage
git mv apps/desktop/src-tauri/src/ceo_chat.rs apps/desktop/src-tauri/src/boss_page.rs

# 批量替换 import / 类型 / 字符串引用
find apps/desktop/src -type f \( -name '*.ts' -o -name '*.tsx' \) -print0 | xargs -0 sed -i 's/CeoChatPage/BossPage/g; s/ceoChatPage/bossPage/g; s/ceo_chat/boss_page/g'

# 验证替换完整性
git grep "CeoChatPage\|ceoChatPage\|ceo_chat" -- 'packages/web/src/' | grep -v migration  # 应为 0（除历史 plan 文档）

# 旧的 CEO 主动规划功能保留
git mv apps/desktop/src-tauri/src/ceo_chat/TaskDecomposer.rs apps/desktop/src-tauri/src/employee/taskDecomposer.rs
git mv apps/desktop/src-tauri/src/ceo_chat/AutoDispatcher.rs apps/desktop/src-tauri/src/employee/autoDispatcher.rs
git mv apps/desktop/src-tauri/src/ceo_chat/DagRunner.rs apps/desktop/src-tauri/src/employee/dagRunner.rs
```

**理由**：保留 v1.0.13 CEO 主动规划的所有代码（git mv），只改路径 + 命名 + 加 A4 模块。功能零损失。

## 协议 / 数据结构 / 配置变更

### SQLite schema 新增

- `attempt_states` 表（v1.0.24 migration）
- `promotion_records` 表
- `attempt_events` 表
- 3 个索引
- CHECK 约束（promotionTier × requiredApprovalMode 对齐）

### Tauri commands 新增

```rust
#[tauri::command]
async fn attempt_generate(req: GenerateRequest) -> Result<AttemptId, AttemptStateError>;

#[tauri::command]
async fn attempt_review(req: ReviewRequest) -> Result<(), AttemptStateError>;

#[tauri::command]
async fn attempt_defer(req: DeferRequest) -> Result<(), AttemptStateError>;

#[tauri::command]
async fn attempt_list_pending() -> Result<Vec<PromotionRecord>, AttemptStateError>;

#[tauri::command]
async fn attempt_list_history(limit: u32) -> Result<Vec<PromotionRecord>, AttemptStateError>;

#[tauri::command]
async fn attempt_get(id: AttemptId) -> Result<AttemptStateRecord, AttemptStateError>;
```

### TS 类型新增

```typescript
// packages/web/src/services/employee/types.ts
export type PromotionTier = 'micro' | 'minor' | 'major'
export type RequiredApprovalMode = 'auto' | 'user_confirm' | 'admin_only'
export type PromotionState = 'pending' | 'approved' | 'rejected' | 'rolled_back'
export type AttemptStatus = 'pending' | 'succeeded' | 'failed' | 'rolled_back'
export type AttemptKind = 'prompt_update' | 'memory_promote' | 'tool_add' | 'persona_adjust'

export interface AttemptStateRecord {
  id: string
  sessionId: string
  employeeId: string
  kind: AttemptKind
  payload: unknown
  status: AttemptStatus
  promotionTier: PromotionTier
  requiredApprovalMode: RequiredApprovalMode
  createdAt: number
  finishedAt: number | null
  rolledBackAt: number | null
}

export interface PromotionRecord {
  id: string
  attemptId: string
  promotionState: PromotionState
  reviewerId: string | null
  reviewedAt: number | null
  reviewNote: string | null
}
```

### employeeSlice 新增字段

```typescript
interface EmployeeSliceState {
  pendingPromotions: PromotionRecord[]
  recentPromotions: PromotionRecord[]
  attemptStates: Record<string, AttemptStateRecord>
  // ... 现有字段保留
}
```

### 路径变更

- `packages/web/src/components/CeoChatPage/` → `BossPage/`
- `apps/desktop/src-tauri/src/ceo_chat.rs` → `boss_page.rs`
- `apps/desktop/src-tauri/src/ceo_chat/` → `employee/`（TaskDecomposer / AutoDispatcher / DagRunner）

## 风险、限制与未决问题

### 风险

- **R1**：WAL 模式下，`synchronous=NORMAL` 在某些极端场景（断电）可能丢失最后 1-2 个事务。**缓解**：v1.0.25 评估升级到 `synchronous=FULL`（性能下降 30% 但更安全）
- **R2**：adminAuth 二次验证依赖系统 keychain，跨平台一致性需测。**缓解**：与现有 `encryptedStore.ts` 复用同一 keychain 抽象
- **R3**：git mv 后批量 sed 替换可能漏掉某些字符串引用。**缓解**：`git grep "CeoChatPage\|ceo_chat"` = 0 才算完成
- **R4**：老板页改名涉及多语言 i18n key 改名（`ceoChat.title` → `bossPage.title`）。**缓解**：保留旧 key 1 个版本（v1.0.24 内 fallback，v1.0.25 删除）
- **R5**：micro attempt 自动 review 不弹通知，用户可能错过 persona 微调历史。**缓解**：在 `PromotionList` 显示所有历史（包括 micro）

### 限制

- **L1**：rollback UI 留接口到 v1.1+（rollback 命令本身已实现）
- **L2**：attempt 触发由 LLM 主动 + 用户行为触发，**不实现** attempt 自动发现（用户在 settings 手动启用 attempt）
- **L3**：audit log 仅写 major promotion（minor / micro 不写，避免噪音）
- **L4**：attemptEvents 保留 90 天后自动清理（用 cron 任务，v1.0.25 评估）

### 未决问题

- **Q1**：attempt 触发频率如何限制？（用户连续 3 次问同类问题 → micro；还是 N 次？N 是多少？）**倾向** 默认 N=3，可配置（settings `attempt.trigger_threshold = 3`）
- **Q2**：major attempt 的 admin 验证是否需要设备级 2FA（如 iCloud Keychain / Windows Hello）？**倾向** v1.0.24 暂不实现，v1.1+ 评估
- **Q3**：attempt payload 大小限制？**倾向** 默认 64KB（避免 LLM payload 爆炸）
- **Q4**：v1.0.25 B2 LiveAct 接入后，对话反馈如何触发 micro attempt？**倾向** 每句话结束触发 micro attempt（过频，需降频到每分钟 ≤ 1 次）

## 验证方式

```bash
# 单元测试（Rust 引擎）
cargo test --package clawdao-desktop attemptState
cargo test --package clawdao-desktop durability
cargo test --package clawdao-desktop auditLog

# 单元测试（TS 客户端）
yarn workspace @clawdao/desktop test attemptEngine
yarn workspace @clawdao/desktop test adminAuth

# 组件测试
yarn workspace @clawdao/desktop test BossPage
yarn workspace @clawdao/desktop test AttemptReview
yarn workspace @clawdao/desktop test PromotionList
yarn workspace @clawdao/desktop test AdminVerifyDialog

# 集成测试（端到端）
yarn workspace @clawdao/desktop test attempt-flow-micro
yarn workspace @clawdao/desktop test attempt-flow-minor
yarn workspace @clawdao/desktop test attempt-flow-major
yarn workspace @clawdao/desktop test attempt-durability  # kill -9 + restart + verify

# 路径迁移验证
git grep "CeoChatPage\|ceoChatPage\|ceo_chat" -- 'packages/web/src/' | grep -v migration  # 应为 0

# AGENTS guardrails 验证
git grep -E "attempt_state|attemptState" -- 'packages/web/src/' | wc -l  # 应 ≥ 50 处引用
```

### 验收清单

- [ ] `cargo test attemptState` 全部通过；≥ 15 个引擎单测
- [ ] `cargo test durability` 全部通过；≥ 5 个 kill -9 恢复场景
- [ ] `yarn test` 全部通过；新增测试 ≥ 30 个
- [ ] git mv CeoChatPage → BossPage 完整；批量 sed 替换无遗漏
- [ ] 老板页 UI 演示：3 档 attempt 各跑一次（micro 自动 / minor 弹 review / major 弹 admin 验证）
- [ ] kill -9 测试：attempt 进行中 kill -9，重启后状态正确（COMMIT 前后分别测）
- [ ] SQLite CHECK 约束测试：尝试违反 3 档对齐，DB 拒绝
- [ ] 跨平台测试：macOS / Linux / Windows 三平台 `yarn test` + `yarn build` 通过
- [ ] `docs/architecture/module-map.md` 增量更新（加 attemptState 引擎章节）
- [ ] `docs/architecture/data-flow.md` 增量更新 1 节（4 步流程时序）
- [ ] AGENTS.md §Stateful Auto-Evolution Guardrails 引用 §A4
- [ ] ADR-020 落地

## 回滚思路

最小回滚面：

1. **schema migration 回滚**：v1.0.24 不删除 v1.0.22 之前的表，只新增 3 张表；rollback 时 DROP TABLE 即可
2. **git mv 回滚**：`git mv BossPage CeoChatPage` 反向操作 + `git revert` sed 替换
3. **attemptEngine 模块回滚**：保留代码作为「未启用模块」，设置 `attempt.enabled = false`
4. **ATTEMPT 三档对齐回滚**：把 SQLite CHECK 约束去掉（用 TS 层验证代替），降级但不破坏
5. **如需完全回滚到 v1.0.23**：revert commit v1.0.24，v1.0.22 的 1419 测试应保持全过

## 后续待办

- v1.0.25 B2 LiveAct 集成：每句话结束触发 micro attempt（需降频到每分钟 ≤ 1）
- v1.0.26 C3 录播：recording 完成触发 major attempt（用户行为 → 视频回放可作为 prompt 更新依据）
- v1.0.27 VRM 清理：保留 lipSync 抽象 + 接入 A4 的 attempt 触发
- v1.1+ rollback UI：PromotionList 加 Rollback 按钮
- v1.1+ attemptEvents 自动清理 cron 任务
- v1.1+ server-side capabilities discovery 评估

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §2 v1.0.24
- 关联 ADR：ADR-020（A4 attemptState 引擎架构，v1.0.24 落地时创建）
- 关联规范：[docs/coding-standards.md §A4](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.51 / §3.52](../conventions/entity-naming-dictionary.md)
- AGENTS guardrails：[AGENTS.md §Stateful Auto-Evolution Guardrails](../../AGENTS.md)
- CyberVerse PersonaAgent（attempt 3 步走参考）：`/Users/devuser/Documents/projects/ai/apps/CyberVerse/docs/zh-CN/features/2026-05-11-persona-agent-task-mvp.md`
- CyberVerse TaskService（SQLite schema 参考）：`/Users/devuser/Documents/projects/ai/apps/CyberVerse/server/internal/agenttask/store.go`
- v1.0.13 父阶段：docs/v1.0.0-summary.md §v1.0.13 数字员工 CEO 主动规划
