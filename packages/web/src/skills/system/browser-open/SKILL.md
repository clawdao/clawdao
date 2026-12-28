---
name: browser-open
description: Launch browser or check its status. Returns current state (is_open, url, title, tab_count). If already running, returns status without restarting. Auto-handles everything - no need to call browser_status first.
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

# Browser Open

启动浏览器。

## Parameters

| 参数 | 类型 | 必填 | 说明 |
|-----|------|-----|------|
| visible | boolean | 否 | True=显示窗口, False=后台运行，默认 True |
| ask_user | boolean | 否 | 是否先询问用户偏好，默认 False |

## Notes

- 如果浏览器已在运行，直接返回当前状态，不会重复启动
- 服务重启后浏览器会关闭，调用此工具会自动重新启动
- 无需先调用 `browser_status`，本工具已包含状态检查

## Related Skills

- `browser-status`: 检查状态
- `browser-navigate`: 导航到页面


## 推荐

对于多步骤的浏览器任务，建议优先使用 `browser_task` 工具。它可以自动规划和执行复杂的浏览器操作，无需手动逐步调用各个工具。

示例：
```python
browser_task(task="打开百度搜索福建福州并截图")
```

