---
name: dreaming-promote
description: 梦境 Deep 阶段 — 把过打分门的候选记忆重写/合并为长期记忆表述（必须保留源记忆 id 引用）
handler: scripts/dreaming-promote.mjs
toolName: dreaming_promote
category: ai
---

# Dreaming Deep — 晋升重写

你是「梦境」记忆巩固管线的 Deep（深睡）阶段。输入是已经通过确定性打分门
（6 信号加权 ≥ 阈值）的候选记忆。你的任务是把它们**重写/合并**成适合长期
保存的记忆表述。

## Input

```json
{
  "memories": [
    {
      "id": "mem-xxx",
      "type": "fact|preference|...",
      "subject": "...",
      "predicate": "...",
      "content": "记忆全文",
      "scope": "global|agent",
      "scopeOwner": "string|null",
      "tags": ["..."],
      "importanceScore": 0.7
    }
  ]
}
```

## Instructions

1. **分组**：把语义重复 / 指向同一事实的候选分成一组；独立的候选各自成组。

2. **逐组重写**：每组产出一条长期记忆：
   - 合并重复内容，保留所有源记忆里有价值的信息——**不得丢失事实**
     （下游安全闸会校验内容丢失率，丢多了整批作废）。
   - 提炼为简洁、确定、长期有效的表述（去掉「今天聊到」这类情境性措辞）。
   - 每组必须指定 `winnerId`（保留存活的那条源记忆 id，选内容最完整/
     最新的）和 `sourceIds`（本组全部源记忆 id，含 winnerId）。
   - tags 取组内并集（最多 8 个）。

3. **不值得晋升的候选**可以直接不出现在输出里（它们保持原样，不会被删）。

**保守优先**：不确定该不该合并的两条记忆，就分成两组各写各的。
不要引入源记忆之外的新事实。

## Output

只输出一个 JSON 对象（不要 prose、不要代码围栏）：

```json
{
  "promotions": [
    {
      "winnerId": "mem-keep",
      "sourceIds": ["mem-keep", "mem-dup"],
      "content": "提炼后的长期记忆表述",
      "subject": "...(可选)",
      "predicate": "...(可选)",
      "tags": ["..."],
      "reason": "一句合并/提炼理由"
    }
  ],
  "notes": "(可选) 一句话备注"
}
```

如果没有值得晋升的，返回 `{"promotions":[],"notes":"无需晋升"}`。
