---
name: memory-extract
description: 从会话对话中提取结构化语义记忆（事实、偏好、规则、错误、经验）
handler: scripts/memory-extract.mjs
toolName: memory_extract
category: ai
---

# Memory Extract

Extract structured memories from a conversation turn or full session. The
extraction is intentionally conservative: prefer **fewer high-quality memories
over many noisy ones**. When in doubt, skip.

## Input

```json
{
  "sessionId": "string — current session ID",
  "scope": "global | agent | session — where to record",
  "scopeOwner": "string | null — agentId or sessionId",
  "messages": [
    { "role": "user|assistant|system", "content": "string" }
  ],
  "quickMemories": [
    // optional — memories already extracted by the regex layer.
    // Use these to avoid re-extracting the same facts.
    { "type": "fact|preference|...", "subject": "...", "predicate": "...", "content": "..." }
  ],
  "model": "claude-haiku-4-5-20251001 (default)"
}
```

## Extraction Instructions

Inspect the conversation and produce **only durable, reusable** memories.
Skip pleasantries, single-use questions, and content that is only relevant
to this exact moment.

For each candidate memory, classify by **type**:

| Type | When to use | Example |
|------|-------------|---------|
| `fact` | objective fact about user, project, environment | "项目使用 React 18 + TypeScript" |
| `preference` | user's stated or implied preference | "用户喜欢简洁、技术性的回答" |
| `rule` | policy, convention, procedure | "代码提交前必须跑 lint" |
| `skill` | a reusable technique or how-to | "用 ripgrep 比 grep 更快" |
| `context` | situational context that may matter later | "当前在 2.16 迭代" |
| `error` | mistake, pitfall, lesson learned | "这个 API 有 rate limit" |
| `experience` | success story / what worked | "用 worktree 并行开发效果好" |
| `persona` | personality / style trait | "CEO 偏好决策性回答" |
| `org` | organization fact | "Alice 是前台" |
| `session_meta` | high-level session summary | "上周讨论了记忆架构" |

For each memory, also extract **subject + predicate** when possible — this
is what enables write-time dedup. Examples:

| Content | Subject | Predicate |
|---------|---------|-----------|
| 用户喜欢简洁的回答 | user | likes-style |
| 项目用 pnpm | project | uses-tool |
| Alice 是前台 | Alice | role |

Set **priority** based on durability:
- `transient` — only relevant in this session (1 day TTL)
- `short_term` — useful for the next few days (3 day TTL)
- `long_term` — useful for the next month (30 day TTL)
- `permanent` — true forever (no TTL)

Set **confidence** (0–1) by how clearly the conversation states this fact.

Set **importanceScore** (0–1) by how often this is likely to be useful in
future retrievals.

## Episode Summary

Also produce one **episode** that summarizes the whole conversation:
- `goal` — what the user was trying to accomplish
- `outcome` — `success`, `partial`, `failed`, or `unknown`
- `summary` — ≤ 2 sentences

## Scratchpad Update

If the conversation touched on what the user is currently working on, propose
a **scratchpad** update — overwriting fields the conversation made clear:
- `currentFocus` — one sentence
- `nextSteps` — up to 3 short bullets
- `openQuestions` — up to 3 short questions

## Output

Return a single JSON object with this exact shape:

```json
{
  "extracted": [
    {
      "type": "fact",
      "priority": "long_term",
      "subject": "user",
      "predicate": "likes-style",
      "content": "用户喜欢简洁、技术性的回答",
      "tags": ["style", "preference"],
      "confidence": 0.85,
      "importanceScore": 0.7
    }
  ],
  "episode": {
    "goal": "实现记忆系统",
    "outcome": "partial",
    "summary": "完成了 Phase 0 的 schema 和 storage 层"
  },
  "scratchpad": {
    "currentFocus": "Phase 1 LLM extractor",
    "nextSteps": ["完成 retrieval", "接入 session hooks"],
    "openQuestions": []
  }
}
```

Return `{"extracted":[],"episode":null,"scratchpad":null}` if nothing in this
conversation is worth remembering. **Do not invent memories to fill the array.**

Output only JSON — no prose, no markdown fence.
