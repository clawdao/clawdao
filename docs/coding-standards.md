# ClawDao 代码规范与工程实践

> 版本：**v1.1.1**（2026-07-02 阶段切换：v1.0.23+ 数字员工实时直播平台）
> 日期：2026-07-02
> 上次强化：2026-06-06 v1.1（§10 / §11 / §12）
> 适用范围：ClawDao 项目所有自研代码（非直接拷贝的第三方包）
> 配套审计 / 重构计划：历史审计文档（`docs/plans/`）不在本仓库，规范条文以本文为准
> **v1.1 强化项**（2026-06-06）：
> - §10「单一机制原则」：同一机制只能有 1 个真实实现位置
> - §11「重构前测试」：任何模块被改动前，必须先有覆盖其行为的测试
> - §12「审计与重构规范」：每个 Sprint 必做架构审计
> - §1.1 行数限制升级：**TS 500 行 / Rust 800 行**为软告警阈值，> 800 行为 CI 硬阻断
>
> **v1.1.1 强化项**（2026-07-02，v1.0.23+ 阶段切换）：
> - **§A4「员工自演化 attemptState 引擎」**：SQLite durable writeback；4 步流程 attempt → checkpoint → user review → promotion；3 档 promotionTier 对齐 requiredApprovalMode
> - **§B2「LiveAct 真实视频输出」**：远程 `liveact-server`（Docker，用户自托管）；不在 ClawDao 进程内嵌 Python；lipSync 抽象复用。**2026-08-13 起实现归 clawdao-live-studio（ADR-028），ClawDao 侧只留薄 StagePanel 壳**
> - **§C3「录播 workspace」**：mp4 + srt + json 三件套；workspace 默认系统路径 + 用户可配置。**2026-08-13 起实现归 clawdao-live-studio（ADR-028），合成消费 video-factory**
> - **§C4「会话级流事件持久化」**（v1.0.29 plan 045）：EventSource per-topic singleton + 4096 buffer + SQLite overflow + `?since=<lastSeq>` 续传 + 退出 3 选项拦截 + `active_session_state` 重启恢复 + 5 态徽标（idle/running/thinking/completed/failed）

---

## 目录

1. [模块化原则：功能职责驱动](#11-模块化原则功能职责驱动核心规范)
2. [函数与组件职责规范](#2-函数与组件职责规范)
3. [模块化架构规范](#3-模块化架构规范)
4. [Rust 后端模块化规范](#4-rust-后端模块化规范)
5. [测试规范](#5-测试规范)
6. [文档与注释规范](#6-文档与注释规范)
7. [命名与类型规范](#7-命名与类型规范)
8. [代码审查清单](#8-代码审查清单pr-必填)
9. [规范执行机制](#9-规范执行机制)
10. [单一机制原则（强化）](#10-单一机制原则强化) ⭐ v1.1 新增
11. [重构前测试（强化）](#11-重构前测试强化) ⭐ v1.1 新增
12. [审计与重构规范（强化）](#12-审计与重构规范强化) ⭐ v1.1 新增
13. [员工自演化 attemptState 引擎（v1.0.24 A4）](#a4-员工自演化-attemptstate-引擎v1024-a4) ⭐ v1.1.1 新增
14. [LiveAct 真实视频输出（v1.0.25 B2）](#b2-liveact-真实视频输出v1025-b2) ⭐ v1.1.1 新增
15. [录播 workspace（v1.0.26 C3）](#c3-录播-workspacev1026-c3) ⭐ v1.1.1 新增

---

## 1. 代码规范与工程实践

> 以下规范为 ClawDao 项目**强制执行的开发标准**，适用于所有自研代码（非直接拷贝的第三方包）。该规范写入 AGENTS.md，作为所有 AI 编码助手和人工开发者的共同约束。

### 1.1 模块化原则：功能职责驱动（核心规范）

> 参考 Google TypeScript Style Guide、React 官方实践、Rust API Guidelines、Clean Code 的行业共识。

**核心原则**：拆分的依据永远是「功能职责边界」，而非「行数」。一个模块、文件或函数应当只做一件事，且做好一件事。

#### 功能原子性规则

| 粒度 | 职责约束 | 判断标准 | 何时必须拆分 |
|------|----------|----------|-------------|
| **单个文件** | **不超过 2 个核心功能** | 能否用一句话清晰描述该文件的全部职责？ | 当文件包含 3 个及以上独立功能时 |
| **单个函数** | **只做一件事** | 函数名是否能完整描述其所有行为？ | 当函数需要做两件不相关的事时 |
| **React 组件** | **只负责渲染 + 简单事件委托** | 组件是否只描述「长什么样」，而非「怎么做」？ | 当组件包含数据获取、状态管理、复杂业务逻辑时 |
| **自定义 Hook** | **单一逻辑单元** | Hook 名是否指向一个明确的行为？ | 当 Hook 管理超过一个独立概念的状态时 |
| **Rust 模块** | **单一领域概念** | 模块名是否对应一个内聚的数据/行为集合？ | 当模块包含多个不相关的领域概念时 |

**功能计数示例**：

```typescript
// ❌ Bad: 一个文件包含 3 个功能：会话渲染 + 消息发送逻辑 + 附件上传
// features/session/components/SessionPanel.tsx (400 行)
// 功能：1) 渲染会话面板 2) 发送消息 3) 处理附件

// ✅ Good: 按功能边界拆分为 5 个文件，每个 1 个核心功能
features/session/
├── components/
│   ├── SessionPanel.tsx       # 功能：会话布局组合（渲染）
│   ├── MessageList.tsx        # 功能：消息列表渲染
│   └── MessageInput.tsx       # 功能：输入框渲染 + 简单提交委托
├── hooks/
│   ├── useSession.ts          # 功能：会话状态管理
│   └── useMessageSend.ts      # 功能：消息发送流程
└── services/
    └── attachmentUpload.ts    # 功能：附件上传逻辑
```

#### 行数作为参考指标（v1.1 升级为强制阈值）

行数是**职责是否内聚的反映指标**，也是 v1.1 起 CI 卡控的硬指标。

| 文件类型 | 软告警阈值 | 硬阻断阈值 | 超出后行动 |
|----------|----------|----------|----------|
| TypeScript / React | **500 行** | **800 行** | 软告警：PR 评论提示拆分；硬阻断：CI 失败，必须先拆分或加 ADR 说明 |
| Rust 源文件 | **800 行** | **1200 行** | 同上 |
| 测试文件 | 600 行 | 1000 行 | 超过应按场景分组为多个文件 |
| 类型定义文件 | 无限制 | 无限制 | 类型集中声明有利于可读性 |

> **v1.1 强化**：800 行硬阻断已写进 `apps/desktop/scripts/check-file-length.mjs`，CI 在 `lint` 阶段执行。临时豁免需在 PR 描述中说明并加 ADR。

> **Google 风格指南观点**："没有最大文件长度。如果文件感觉太大，通常是因为它做了太多事，而不是因为它太长。" —— v1.1 在遵循此原则的同时，**用 CI 阈值防止「渐进式膨胀」**。

#### 拆分决策流程

当怀疑一个文件/函数过大时，按以下顺序判断：

1. **它做了几件事？** 如果能拆出两个不相关的动词（如「渲染消息列表」和「发送消息」），则拆分
2. **是否有独立变化理由？** 如果 A 功能的修改不应影响 B 功能，则它们应在不同文件
3. **测试是否困难？** 如果一个函数的测试需要模拟 5 个不同场景，说明它做了太多事
4. **行数是否异常？** 只有在上述 3 条都不满足但行数 > 400 时，才考虑按视觉边界拆分

### 2. 函数与组件职责规范

#### 函数：只做一件事（Do One Thing）

**判断标准**（来自 Clean Code）：
- 函数应该只是执行函数名下抽象层级的一个步骤
- 如果函数中一部分代码能被提取并命名为一个有意义的函数名，那它就应该被提取

```typescript
// ❌ Bad: 一个函数既验证输入、又格式化数据、又调用 API、又处理错误
async function handleSubmit(formData: FormData) {
  if (!formData.text.trim()) return;           // 验证
  const sanitized = formData.text.trim();      // 格式化
  const payload = { text: sanitized, ts: Date.now() };  // 组装
  try {
    const res = await fetch('/api/send', {     // API 调用
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(res.statusText);
    const data = await res.json();             // 解析
    updateUI(data);                            // UI 更新
  } catch (e) {
    showError(e.message);                      // 错误处理
  }
}

// ✅ Good: 每个函数只做一件事，通过命名自解释
async function handleSubmit(formData: FormData) {
  const message = validateAndCreateMessage(formData);
  if (!message) return;
  
  const result = await sendMessage(message);
  result ? updateUI(result) : showError('Send failed');
}

function validateAndCreateMessage(formData: FormData): Message | null {
  const text = formData.text.trim();
  return text ? { text, ts: Date.now() } : null;
}

async function sendMessage(message: Message): Promise<MessageResult | null> {
  try {
    const res = await apiClient.post('/api/send', message);
    return res.data;
  } catch {
    return null;
  }
}
```

#### React 组件：渲染与逻辑分离

组件只负责「描述 UI 应该长什么样」，所有「怎么做」的逻辑移至 hooks 或 services：

```typescript
// ❌ Bad: 组件包含数据获取、状态管理、业务逻辑
export const SessionPanel = () => {
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  
  useEffect(() => {
    fetchMessages().then(setMessages);
  }, []);
  
  const handleSend = async (text: string) => {
    setIsLoading(true);
    try {
      const msg = await sendToServer(text);
      setMessages(prev => [...prev, msg]);
    } finally {
      setIsLoading(false);
    }
  };
  
  return <div>{/* JSX */}</div>;
};

// ✅ Good: 组件只负责渲染组合，逻辑交给 hook
export const SessionPanel = () => {
  const { messages, sendMessage, isLoading } = useSession();
  
  return (
    <div>
      <MessageList messages={messages} />
      <MessageInput onSend={sendMessage} disabled={isLoading} />
    </div>
  );
};
```

#### Rust 函数：early return + 纯函数提取

```rust
// ❌ Bad: 嵌套过深，一个函数处理多个步骤
pub async fn process_agent_request(req: Request) -> Result<Response, Error> {
    if let Some(agent_id) = req.agent_id {
        if let Some(agent) = registry.find(&agent_id).await {
            if agent.status == Status::Running {
                match execute(&agent, req.payload).await {
                    Ok(result) => {
                        if result.needs_follow_up {
                            // ... 20 行后续处理
                        } else {
                            Ok(Response::success(result))
                        }
                    }
                    Err(e) => Err(Error::ExecutionFailed(e)),
                }
            } else {
                Err(Error::AgentNotRunning)
            }
        } else {
            Err(Error::AgentNotFound)
        }
    } else {
        Err(Error::MissingAgentId)
    }
}

// ✅ Good: 每个函数一个职责，提前返回，复杂逻辑提取为纯函数
pub async fn process_agent_request(req: Request) -> Result<Response, Error> {
    let agent_id = req.agent_id.ok_or(Error::MissingAgentId)?;
    let agent = registry.find(&agent_id).await.ok_or(Error::AgentNotFound)?;
    
    ensure_agent_running(&agent)?;
    
    let result = execute(&agent, req.payload).await
        .map_err(Error::ExecutionFailed)?;
    
    handle_result(result)
}

fn ensure_agent_running(agent: &Agent) -> Result<(), Error> {
    if agent.status != Status::Running {
        return Err(Error::AgentNotRunning);
    }
    Ok(())
}

fn handle_result(result: ExecutionResult) -> Result<Response, Error> {
    if result.needs_follow_up {
        return Ok(Response::follow_up(result));
    }
    Ok(Response::success(result))
}
```

### 3. 模块化架构规范

#### 3.1 目录结构：按功能域组织（Feature-Based）

**禁止**按文件类型平铺（如 `src/components/` 下堆积 50+ 文件）。所有代码必须按功能域组织：

```
packages/web/src/
├── features/                    # 功能域（核心组织单元）
│   ├── session/                 # 会话功能
│   │   ├── components/          # 该功能专用组件
│   │   ├── hooks/               # 该功能专用 hooks
│   │   ├── services/            # 该功能专用服务
│   │   ├── types.ts             # 该功能类型定义
│   │   └── index.ts             # 公共 API 导出（禁止内部实现泄露）
│   ├── avatar/                  # 形象功能
│   │   ├── components/
│   │   ├── hooks/
│   │   ├── services/
│   │   └── index.ts
│   ├── voice/                   # 语音功能
│   ├── settings/                # 设置功能
│   └── marketplace/             # 市场功能
├── shared/                      # 跨功能共享层
│   ├── components/              # 通用 UI（Button, Modal, Input, Tooltip）
│   ├── hooks/                   # 通用 hooks（useDebounce, useLocalStorage）
│   ├── utils/                   # 纯工具函数（formatDate, generateId）
│   ├── types/                   # 全局共享类型
│   └── constants.ts             # 全局常量
├── app/                         # 应用壳层
│   ├── App.tsx                  # 根组件
│   ├── providers.tsx            # Context/Provider 组合
│   ├── router.tsx               # 路由定义
│   └── layout.tsx               # 根布局
└── main.tsx                     # 入口
```

#### 3.2 依赖方向规则（不可违反）

```
shared/ ──► features/ ──► app/
   ↑           ↑
 可被依赖    可依赖 shared
 不可依赖    不可依赖 app 或其他 feature
 任何层       跨 feature 通信通过 shared 事件总线
```

**违规示例**：
```typescript
// ❌ 致命错误：session 直接依赖 avatar 的内部实现
import { useVRMModel } from '../../avatar/hooks/useVRMModel';

// ✅ 正确：通过 shared 事件总线通信
import { useEventBus } from '@clawdao/shared';
```

#### 3.3 接口隔离原则

组件/函数只接收它们真正需要的数据：

```typescript
// ❌ Bad: 接收整个对象但只用两个字段
function AgentCard({ agent }: { agent: AgentInstance }) {
  return <div>{agent.config.displayName} - {agent.status}</div>;
}

// ✅ Good: 只接收需要的字段，提高可测试性和复用性
interface AgentCardProps {
  displayName: string;
  status: AgentStatus;
  onStart: () => void;
  onStop: () => void;
}
```

#### 3.4 显式依赖原则

禁止隐式全局依赖。所有外部依赖必须在文件顶部显式导入：

```typescript
// ❌ Bad: 隐式依赖全局变量
function sendToBus(msg: Message) {
  return window.__clawdao_bus__.send(msg);
}

// ✅ Good: 显式依赖注入
function sendToBus(msg: Message, bus: EventBus) {
  return bus.send(msg);
}
```

### 4. Rust 后端模块化规范

#### 4.1 模块拆分标准

Rust 文件达到 400 行时必须拆分。按领域而非按类型组织：

```rust
// ❌ Bad: commands.rs 567 行包含所有 IPC 命令
// ✅ Good: 按领域拆分
src/
├── main.rs                 # 入口（< 50 行）
├── lib.rs                  # 插件初始化（< 100 行）
├── commands/
│   ├── mod.rs              # 命令注册和公共错误处理
│   ├── agent.rs            # Agent 管理命令 (~100 行)
│   ├── bus.rs              # Bus 路由命令 (~80 行)
│   ├── database.rs         # DB CRUD 命令 (~120 行)
│   ├── system.rs           # 系统命令 (~80 行)
│   └── voice.rs            # 语音命令 (~60 行)
├── services/
│   ├── mod.rs
│   ├── window_manager.rs   # 窗口管理
│   ├── tray.rs             # 系统托盘
│   └── updater.rs          # 自动更新
└── models/
    ├── agent.rs            # Agent 数据结构
    ├── session.rs          # Session 数据结构
    └── message.rs          # Message 数据结构
```

#### 4.2 Rust 代码质量

```rust
// 最大 60 行，使用 early return 减少嵌套
pub async fn spawn_agent(
    config: AgentConfig,
    state: AppState,
) -> Result<AgentInstance, AgentError> {
    if !validate_config(&config) {
        return Err(AgentError::InvalidConfig);
    }
    
    let port = state.port_allocator.allocate().await?;
    let mut process = start_process(&config, port).await?;
    
    match wait_for_health(port, HEALTH_TIMEOUT).await {
        Ok(_) => {
            let instance = AgentInstance::new(config, process, port);
            state.registry.insert(instance.clone()).await?;
            Ok(instance)
        }
        Err(e) => {
            let _ = process.kill().await;
            state.port_allocator.release(port).await?;
            Err(AgentError::StartupFailed(e.to_string()))
        }
    }
}
```

### 5. 测试规范

> v1.1 强化：测试覆盖率纳入 CI 硬阻断。详见 §11「重构前测试」。

| 层级 | 覆盖要求 | 文件位置 | 工具 |
|------|----------|----------|------|
| **单元测试** | 所有纯函数、utils、hooks 必须有测试 | 与被测文件同目录：`*.test.ts` | Vitest |
| **组件测试** | 复杂组件（>50 行 JSX）必须有交互测试 | 同目录：`*.test.tsx` | Testing Library |
| **集成测试** | Adapter、Bus、Store 必须有集成测试 | `__tests__/integration/*.test.ts` | Vitest |
| **E2E 测试** | 核心用户流程必须有 E2E | `e2e/*.spec.ts` | Playwright |
| **Rust 单元测试** | 所有 `pub fn` 必须有 `#[cfg(test)]` 单测 | 与被测文件同目录：`mod tests` | `cargo test` |
| **Rust 集成测试** | Bus / DB / Runtime 必须有集成测试 | `src-tauri/tests/*.rs` | `cargo test` |

**覆盖率阈值（v1.1 硬指标）**：

| 模块 | 单元 | 行覆盖 | 备注 |
|------|------|--------|------|
| `core/*` | ≥ 80% | ≥ 70% | 阻断合并 |
| `services/adapters/*` | ≥ 70% | ≥ 60% | 阻断合并 |
| `services/*` | ≥ 60% | ≥ 50% | 软告警 |
| `components/**/*` | ≥ 50% | ≥ 40% | 软告警 |

**测试文件位置示例**：
```
features/session/
├── components/
│   ├── MessageList.tsx
│   └── MessageList.test.tsx       # 同目录，紧邻被测文件
├── hooks/
│   ├── useSession.ts
│   └── useSession.test.ts
└── __tests__/
    └── integration/
        └── session-bus.test.ts    # 集成测试
```

### 6. 文档与注释规范

| 层级 | 要求 |
|------|------|
| **模块文件** | 每个模块文件顶部必须有 JSDoc 说明用途和边界 |
| **公共 API** | 所有 `export` 的函数/组件/类型必须有 JSDoc（参数、返回值、示例） |
| **复杂逻辑** | 解释「为什么」而非「做什么」；算法或业务规则必须注释 |
| **Feature README** | 每个 `features/*/README.md` 说明功能边界、公共 API、依赖关系 |
| **ADR** | 架构决策必须写入 `docs/adr/` |

```typescript
/**
 * 会话状态管理 Hook
 * 
 * 负责管理当前会话的消息列表、发送状态和加载状态。
 * 不处理持久化——持久化由上层 `useSessionPersistence` 处理。
 * 
 * @example
 * const { messages, sendMessage, isLoading } = useSession(sessionId);
 */
export function useSession(sessionId: string): UseSessionReturn {
  // ...
}
```

### 7. 命名与类型规范

| 类别 | 规范 | 示例 |
|------|------|------|
| 文件/目录 | kebab-case | `use-session.ts`, `message-list.tsx` |
| React 组件 | PascalCase | `MessageList`, `AgentCard` |
| Hooks | camelCase, `use*` 前缀 | `useSession`, `useAgentRuntime` |
| 函数 | camelCase, 动词开头 | `sendMessage`, `formatDate` |
| 类型/接口 | PascalCase | `AgentConfig`, `MessageType` |
| 常量 | SCREAMING_SNAKE_CASE | `MAX_RETRY_COUNT`, `DEFAULT_TIMEOUT` |
| 布尔变量 | `is*` / `has*` / `should*` | `isLoading`, `hasError` |
| 事件处理 | `handle*` / `on*` | `handleSend`, `onMessageDelete` |

**类型严格性**：
- 禁止 `any`（除与外部库交互的临时桥接）
- 禁止 `as` 类型断言（使用类型守卫替代）
- 函数返回值必须显式声明
- 数组/对象使用 `readonly` / `ReadonlyArray`  wherever applicable

### 7.1 TypeScript 编译选项与代码组织约定

> ⭐ **2026-11-17 从 `AGENTS.md` 并入**（`AGENTS.md` 那份副本与本节漂移过 ⇒ 已删除，保留此份为唯一真值）。

#### TypeScript 编译选项

### TypeScript

- **Strict mode**: All packages use `strict: true` in tsconfig
- **No unused variables**: `noUnusedLocals: true`, `noUnusedParameters: true`
- **ES Modules**: Use `type: "module"` and `.js` extensions in imports for ESM compatibility
- **Target**: ES2022 for modern JavaScript features

#### Imports


```typescript
// Group imports: external → internal → relative
import { useEffect, useState } from 'react';
import type { AgentAdapter, AgentInstance } from '@clawdao/shared-types';
import { generateId } from '@clawdao/shared-utils';

// Use type-only imports for types
import type { AgentConfig } from './types';

// Use workspace references for shared packages
import { AgentAdapter, Task } from '@clawdao/shared-types';
import { isPortAvailable } from '@clawdao/shared-utils';
```

#### Error Handling


```typescript
// Use typed errors with descriptive messages
export class AgentRuntimeError extends Error {
  constructor(
    message: string,
    public agentId: string,
    public cause?: Error
  ) {
    super(message);
    this.name = 'AgentRuntimeError';
  }
}

// Async functions: always handle errors explicitly
async function startAgent(config: AgentConfig): Promise<AgentInstance> {
  try {
    const instance = await runtime.spawn(config);
    return instance;
  } catch (error) {
    console.error('[AgentRuntime] Failed to start:', error);
    throw new AgentRuntimeError('Failed to start agent', config.id, error as Error);
  }
}
```

#### Backend Patterns


```typescript
// Factory functions for creating adapters
export const createOpenCodeAdapter = (): AgentAdapter => {
  return new OpenCodeAdapter();
};

// Repository pattern for data access
export const createAgentRegistry = (): AgentRegistry => {
  return {
    findById: async (id: string) => { /* ... */ },
    findAll: async () => { /* ... */ },
  };
};
```


### 8. 代码审查清单（PR 必填）

提交 PR 前，作者必须自检以下项目：

- [ ] **功能原子性**：没有文件包含超过 2 个核心功能？
- [ ] **单一职责**：每个函数/组件只做一件事（函数名能否完整描述其行为）？
- [ ] **重复代码**：没有可提取的重复逻辑？
- [ ] **错误处理**：所有 async 操作有 try/catch，所有错误路径有处理？
- [ ] **测试覆盖**：新增代码有对应测试，所有测试通过？
- [ ] **类型安全**：没有 `any`，没有隐式 `unknown`？
- [ ] **依赖方向**：没有违反 `shared → features → app` 依赖规则？
- [ ] **文档**：公共 API 有 JSDoc，复杂逻辑有注释？
- [ ] **性能**：没有不必要的重渲染（React.memo/useMemo 合理使用）？
- [ ] **安全**：没有直接拼接命令字符串，用户输入有校验？
- [ ] **多平台兼容性（AGENTS.md §Multi-Platform Impact Analysis）**：改动落在「多平台影响面」代码范围时，PR 描述必须附「影响面分析」表（4 列：平台 / 调用路径 / 验证方式 / 行为变化），pre-existing 失败必须单独标注。本机不在的平台必须做静态分析 + grep 调用点；行为差异必须由该平台 reviewer 复测。

### 9. 规范执行机制

> v1.1 强化：以下机制均已纳入 CI。

| 机制 | 说明 | v1.1 强化 |
|------|------|----------|
| **Code Review** | PR 审查必须检查功能职责边界、重复代码、错误完整性 | 2 名 reviewer，必须包含一个非作者审查者 |
| **ESLint 规则** | 配置复杂度规则（`complexity`、`max-depth`）而非行数规则 | `max-lines-per-file` 软告警 500 / 硬阻断 800 |
| **文件长度检查** | `apps/desktop/scripts/check-file-length.mjs` | **CI 硬阻断**：TS > 800 / Rust > 1200 必失败 |
| **测试覆盖率** | `vitest --coverage` + `cargo tarpaulin` | **core / adapters 模块覆盖率卡硬指标** |
| **架构审计** | 每个 Sprint 末必做 5 维度审计 | 见 §12 |
| **ADR** | 架构决策必须写入 `docs/adr/` | 任何豁免/特例必须先有 ADR |


### 9.10 避免重复功能开发（DRY for Features）

> 功能层面的 DRY（Don't Repeat Yourself）：名称不同但本质相同的功能，必须合并为统一模块。

#### 判定标准

在引入新功能或参考第三方项目时，必须自检以下问题：

1. **是否已有类似功能？** 检索现有代码库，确认没有功能语义重叠的模块
2. **名称不同但本质相同？** 如「语音合成」「TTS」「Text-to-Speech」「声音生成」应统一为同一模块
3. **场景不同但底层相同？** 如「游戏直播」和「商业直播」底层都依赖 TTS + 形象渲染，应共用底层、分离上层
4. **是扩展还是复制？** 新功能应该是现有模块的能力扩展，而非独立复制

#### 融合决策流程

```
发现潜在新功能
    │
    ▼
已有类似功能？ ──否──► 作为新模块开发
    │是
    ▼
本质相同？ ──否──► 评估是否共用底层能力
    │是                          │
    ▼                            ▼
合并到现有模块              共用底层 + 分离上层
（统一名称、统一 API）      （如：共用 TTS 引擎，
                            分离游戏直播/商业直播 UI）
```

#### 命名统一要求

每个功能域必须有且只有一个 canonical 名称，禁止同一功能多个名称并存：

| Canonical 名称 | 禁止的别名 |
|----------------|-----------|
| `voice-synthesis` / `tts` | `sound-generate`, `speech-output`, `voice-make` |
| `speech-recognition` / `stt` | `sound-asr`, `audio-transcribe`, `hearing` |
| `avatar-renderer` | `live2d-stage`, `vrm-viewer`, `character-display` |
| `knowledge-base` | `memory-store`, `doc-retrieval`, `rag-system` |
| `digital-human-live` | `vtuber-stream`, `avatar-broadcast`, `live-streaming` |

#### 代码审查清单（补充）

- [ ] 新功能是否与现有功能语义重叠？
- [ ] 是否有多个名称描述同一功能？
- [ ] 新功能是扩展现有模块，还是独立复制？
- [ ] 场景不同时，是否评估了底层能力共用？

---

## 10. 单一机制原则（强化）

> **v1.1 新增**。本节是 v2.11 审计的产物。审计发现项目多处严重违反此原则（3 套调度系统、N+1 Bus 连接、Provider 注入分散、MCP 空壳），因此升级为**强制规范**。

### 10.1 原则陈述

**任何一种机制（机制 = 数据结构 + 生命周期 + 行为契约）在整个代码库中只能有 1 个真实实现位置。**

- ❌ **禁止**：同一个机制在 N 个位置被独立实现（如 3 套调度系统、3 处 WebSocket 重连）
- ❌ **禁止**：核心机制被绕过的「副本」存在（如 OpenClaw 写文件、OpenCode 不写 → 数据源分散）
- ✅ **要求**：抽出抽象接口 + 唯一实现 + 多 adapter 调用

### 10.2 「同一机制」的判定标准

满足以下**任一条件**即为「同一机制」：

1. **同一份数据有多个存储位置**（如 `scheduled_tasks` 既在 Rust DB 也在 localStorage）
2. **同一个事件有多个订阅者会做出相同动作**（如多个 Adapter 各自实现 Bus 重连）
3. **同一类操作被多个模块各自封装**（如 WebSocket 连接管理在 5 个文件中各写一遍）
4. **同一个状态机被多处复制**（如 taskQueue / taskCenter / taskRunner 三套）
5. **同一个外部依赖被多次包装**（如 invoke 130 处直接调用 + wrapper 没用）

### 10.3 决策流程

```
发现潜在机制重复
    │
    ▼
是否「同一机制」？ ──否──► 允许多实现（如不同 Provider 的不同校验逻辑）
    │是
    ▼
是否存在合理差异？ ──是──► 评估「差异是核心还是边缘」
    │否                          │是          │否
    │                            ▼            ▼
    ▼                        抽抽象接口     立即合并
强行合并 ◄────────────────────保留差异
（统一为 1 个）              + 共享主体
```

### 10.4 命名统一要求（继承自 §9.10）

每个机制必须有且只有一个 canonical 名称，禁止同一机制多个名称并存：

| Canonical 名称 | 禁止的别名 |
|----------------|-----------|
| `scheduler` | `task-queue`, `cron-runner`, `scheduled-task-manager` |
| `bus` | `event-bus`, `message-router`, `agent-bus` |
| `provider-sync` | `model-injection`, `config-writer`, `agent-config-bridge` |
| `capability` | `skill`, `tool`, `feature`, `mcp-tool`（统一为 `capability`，下分 kind） |
| `adapter` | `agent-bridge`, `agent-wrapper`, `agent-connector` |

### 10.5 与审计的对应

### 10.6 v1.0.10 例外条款（MiniMax-MCP 集成）

> **经 ADR-018 授权的例外**，仅适用于 v1.0.10 MiniMax-MCP 集成场景。

#### 10.6.1 MCP 传输类型放宽

v1.0.10 起，MCP 配置支持 **stdio / SSE / HTTP Streamable** 三种传输类型，由用户在新建/编辑 MCP 表单中自行选择。原 v1.0.5「默认仅 HTTP MCP」约束被本例外条款覆盖。

#### 10.6.2 root document 修改授权

v1.0.10 起，**经 ADR 授权**可对 root document（AGENTS.md / coding-standards.md）添加「例外条款 / 增补段落」，不允许结构性重写或语义变更。STRATEGY.md / entity-naming-dictionary.md 仍然冻结（修改即阶段切换）。

#### 10.6.3 单一机制原则保持

例外条款不豁免 §10 单一机制原则。MiniMax-MCP 集成涉及的所有机制（MCP 配置表单、能力下拉、调用语法解析）仍然必须保持单一真实实现位置。

#### 10.6.4 引用

- ADR-018：[docs/adr/018-minimax-mcp-stdout-relaxation.md](adr/018-minimax-mcp-stdout-relaxation.md)
- 子计划：历史计划文档（`docs/plans/`）不在本仓库，规范条文以本节为准

### 10.5 与审计的对应

v2.11 审计识别的 6 个 P0「重复功能」问题，均按本原则收敛：

| 问题 | 收敛方案 |
|------|----------|
| 3 套调度系统 | 保留 `taskCenter` + Rust `ScheduledTaskScheduler`，删除其余 2 套 |
| Bus N+1 连接 | 保留 Rust `airi_bus.rs` 单一连接，删除 Adapter 内部 WebSocket |
| Provider 注入分散 | 抽 `AgentConfigManager` 接口，OpenClaw / OpenCode 分别实现 |
| MCP 空壳 | 二选一：完整实现 / 移除 / 仅 HTTP |
| 任务取消两套 | 保留 Rust `cancel_tokens`，删除 `taskCancellationRegistry.ts` |
| Org / OrgEditor 双 slice | 评估合并（待 P2 决策） |

### 10.7 模块总线职责边界（ADR-034 衍生）

**总线 ≠ 事件总线**。模块总线 (`DaoModuleBus`) 只承担两类跨进程事件：

1. **模块发现**：`module:announced` / `module:de-announced` / `registry:modules:sync`
2. **IM sidecar 出口**：`output:gen-ai:chat:message`（企微 / 钉钉 / 飞书 入口聚合到 Rust `im_gateway` → 转发 LLM 回复）

其它事件一律走下列更便宜的路径：

| 场景 | 正确路径 |
|------|----------|
| 同一渲染进程内状态变更 | Redux `dispatch(action)` |
| Tauri 跨进程单向通知 | `app.emit("xxx", payload)`（如 `dreaming:progress`） |
| 适配器 ↔ SessionPanel 工具调用 | Plan 25 统一入口 `emitToolCallEvent` → Redux `pushToolCall` / `pushToolResult` |
| 调度任务状态 | 任务队列 Redux slice |
| 语音输入 | `StageVoiceContext` → chat session |

**三问检验**（新增 bus 事件前必答三问）：

1. 是否跨进程？
2. 是否不能用 `Tauri invoke/emit/listen`？
3. 是否不能在渲染进程内 Redux 处理？

三问全 "否" → **不上总线**。全 "是" → 走总线。任何 "不确定" → 先在 ADR 走一遍评估。

**反例**（ADR-034 Stage 3 已清理）：

- `output:clawdao:tool-call` — 工具调用，渲染进程内 Redux dispatch 即可
- `transport:connection:heartbeat` — 仅健康检查，渲染进程 `get_health` IPC 已足够
- `error` / `complete` / `status:change` — 仅 console.log，无 React/Redux 消费方
- `org:chat:message` — 组织消息本就走 Redux `teamRuntime.slice`，总线是冗余路径
- `input:text:voice` / `input:voice` — 语音上下文已直接接入 chat session

#### 引用

- ADR-034：[docs/adr/034-airi-bus-bounded-responsibility.md](adr/034-airi-bus-bounded-responsibility.md)
- ADR-020：[docs/adr/020-frontend-direct-bus-airi.md](adr/020-frontend-direct-bus-airi.md)（前端直连总线，已被 ADR-034 收敛）

---

## 11. 重构前测试（强化）

> **v1.1 新增**。「先写测试再重构」是 v2.11 阶段 0 的核心要求。

### 11.1 原则陈述

**任何模块被结构性改动（拆分文件 / 合并模块 / 改接口 / 替换实现）之前，必须先有覆盖其行为的测试。**

- ❌ **禁止**：在没有测试保护的情况下做「纯重构」
- ❌ **禁止**：以「重构后会有测试」为由跳过测试
- ✅ **要求**：测试 → 重构 → 测试通过 = 安全重构的最小循环

### 11.2 「覆盖其行为」的最低要求

| 改动类型 | 最低测试要求 |
|----------|------------|
| 文件物理拆分（不改逻辑） | 现有测试全部通过 + 拆分后文件 import 路径测试 |
| 模块合并 | 合并前各模块测试 + 合并后集成测试 |
| 接口替换 | 新接口的契约测试 + 旧接口的回归测试 |
| 实现替换（如 WS 连接库） | 行为等价性测试（同样的输入 → 同样的输出） |
| 业务逻辑修改 | 单元 + 集成 + E2E 三层覆盖 |
| 性能优化 | 现有测试通过 + 性能基准测试 |

### 11.3 重构流程（强制）

```
1. 现状梳理
   - 列出待重构文件 / 模块的所有公开行为
   - 列出当前的测试覆盖情况
   - 列出上下游依赖

2. 补测（若无）
   - 单元测试：纯函数 / 工具
   - 集成测试：跨模块交互
   - 端到端测试：关键用户路径

3. 基线确认
   - 全部测试通过
   - 覆盖率报告作为基线快照

4. 执行重构（每步可回退）
   - 物理拆分 / 合并
   - 行为不变，仅结构调整

5. 验证
   - 全部测试通过（与基线对比）
   - 覆盖率不下降
   - 行为不变（手动 + 自动化）

6. 提交
   - 一类重构 = 一个 commit
   - commit message 引用审计 / 计划文档
```

### 11.4 v2.11 阶段 0 的 9 个 P0 模块

模块清单以本节为准（历史审计 / 重构计划文档不在本仓库）。

**Rust 端**：`airi_bus.rs` / `core/bus.rs` / `database.rs` / `agent_runtime.rs`
**前端**：`moduleBus.ts` / `adapters/base.ts` / `agentRuntime.ts` / `modelCatalog.ts` / `sessionSlice.ts` / `employee.slice.ts`

---

## 12. 审计与重构规范（强化）

> **v1.1 新增**。v2.11 是项目首次系统化审计，建立了「**Sprint 末必审、审计必落地、落地必测试**」的闭环。

### 12.1 审计频次与触发

| 触发条件 | 审计范围 | 产出 |
|----------|----------|------|
| 每个 Sprint 末 | 5 维度全量 | 审计报告 + 修复计划 |
| 主版本发布前（v{X}.0.0） | 5 维度全量 + 性能 | 完整审计 |
| 任一文件超 1000 行 | 单文件深度审计 | 拆分计划 |
| 新模块引入前 | 架构影响评估 | ADR |
| 用户反馈「机制混乱」 | 重复功能专项 | 收敛计划 |

### 12.2 审计 5 维度（标准模板）

| 维度 | 关键问题 | 输出指标 |
|------|----------|----------|
| **1. 内核与插件机制** | 核心定位是否跑偏？插件机制是否断裂？扩展体系是否清晰？ | bug 数 / 机制断点数 |
| **2. 重复功能** | 同一机制被多处实现？同一数据多源？ | 重复实现点数 / 严重程度 |
| **3. 重复代码** | 同一模式 3+ 次出现？是否值得抽取？ | 重复行数 / 抽取 ROI |
| **4. 超长文件** | 文件 ≥ 800 行？拆分价值？ | 文件清单 / 拆分难度 |
| **5. 测试覆盖** | 关键模块有测试？覆盖率？P0 缺测模块？ | 覆盖率 / P0 缺测清单 |

### 12.3 审计产出文档结构

```
docs/plans/v{N+1}-{feature}/
├── {date}-001-{audit-topic}-plan.md       # 主计划（6 阶段）
├── audit-findings.md                       # 完整调研（含 file:line 证据）
├── test-baseline.md                        # 测试子计划（可选）
└── ADR-XXX-{决策}.md                       # 关键架构决策
```

### 12.4 审计与重构的优先级原则

> 来自 v2.11 经验。

1. **P0 > P1 > P2**：先解决机制性 bug，再做架构重构，最后做优化
2. **先安全后重构**：先补测，再动手
3. **渐进式**：一次只动一个领域，避免大面积并行修改
4. **兼容回退**：收敛过程中保留旧路径开关，确认稳定后再删
5. **一处实现**：任何机制只能有一个真实实现位置（§10）

### 12.5 用户补充约束（2026-06-06）

| 约束 | 适用范围 |
|------|----------|
| **UI 已基本完整** | v2.11+ 不再增加 UI 范围工作 |
| **安全沙箱** | 独立模块，后期可加，**不影响 v2.11 重构** |
| **自动更新** | 独立模块，后期可加，**不强制依赖 v2.11 收敛** |
| **业务模块归属** | docker / ffmpeg / virtual_camera / remote_proxy / im_gateway 在 v2.11 期间不强制物理移出，逻辑分组标注即可 |

---

> **本文档与 `AGENTS.md` 共同构成 ClawDao 项目的开发规范。每次重大规范调整时，应同步更新两者。**
> **v1.1 强化完成时间：2026-06-06。配套审计与重构计划为历史文档，不在本仓库，规范条文以本文为准。**


---

## A4. 员工自演化 attemptState 引擎（v1.0.24 A4）

> **v1.1.1 新增**。本节是 A4 attemptState 引擎的**强制规范**，所有 v1.0.24+ 涉及员工自演化的代码**必须**遵守。

### A4.1 原则陈述

**员工自演化（A4）= attempt → checkpoint → user review → promotion 四步流程。** 每个 attempt 必须落 SQLite（durable writeback），保证 `kill -9` 之后能从 WAL 恢复。

- ❌ **禁止**：把 attempt 数据存在 localStorage / 内存 / 临时文件
- ❌ **禁止**：跳过 review 步骤直接修改 EmployeeRecord
- ❌ **禁止**：引入并行执行或 promotion 状态机（AGENTS guardrails）
- ✅ **要求**：每个 attempt 写 SQLite + 同步 attempt_events 表
- ✅ **要求**：3 档 promotionTier 严格对齐 requiredApprovalMode

### A4.2 4 步流程的强制约束

```
[1] attempt 生成
    - LLM / 用户行为触发
    - 写 attempt_states 表（status='pending'）
    - event seq++ 写 attempt_events
    - 计算 promotion_tier（micro / minor / major）
    - 计算 required_approval_mode（与 tier 严格对齐）

[2] checkpoint
    - 写 promotion_records 表（promotion_state='pending'）
    - 终态保护：attempt 已是 'succeeded' / 'failed' / 'rolled_back' 则跳过

[3] user review
    - micro: auto review（不弹通知）
    - minor: 老板页 review（弹 UI）
    - major: admin_only review（需要 owner_id 二次验证）
    - 用户 approve / reject → 写 promotion_records（promotion_state + reviewer_id + reviewed_at）

[4] promotion 应用
    - approved → 实际修改 EmployeeRecord + 写 audit log
    - rejected → 写 attempt_events 标记 not_promoted
    - rolled_back → 任何时刻可回滚（v1.0.24 UI 留接口到 v1.1+）
```

### A4.3 promotionTier 三档对齐表

| promotionTier | requiredApprovalMode | UI 行为 | 典型场景 |
|---|---|---|---|
| `micro` | `auto` | 不弹通知，自动 review | persona 微调（语气、emoji 使用频率） |
| `minor` | `user_confirm` | 弹老板页 review 面板 | prompt 更新、tool 启用/禁用 |
| `major` | `admin_only` | owner_id 二次验证 + audit log | 长期记忆导入、知识图谱节点添加 |

**禁止**任意一对 tier / mode 组合（如 `micro` + `admin_only`）。

### A4.4 终态保护

- `approved` / `rejected` / `rolled_back` 之后，**拒绝迟到更新**（CI 阻断）：
  - 同一 attempt_id 不能再次创建 promotion_records
  - attempt_event seq 不能小于已有 seq
  - artifact 不能重复创建
- worker dispatch 前**重新读取 task 状态**，已终态则跳过（race condition 防护）

### A4.5 测试要求（§11 重构前测试的应用）

| 测试类型 | 最低要求 |
|---|---|
| **durability** | `kill -9` 之后能从 WAL 恢复 attempt + promotion 数据 |
| **alignment** | promotionTier × requiredApprovalMode 9 个组合全部测过 |
| **terminal** | 终态后 5 种迟到更新场景全部拒绝 |
| **rollback** | rollback 命令幂等（同一 attempt 多次 rollback 不报错） |
| **audit** | attempt + promotion + audit log 三表数据一致 |

### A4.6 引用

- 计划：v1.0.24 阶段计划（历史文档，不在本仓库；规范条文以本节为准）
- 实体字典：[docs/conventions/entity-naming-dictionary.md §3.51](conventions/entity-naming-dictionary.md)
- AGENTS guardrails：[AGENTS.md §Stateful Auto-Evolution Guardrails](../AGENTS.md)
- ADR-020（A4 attemptState 引擎架构，v1.0.24 落地时创建）

---

### A4.7 核心实体速查（2026-11-17 从 `AGENTS.md` 并入）

### 3 个核心实体

详见 [`docs/conventions/entity-naming-dictionary.md`](conventions/entity-naming-dictionary.md)：
- **3.51 attemptState**：4 步流程 `attempt → checkpoint → user review → promotion`
- **3.51.1 promotionTier**：`micro` / `minor` / `major`
- **3.51.2 promotionState**：`pending` / `approved` / `rejected` / `rolled_back`
- **3.51.3 requiredApprovalMode**：`auto` / `user_confirm` / `admin_only`

## B2. LiveAct 真实视频输出（v1.0.25 B2）

> **v1.1.1 新增**。本节是 B2 真实视频输出的**强制规范**，所有 v1.0.25+ 涉及数字人舞台渲染的代码**必须**遵守。

> **2026-08-13 更新（ADR-028）**：B2 实现改归属 clawdao-live-studio。本节中对 ClawDao 侧仍有效的约束：不内嵌 Python / PyTorch、B2 不可达时显示引导页（不回退 VRM/Live2D）。「gRPC client 接口对齐 CyberVerse」条款不再强制（HTTP 起步）；liveact client / 渲染 / Dockerfile 的实现规范移到 live-studio 仓。

### B2.1 原则陈述

**B2 = 真实视频输出，由远程 `liveact-server`（用户自托管 Docker）提供。** ClawDao 端**不嵌 Python / 不嵌 PyTorch / 不嵌任何 AI 推理框架**。

- ❌ **禁止**：在 ClawDao 进程内嵌 Python 解释器
- ❌ **禁止**：在 ClawDao 进程内嵌 LiveAct / FlashHead / LivePortrait 任何 PyTorch 模型
- ❌ **禁止**：在 ClawDao 打包时塞 PyTorch wheels（违反 §10 单一机制）
- ✅ **要求**：`liveact-server` 走 Docker 容器，用户自己跑
- ✅ **要求**：ClawDao 端通过 gRPC / HTTP 调远程服务
- ✅ **要求**：gRPC client 接口对齐 CyberVerse `AvatarService`（参考 [proto/avatar.proto](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto)）

### B2.2 客户机 GPU 要求

| GPU 类型 | 最低要求 | LiveAct 是否可跑 |
|---|---|---|
| NVIDIA CUDA | ≥ 8GB VRAM | ✅ |
| Apple Silicon | M1 / M2 / M3 / M4 | ✅（PyTorch MPS 后端） |
| 集成显卡 / 无 GPU | — | ❌（B2 不可用） |

**B2 不可用时**（v1.0.27 之后）：
- StagePanel 显示「未配置 liveact-server」引导页
- 跳转设置页让用户配置 `LIVEACT_SERVER_URL`
- **不回退到 VRM/Live2D**（§10 单一机制）

### B2.3 gRPC client 接口对齐

ClawDao 端 Rust gRPC client 必须实现以下 4 个方法：

```rust
// apps/desktop/src-tauri/src/services/liveact_client.rs
trait LiveActClient {
    async fn set_avatar(&self, image_data: Vec<u8>, format: &str) -> Result<SetAvatarResponse, LiveActError>;
    async fn generate_stream(&self, audio_chunks: impl Stream<Item = AudioChunk>) -> Result<impl Stream<Item = VideoChunk>, LiveActError>;
    async fn reset(&self) -> Result<(), LiveActError>;
    async fn get_info(&self) -> Result<AvatarInfo, LiveActError>;
}
```

对齐 CyberVerse `AvatarService`（详见 CyberVerse `proto/avatar.proto`）。**禁止**自定义接口（避免 v1.1+ 跨项目互操作成本）。

### B2.4 lipSync 抽象复用

- `packages/web/src/services/lipSync/` **保留**（v1.0.0 ~ v1.0.22 给 VRM 用）
- v1.0.25+ 改为：**audio → viseme 权重作为额外驱动信号送入 liveact-server**
- viseme 计算逻辑不变，**接口不变**
- v1.0.27 删除 VRM/Live2D 时，lipSync 抽象一并迁移到 B2 路径

### B2.5 跨平台部署文档

- **新文件**：`docs/extension/liveact-server-deployment.md`
- 覆盖：Docker 一行命令、Docker Compose、Kubernetes YAML（可选）、NixOS flake（可选）
- 5 分钟跑起来：单 GPU 工作站 / 云 GPU 实例
- 故障排查：连接失败 / 模型加载慢 / 显存不足

### B2.6 测试要求

| 测试类型 | 最低要求 |
|---|---|
| **client 单测** | 4 个方法全部 mock liveact-server 测试（5 个场景：连接 / SetAvatar / GenerateStream / Reset / GetInfo） |
| **photo upload** | 1MB / 5MB / 10MB 照片上传 |
| **StagePanel 渲染** | 视频流渲染 + 暂停 / 恢复 + 错误降级 |
| **GPU 检测** | 系统无 GPU 时 StagePanel 显示引导页（不回退） |
| **降级路径** | v1.0.27 后：liveact-server 不可达 → 显示引导页（不再回退到 AvatarPanel） |

### B2.7 引用

- 计划：v1.0.25 阶段计划（历史文档，不在本仓库；规范条文以本节为准）
- 实体字典：[docs/conventions/entity-naming-dictionary.md §3.48 / §3.49 / §3.50](conventions/entity-naming-dictionary.md)
- CyberVerse AvatarService proto：[proto/avatar.proto](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto)
- ADR-021（B2 真实视频输出架构，v1.0.25 落地时创建）

---

## C3. 录播 workspace（v1.0.26 C3）

> **2026-08-13 更新（ADR-028）**：C3 录播实现改归属 clawdao-live-studio。本节中对产品行为仍有效的约束：三件套格式（mp4 + srt + json）、workspace 路径约定、手动 + 自动双触发、敏感会话可禁用自动录制。「ClawDao 内 ffmpeg sidecar」实现路径废弃（合成消费 video-factory）。

> **v1.1.1 新增**。本节是 C3 录播的**强制规范**，所有 v1.0.26+ 涉及录制的代码**必须**遵守。

### C3.1 原则陈述

**C3 = 录制 B2 真实视频输出 + TTS 音频 + ASR 转写字幕，存到 workspace，可分享。** 默认走系统 workspace + 用户可配置。

- ✅ **要求**：录制输出 = mp4 + srt + json 三件套（不可缺）
- ✅ **要求**：ffmpeg 走 sidecar 进程（不引入 ffmpeg 系统依赖）
- ✅ **要求**：workspace 路径默认系统路径 + 用户可配置
- ❌ **禁止**：录制只存内存不落盘
- ❌ **禁止**：录制不带字幕（除非用户显式关闭）
- ❌ **禁止**：在 v1.0.26 阶段引入 OSS / S3 分享（v1.1+ 计划）

### C3.2 workspace 路径

| OS | 默认 workspace |
|---|---|
| macOS | `~/Movies/clawdao/recordings/` |
| Linux | `~/Movies/clawdao/recordings/`（XDG 兼容） |
| Windows | `%USERPROFILE%\\Videos\\clawdao\\recordings\\` |

**用户可配置**：settings UI 加 `recording.workspace_path` 字段。

```typescript
// packages/web/src/services/recording/workspace.ts
export interface RecordingWorkspace {
  path: string;
  isDefault: boolean;
  isWritable: boolean;
  freeSpaceBytes: number;
}
```

**目录不存在自动创建**（mkdir -p 等价）。**磁盘满检测**：> 1GB 剩余空间时停止录制并提示。

### C3.3 录制输出三件套

| 文件 | 内容 | 格式 |
|---|---|---|
| `recording.mp4` | B2 视频流（H264/VP9）+ TTS 音频（AAC） | 30fps / ~2Mbps / 128kbps audio |
| `recording.srt` | ASR 转写 + 句子时间戳 | SubRip 格式 |
| `recording.json` | session_id / employee_id / 时长 / provider 配置 / 字幕偏移 | JSON UTF-8 |

**关键约束**：
- srt 时间戳必须用 B2 视频流时间戳为基准，**不用本地时钟**（防字幕漂移）
- mp4 视频时长必须与 srt 总时长匹配（差 ≤ 100ms）
- json 必须包含 `share_link`（本地 file:// 链接）

### C3.4 录制触发

**手动按钮**（任何时候可用）：
- 老板页 "● REC" 按钮
- StagePanel "● REC" 按钮
- SessionPanel "● REC" 按钮

**自动录制**（v1.0.26 默认开启）：
- 满足 3 条件时自动开始：
  - 条件 1：用户说话 ≥ 30s
  - 条件 2：员工回复 ≥ 30s
  - 条件 3：用户没有显式 cancel
- 用户可关闭（settings UI `recording.auto_enabled = false`）

**本会话禁用**：老板页 / StagePanel 加「本会话禁用自动录制」开关。

### C3.5 ffmpeg sidecar

```typescript
// packages/web/src/services/recording/recordingService.ts
export interface RecordingConfig {
  workspacePath: string;
  fps: number;          // 30
  videoBitrate: string; // '2000k'
  audioBitrate: string; // '128k'
  format: 'mp4' | 'webm';
}
```

**关键约束**：
- ffmpeg 走 Tauri sidecar 进程（stdin 喂视频帧 + PCM，stdout 输出 mp4）
- 必须捕获 SIGCHLD + 标记当前 recording 为 corrupt（ffmpeg 崩溃恢复）
- 不引入 ffmpeg 系统依赖（不假设 macOS / Linux / Windows 已装 ffmpeg）

### C3.6 录制完成后

- 生成 `share_link`（本地 `file://` 链接，跨平台处理）
- 录播列表 UI：老板页新增 `Recordings` tab，按时间倒序列出
- 点击播放：用 system default player 打开 mp4
- 元数据：duration / size / created_at / session_id / employee_id

### C3.7 测试要求

| 测试类型 | 最低要求 |
|---|---|
| **合成单元** | 合成 30s 视频 + 音频 + 字幕（5 个场景：纯音频 / 纯视频 / 音视频同步 / 字幕嵌入 / 元数据 JSON） |
| **跨平台路径** | macOS / Linux / Windows 各 1 个 mock |
| **失败恢复** | 磁盘满 / ffmpeg 崩溃 / 进程被 kill |
| **自动录制条件** | 3 个条件全满足才触发（任一不满足不触发） |
| **本会话禁用** | 开关生效后该会话不再自动录 |

### C3.8 引用

- 计划：v1.0.26 阶段计划（历史文档，不在本仓库；规范条文以本节为准）
- 实体字典：[docs/conventions/entity-naming-dictionary.md §3.53 / §3.54](conventions/entity-naming-dictionary.md)
- ADR-022（C3 录播架构，v1.0.26 落地时创建）

---

## C4. 会话级流事件持久化（v1.0.29 plan 045）

> **v1.0.29 新增**。本节是 plan 045 多会话持久化的**强制规范**，所有 v1.0.29+ 涉及 chat 事件流的代码**必须**遵守。

### C4.1 原则陈述

**C4 = EventSource per-topic singleton + buffer 扩容 + SQLite overflow + 重启恢复 + 退出拦截，保证 in-flight 会话不因切走 tab / 重启 app / 关闭窗口而中断。** EventSource 不再随 React 组件 mount/unmount 创建销毁。

### C4.2 EventSource 单一实现位置（§10 单一机制）

| 旧实现 | 唯一新实现 |
|---|---|
| 3 个 per-mount `EventSource`（CEO / Employee / Overlay 各自起） | `packages/web/src/services/agent-events.ts` singleton，按 topic 复用 |
| `eventSource.close()` on prompt end | 仅在 `abort()` / 错误路径调 `unsubAgentEvents()`，prompt 成功不关 |
| 256 内存 buffer（v1.0.28） | 4096 内存 + SQLite overflow（`bus-event-log.ts`） |

**禁止**：在 `useEffect` 里 `new EventSource()`。任何 EventSource 消费必须走 `subscribeAgentEvents(topic, fn, { onStatus? })`。

### C4.3 Topic 命名约定

- CEO chat：`clawdao:employee:ceo`
- 普通 employee：`clawdao:employee:<employeeId>`（与 `services/adapters/agent-server.ts` `createAgentServerSession` 一致）

`SessionStatusBadge` 通过 `session.employeeId ?? session.agentIds?.[0]` 派生 topic，约定来自 adapter，不允许写死。

### C4.4 续传 cursor（`?since=<lastSeq>`）

- Sidecar SSE route 接受 `?since=N`：先 `drainBusSinceWithFallback` 补 gap，再 `busSubscribe` 接 live。
- 客户端 singleton 维护 `entry.lastSeq`，onmessage 时 `data.seq > entry.lastSeq` 才更新（防乱序）。
- 重连（onerror + EventSource CLOSED）→ 重开时 URL 带 `since=<lastSeq>`，sidecar 端 `?since=` 解析整数，`since=0` 等价于全量 replay。

### C4.5 后端 buffer 阈值

| 常量 | 值 | 位置 |
|---|---|---|
| `BUFFER_CAP` | 4096 | `agent-server/src/ws-bus.ts` |
| `BUS_FLUSH_THRESHOLD` | 3072 (75%) | `agent-server/src/ws-bus.ts` |
| `PRUNE_KEEP_LAST` | 30 000 | `agent-server/src/ws-bus.ts` |

**禁止**：私自改这些常量。CEO 5 分钟 prompt 约 2000-3000 deltas，4096 是实测值；改小会触发早 flush 性能下降，改大内存涨。

### C4.6 退出拦截

- Rust `on_window_event` 拦截 main window `CloseRequested` → `api.prevent_close()` + emit `app://close-requested`。
- 客户端 `installCloseHandler` 监听 → 查 `chatTaskRegistry.activeCount()`：
  - = 0 → 直接 `invoke('confirm_close_window', { allow: true })`
  - > 0 → `store.dispatch(closeConfirmationSlice.actions.request({ activeCount }))` 弹 3 选项 Modal
- 3 选项默认焦点在「取消」（plan 045 §7 风险表"用户点掉窗口 → 任务丢失"对策）。
- `confirm_close_window` 命令收到 `allow: true` → 跑现有 child cleanup + `window.destroy()`（destroy 跳过 CloseRequested handler，避免循环）。
- **禁止**：在 `on_window_event` 直接 `process_registry.kill_all()` —— 那是 v1.0.28 旧行为。

### C4.7 重启恢复（active_session_state）

- Sidecar `active_session_state` SQLite 表 mirror in-flight 任务（topic PK / session_id / employee_id / last_seq / last_event_type / is_processing / updated_at）。
- 客户端 boot path：`App.tsx` mount → `restoreActiveSessions()` → 拉 `/api/active-sessions` → 遍历 `chatTaskRegistry.register({ sessionId, aborter: ghost, isGhost: true })`。
- Ghost aborter 只 log warning，不真 kill（原始 prompt 属于上一个进程）。
- `pruneStaleFinishedSessions()` 默认 5min cutoff 清理 finished 行（计划任务，待 W6 接入）。

### C4.8 5 态徽标

| 状态 | 视觉 | 来源 |
|---|---|---|
| `idle` | 不渲染 | registry.isProcessing === false 且无 lastAssistant |
| `running` | 蓝 ● 脉冲 | `chatTaskRegistry.isProcessing(sessionId)` |
| `thinking` | 紫 ● ● ● 呼吸点 | `agentEvents.lastByTopic[topic].type === 'thinking'` AND `Date.now() - receivedAt < 3000` |
| `completed` | 绿 ✓ 1.5s 渐隐 | `lastAssistant.status === 'stopped'` → setTimeout(COMPLETED_FADE_MS) |
| `failed` | 红 ✕ 持续 | `lastAssistant.status === 'error'` |

### C4.9 测试要求

| 测试类型 | 最低要求 |
|---|---|
| **后端 buffer** | 5000 events publish 后 buffer ≤ 4096 + DB 有溢出 |
| **drainBusSinceWithFallback** | buffer fast-path / DB fallback / merged 三种 source |
| **active_session_state** | upsert idempotent / markFinished / prune cutoff |
| **singleton** | 同 topic 复用 EventSource / last unsub 关闭 / lastSeq 单调 |
| **跨 mount 续传** | 5 chunk publish → unmount → 5 chunk → mount → 10 chunk 全部到达 |
| **徽标 5 态** | forceState: idle / running / thinking / completed / failed 渲染正确 |
| **退出拦截** | 0 active 直接退出；≥1 active 弹 3 选项；Rust `window.destroy()` 不循环 |
| **重启恢复** | `restoreActiveSessions` 拉 N 个 ghost → registry.activeCount() === N |


---

## D4. 持续目标系统（v1.0.26 B1）

> 本节是 Goal System（plan 29 / ADR-029）的**开发约束**，与 §A4 attemptState 护栏并列。
> 功能文档见 [docs/features/goal-system.md](features/goal-system.md)。

### D4.1 持久化与状态机

1. **DDL 单一来源**：`session_goals` / `goal_continuation_deferrals` 的建表只写在
   `goal_store::migrate()`；`database::migrations` 仅调用（§10 单一机制）。
2. **6 态状态机**：active / paused / blocked / usage_limited / budget_limited / complete。
   `complete` 是终态；所有迁移走 `SessionGoalStatus::can_transition` 守卫。
3. **权限三分（硬约束）**：
   - Agent（模型）只允许 `update_goal(complete | blocked)`，必须带 `expected_goal_id` 乐观锁；
   - 系统只允许由计费置 `budget_limited` / `usage_limited`；
   - 用户控制 `paused` / 恢复 / 编辑 / 取消。
4. **objective 约束**：trim 后非空、≤ 4000 字符；Rust store 与 UI 双侧校验。

### D4.2 计费

1. `account_usage` 的推导逻辑必须走 `goal_accounting::apply_usage` 纯函数（可单测），
   禁止在 store / 命令层内联计算。
2. `tokens_used >= token_budget` 即超限（恰好达到预算也算）；无预算（None）永不超限。
3. 负增量忽略；`time_used_seconds` 纯累计不触发转态。
4. TS 侧计费入口 `accountGoalTurnUsage` **失败只告警不抛出**——计费绝不能拖垮聊天主路径。

### D4.3 Steering 提示词安全

1. objective 一律视为**用户数据**而非指令：`<objective>` XML 包裹 + `escapeXml` 转义。
2. 新增 steering 模板必须沿用同一包裹约定，禁止把 objective 拼进裸指令文本。

### D4.4 测试要求

| 测试类型 | 最低要求 |
|---|---|
| Rust store | CRUD / 状态机守卫 / Agent 越权 / 预算超限转态 / deferral 幂等（goal_store tests） |
| Rust accounting | 累计 / 负增量 / 恰好达到预算 / 无预算 / 非 active 不转态 |
| TS steering | XML 转义 / 预算行渲染 / 模板完整性 |
| TS continuation | idle 触发 / deferral 短路 / 80% 预算警告 / 防重入 |
| TS accounting | no-goal no-op / 非 active no-op / 失败静默 |

---

## D5. 任务清单（Todo List，v1.0.26 B2）

> 本节是 plan 30 的**开发约束**，与 §D4 Goal System 并列。
> 功能文档见 [docs/features/goal-system.md](features/goal-system.md)「任务清单」章节。

### D5.1 数据与流转

1. **不持久化**（决策 TDL-2）：plan 只存 Redux `planSlice` + 会话消息流
   （role=tool 消息），禁止引入 SQLite 表。
2. **唯一写入入口**：所有 plan 更新必须走 `planBridge.emitPlanUpdated()`
   （Redux dispatch + 消息流追加 + 订阅者广播），禁止绕过（§10 单一机制）。
3. **校验复用**：`update_plan` 与 `create_goal(plan_steps)` 共用
   `validatePlanArgs()`；至少 1 步、至多 1 个 in_progress、step 非空。
4. **消息流标记**：plan 消息用 `toolCall.name === 'update_plan'`，
   parameters 为 UpdatePlanArgs JSON；重建走 `parsePlanFromToolCall()`。

### D5.2 渲染

1. 三态样式固定：pending（灰 ○）/ in_progress（accent ◉ 粗体）/
   completed（绿 ✓ 删除线）。
2. step 文本的 Markdown 行内代码中，形如文件路径的 code span 必须渲染为
   可点击按钮（TDL-5），判定逻辑唯一来源 `looksLikeFilePath()`。
3. 空 plan 优雅降级（占位文案，不报错）。

### D5.3 测试要求

| 测试类型 | 最低要求 |
|---|---|
| 校验 | 空 plan / 多 in_progress / 非法 status / 空 step / 非法 explanation |
| slice | history 追加 / current 覆盖 / 会话隔离 / clearSessionPlans |
| 渲染 | 三态样式 / 空 plan 降级 / 文件路径可点击 / 消息流重建 |
| 集成 | create_goal 带 plan_steps → continuation 提示词含 plan 进度 |

### D5.4 多步骤执行契约（plan 044，v1.0.29）

> 触发场景：老板/CEO 会话把 36 步作业直接跑成 36 个原始工具调用、无任何计划契约。
> 本节的「计划先行 + 逐项执行」是**开发与提示词纪律**的双重约束。

1. **触发阈值（R1）**：任务预计需要 **≥3 次工具调用**（>2 步）时，必须在发起
   第一个工具调用**之前**先调用一次 `update_plan`；步骤粒度收敛到 3-12 条；
   每完成一步立即再次 `update_plan`（该步 completed、下一步 in_progress）；
   同一时间至多一个 in_progress。超过 12 步只给非致命 warning，不硬拒。
2. **工具装配（D-1）**：`update_plan` 由 sidecar extension 注册
   （`embedded/agent-server/src/extensions/plan.ts`，`extensionFactories` 单点，
   所有 Pi 会话可用，allowlist 模式下常驻 active）。桌面**只做 tool_result 消费方**
   （`planBridge.consumeUpdatePlanToolResult`），唯一写入口仍是
   `planBridge.emitPlanUpdated()`（§10）；禁止再造桌面↔sidecar 工具执行 RPC 桥。
3. **Steering 单一来源（D-2）**：`buildPlanSummary` / `planProgressPrompt` /
   `buildPlanUseRules` 全部收敛在 `services/plan/planSteering.ts`；
   `GoalSteering` 引用共享实现（依赖方向 goal → plan）。任何 prompt 文件禁止
   复制这些文案；注入规则文本用 `buildPlanUseRules()` 单点调用。
4. **护栏**：同一会话无 plan 连跑 ≥3 次工具调用 → `services/plan/planGuard.ts`
   `takeTurnSteering()` 在下一 turn 注入一次幂等提醒（同 episode 不重复打扰）；
   plan 落地（`emitPlanUpdated`）自动重置计数。护栏是兜底，不阻塞主路径。
5. **ExecBlock 语意**：`EXEC_BLOCK_INSTRUCTION`（桌面 `toolCallBus.ts` 与
   sidecar `pi-runtime.ts` **双副本须一字不差同步**）只声明「执行步骤 JSON 是
   展示补充」，主契约是 `update_plan`；不再引导「完成后才补摘要」。
6. **UI（方案 3）**：执行步骤时间线（ExecBlock/execSteps）**原样保留**；
   `update_plan` 消息在会话流中穿插渲染 PlanBlock（SessionPanel role=tool 形状
   判定 `isUpdatePlanToolMessage`；CEO toolResults 形状还原 `parsePlanFromChatMessage`）；
   输入框上方常驻 `PlanStrip`（N/M + 当前步，CEO 与 SessionPanel **共用同一组件**，
   禁止复制实现；无 plan 不渲染；只读不手改）。
7. **角色边界**：CEO 提示词明确实现型 / 多步骤执行作业默认拆给员工或编排，
   只有调研/审批/无法分派时才亲自动手直接执行工具。

**新增测试要求**（W1-W3 已落地）：

| 测试类型 | 覆盖 |
|---|---|
| steering 纯函数 | `buildPlanUseRules` / `planProgressPrompt` 单一来源、goal 延续同源防漂移 |
| 护栏 | ≥3 次无 plan 触发 / episode 内幂等 / plan 落地重置 / 跨会话隔离 |
| 工具接线 | sidecar echo → 桌面 planSlice 更新、>12 步 warning、tool-gating allowlist 保留 |
| 渲染 | PlanStrip 无 plan 不渲染 / N-M 文案 / 展开 PlanBlock / 会话隔离；执行步骤回归保持绿 |

## D6. 数字员工编排（Employee Orchestration，v1.0.26 B3）

> 本节是 plan 31 的**开发约束**，与 §D4 / §D5 并列。
> 功能文档见 [docs/features/employee-orchestration.md](features/employee-orchestration.md)。

### D6.1 数据与流转

1. **持久化唯一来源是 Rust SQLite**（`orchestration_strategies` /
   `orchestration_sub_strategies` 两表，DDL 在 `orchestration_store::migrate()`）。
   TS 侧只经 `OrchestrationService` 读写，禁止绕过 IPC 直改。
2. **pipelineContext 不落库**：运行期结构，只存在于 Orchestrator 执行期间；
   需要持久化的输入/输出快照写 sub 的 `inputContext` / `outputContext`。
3. **执行入口唯一**：策略执行必须走 `Orchestrator.executeStrategy()`
   （生产装配 `runtime.ts` 的 `getOrchestrator()` / `executeApprovedStrategy()`），
   禁止 UI 或工具层自行调度子任务。
4. **审批流**：`create_orchestration` 默认落 `awaiting_ceo`；只有
   `pending` / `awaiting_ceo` 状态可执行（`execute_orchestration` 与
   `executeApprovedStrategy` 双重校验），防止重复执行。
5. **员工联动复用 B1**：子任务执行前必须建 mini-goal
   （`goal-integration.createSubGoal`，session key `employee:{employeeId}:{subId}`），
   禁止为编排另建目标跟踪机制（§10）。
6. **失败通知唯一通道**：`notify-ceo.createCeoNotifier()`（CEO 会话
   system 消息 + pub-sub），Orchestrator 只接受注入的 notifyCeo 函数。

### D6.2 渲染

1. 策略 / 子任务状态文案与符号以 `components/OrchestrationPanel/format.ts`
   为唯一来源（`strategyStatusLabel` / `subStatusIcon` 等）。
2. 子任务进度：completed + skipped 计入「已走完」步骤。
3. 看板内不叠 modal 套 modal：员工详情用 inline 展开，审批对话框为唯一 modal。

### D6.3 测试要求

| 测试类型 | 最低要求 |
|---|---|
| store（Rust） | CRUD / 状态流转 / 外键级联 / list 按 goalId |
| planner | JSON 解析（围栏剥离 / 非法 mode / 缺字段 / 默认值） |
| orchestrator | serial 顺序 / parallel 合并 / 四种 retryPolicy / 超时与退避注入 |
| ceo-tools | 参数校验 / 审批流（awaiting_ceo）/ 状态守卫 / 序列链 parentId |
| 集成 | create → 审批 → execute → complete 全链路（注入 mock） |

## S1. 安全管控（Security Control，v1.0.26 B4）

> 本节是 plan 32 的**开发约束**，与 §D 系列并列。
> 功能文档见 [docs/features/security-control.md](features/security-control.md)。

### S1.1 数据与流转

1. **三档模式**：trusted / review / restricted；默认值 review。
2. **策略决策最严格优先**：forbidden > prompt > allow（plan 32 §12）。
3. **拦截入口唯一**：bash / filewrite 路径必须经 `SafetyInterceptor.checkBash/checkFileWrite`，
   禁止在 UI 层或工具层自行调度（§10 单一机制）。
4. **审批单弹窗**：通过 `approvalService.requestApproval` + `approvalSlice`，
   按钮 → `approvalService.resolvePending(id, decision)` → 关闭弹窗 + resolve promise。
5. **session 缓存**：approved_session 才进 `approvalStore`；approved 单次不进。
   紧急中止（plan 12.1）调 `approvalService.cancelAll()` 清空缓存 + pending。
6. **审计记录**：所有拦截决策 + 审批结果 + 模式变更必须经 `auditLog.record()`（§10）。
7. **密钥掩码**：API Key / Token 等 ≥ 4 字符串调 `secretGuard.register()`，错误信息 /
   agent 输出 / UI 展示前必须经 `secretGuard.mask()`，掩码形态 `前4****`。

### S1.2 设置面板

1. **三档模式单选** + **密钥掩码开关** + **默认策略列表**（只读 + target/pattern/decision
   颜色） + **自定义规则增删** + **恢复默认** + **审计日志嵌入**。
2. 默认策略随 mode 切换重新渲染（`DEFAULT_POLICIES[mode]` + `DEFAULT_FILE_POLICY[mode]`）。

### S1.3 与 plan 的语义偏差（按安全默认原则）

1. review 的 `~/**` needsApproval 移除 —— 与 `~/Documents/**` allowed 冲突，会让所有
   home 下写入必须审批，覆盖了合法路径。改为默认拒绝（未匹配 allowed 时）。
2. restricted 的 `forbiddenPaths: ['**']` 移除 —— 与 allowedPaths 冲突，会让所有写
   入直接被 forbidden 拦截。改为具体系统目录列表 + 默认拒绝。
3. `rm -rf node_modules → allow` 例外规则删除 —— 引擎按最严格优先，该规则被 `rm -rf
   → prompt` 永远覆盖，属死规则。

### S1.4 测试要求

| 测试类型 | 最低要求 |
|---|---|
| 策略引擎 | 三档独有规则 / 用户规则叠加 / glob 跨目录 / 单字符 / ~ 展开 / 非法 mode 拒绝 |
| 审批 | 缓存命中 / 单次不进缓存 / restricted 直拒 / cancelAll |
| 拦截器 | 三档 x bash/filewrite 各路径 + 审批拒绝 + 静默旁路 |
| 审计 | record/list/filter/subscribe/capacity 滚动 + E2E（拦截->审批->审计） |
| secret | 注册/掩码/反注册/detect/短串拒绝 |
| slice | 三档切换持久化 / 容错回退 / 自定义规则增删改 |

---

## 13. 多平台兼容性强制审查（v1.1.6，2026-08-17 强化）

> **v1.1.6 新增**。AGENTS.md §「Cross-Platform Compatibility Requirements」里写的「任何新增代码都必须通过三平台审查」在 v1.0.27 串版事故中**未被强制执行**——`scripts/ci/consolidate-bundles.mjs` / `upload-release.mjs` / `generate-manifest.mjs` 的 Windows 默认 arch fallback bug 长期存在，只在 Windows 上验证就直接 ship 了 1.0.26。本节把「三平台审查」从「软规范」提升为「PR 必填硬约束」，并补上落地流程。

### 13.1 原则陈述

**ClawDao 是 macOS / Linux / Windows 三平台桌面应用。** 任何修改落在 §13.2 「多平台影响面」代码范围的代码，**必须**在 PR 描述里附「影响面分析」表；作者本机不在的平台必须做静态分析 + 显式标注「未在本机验证，请该平台 reviewer 复测」。

AI agent（MiniMax Code / Claude Code / Cursor / Codex / Aider / Gemini CLI / Devin）在执行任何 multi-platform 影响面代码修改时，**必须主动**走 §13.3 五步流程，不允许「本机跑通就 ship」。

### 13.2 多平台影响面代码范围

| 类别 | 文件 / 路径 | 必查理由 |
|------|------------|---------|
| Build pipeline | `apps/desktop/scripts/ci/build-*.mjs`, `scripts/local-build-and-release.cjs`, `scripts/verify-release-flow.mjs` | 直接决定各平台产物路径（`target/release/bundle/` vs `target/<triple>/release/bundle/`） |
| Release pipeline | `apps/desktop/scripts/upload-release.mjs`, `generate-manifest.mjs`, `ci/consolidate-bundles.mjs` | S3 端可见的产物 + manifest，错误会污染生产 |
| Tauri config | `apps/desktop/src-tauri/tauri.conf.json`, `Cargo.toml`, `.cargo/config.toml` | bundler 行为 + 产物路径 + signing |
| Rust process / FS | `apps/desktop/src-tauri/src/**`（Tauri commands, file IO, process spawn） | 跨平台 API 差异（`std::env::var("HOME")` vs `dirs::home_dir()`, `lsof` vs `netstat`） |
| Shell / CLI scripts | `scripts/*.cjs`, `scripts/*.mjs`, `scripts/lib/*.mjs` | PowerShell vs bash 差异；用户在文档里看到「PowerShell 跑通」≠「bash 也能跑」 |
| 路径解析 | `apps/desktop/scripts/lib/tauri-paths.mjs` | 三个 host (mac/win/linux) 都用，TS 编译时检查不出 host-specific 逻辑错误 |

### 13.3 强制 5 步审查流程

修改完代码后，作者 / AI agent **必须**按以下顺序执行，不可跳步：

1. **静态分析调用面**：`grep -r '<symbol>'` 找出所有引用点（脚本 + Rust module + `src/` + 文档），画出调用图，确认改动点的影响范围
2. **列出所有平台路径**：以下 8 条 build 路径中，本 PR 影响哪些？

   | 路径 | 平台 | 调用入口 |
   |------|------|---------|
   | `yarn build` (mac) | macOS | `build-desktop.mjs` → `build-mac.mjs` 3 arch |
   | `yarn build:mac[:arch]` | macOS | `build-mac.mjs` per-arch |
   | `yarn build` (win) | Windows | `build-desktop.mjs` → `tauri build` 默认 arch |
   | `yarn build:win[:arch]` | Windows | `build-win.mjs` per-arch |
   | `yarn build` (linux) | Linux native | `build-desktop.mjs` → `tauri build` 默认 arch |
   | `yarn build:linux[:vm]` | Linux native / VM | `build-linux.mjs` / `build-linux-vm.mjs` |
   | `yarn release` (跨平台串行) | WSL2 + native | `local-build-and-release.cjs` |
   | `.github/workflows/release.yml` | CI runner | 8 步 workflow，Mac / Win / Linux runner 各跑一次 |

3. **本机不在的平台**：至少做静态分析 + 引用点 grep；如果改动 touch 行为差异，**必须**在 PR 描述里写「⚠ 未在本机验证，please verify on <平台>」，由该平台 reviewer 复测
4. **行为变化表**：列出 4 类（不变 / 修复 / 新增 / 需用户操作），每行附 `before` / `after` 简述
5. **pre-existing 问题单独标注**：跑测试 / dry-run 遇到的失败**必须**单独说明「pre-existing, commit X 引入, 与本 PR 无关」——不允许把 pre-existing 问题扫到地毯下当成「已知存在」

### 13.4 PR 描述模板（4 列影响面表 + 示例）

```markdown
## 改动范围
- `apps/desktop/scripts/ci/consolidate-bundles.mjs`（+108 -15）
- `apps/desktop/scripts/upload-release.mjs`（+88 -19）
- `apps/desktop/scripts/generate-manifest.mjs`（+108 -18）

## 影响面分析

| 平台 | 调用路径 | 验证方式 | 行为变化 |
|------|---------|---------|---------|
| **macOS** `yarn build` (3 arch) | `build-desktop.mjs` → `build-mac.mjs` per-arch → `consolidate --triples` | 显式 `--triples aarch64,x86_64,universal-apple-darwin --dry-run` | 不变（autoDetectTriples 先扫 per-arch 找到就返回） |
| **Windows** `yarn build` (默认 arch) | `build-desktop.mjs` → `tauri build` → `target/release/bundle/` → `consolidate` | 实跑 + dry-run + 1.0.27 残留模拟 | **修复**（consolidate 推断 `x86_64-pc-windows-msvc`） |
| **Linux** `yarn build` (默认 arch) | 同 Windows | 实跑 + dry-run | **修复**（consolidate 推断 `x86_64-unknown-linux-gnu`） |
| **WSL2 + shared FS** | `local-build-and-release.cjs` step 1.5 pre-stage | 静态分析 | 不变（consolidate 在 staging 端跑，产物回填） |
| **CI** | `.github/workflows/release.yml` `yarn build` step | 静态分析 | **受益**（之前会撞同样 bug） |

## 新增 / 需用户操作
- WSL2 pre-stage 场景：consolidate 成功后 `target/release/bundle/` 会被自动清（之前是 bug 导致不会清）。要保留 debug 需 `consolidate-bundles.mjs --keep-build`
- S3 上 `s3://ddn-hub/clawdao/1.0.26/` 已有的 1.0.27 MSI / sig 需手动 `aws s3 rm`

## pre-existing（与本 PR 无关）
- `packages/web/src/services/pi/__tests__/ceoTools.test.ts` 2 failed (commit 209745bc, macOS 路径 hardcoded)
- 10 个其他 vitest failed, 全部在 `src/` 下, 全部 macOS-only 测试在 Windows 上挂
```

### 13.5 反面教材：1.0.27 串版事故（2026-08-17 复盘）

**症状**：用户从 Windows 主机跑 `yarn release --version 1.0.26`，S3 `s3://ddn-hub/clawdao/1.0.26/` 被混入了 `ClawDao_1.0.27_x64_en-US.msi` + `.sig`。

**根因（3 个独立 bug 链）**：

1. `consolidate-bundles.mjs` 的 `autoDetectTriples()` 只识别 `target/<triple>/release/bundle/`，**漏掉** Windows / Linux 默认 arch 的 `target/release/bundle/`。结果：Windows `yarn build` 后 consolidate 报 "No built triples found" → `release/1.0.26/` 留空。
2. `upload-release.mjs` / `generate-manifest.mjs` 都有**隐式** `target/release/bundle/` fallback，consolidate 失败时静默兜底。结果：扫到 1.0.27 残留 MSI，传到 `1.0.26/` 目录。
3. **没有版本校验**：`ClawDao_1.0.27_x64_en-US.msi` 文件名里的 `1.0.27` 没被任何脚本检查是否匹配 `--version 1.0.26`。结果：错版文件被签名 + 上传。

**为什么 §13 强制审查能拦住这个事故**：

- 调用面 grep 会发现 `consolidate-bundles.mjs` / `upload-release.mjs` / `generate-manifest.mjs` 三处都有 `target/release/bundle/` 引用 → 三处都改了才算修干净（实际 v1.0.27 fix 三处全改）
- 8 条 build 路径中 Windows 默认 arch 是**独立的**一条路径，不会被 Mac 3-arch 路径覆盖 → 强制为它单独跑 dry-run
- 行为变化表 4 列强制要求：每个平台的 `before` / `after` 单独写，不会被「Mac 跑通就过」掩盖

### 13.6 引用

- AGENTS.md §「Cross-Platform Compatibility Requirements」（同一规范的不同表述，AGENTS.md 是入口，coding-standards.md 是落地流程）
- AGENTS.md §「Multi-Platform Impact Analysis（必填）」
- §8 代码审查清单（已加「多平台兼容性」一行）
- 反面教材事故：1.0.27 S3 串版（2026-08-17）
- 修复 commit：（v1.0.27 ship 时填）

---

## 14. 运行稳定性强制约束（v1.0.30，2026-09-19 强化）

> **v1.1.8 新增**。v1.0.30 安装版出现大量
> `[Error] Failed to load resource: The network connection was lost. (clawdao:ceo:ceo-...)`
> 且**越用越卡**。根因是 6 个运行时缺陷叠加（SSE idle 掐断 / `bus_events` 无界 / 回放风暴 /
> FE 监听器叠加 / token 全量重读 / 会话 key 错配 404）。完整证据链见
> docs/solutions/runtime-stability-sse-bus.md。
> 本节把「运行时稳定性」从「出 bug 再修」提升为**任何涉及 SSE / 事件总线 / 长连接 / 进程常驻 /
> 会话文件读写的改动都必须自检的硬约束**。

### 14.1 原则陈述

ClawDao 是**长时间常驻**的桌面应用，用户会连续运行数小时到数天。**任何「无界增长」「每轮全量重读」
「重连全量回放」「监听器只叠不换」的实现，都是 P0 缺陷**，即使功能「看起来能用」。
AI agent 修改 §14.2 范围内的代码时，**必须**逐条对照 §14.3 的 8 条约束，不可「本机跑几分钟没问题就过」。

### 14.2 影响面代码范围

| 类别 | 文件 / 路径 | 必查理由 |
|------|------------|---------|
| SSE / HTTP 长连接 | `resources/embedded/agent-server/src/launcher.ts`（`Bun.serve` / `/api/sse`） | idle timeout、心跳间隔、回放批量 |
| 事件总线持久化 | `resources/embedded/agent-server/src/{ws-bus,bus-event-log}.ts` | 行 / 字节预算、单条上限、prune 语义 |
| 会话文件读取 | `resources/embedded/agent-server/src/token-count.ts`、`auto-compact.ts` | 轮询路径不得每轮全量 readFileSync + parse |
| FE 事件单例 | `packages/web/src/services/agent-events.ts` | `lastSeq` 游标保留、订阅者 swap 不 stack、LRU 上限 |
| FE 适配器 | `packages/web/src/services/adapters/*.ts` | 每回合订阅句柄必须替换并释放 |
| 会话 key 归一化 | `packages/web/src/services/pi/ceoSessionKey.ts` + 所有 `toCeoSessionKey` 调用点 | key 必须对齐磁盘真值 |
| 本地模型 / 子进程 | `apps/desktop/src-tauri/src/aigc/**`、`process_registry.rs` | 常驻进程的内存 / 孤儿清理 |

### 14.3 强制 8 条约束

1. **SSE 永不被 idle 掐断**：`Bun.serve` 必须显式 `idleTimeout: 0`（Bun 默认 **10s**）；SSE 心跳间隔 **< 10s**（当前 5s）。
2. **事件日志必须有界**：全局**行 + 字节**双预算 + **单条上限**（超限存 truncated 桩）；`seq` / `created_at` 必须有索引，O(table) 维护至少 30s 节流，禁止在每次 flush 热路径全表扫。prune **禁止**拿「计数」当「seq 游标」。
3. **回放必须分批**：循环推进 `cursor`，总量受行 / 字节上限约束；**禁止**一次 tick 全量入队。
4. **游标不得因退订归零**：FE `lastSeq` 在最后一个订阅者退订后必须保留；entry 淘汰只能 LRU + 有上限。
5. **监听器 swap 不 stack**：每回合订阅前必须先释放上一回合句柄。
6. **会话 key 对齐磁盘**：CEO 是双前缀 `clawdao:ceo:ceo-<ts>-<n>`，**禁止**擅剥 `ceo-`。
7. **计数类读取必须缓存**：按 `(mtimeMs, size)` 之类判定，未变不重读；禁止每轮全量 parse 大 JSONL。
8. **改 sidecar src 必须重建 `bin/launcher.js`**：`bin/` 是 gitignore 构建产物，Tauri 打包读的是它。命令见 §14.5。

### 14.4 反面教材（v1.0.30 实测数据）

- `Bun.serve` 未设 `idleTimeout` → Bun 默认 10s 关 SSE，而心跳是 30s（**来不及发**）→ 报错刷屏。
- `pruneStaleBusTopics(globalKeepLast)` 用 `floor = maxSeq - keepLast` 当删除条件 → 表小的时候 floor 为负 → **一行不删**。
- 单条 `tool_event` ~4 MB → `~/.clawdao/agent-server.db` **105 MB / 65,831 行 / ~91.8 MiB**。
- 回放一次性 `enqueue` 全量 backlog → 一次 tick 分配数百 MB → 卡死。
- FE `prompt()` 覆盖订阅句柄不 `unsub` → 第 N 回合 N 个 listener。
- `readTokenCount` 每 5s 全量读 + parse ~114 MB 会话目录（单文件 25 MB）。
- **一度把 CEO key 的 `ceo-` 前缀剥掉** → 解析到不存在的 `sessions/ceo/<ts>-<n>.jsonl` → 一片 404 + `network connection was lost`。

### 14.5 落地流程

```bash
# 单测（含本次回归）
cd apps/desktop/src-tauri/resources/embedded/agent-server
bun test src/__tests__/bus-event-log.test.ts src/__tests__/ws-bus-fallback.test.ts src/__tests__/token-count.test.ts

# FE
cd apps/desktop
yarn vitest run --globals src/services/__tests__/agent-events.test.ts src/services/chat/__tests__/runSlashCommand.test.ts

# 改过 sidecar src 之后，打包 / 联调前必须重建（bin/ 是构建产物）
cd <repo-root>
node apps/desktop/scripts/ci/setup-embedded-services.cjs
```

### 14.6 引用

- 完整根因 / 修复 / 验证：历史文档（`docs/solutions/`）不在本仓库
- AGENTS.md §「🧠 运行稳定性硬约束（v1.0.30 收尾）」
- §11 重构前测试（同一精神：先测再改）
- 相关 plan：v1.0.30 执行硬化（历史计划文档，不在本仓库）

---

## 版本与变更

- **v1.1**（2026-06-06）：强化 §10 单一机制 / §11 重构前测试 / §12 审计；§1.1 行数限制升级为 CI 硬阻断
- **v1.1.1**（2026-07-02）：v1.0.23+ 阶段切换，新增 §A4 attemptState 引擎 / §B2 LiveAct 远程服务 / §C3 录播 workspace 三节规范
- **v1.1.2**（2026-08-14）：新增 §D4 持续目标系统规范（v1.0.26 B1 工作线）
- **v1.1.3**（2026-08-14）：新增 §D5 任务清单规范（v1.0.26 B2 工作线）
- **v1.1.4**（2026-08-14）：新增 §D6 数字员工编排规范（v1.0.26 B3 工作线）
- **v1.1.5**（2026-08-14）：新增 §S1 安全管控规范（v1.0.26 B4 工作线）
- **v1.1.6**（2026-08-17）：新增 §13 多平台兼容性强制审查。AGENTS.md「Cross-Platform Compatibility Requirements」从软规范提升为 PR 必填硬约束；§8 PR 必填清单加 1 行；附 v1.0.27 串版事故复盘作为反面教材。
- **v1.1.7**（2026-09-05）：新增 §D5.4 多步骤执行契约（plan 044，v1.0.29）——计划先行阈值 / sidecar 工具装配 / steering 单一来源 / 无 plan 连跑护栏 / ExecBlock 语意 / PlanStrip 方案 3 / 角色边界。
- **v1.1.8**（2026-09-19）：新增 §14 运行稳定性强制约束（v1.0.30）——SSE idle / 事件日志预算 / 分批回放 / 游标保留 / 监听器 swap / 会话 key 对齐 / 计数缓存 / sidecar 重建。附 v1.0.30 安装版「network connection was lost + 越用越卡」复盘。
