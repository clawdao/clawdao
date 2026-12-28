-- 177_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：177 / 180（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W2-1 —— **持久化知识图谱**（D7）。
--
-- ## 为什么需要它
--
-- plan §2 D7：「**不复活** `knowledgeGraph.ts` 内存版；新建持久化表，节点三类合一
-- （文件 / 记忆 / 实体），图由 sidecar 维护、前端只渲染」。
-- 内存版（`packages/web/src/services/memory/knowledgeGraph.ts`，255 行 / 17 个导出）
-- 有三个问题：**零生产调用**、**无法跨进程**（渲染进程重启就空）、**无法持久化**；
-- 而且它的文件头写着「Storage: SQLite `kg_nodes` / `kg_edges`（logical; in-memory cache for now）」
-- —— **那句话是假的**，它从来没有碰过 SQLite。
--
-- ADR-007 的「备选 B」当年写的是「v1.0.12 时机未到，in-memory 已经够用；v1.0.13 考虑加
-- SQL persistence」—— 本文件就是那句「考虑」落地（ADR-007 已同步补注）。
--
-- ## 节点 / 边的来源（全部是**已有真值**，不新造数据）
--
-- | 节点 | 来源 |
-- |---|---|
-- | `file` | W1-1 的 `kb_file_index`（当前空间根） |
-- | `memory` | `memory_kb_links` JOIN `memories_v2`（只收**有链接**的记忆，否则图会被无关记忆撑爆） |
--
-- | 边 | 来源 |
-- |---|---|
-- | `wiki` / `md` | `space-links.ts#buildSpaceEdges`（**唯一**的链接解析实现，W1-3） |
-- | `memory-reference` / `memory-source` | `memory_kb_links`（`relationship` 列） |
--
-- ## ⚠️ 与 plan D7 字面的偏离：**实体节点本轮不做**（如实记录，不是遗漏）
--
-- D7 写「节点三类合一（文件 / 记忆 / 实体）」，但**实体没有生产数据源**：
-- · 旧的内存版图谱（`person` / `place` / `concept` / `event` / `org` / `tool`）**零写入方**；
-- · `kbBridge.ts#onKbDocumentCreated` 虽然有 `entities?` 参数，但**唯一的生产调用点**
--   （`services/adapters/kbAdd.ts`）不传它 ⇒ 永远走 `['(doc)']` 兜底。
-- ⇒ 没有数据就不凭空造（造出来只会是一堆永远孤立的节点）。等有真实的实体抽取通路
--   （L2/L4 落地后）再加 `kind = 'entity'`。
--
-- ## 为什么**每次同步整表重建**（不做增量）
--
-- 图是**派生数据**：真值在 `kb_file_index`（文件）与 `memory_kb_links`（记忆）里。
-- 增量维护要处理「换空间根 / 删文件 / 删记忆 / 链接失效」四种删除，漏一种就是幽灵节点；
-- 而整表重建是一次事务里的 `DELETE` + 批量 `INSERT`，成本与索引规模同阶（万级文件也很快）。
-- ⇒ `kg_sync` 整表重建；`created_at` 保留**首次出现**时间（`INSERT OR IGNORE` 语义由
--   sidecar 显式实现，见 `commands/space-kg.ts`）。
--
-- ## 为什么边表不建外键
--
-- 与 `memory_kb_links`（127）同款：节点会被整表重建，外键会让「先删后插」的顺序变成硬约束，
-- 而 `PRAGMA foreign_keys` 在开库时是**开**的 ⇒ 加外键等于把重建顺序焊死。
-- 完整性由 `kg_sync` 保证（它在一个事务里同时写节点与边）。

CREATE TABLE IF NOT EXISTS kg_nodes (
  id         TEXT PRIMARY KEY,          -- 'file:<相对路径>' / 'memory:<记忆 id>'
  kind       TEXT NOT NULL,             -- 'file' | 'memory'
  label      TEXT NOT NULL,
  props_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kg_edges (
  id         TEXT PRIMARY KEY,          -- 'link:<from>-><to>' / 'mem:<memoryId>-><docId>'
  from_id    TEXT NOT NULL,
  to_id      TEXT NOT NULL,
  relation   TEXT NOT NULL,             -- 'wiki' | 'md' | 'memory-reference' | 'memory-source'
  weight     REAL NOT NULL DEFAULT 1,
  props_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 上次同步时间（图的「新鲜度」）。单独一张键值表：它不是节点也不是边，
-- 塞进 `kg_nodes` 会让「节点数」失真、塞进 `space_settings` 会把「空间根真值」与
-- 「派生数据的新鲜度」混在一起。
CREATE TABLE IF NOT EXISTS kg_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_kg_nodes_kind ON kg_nodes(kind);
CREATE INDEX IF NOT EXISTS idx_kg_edges_from ON kg_edges(from_id);
CREATE INDEX IF NOT EXISTS idx_kg_edges_to   ON kg_edges(to_id);
