---
name: daily-consolidate
description: 每日记忆合并 — 去重、衰减、LLM 审查、提升候选记忆为 KB 文档
handler: scripts/daily-consolidate.mjs
toolName: daily_consolidate
category: ai
---

# Daily Memory Consolidator

每日执行一次（或手动触发），对全量语义记忆做一次"扫除整理"：去重、衰减、
合并 / 删除明显错误的记忆，并标记可以提升为 KB 文档的记忆。

设计参考：上游 consolidator 模式（dedup + decay + LLM review）+ Phase 5 of redesign plan.

## Input

```json
{
  "memories": [
    {
      "id": "mem-xxx",
      "type": "fact|preference|...",
      "subject": "...",
      "predicate": "...",
      "content": "...",
      "scope": "global|agent|session",
      "scopeOwner": "string|null",
      "tags": ["..."],
      "confidence": 0.85,
      "importanceScore": 0.5,
      "accessCount": 3,
      "createdAt": "ISO",
      "updatedAt": "ISO"
    }
    // ...
  ],
  "model": "claude-haiku-4-5-20251001 (default)"
}
```

## Instructions

Examine the full memory list. Group by **subject + predicate** within the same
scope/owner. For each group:

1. **Pure duplicates** (identical or near-identical content) → keep the one
   with highest confidence, mark others for deletion.

2. **Semantic dupes** (same fact phrased differently, e.g. "用户用 React"
   and "项目使用 React 框架") → propose a `merge` with the union of tags +
   max confidence + max importanceScore. Pick the clearer phrasing.

3. **Contradictions** (e.g. "Alice 是前台" vs "Alice 是研发部经理") → keep
   only the most recent one (`updatedAt` DESC). Mark older as superseded.

4. **Junk / hallucinated** entries (contradicts other facts, low confidence,
   empty subject) → mark for deletion.

5. **Promotion candidates** — memories that satisfy ALL of:
   - priority in {`long_term`, `permanent`}
   - accessCount ≥ 5
   - importanceScore ≥ 0.7
   - content length ≥ 50 chars
   - no existing kbSourceIds
   Recommend `promote` to KB so they become long-form documents.

6. **Cross-scope exact duplicates** — ONLY when subject + predicate + content
   are completely identical and the copies differ solely in scope/scopeOwner
   (e.g. the same fact stored once in `global` and once in an `agent` scope):
   propose a merge keeping the `global` copy (visible to everyone) and
   superseding the redundant ones. Never merge memories that merely look
   similar across scopes — scope isolation is intentional (§5.3), so when
   content differs in any way, leave each scope's copy alone.

Skip memories the consolidator should leave alone — when in doubt, do nothing.
**Conservative > aggressive.** Each delete/merge reduces the user's working
memory; better to be cautious.

## Output

Return a single JSON object:

```json
{
  "deletions": ["mem-id-1", "mem-id-2"],
  "merges": [
    {
      "winnerId": "mem-keep",
      "loserIds": ["mem-1", "mem-2"],
      "mergedContent": "...",
      "mergedTags": ["..."],
      "mergedConfidence": 0.9,
      "mergedImportanceScore": 0.8
    }
  ],
  "promotions": [
    {
      "memoryId": "mem-xxx",
      "kbTitle": "建议的KB文档标题",
      "kbSummary": "150字以内的摘要"
    }
  ],
  "notes": "(可选) 给用户的合并报告，最多2句话"
}
```

If nothing to do, return `{"deletions":[],"merges":[],"promotions":[],"notes":"无需合并"}`.
Output only JSON — no prose, no fence.
