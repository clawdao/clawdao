# Rust ↔ TypeScript 边界开发规范

> 本文档汇总 ClawDao 在 Rust（Tauri）与 TypeScript（前端）IPC 边界上踩过的坑，作为团队开发规范，避免重复犯错。

---

## 1. 序列化大小写必须显式对齐

### ❌ 错误：假设 Tauri 自动转换大小写

**场景**：Rust 返回 `agent_type`（snake_case），TypeScript 接口定义 `agentType`（camelCase）。

**后果**：运行时 `result.agentType === undefined`，导致状态判断失败（如 `status === 'running'` 永远不成立，因为实际是 `'Running'`）。

### ✅ 规范

**Rust 侧**：所有通过 IPC 暴露的结构体/枚举，必须显式标注 serde rename 策略。

```rust
// ❌ 错误：无 rename，默认按原样序列化
#[derive(Serialize)]
pub struct AgentInstance {
    pub agent_type: String,  // JSON: "agent_type"
    pub started_at: String,  // JSON: "started_at"
}

#[derive(Serialize)]
pub enum AgentStatus {
    Running,  // JSON: "Running" ❌
    Stopped,  // JSON: "Stopped" ❌
}

// ✅ 正确：camelCase 字段 + lowercase 枚举值
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstance {
    pub agent_type: String,  // JSON: "agentType"
    pub started_at: String,  // JSON: "startedAt"
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentStatus {
    Running,   // JSON: "running" ✅
    Stopped,   // JSON: "stopped" ✅
    Starting,  // JSON: "starting" ✅
    Error,     // JSON: "error" ✅
}
```

**TypeScript 侧**：接口必须与 Rust 序列化后的字段名完全一致。

```typescript
// ✅ 与 Rust camelCase 对齐
export interface AgentInstance {
  id: string;
  agentType: string;   // 对应 Rust agent_type
  status: AgentStatus; // 对应 Rust AgentStatus
  startedAt?: string;  // 对应 Rust started_at
}

export type AgentStatus = 'installed' | 'stopped' | 'starting' | 'running' | 'error' | 'not_installed';
```

### 🔍 验证方法

每次修改 IPC 结构体后，在浏览器 DevTools 中打印 `invoke()` 返回的原始对象，核对每个字段名。

```typescript
const instance = await invoke('spawn_agent', { ... });
console.log('Raw IPC response:', JSON.stringify(instance, null, 2));
// 检查：agentType? agent_type? status: "Running" or "running"?
```

---

## 2. 不要返回 stale clone

### ❌ 错误：返回初始化时的 clone，而不是更新后的对象

**场景**：`spawn()` 方法创建 `instance` clone 插入 HashMap，后续更新 HashMap 中的状态，但返回最初的 clone。

```rust
let instance = AgentInstance {
    status: AgentStatus::Starting,
    ...
};
instances.insert(id.clone(), instance.clone());

// 健康检查通过后更新 HashMap 中的值
instances.get_mut(&id).unwrap().status = AgentStatus::Running;

// ❌ 错误：返回的是旧 clone，status 仍然是 Starting
Ok(instance)
```

**后果**：前端收到 `status: "starting"`，但进程实际已经运行，导致 UI 状态不一致。

### ✅ 规范

返回更新后的对象：

```rust
// 健康检查通过后，从存储中重新取出更新后的值返回
Ok(instances.get(&id).cloned().unwrap_or(instance))
```

或直接在返回前更新 clone：

```rust
if health_check_passed {
    instance.status = AgentStatus::Running;
    Ok(instance)
}
```

---

## 3. 枚举值序列化策略要统一

### ❌ 错误：简单枚举按 PascalCase 序列化

Rust 的 `#[serde(rename_all = "camelCase")]` **对枚举值无效**（camelCase 只影响字段名）。简单枚举（unit variants）默认按原样序列化：`Running` → `"Running"`。

如果 TypeScript 侧定义为 `'running'`（小写），两者不匹配。

### ✅ 规范

| 序列化目标 | Rust 属性 |
|-----------|----------|
| 字段名 camelCase | `#[serde(rename_all = "camelCase")]` |
| 枚举值小写 | `#[serde(rename_all = "lowercase")]` |
| 枚举值 kebab-case | `#[serde(rename_all = "kebab-case")]` |

注意：**一个枚举只能有一个 `rename_all`**。如果需要特殊映射个别变体，使用 `#[serde(rename = "custom")]`。

---

## 4. 永远不要假设外部 API 端点存在

### ❌ 错误：假设 Agent 有标准 REST API

**场景**：假设 OpenClaw Gateway 有 `POST /api/hooks`，直接 `fetch` 调用。

**后果**：404 + CORS 错误，`Load failed`。

### ✅ 规范

1. **集成前必须先验证**：用 `curl` 或浏览器实际测试每个端点
2. **查看官方文档**：确认 API 格式、认证方式、请求/响应结构
3. **备选方案**：如果 HTTP API 不存在，考虑 CLI 命令、WebSocket、GraphQL 等其他交互方式
4. **降级处理**：API 调用失败时给出清晰的错误提示，而不是静默失败

```typescript
// ✅ 正确的探索方式
curl -s http://localhost:18789/api/hooks  # 404 → 端点不存在
curl -s http://localhost:18789/health     # 200 → 服务在运行
openclaw --help                           # 查看 CLI 子命令
```

---

## 5. 异步操作必须提供即时反馈

### ❌ 错误：先 await 再显示结果

**场景**：`await agentRuntime.execute()` 可能需要 10-60 秒，期间 UI 没有任何反馈。

**后果**：用户以为点击无效，重复点击或认为系统卡死。

### ✅ 规范

**所有耗时操作（> 500ms）必须**:
1. **立即显示 loading/占位状态**
2. **操作完成后更新为实际结果**

```typescript
// ✅ 正确：先占位，再替换
const placeholderId = crypto.randomUUID();
dispatch(addMessage({ id: placeholderId, content: 'Agent 正在思考中...' }));

try {
  const result = await agentRuntime.execute(agentId, task);
  dispatch(updateMessage({ messageId: placeholderId, content: result.data.text }));
} catch (e) {
  dispatch(updateMessage({ messageId: placeholderId, content: `❌ 失败: ${e.message}` }));
}
```

---

## 6. 端口分配要尊重 Agent 的显式配置

### ❌ 错误：强制覆盖 Agent 指定的端口

**场景**：OpenClaw Gateway 需要固定端口 `18789`，但系统自动分配随机端口并注入 `--port {random}`。

**后果**：Gateway 监听随机端口，前端仍然连接 `18789`，连接失败。

### ✅ 规范

1. **区分占位端口和显式端口**：`--port 0` 表示"请分配"，`--port 18789` 表示"我必须用这个"
2. **Rust 侧解析 args**：如果 args 中已有非零端口，保留它；只有 `--port 0` 或缺失时才分配

```rust
// ✅ 正确：尊重显式端口
let port = if let Some(idx) = args.iter().position(|a| a == "--port") {
    if let Some(port_str) = args.get(idx + 1) {
        if let Ok(p) = port_str.parse::<u16>() {
            if p != 0 { p } else { allocate_random() }
        } else { allocate_random() }
    } else { allocate_random() }
} else { allocate_random() };
```

---

## 7. 调试 checklist

当 Rust ↔ TypeScript 边界出现奇怪问题时，按以下顺序排查：

| # | 检查项 | 方法 |
|---|-------|------|
| 1 | 字段名是否匹配 | DevTools 打印 `JSON.stringify(result)` |
| 2 | 枚举值大小写 | 检查 Rust `rename_all` + TypeScript 字面量类型 |
| 3 | 是否返回 stale clone | 检查 Rust `Ok(...)` 返回的是否是更新后的对象 |
| 4 | IPC 命令是否注册 | 检查 `lib.rs` 的 `invoke_handler` 列表 |
| 5 | Capability 权限 | 检查 `capabilities/default.json` |
| 6 | API 端点是否存在 | `curl` 实际测试 |
| 7 | 异步反馈是否缺失 | 检查 `await` 前是否有 loading/占位 |

---

## 相关文件

- Rust IPC 结构体：`apps/desktop/src-tauri/src/agent_runtime.rs`
- Rust 命令定义：`apps/desktop/src-tauri/src/commands.rs`
- TypeScript 共享类型：`packages/shared-types/src/index.ts`
- Tauri 配置：`apps/desktop/src-tauri/tauri.conf.json`
- 权限配置：`apps/desktop/src-tauri/capabilities/default.json`
