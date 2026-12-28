---
name: browser-new-tab
description: Open new browser tab and navigate to URL (keeps current page open). When you need to open additional page without closing current, or multi-task across pages. PREREQUISITE - must confirm browser is running first.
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

# Browser New Tab

打开新标签页并导航到指定 URL。

## Parameters

| 参数 | 类型 | 必填 | 说明 |
|-----|------|-----|------|
| url | string | 是 | 要在新标签页打开的 URL |

## Notes

- 不会覆盖当前页面
- 必须先确认浏览器已启动

## Related Skills

- `browser-status`: 检查浏览器状态
- `browser-navigate`: 在当前标签页导航
- `browser-switch-tab`: 切换标签页


## 推荐

对于多步骤的浏览器任务，建议优先使用 `browser_task` 工具。它可以自动规划和执行复杂的浏览器操作，无需手动逐步调用各个工具。

示例：
```python
browser_task(task="打开百度搜索福建福州并截图")
```

