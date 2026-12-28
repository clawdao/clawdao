---
title: "ADR-012: 工作流 DSL JSON 选择（v1.0.17）"
type: adr
status: accepted
date: 2026-10-11
last_updated: 2026-10-11
author: Codex
parent: docs/plans/v1/06-multimodal-pipeline.md
decides: v1.0.17 多模态生产 / 工具中心工作流 v2
audience: 维护者 / 贡献者
---

# ADR-012: 工作流 DSL 选择

## 状态

**已接受** — 2026-10-11，v1.0.17 阶段。v1.3 多模态生产 4 子阶段全部完成。

## 决策

工作流 DSL 选择 **JSON** 而非 **YAML**。

### 12.1 JSON DSL

```ts
interface Workflow {
  id: string;
  name: string;
  version: string;
  description?: string;
  inputs: Array<{ name: string; type: string; required?: boolean }>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  timeoutMs?: number;
}
```

### 12.2 6 种节点 kind

- `skill` — 内部 skill
- `agent` — Agent
- `mcp` — MCP 工具
- `cron` — 定时触发
- `aigc` — AIGC 任务
- `output` — 输出

### 12.3 3 个内置工作流

1. `podcast-to-blog` — 播客转博客
2. `video-clip-highlights` — 视频精彩片段
3. `knowledge-base-update` — 知识库更新

### 12.4 验证

`validateWorkflow()`:
- 检查未知节点引用
- 环检测（DFS 3-colour）
- 返回 `errors: string[]`

## 理由

**为什么 JSON 而不是 YAML？**
- React Flow 原生支持 JSON
- 无需 `js-yaml` 依赖（TypeScript 一行 JSON.parse 即可）
- 易于 schema 验证（Zod / TypeScript 类型）
- 性能更好（解析速度）

**为什么不直接用 React Flow 自带格式？**
- React Flow 关注 UI 渲染而非"工作流执行语义"
- 我们的 DSL 关注"输入输出 + 依赖"而非"UI 坐标"
- 解耦让 DSL 可被 CLI / API 直接消费

## 后续

- v1.0.17 followup: workflowRunner.ts (DSL → DAG execution)
- v1.0.17 followup: 拆分 ModelTab.tsx (2108 → 5 子文件)
- v1.0.17 followup: 集成 React Flow UI（在 AIGCPanel 内）
