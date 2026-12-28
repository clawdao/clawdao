# 会话与能力使用指南

> 用户文档 · 适用 v1.0.10+
> 配套架构文档：[docs/architecture/mcp-and-skills.md](../architecture/mcp-and-skills.md)

## 1. 什么是能力（Capability）

ClawDao 把所有可调用的工具统一叫做 **能力**，分两种：

- **Skill**：内置工具，例如网页搜索、写文件、定时任务
- **MCP 工具**：通过 MCP 协议（stdio / HTTP Streamable / SSE）注册的外部工具

会话和老板页右上角都有一个「能力」下拉框，可以同时浏览和勾选 Skill 和 MCP 工具。

## 2. 两种调用方式

### 2.1 自然语言（推荐）

直接说出你的需求：

> 用女声播报一段晚间新闻

LLM 会自动从已配置的 MCP 工具目录里挑选合适的工具（如 MiniMax-MCP-JS 的 `tts`），在回复中插入调用指令，调用结果回灌后再生成最终答复。

### 2.2 显式 @ 语法（精准）

如果你已经知道要调用哪个能力，可以直接写：

```
@mcp:minimax-mcp-js:tts voice="female" text="晚间新闻"
```

或：

```
@skill:web-search query="btc usd"
```

支持的形态：

- `@skill:<skill-id> key=value key2="value with spaces"`
- `@mcp:<server-id>:<tool-name> key=value`
- 引号字符串支持单引号和双引号
- 同一消息可以混合多个 invocation

> 注意：`@` 前缀的 invocation 不会出现在 LLM 看到的消息里，**只在执行完成后**作为 tool_result 上下文回灌。LLM 仍然按自然语言部分回答你。

## 3. 类别折叠

下拉框里类别很多。v1.0.10 起：

- 前 6 个类别直接显示
- 其余类别折叠到 `+N ▾` 溢出按钮里
- 列表区变高（420px），不滚动就能看更多能力

## 4. MiniMax-MCP-JS 第一次使用

`minimax-mcp-js` 是系统默认 MCP，开箱即可使用。但你需要：

1. 进入 **设置 → MCP**
2. 找到 `minimax-mCP-JS` 卡片，右上角有「默认」徽标
3. 点击「配置 API Key」按钮
4. 在弹窗里填写 `MINIMAX_API_KEY`（从 https://api.minimaxi.com 获取）
5. 「启用」该 MCP

> `MINIMAX_MCP_BASE_PATH` 默认 `${HOME}/Desktop/minimax-output`，跨平台自动适配。生成的文件会落到这里。

## 5. 常见问题

### 5.1 显式 @ 没生效

- 检查 server-id 拼写。已启用的 MCP id 在「MCP」列表里能看到。
- 检查必填环境变量是否已配置（MCP 卡片上的红色「待配置」徽标）。
- 在 DevTools Console 里看 `[toolLoop]` 或 `[useCeoChat] preExecute failed` 日志。

### 5.2 LLM 没调用 MCP

- 检查 system prompt 里是否包含「## MCP 工具目录」段落。
- 该 MCP 必须处于「启用」状态（绿色 ✅）。
- 某些 LLM 不擅长 emit `<<tool:...>>` 标签，可以显式提示：「请使用 minimax-mcp-js 的 tts 工具播报」。

### 5.3 删除默认 MCP 后又出现

设计如此。`minimax-mcp-js` 是系统默认 MCP，首启自动 seed。你可禁用、不可卸载（删除按钮已隐藏）。如确需彻底清除，编辑 `data/mcpRegistry.json` 并重启。
