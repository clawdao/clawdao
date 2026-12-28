---
name: browser-type
description: Type text into input fields on webpage. When you need to fill forms, enter search queries, or input data. PREREQUISITE - must use browser_navigate first. May need to click field first for focus.
system: true
handler: mcp
tool-name: mcp__playwright__playwright_type
category: Browser
# v1.0.33 / plan 075 W3 —— ⭐ **根因修复**：`tool-name` 原来写的是旧 dispatch
# handler 的命名（`browser_navigate`），而 Pi 实际注册的是 MCP 工具
# （`mcp__playwright__playwright_navigate`）⇒ LLM 按旧名调必然「工具未找到」。
# 现在 frontmatter 直接写真实工具名 ⇒ 恒定层那块映射表可以整块删掉。
# ⚠️ `tool-name` / `handler` 都**没有任何代码读取**（全仓 grep 零命中）⇒ 纯文档字段。
---

# Browser Type

在输入框中输入文本。

## Parameters

| 参数 | 类型 | 必填 | 说明 |
|-----|------|-----|------|
| selector | string | 是 | 输入框的 CSS 选择器 |
| text | string | 是 | 要输入的文本 |

## Examples

**在搜索框输入**:
```json
{"selector": "input[name='q']", "text": "ClawDao"}
```

**填写用户名**:
```json
{"selector": "#username", "text": "admin"}
```

## Prerequisites

- 必须先用 `browser_navigate` 打开目标页面
- 如果输入框没有焦点，可能需要先点击

## Notes

- 支持中文输入
- 输入会追加到现有内容（如需清空请先选中）

## Related Skills

- `browser-navigate`: 先导航到页面
- `browser-click`: 点击输入框获取焦点


## 推荐

对于多步骤的浏览器任务，建议优先使用 `browser_task` 工具。它可以自动规划和执行复杂的浏览器操作，无需手动逐步调用各个工具。

示例：
```python
browser_task(task="打开百度搜索福建福州并截图")
```

