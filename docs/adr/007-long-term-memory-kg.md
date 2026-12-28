---
title: "ADR-007: 长期记忆 + 知识图谱 + 主动 recall（v1.0.12）"
type: adr
status: accepted
date: 2026-09-06
last_updated: 2026-09-06
author: Codex
parent: docs/plans/v1/05-employee-self-evolution.md
decides: v1.0.12 数字员工记忆系统深化
audience: 维护者 / 贡献者
---

# ADR-007: 长期记忆 + 知识图谱 + 主动 recall

## 状态

**已接受** — 2026-09-06，v1.0.12 阶段。

## 背景

v1.0.0 的 `services/memory/` 模块（v2.10 ~ v2.16 累积）已经实现了：
- SemanticMemory（11 种类型 + 4 种 priority + 3 种 scope）
- Episode（情景记忆）
- Scratchpad（临时草稿）
- KB ↔ Memory 桥接

但缺少 **跨 session 持久化** + **知识图谱** + **主动 recall** 这 3 个数字员工"自演化"的核心能力。

## 决策

### 7.1 长期记忆（LongTermMemory）

```ts
interface MemoryFact {
  id: string;
  userId: string;
  content: string;
  embedding?: number[];  // 1536 维
  tags: string[];
  createdAt: number;
  lastAccessedAt: number;
  accessCount: number;
  archived: boolean;
}
```

特点：
- 跨 session 持久化（per userId）
- 自动去重（content hash 命中 → bump accessCount 而非 insert）
- 自动衰减（90 天未访问 + accessCount < 3 → 归档）
- 容量上限（每用户 500 facts）
- preferences：key-value 用户偏好

### 7.2 知识图谱（KnowledgeGraph）

```ts
type KGNodeType = 'person' | 'place' | 'concept' | 'event' | 'org' | 'tool';
interface KGNode { id; userId; label; type; properties; createdAt }
interface KGEdge { id; userId; from; to; relation; weight; createdAt }
```

操作：
- BFS / DFS（maxDepth 控制）
- 最短路径（Dijkstra 风格，weight 高 = 距离短）
- 自动 prune（weight < 0.3 的边自动删除）

### 7.3 主动 recall（ProactiveRecall）

```ts
recall(input: string, modelState: ModelState, options?: RecallOptions): Promise<RecallResult>
```

策略：
- `vector`：cosine 相似度（调用 embedding API；离线时 hash fallback）
- `keyword`：token overlap fallback
- `auto`：try vector first, fall back to keyword

约束：
- 最多 3 条 fact
- 最多 500 token
- 调用后自动 bump accessCount（衰减用）

### 7.4 集成路径

```
SessionPanel.sendMessage(text)
  → before daoBusSlice.sendBusEvent:
    → recall(text, state.model.entries)
    → 把 RecallResult.facts 注入到 history 系统消息里
  → 然后再发出 input:text
```

## 理由

**为什么需要长期记忆？**
- 用户偏好（暗色模式 / 语言 / 工作时间）跨 session 一致
- 90 天衰减是"自然遗忘" — 不需要的就让它淡出
- 自动去重避免同一条偏好存多份

**为什么需要知识图谱？**
- "X 知道 Y" / "X 在 Y 工作" 这种关系无法用 flat fact 表示
- 图遍历支持"间接关系"查询（X 是否与 Y 有共同联系人）
- entity-relation 抽取是 LLM 的强项，可以后续自动 build

**为什么需要主动 recall？**
- 用户每次发消息都手动指定 context 是不现实的
- 主动 recall 把"上下文维护"自动化
- 与 v1.0.10 cron / v1.0.11 tool recommendation 共同构成"主动规划"三角

**为什么用 1536 维？**
- OpenAI text-embedding-3-small 的默认维度
- 与业界标准对齐
- 1536 维足以表示大多数语义

**为什么用 90 天衰减？**
- 平衡"忘记太久远的细节"和"保留长期偏好"
- 频繁访问（accessCount >= 3）不衰减 — 重要的事不遗忘
- 可配置（v1.5+ 考虑加 settings）

## 备选方案

### 备选 A：纯 LLM-managed memory
- 让 LLM 决定记忆什么 / 忘记什么
- 缺点：成本高 + 难以审计 + LLM 幻觉
- 结论：不采纳，本地存储 + 显式衰减更可控

### 备选 B：用 SQLite 完整 schema（kg_nodes / kg_edges 表）
- 立即全 SQL 化
- 缺点：v1.0.12 时机未到，in-memory 已经够用
- 结论：v1.0.12 先 in-memory，v1.0.13 考虑加 SQL persistence

> **补注（2026-12-06，v1.0.38 / plan 166 W2-1）**：那句「考虑加 SQL persistence」已落地 ——
> migration `177` 建 `kg_nodes` / `kg_edges` / `kg_meta`，由 sidecar `commands/space-kg.ts`
> 维护（`kg_sync` / `kg_graph` / `kg_status`），渲染侧只渲染。
> ⚠️ **不是复活本 ADR 描述的内存版**：`packages/web/src/services/memory/knowledgeGraph.ts`
> 从未有过生产调用方（只有它自己的测试引用），已随本轮**删除**。
> ⚠️ 与本 ADR 的实体关系设想**有意不同**：本轮节点只有 **文件 / 记忆** 两类 ——
> 实体节点**零生产数据源**（`onKbDocumentCreated` 的 `entities?` 在唯一生产调用点不传），
> 没有数据就不凭空造；等有真实抽取通路（L2 / L4）再加 `kind = 'entity'`。
> 实施记录见 `docs/plans/v1/v1.0.38/166-space-knowledge-base.md` §4.19。

### 备选 C：用 Neo4j 之类专用图数据库
- 强大但部署复杂
- 缺点：增加外部依赖
- 结论：不采纳，简单场景 in-memory 即可

## 影响

### 影响的文件

- `packages/web/src/services/memory/longTerm.ts` — 长期记忆（新增 282 行）
- `packages/web/src/services/memory/knowledgeGraph.ts` — 知识图谱（新增 209 行）
- `packages/web/src/services/memory/proactiveRecall.ts` — 主动 recall（新增 187 行）
- 3 个测试文件（+30 个测试）

### 兼容性

- 现有 `SemanticMemory` / `Episode` / `Scratchpad` 不变
- 长期记忆是"上层建筑"（cross-session），不与现有 memory 类型冲突
- KG 是"补充数据源"（entity-relation），与现有 memory 并存

### 性能

- 长期记忆 add/get：O(1) ~ O(N)（N=500 上限）
- 知识图谱 BFS/DFS：O(V + E)
- recall：~1 次 embedding API 调用（~200ms）；keyword 路径 < 1ms

### 测试

- 30 个新测试（12 longTerm + 11 knowledgeGraph + 7 proactiveRecall + 0 KG utils）

## 后续

- v1.0.13 CEO 主动规划：sub-task 派单时消费 recall 结果
- v1.5 可观测性：telemetry 统计 recall hit rate
- ~~v2.0+：SQLite 持久化 + 图谱可视化 UI（v1.0 期间不增 UI）~~ ⇒ **持久化已在 v1.0.38 落地**（见上方「备选 B」补注）；图谱 UI 由 plan 166 W1-5（零依赖布局）+ W2-2（换数据源到 `kg_graph`）承担
