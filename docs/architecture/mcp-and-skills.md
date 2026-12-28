# MCP and Skills — v1.0.10 Unified Capability Layer

> 状态：v1.0.10 active · 2026-06-28
> 适用范围：ClawDao 全栈（Rust 后端 + 渲染端 + 共享类型）
> 配套 ADR：[ADR-018 放宽 MCP 传输类型](../adr/018-minimax-mcp-stdout-relaxation.md)
> 子计划：plans/v1/09-minimax-mcp.md

## 0. 一句话

Skills 和 MCP 工具都是 **Capability**。`packages/web/src/features/capabilities/` 模块用同一套解析器、调度器、UI 组件处理两者，用户在会话中既可以显式 `@skill:<id>` / `@mcp:<server>:<tool>` 调用，也可以输入自然语言让 LLM 自动决定。

## 1. Capability 类型

`packages/shared-types/src/v2/capability.types.ts` 已定义：

```typescript
type CapabilityKind = 'mcp' | 'skill' | 'tool' | 'pipeline' | 'integration';

interface CapabilityDescriptor {
  id: string;
  kind: CapabilityKind;
  origin: 'built-in' | 'plugin' | 'marketplace' | 'custom';
  namespace: string;
  displayName: string;
  version: string;
  visibility: 'public' | 'org' | 'private';
  permissionProfile: 'basic' | 'advanced' | 'system';
  metadata: Record<string, unknown>;
}
```

注册表在 Redux `packages/web/src/store/slices/capability.slice.ts`，提供 `registerCapability` / `bindCapability` / `setCapabilityBindings`。

## 2. 数据来源

| 来源 | 存储 | 数量 | 类型 |
|------|------|------|------|
| 系统 MCP | `packages/web/src/data/mcpRegistry.json` | 20（v1.0.10 加 `minimax-mcp-js`） | `'system'` |
| 企业 MCP | `localStore['enterprise_mcp_servers']` | 4 默认 + 用户增删 | `'enterprise'` |
| 用户 MCP | `mcpRegistry.addEnterpriseServer` | 用户添加 | `'enterprise'` |
| Skills | `skillService.getSkills()`（从 `data/skills/` 扫描 + 用户 SKILL.md） | 动态 | — |

## 3. 调用语法

### 3.1 显式（逃生舱）

用户在聊天输入框里写：

```
@mcp:minimax-mcp-js:tts voice="female" text="晚间新闻"
@skill:web-search query="btc usd"
```

**解析**：`packages/web/src/features/capabilities/parser/at-invocation-parser.ts`

- `@(skill|mcp):<id>[:<tool>][ args...]`
- args 是 `key=value` 列表，引号字符串支持空格和标点
- 多 invocation 在同一消息中可同时存在

**执行**：在 `useCeoChat.send` / `SessionPanel.handleSendMessage` 入口处，调用 `preExecuteInvocations(text)`：

```
raw text
  ├─ parseInvocations  →  [ParsedInvocation]
  ├─ stripInvocationTokens → cleanText
  └─ invokeMany → [InvocationResult] → resultLines
       ↓
  拼接 resultLines 作为 tool_result 上下文喂给 LLM
```

### 3.2 隐式（LLM 自动调用）

用户输入自然语言：

```
用女声播报一段晚间新闻
```

**LLM 看见的 system prompt** 包含 `buildToolCatalog()` 的输出：

```
## MCP 工具目录（自动调用）

你可以通过输出 <<tool:server-id.tool-name args={...}>> 标签来调用 MCP 工具。
...

### minimax-mcp-js — MiniMax MCP JS
MiniMax 官方 MCP 服务，支持语音合成、图像生成、视频生成
- **tts** — TTS 合成，参数：{"voice":"string","text":"string"}
- **image** — 文生图，参数：{"prompt":"string","width":1024,"height":1024}
- **video** — 文生视频，参数：{"prompt":"string","duration":5}
...
```

**LLM 输出**：

```
我来为您播报晚间新闻。
<<tool:minimax-mcp-js:tts args={"voice":"female","text":"..."}>>
```

**多轮 loop**（`features/capabilities/dispatcher/toolLoop.ts`）：

```
while (rounds < maxRounds=5) {
  result = await chat(messages, tools)
  if (!parseToolTags(result.text)) break      // 没有 tool 标签 → 最终回复
  execute invocations
  append tool_result messages to history
  rounds++
}
return finalText
```

## 4. Rust 后端

`apps/desktop/src-tauri/src/plugins/mcp.rs` 提供：

| 命令 | 行号 | 用途 |
|------|------|------|
| `mcp_start_server` | 317 | spawn stdio MCP server 进程 |
| `mcp_list_tools` | 380 | tools/list（返回 schema） |
| `mcp_call_tool` | 399 | tools/call（执行） |
| `mcp_substitute_env` | — | `${VAR}` 替换 |

前端 `mcpBridge.callTool(serverId, toolName, args)` 透传到 `plugin:mcp::call_tool`。

## 5. UI 组件

### 5.1 `CapabilityDropdown`

`packages/web/src/features/capabilities/components/CapabilityDropdown.tsx`

替代 `SkillSelector` / `MCPServerSelector` 在 chat 输入区的两份重复实现。

- 类别 chips 默认折叠到 6 个 + 「+N ▾」溢出菜单
- 列表区高度从 320px 提升到 420px，让更多 capability 在不滚动下可见
- `scope='chat-input'` 时显示 Skills + 已启用 MCP server
- `scope='session'` 时仅显示 Skills（用于会话创建表单）

挂载点：
- `packages/web/src/components/SessionPanel/index.tsx`（会话页）
- `packages/web/src/stage/components/ceo-chat.tsx`（老板页）

### 5.2 `MCPPanel`

`packages/web/src/components/SettingsPanel/mcp/MCPPanel.tsx`

- 系统 MCP + 企业 MCP 列表
- 顶部 `DefaultMcpBanner`：仅在 `minimax-mcp-js` 存在时显示，引导用户填写 API Key
- 卡片标题右上角 `默认` 徽标：`isDefault === true`
- 默认 MCP 隐藏删除按钮（可禁用不可卸载）

## 6. 跨平台 / 安全

- `MINIMAX_MCP_BASE_PATH` 默认 `${HOME}/Desktop/minimax-output`，跨平台用 `dirs::home_dir()` / `os.homedir()`，不硬编码 `/`
- `MINIMAX_API_KEY` 不在渲染端持久化；通过 `mcp_substitute_env` 在调用时从 Rust auth store 注入
- 跨平台命令：`scripts/setup-avatar-assets.mjs` 已用 `process.platform` 分流
