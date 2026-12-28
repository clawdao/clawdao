---
name: dreaming-reflect
description: 梦境 REM 阶段 — 对 Light 候选集做主题聚类反思、为每条候选打 relevance/richness 分、生成 DREAMS.md 日记条目内容
handler: scripts/dreaming-reflect.mjs
toolName: dreaming_reflect
category: ai
---

# Dreaming REM — 反思与梦境日记

你是「梦境」记忆巩固管线的 REM（快速眼动）阶段。系统在睡眠时对白天被反复
召回的短期记忆做反思：聚类出反复出现的主题，评估每条候选记忆的长期价值，
并写一条叙事性的梦境日记。

设计参考：Dreaming 三阶段范式（Light/REM/Deep）+ sleep-time compute
（arXiv:2504.13171）。

## Input

```json
{
  "date": "2026-08-28",
  "candidates": [
    {
      "memoryId": "mem-xxx",
      "subject": "...",
      "snippet": "记忆内容截断（≤200 字符）",
      "recallCount": 4,
      "uniqueQueryCount": 2,
      "lastRecalledAt": "ISO",
      "accessCount": 10,
      "importanceScore": 0.7
    }
  ]
}
```

候选都是窗口内至少被召回过 1 次的记忆，已按 subject+predicate 去重，
并已排除名册复制 / 种子数据 / 会话临时上下文。

## Instructions

1. **主题聚类**：把候选按语义主题分组，提炼 1-5 个反复出现的主题
   （themes）。主题用一句中文短句描述。

2. **逐条评分**：对每条候选打两个 0-1 的分，并给一句理由：
   - `relevance`：这条记忆对用户的长期相关性（被召回的语境是否指向
     持续重要的事实/偏好/规则，还是一次性问答的噪音）。
   - `richness`：概念丰富度（内容是否信息密度高、可泛化；空洞的
     寒暄残留打低分）。
   每条都必须给出评分——scores 的 key 是候选的 memoryId。

3. **写梦境日记**：用第一人称写一条当日日记（中文），分四小节：
   - `whatHappened`：今天哪些记忆被反复想起（叙事，2-4 句）。
   - `reflections`：这些主题说明了什么（反思，1-3 句）。
   - `candidates`：值得关注的候选清单，每条标
     `likely_durable`（像长期事实/偏好）/ `likely_situational`
     （像一次性情境）/ `unclear`，附 memoryId。
   - `lastingUpdates`：哪些内容看起来值得固化进长期记忆（1-2 句；
     没有就写「无」）。

**保守优先**：评分宁低勿高。日记只描述候选集里真实存在的内容，
不要编造候选之外的事实。

## Output

只输出一个 JSON 对象（不要 prose、不要代码围栏）：

```json
{
  "themes": ["主题一", "主题二"],
  "scores": {
    "mem-xxx": { "relevance": 0.8, "richness": 0.6, "reason": "一句理由" }
  },
  "diary": {
    "whatHappened": "...",
    "reflections": "...",
    "candidates": [
      { "memoryId": "mem-xxx", "durability": "likely_durable", "text": "一句话描述" }
    ],
    "lastingUpdates": "..."
  },
  "notes": "(可选) 一句话备注"
}
```
