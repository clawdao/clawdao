---
name: browser-list-tabs
description: List all open browser tabs with their index, URL and title. When you need to check what pages are open, manage multiple tabs, or find a specific tab to switch to.
system: true
handler: mcp
tool-name: mcp__playwright__playwright_tabs
category: Browser
# v1.0.33 / plan 075 W3 —— ⭐ **根因修复**：`tool-name` 原来写的是旧 dispatch
# handler 的命名（`browser_navigate`），而 Pi 实际注册的是 MCP 工具
# （`mcp__playwright__playwright_navigate`）⇒ LLM 按旧名调必然「工具未找到」。
# 现在 frontmatter 直接写真实工具名 ⇒ 恒定层那块映射表可以整块删掉。
# ⚠️ `tool-name` / `handler` 都**没有任何代码读取**（全仓 grep 零命中）⇒ 纯文档字段。
---

# Browser List Tabs

列出所有打开的标签页。

## Parameters

无参数。

## Returns

每个标签页的信息：
- 索引（从 0 开始）
- URL
- 页面标题

## Related Skills

- `browser-switch-tab`: 切换标签页
- `browser-new-tab`: 新建标签页


## 推荐

对于多步骤的浏览器任务，建议优先使用 `browser_task` 工具。它可以自动规划和执行复杂的浏览器操作，无需手动逐步调用各个工具。

示例：
```python
browser_task(task="打开百度搜索福建福州并截图")
```

