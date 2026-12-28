# Adapter 开发指南

> 版本：v1.0  
> 适用范围：ClawDao v1.0.0+  
> 目标读者：希望为 ClawDao 开发自定义 Agent Adapter 的开发者

---

## 概述

ClawDao 的 **Adapter** 是连接外部 Agent 运行时与 ClawDao 核心系统的桥梁。每个 Adapter 负责：

1. **检测** — 检查目标 Agent 是否已安装在用户系统中
2. **安装** — 引导用户完成 Agent 的依赖安装
3. **启动/停止** — 管理 Agent 进程的生命周期
4. **执行** — 接收用户输入，调用 Agent 处理，返回结果
5. **事件** — 通过 Module Bus 与 ClawDao 事件总线通信

---

## 架构

```
┌─────────────────┐     ┌─────────────┐     ┌─────────────────┐
│   ClawDao UI    │◄───►│ Module Bus  │◄───►│  Agent Adapter  │
│  (React + Redux)│     │ (WebSocket) │     │  (Your Code)    │
└─────────────────┘     └─────────────┘     └─────────────────┘
                                                      │
                                               ┌──────┘
                                               ▼
                                        ┌─────────────┐
                                        │ Agent Runtime│
                                        │ (OpenClaw /  │
                                        │  OpenCode /   │
                                        │  Custom)      │
                                        └─────────────┘
```

---

## 快速开始

### 1. 创建 Adapter 文件

在 `packages/web/src/services/adapters/` 下创建新的 Adapter 文件：

```typescript
// my-adapter.ts
import { BaseAgentAdapter } from './base';
import type { AgentConfig, AgentInstance, Task, TaskResult } from '@clawdao/shared-types';

export class MyAdapter extends BaseAgentAdapter {
  readonly type = 'my-adapter';
  readonly config: AgentConfig = {
    id: 'my-adapter',
    name: 'my-adapter',
    displayName: 'My Custom Agent',
    description: 'A custom agent adapter',
    version: '1.0.0',
  };

  async detect(): Promise<boolean> {
    // 检查 agent 是否可用
    return false;
  }

  async install(): Promise<void> {
    // 安装逻辑
  }

  async start(config: Record<string, unknown>): Promise<AgentInstance> {
    // 启动 agent 进程
    return { id: 'test', status: 'running', type: this.type };
  }

  async stop(instanceId: string): Promise<void> {
    // 停止进程
  }

  async execute(instanceId: string, task: Task): Promise<TaskResult> {
    // 执行任务
    return { success: true, output: '' };
  }

  protected async onInputText(instanceId: string, text: string, sessionId?: string): Promise<string> {
    // 处理来自 Bus 的文本输入
    return `Echo: ${text}`;
  }
}
```

### 2. 注册 Adapter

在 `packages/web/src/services/adapters/index.ts`（或等效注册点）中添加：

```typescript
import { MyAdapter } from './my-adapter';

export const adapters = [
  new MyAdapter(),
  // ... other adapters
];
```

### 3. 创建 Manifest

在 `apps/desktop/public/registry/agents/` 下创建 YAML manifest：

```yaml
apiVersion: v1
kind: Agent
metadata:
  name: my-adapter
  displayName: My Custom Agent
  description: A custom agent adapter
  version: 1.0.0
  author: Your Name
  tags: [custom, demo]
spec:
  type: my-adapter
  possibleEvents:
    - input:text
    - output:gen-ai:chat:message
```

---

## 核心概念

### BaseAgentAdapter

所有 Adapter 必须继承 `BaseAgentAdapter`，它提供：

- **生命周期管理** — `detect()`, `install()`, `start()`, `stop()`, `execute()`
- **事件订阅** — `subscribe()`, `emit()`
- **Bus 集成** — `registerWithBus()`, `sendOutputToBus()`, `sendBusEvent()`

### 事件流

```
用户输入 ──► Module Bus ──► Adapter.onInputText() ──► Agent Runtime
                                             │
                                             ▼
                                    Adapter.sendOutputToBus()
                                             │
                                             ▼
                                    Module Bus ──► ClawDao UI
```

### 状态管理

Adapter 本身**不应维护 UI 状态**。所有状态变更应通过：

1. **Redux Store dispatch** — 用于持久化状态
2. **Bus 事件** — 用于实时通信

---

## 工具调用 (Tool Calling)

Adapter 可以通过 Bus 发送 `tool-call` 事件，请求执行系统工具。

```typescript
this.sendBusEvent(instanceId, 'tool-call', {
  id: 'call-1',
  name: 'read_file',
  arguments: { path: '/tmp/data.txt' },
});
```

---

## 测试

### 单元测试

```typescript
import { describe, it, expect } from 'vitest';
import { MyAdapter } from '../services/adapters/my-adapter';

describe('MyAdapter', () => {
  it('should detect agent availability', async () => {
    const adapter = new MyAdapter();
    const detected = await adapter.detect();
    expect(typeof detected).toBe('boolean');
  });
});
```

### E2E 测试

参考 `apps/desktop/e2e/` 下的 Playwright 测试，验证 Adapter 的完整用户流程。

---

## 发布

1. 确保 manifest YAML 格式正确
2. 将 manifest 放入 `registry/agents/`
3. 更新 `registry/agents/index.json`
4. 提交 PR，包含 Adapter 代码和 manifest

---

## 参考

- Bus Protocol Events
- [BaseAgentAdapter 源码](../../packages/web/src/services/adapters/base.ts)
- [Agent SDK](../../packages/agent-sdk/README.md)
