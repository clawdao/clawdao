---
title: "ClawDao 第三方 Adapter 接入指南"
type: extension
status: active
date: 2026-10-18
last_updated: 2026-10-18
parent: docs/extension/agent-sdk.md
audience: 第三方开发者
---

# 第三方 Adapter 接入指南

> **本指南面向想接入 ClawDao 的第三方开发者。** 5 分钟教程 + 完整 manifest 规范 + CI 质量门禁 + 发布流程。

## 1. 5 分钟教程

### 1.1 创建项目

```bash
# 方式 1: 使用模板生成器（v1.0.18+）
npx create-clawdao-adapter my-adapter
cd my-adapter
yarn install

# 方式 2: 手动创建
mkdir my-adapter && cd my-adapter
yarn init -y
yarn add @clawdao/agent-sdk
```

### 1.2 编写 manifest.yml

```yaml
apiVersion: v1
kind: Agent
metadata:
  name: my-adapter
  displayName: My Adapter
  description: A custom adapter
  version: 0.1.0
  author: your-name
  tags: [productivity]
spec:
  type: my-adapter
  possibleEvents:
    - input:text
    - input:voice
    - output:gen-ai:chat:message
```

### 1.3 编写入口文件

```typescript
import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const agent = createAgent({
  config: defineAgentConfig({
    id: 'my-adapter',
    displayName: 'My Adapter',
    description: 'Echoes input back',
  }),
  onInputText: async (text) => {
    return `Echo: ${text}`;
  },
});

await agent.connect(process.env.CLAWDAO_BUS_URL || 'ws://localhost:18790');
```

### 1.4 跑起来

```bash
yarn build  # TypeScript only
node dist/index.js
```

## 2. Manifest 规范

完整的 manifest schema 见 [`docs/extension/agent-sdk.md`](./agent-sdk.md) §Manifest 规范。

关键字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `apiVersion` | ✅ | 当前固定 `v1` |
| `kind` | ✅ | 固定 `Agent` |
| `metadata.name` | ✅ | 适配器 id（小写、连字符） |
| `metadata.displayName` | ✅ | 显示名 |
| `metadata.version` | ✅ | semver |
| `spec.type` | ✅ | 与 name 相同 |
| `spec.possibleEvents` | ✅ | 监听的事件列表 |

## 3. CI 质量门禁（v1.0.18+）

`@clawdao/agent-sdk/check` 工具检查：

- ✅ `manifest.yml` 存在且 schema 合规
- ✅ `package.json` 必填字段
- ✅ `@clawdao/agent-sdk` 在 dependencies
- ⚠️ `README.md` 存在 + 包含必要章节

```bash
yarn add -D @clawdao/agent-sdk
yarn clawdao-check
```

## 4. 发布流程

### 4.1 发布到 ClawDao Registry

1. 在 GitHub 提交你的 adapter 仓库
2. 创建 PR 到 [clawdao/registry](https://github.com/clawdao/registry) 的 `agents/` 目录
3. 维护者 review manifest + 跑 CI
4. Merge 后自动同步到 ClawDao Marketplace

### 4.2 发布到 npm

```bash
npm publish --access public
```

设置 `name: @your-org/my-adapter` 以保证唯一性。

### 4.3 自托管

对于私有 adapter，编辑 `~/.clawdao/registry/agents/` 目录并放置 `manifest.yml`。

## 5. 高级特性

### 5.1 多模态

```typescript
const agent = createAgent({
  config: ...,
  onInputText: async (text) => '...',
  onInputVoice: async (audio) => '...',  // 语音输入
});
```

### 5.2 流式输出

```typescript
const stream = agent.streamOutput({ sessionId });
for await (const chunk of stream) {
  // ...
}
```

### 5.3 错误处理

```typescript
onInputText: async (text) => {
  try {
    return await callExternalAPI(text);
  } catch (err) {
    return `Error: ${err.message}`;
  }
}
```

## 6. 完整示例

3 个参考实现：

- **echo-adapter** — 最简（输入原样输出）
- **http-adapter** — HTTP 调用外部 LLM
- **langchain-adapter** — 集成 LangChain

源代码：[`packages/agent-sdk/examples/`](../../packages/agent-sdk/examples/)

## 7. 评分机制

ClawDao Marketplace 评分（v1.0.19+）：

| 维度 | 权重 | 说明 |
|---|---|---|
| 功能完整度 | 30% | 是否实现 manifest 中声明的所有 events |
| 测试覆盖 | 20% | CI 跑过的测试数量 |
| 文档质量 | 20% | README / example 完整性 |
| 社区采纳 | 15% | 安装数 / 评分人数 |
| 维护活跃度 | 15% | 最近 commit 时间 / issue 响应 |

## 8. 故障排除

### 8.1 连接失败

```
Error: Connection timeout
```

检查：
- 总线是否运行（`ws://localhost:18790`）
- 防火墙设置
- `CLAWDAO_BUS_URL` 环境变量

### 8.2 Manifest 错误

```
ERROR: manifest.yml: kind must be "Agent"
```

确保 `kind: Agent`（大小写敏感）。

## 9. 反馈

- GitHub Issues: <https://github.com/clawdao/clawdao/issues>
- Discord: <https://discord.gg/clawdao>
- Email: dev@clawdao.app
