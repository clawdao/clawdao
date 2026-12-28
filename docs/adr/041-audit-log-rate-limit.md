# ADR-041：Audit Log + Rate Limit 架构（v1.0.30+）

> **状态**：已接受（2026-09-09 决策 + 落地）
> **影响版本**：v1.0.30+（Wave 1 ship + Wave 6 ship）
> **关联 commit**：`47997b67`（Wave 1 audit + rate_limit 基础设施）+ `bb2a6f73`（Wave 6 PolicyEngine 接通 + AuditLogTab UI）

## 背景

plan 050 §A 列出的 22 个风险点中，13（无 audit log）+ 14（无 rate limit）+ 12（PolicyEngine 空壳）三个是**基础设施缺失**类风险，单点风险被放大成系统性盲区：

- 用户**不知道**危险操作发生过（exec / spawn / file write 全部无痕）
- 用户**无法回滚**误操作（无 history）
- 攻击者**重复爆破**无阻碍（无 rate limit）
- PolicyEngine 是个**空壳**，`check_zone()` 永远返回 Allow

## 决策

引入 3 件套：

1. **Audit Log**（Rust 端，append-only JSONL）
2. **Rate Limiter**（Rust 端，`governor` crate token bucket）
3. **PolicyEngine**（Rust 端，inline default + glob 匹配）

UI 暴露：AuditLogTab（30 天窗口）+ useConfirmDanger hook（3 级确认）。

## 设计

### 1. Audit Log

```
~/.clawdao/audit/YYYY-MM-DD.jsonl  ← 每条一行 JSON
```

字段：
```rust
AuditEvent {
    ts: RFC3339 string,
    actor: String,             // "ceo" | "toolbox" | "user" | "system"
    kind: AuditKind,            // ToolboxCall | SkillInstall | ProjectStart | ...
    target: String,             // URL / path / command
    status: AuditStatus,        // Success | Failure | Blocked
    payload: serde_json::Value // 自由字段（reason / pid / url 等）
}
```

写入策略：`tokio::spawn` fire-and-forget，不阻塞业务路径。

读取 API：
- `AuditRecorder::recent(days, limit) -> Vec<AuditEvent>`（最新优先，最多 500 条）
- Tauri command `audit_list(days, limit)`

UI：`AuditLogTab.tsx` — Antd Table + 4 过滤 + JSONL 导出。

### 2. Rate Limiter

```
governor::RateLimiter (default 60 ops/min per-actor)
```

注入 `AppState.rate_limiter: Arc<RateLimiter>`。

调用点（Wave 6 接入）：
- `project_runtime::spawn` — 项目启动限流
- （后续 Wave：toolbox 端点 + skill install）

### 3. PolicyEngine

```
inline default (4 rule categories)
  ↓ loaded at setup()
PolicyEngine
  ↓ check_zone(zone, operation) → Allow / Confirm / Deny
project_runtime::spawn + toolbox endpoints + skill install
```

规则（inline JSON）：
```json
{
  "zones": {
    "default": {
      "allow":   ["path:<projectRoot>/*", "tool:read-file"],
      "deny":    ["path:$HOME/.ssh", "path:$HOME/.aws", "path:$HOME/.gnupg",
                  "exec:rm -rf /*", "exec:sudo *"],
      "confirm": ["exec:sh -c *", "tool:publish-agent", "tool:export-agent",
                  "tool:install-skill"]
    }
  }
}
```

glob 匹配：`*` 任意字符，`?` 单字符，纯 Rust 手写（避开 regex crate）。

## 备选方案

| 方案 | 取舍 |
|---|---|
| 远程 audit 上报 | ❌ 隐私 + 部署复杂 |
| SQLite 替代 JSONL | ❌ 写放大 + 部署门槛；JSONL append-only 更简单 |
| toml-rs 替代 inline JSON | ❌ 多一个依赖；inline JSON 同样可读 |
| 实时 audit 推送 | ❌ v1.0.30 YAGNI；下次启动刷新即可 |
| 用户自定义规则 | ❌ 静态规则足够；UI 编辑器留 v1.0.32+（原写 v1.0.31，2026-09-16 改定） |

## 后果

**正面**：
- 用户**可查**所有危险操作的 history
- 攻击者**重复爆破**受 60 ops/min 限制
- 高危操作（`exec:sudo *` / `path:$HOME/.ssh`）**默认 deny**
- 中危操作（`exec:sh -c *`）**触发二次确认**（useConfirmDanger level: medium）
- 业务侧接入是 1 行代码：`crate::audit::AuditRecorder::from_app(&app).record(...)`

**负面**：
- 写盘失败**静默忽略**（tokio::spawn 不 await）→ 日志可能短暂不全；权衡：业务性能 vs 日志完整性
- 30 天窗口固定 → 长尾查询需要直接读 JSONL 文件
- PolicyEngine **不持久化** runtime reload（改 Mutex<>；**未排期** —— 原写 v1.0.31，该版已改为数字员工团队升级专项）

## 关键文件

- `apps/desktop/src-tauri/src/audit/mod.rs` — AuditRecorder + audit_list
- `apps/desktop/src-tauri/src/rate_limit.rs` — governor wrapper
- `apps/desktop/src-tauri/src/core/security/mod.rs` — PolicyEngine + glob_match
- `packages/web/src/components/settings/AuditLogTab.tsx` — UI viewer
- `packages/web/src/hooks/useConfirmDanger.tsx` — 3 级 confirm
- `docs/security/` — （建议）threat model 文档（**归 v1.0.30 收尾**，plan 058；原写 v1.0.31+）

## 后续

- ADR-042（**v1.0.30 收尾**，原写 v1.0.31）：跨平台 PerProjectSandbox（Linux seccomp / macOS sandbox-exec / Windows Job Object）
- ADR-043（**v1.0.30 收尾**，原写 v1.0.31）：TOML policy 文件 + 用户自定义规则编辑器
