---
name: add-memory
description: 写入系统长期记忆。当用户说"记住/记下/记录/记一笔/备忘/记下来"或英文 remember/note/memorize/keep in mind/jot down/save this to memory 时，必须调用此工具。绝不要派给员工或用 <<tasks>> 标签。Record important information to ClawDao's v2 long-term memory. Use when user asks to remember, note, or save a fact / preference / rule.
system: true
handler: memory
tool-name: add_memory
category: Memory
---

# Add Memory

把信息写入 **ClawDao 系统长期记忆**（v2 SQLite 存储，所有员工可见，跨会话持久化）。

**绝不要把"记忆写入"派给员工**——员工会写到自己的 `~/.clawdao/workspace/<name>/MEMORY.md` 文件，不是系统记忆。

---

## 何时必须调用此工具

| 触发短语（中文） | 触发短语（英文） | 你的动作 |
|---|---|---|
| 记住 / 记下 / 记录 / 备忘 / 记一笔 / 记下来 | remember / note that / memorize / save to memory / keep in mind / jot down | **调用 add-memory** |
| 哦对了，存一下：... | oh, save this: ... | **调用 add-memory** |
| 把 X 记下来 | write down X | **调用 add-memory** |

**不调用**（这些不是记忆写入）：
- "记得明天带伞" / "记得给猫喂水" —— **待办/提醒**，走普通对话
- 问题、任务分配、闲聊 —— 走常规流程

---

## 参数

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `content` | string | ✅ | 要记住的内容。**去掉**触发短语（"记住"/"记下"/"remember"/"note:" 等）和客套（"请帮我"/"please"），保留事实本体，保持用户原语言。 |
| `type` | string | ✅ | `fact`（默认）/ `preference`（偏好/喜欢/like）/ `rule`（规则/必须/must）/ `skill` / `context` / `error` / `experience` |
| `scope` | string | ⬜ | `global`（默认，系统共享）/ `agent`（仅当前员工）/ `session`（仅当前会话） |
| `priority` | string | ⬜ | `long_term`（默认）/ `short_term` / `transient` / `permanent`（关键规则用） |
| `subject` | string | ⬜ | 实体名（"Alex"/"项目"/"客户"），用于去重 |
| `predicate` | string | ⬜ | 属性（"生日"/"role"/"preference"），配合 subject 做去重 |
| `tags` | string[] | ⬜ | 自由标签数组 |
| `importance` | number | ⬜ | 0-1，默认 0.5；≥ 0.8 视为永久 |
| `confidence` | number | ⬜ | 0-1，默认 1.0 |

---

## 正确调用示例

**例子 1 — 中文 + 事实**：
```
用户："记住 Alex 的生日是 6月14日"
→ 调用：content="Alex 的生日是 6月14日", type="fact", subject="Alex", predicate="生日"
```

**例子 2 — 中文 + 偏好**：
```
用户："记录：客户喜欢用 Email 沟通"
→ 调用：content="客户喜欢用 Email 沟通", type="preference"
```

**例子 3 — 中文 + 规则**：
```
用户："记一笔：所有 PR 必须先通过 typecheck"
→ 调用：content="所有 PR 必须先通过 typecheck", type="rule", priority="permanent"
```

**例子 4 — 英文**：
```
用户："remember that the API base URL is http://127.0.0.1:5291"
→ 调用：content="the API base URL is http://127.0.0.1:5291", type="fact"
```

**例子 5 — 自然语言变体**：
```
用户："哦对了存一下：明天周五发布 v2"
→ 调用：content="明天周五发布 v2", type="fact"
```

---

## ❌ 错误示范（绝对禁止）

```
用户："记录 Alex 的生日是 6月14日"

❌ 输出 <<tasks>>[{"description": "记录 Alex 的生日", "assignTo": "..."}]<</tasks>>
   → 派给员工 → 写到员工 workspace，不是系统记忆

❌ 纯文本回复"已记录"
   → 实际什么都没存

✅ 调用 add-memory，content="Alex 的生日是 6月14日"，type="fact"
```

---

## 相关工具

- `search-memory` — 检索已存储的记忆
- `get-memory-stats` — 记忆库统计
