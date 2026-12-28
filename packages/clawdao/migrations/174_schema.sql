-- 174_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：174 / 180（原实现容错：失败也继续）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W1-1 —— **空间文件索引**（Obsidian 式元数据缓存 + FTS5 正文索引）。
--
-- ## 两张表各管一件事
--
-- · `kb_file_index` —— **元数据缓存**：size / mtime / content_hash + 解析出来的
--   headings / tags / links。增量判据 = **(size, mtime) 先筛 → content_hash 确认**
--   ⇒ 没变的文件**连读都不读**（plan §2「避免每次读全文」）。
-- · `kb_file_fts` —— **正文索引**：按 W0-7 实测裁决（真实语料 1023 md / 4.37 MB，
--   以原始文本 `LIKE` 为真值）用**字符级切分 shadow 列 + `unicode61`**，
--   体积只有 1.10×（trigram 是 2.27× 且 2 字查询全灭）。
--   ⚠️ **查询串必须同样切分** ⇒ 单一 `segmentCjk()` 被索引与查询共用
--   （`commands/space-index.ts`），漏一处 = 静默零结果。
--
-- ## ⚠️ 为什么主键是 (root_path, file_path) 而不是 plan §4 草案的 `file_path`
--
-- 空间根**可以被用户换掉**（`space_set_root`）。只按 `file_path` 做主键时，
-- 换根后老根的行与新根的行**混在一起**：老根的 `a/README.md` 与新根的同名文件
-- 互相覆盖，而**没有任何东西会变红**（与 W0-1「chunk id 必须带 kb」同源事故）。
-- ⇒ 复合主键 + 每次扫描顺手清掉「不属于当前根」的行。
--
-- ## ⚠️ 为什么本文件标「原实现容错」
--
-- `kb_file_fts` 是 **FTS5 虚拟表**：运行时（Node / Bun）的 SQLite 若没编 FTS5，
-- 建表会失败。既有先例 `115_schema.sql`（`memories_v2_fts`）也是容错的 ——
-- 「搜索退化」远好于「应用启动失败」。**容错不等于不管**：
-- `commands/space-index.ts` 每次都探测 FTS 表是否存在，不存在就如实降级
-- （索引只写元数据表、内容检索回到扫描式），并由
-- `__tests__/space-index.test.ts` 断言**当前运行时真的建出来了**。
--
-- ## 字段约定
--
-- · `root_path` / `file_path` —— 根是绝对路径；`file_path` **相对根、`/` 分隔**
--   （与 `search_files` / 垃圾箱 `original_path` 一致）。
-- · `mtime_ms` —— 毫秒整数。plan 草案写 `mtime TEXT`；实施时改成整数，
--   因为增量判据要**比较**（文本格式的时区/精度差异会让「没变」判成「变了」）。
-- · `headings_json` / `tags_json` / `links_json` —— 解析结果（JSON 数组）。
-- · `maturity` / `rating` —— W2-3 / W2-4 才用（W1 只建列，不写值）。

CREATE TABLE IF NOT EXISTS kb_file_index (
  root_path     TEXT NOT NULL,
  file_path     TEXT NOT NULL,
  size          INTEGER NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  content_hash  TEXT,
  headings_json TEXT,
  tags_json     TEXT,
  links_json    TEXT,
  maturity      TEXT,
  rating        TEXT,
  indexed_at    TEXT NOT NULL,
  PRIMARY KEY (root_path, file_path)
);

CREATE INDEX IF NOT EXISTS idx_kb_file_index_root ON kb_file_index(root_path);

CREATE VIRTUAL TABLE IF NOT EXISTS kb_file_fts USING fts5(
  root_path UNINDEXED,
  file_path UNINDEXED,
  body,
  tokenize='unicode61'
);
