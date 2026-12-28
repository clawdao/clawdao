---
name: schedule-task
description: Create scheduled task or reminder. IMPORTANT - must actually call this tool to create task. Just saying 'OK I will remind you' does NOT create the task. Task types - (1) reminder for simple messages, (2) task for AI operations.
system: true
handler: scheduled
tool-name: schedule_task
category: Scheduled Tasks
---

# Schedule Task

创建定时任务或提醒。

## Important

**必须调用此工具才能创建任务！只是说"好的我会提醒你"不会创建任务！**

## Tool Call Format

在你的回复中输出 JSON 块（**单行、无注释、无多余说明**）：

```
<<scheduled>>{"name": "...", "content": "...", "triggerType": "...", "triggerConfig": {...}}<</scheduled>>
```

**严禁在 JSON 块前后写大段元说明（如"好的，我来创建..."、"现在我需要先获取..."）。** 用户原话里没说的话不要替用户写进 `name` 或 `content`。LLM 的解释/计划文本必须放在 JSON 块之外的 chat 回复里。

## Field Rules（必读）

| 字段 | 规则 | 反例 |
|------|------|------|
| `name` | 来自用户原话的核心意图，**不超过 20 字**，不包含"好的"、"我来创建"、"任务"、引号、Markdown | ❌ `好的 我来创建这个任务 \`get-...\`` <br> ✅ `查询辽宁天气` |
| `content` | **用户原话里描述要做什么的句子**（≤ 200 字），不含问候、工具调用痕迹、自我解释 | ❌ `好的，我来创建这个定时任务。\n'get-chat-history' - 获取当前时间...` <br> ✅ `查询辽宁的天气并告诉我` |
| `triggerType` | 仅取 `once` / `interval` / `cron` 三选一 | — |
| `triggerConfig` | 与 `triggerType` 严格对应（见下） | — |

### triggerType 选择决策树

1. 用户给了**具体某个时间点**（"在 12:50"、"明天 8 点"、"5 分钟后"）→ `once` + `onceAt: "YYYY-MM-DD HH:mm"`
2. 用户给了**固定间隔**（"每 30 分钟"、"每小时"）→ `interval` + `intervalSeconds`
3. 用户给了**固定时间点的重复规则**（"每天 9 点"、"每周一早上 8 点"）→ `cron` + `cronExpression`
4. **没有明确时间信息** → 不要输出 `<<scheduled>>` 块；改为在 chat 回复里**反问用户**："请告诉我具体什么时间？"

### cronExpression 五字段格式（必读）

`分 时 日 月 周`，**不写秒**。例：

| 用户原话 | 正确的 cronExpression |
|---------|---------------------|
| 每天 9 点 | `0 9 * * *` |
| 每天 12:50 | `50 12 * * *` |
| 每周一早上 8 点 | `0 8 * * 1` |
| 每个工作日 9 点 | `0 9 * * 1-5` |

**严禁**用 5 字段 cron 表达一次性时间（一次性必须用 `once` + `onceAt`）。

## Parameters（工具 schema 字段）

| 参数 | 类型 | 必填 | 说明 |
|-----|------|-----|------|
| name | string | 是 | 任务名称（≤ 20 字） |
| content | string | 是 | 任务描述（用户原话） |
| triggerType | string | 是 | `once` / `interval` / `cron` |
| triggerConfig | object | 是 | 触发配置 |

## Trigger Config

**once（一次性）**:
```json
{"onceAt": "2026-06-13 12:50"}
```

**interval（间隔执行）**:
```json
{"intervalSeconds": 1800}
```

**cron（cron 表达式，5 字段）**:
```json
{"cronExpression": "50 12 * * *"}
```

## Examples

✅ **正确示例 1 — 用户说"请在 12:50 查询辽宁的天气"**:
```
<<scheduled>>{"name": "查询辽宁天气", "content": "查询辽宁的天气并告诉我", "triggerType": "once", "triggerConfig": {"onceAt": "2026-06-13 12:50"}}<</scheduled>>
```

✅ **正确示例 2 — 用户说"每天 9 点提醒我看上海天气"**:
```
<<scheduled>>{"name": "上海天气提醒", "content": "查询上海天气并通知我", "triggerType": "cron", "triggerConfig": {"cronExpression": "0 9 * * *"}}<</scheduled>>
```

✅ **正确示例 3 — 用户说"每 30 分钟检查服务器状态"**:
```
<<scheduled>>{"name": "服务器状态检查", "content": "检查服务器状态并报告异常", "triggerType": "interval", "triggerConfig": {"intervalSeconds": 1800}}<</scheduled>>
```

❌ **错误示例 — 元文本污染**:
```
好的，我来创建这个定时任务。
'get-chat-history' - 获取当前时间...
<<scheduled>>{"name": "好的 我来创建这个任务 `get-...", "content": "好的，我来创建这个定时任务。\n'get-chat-history' - 获取当前时间...", "triggerType": "cron", "triggerConfig": {"cronExpression": "0 9 * * *"}}<</scheduled>>
```

❌ **错误示例 — 时间错配（12:50 被错配为 0 9 * * *）**:
```
<<scheduled>>{"name": "查询天气", "content": "...", "triggerType": "cron", "triggerConfig": {"cronExpression": "0 9 * * *"}}<</scheduled>>
```

❌ **错误示例 — 一次性任务错用 cron**:
```
<<scheduled>>{"name": "明天8点提醒", "content": "...", "triggerType": "cron", "triggerConfig": {"cronExpression": "0 8 14 6 *"}}<</scheduled>>
```

## Related Skills

- `list-scheduled-tasks`: 查看已创建的任务
- `cancel-scheduled-task`: 取消任务
- `update-scheduled-task`: 修改任务


