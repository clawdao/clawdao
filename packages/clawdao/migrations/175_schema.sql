-- 175_schema.sql —— ⭐ **schema 的唯一事实来源**（plan 076 W6：Rust 侧 DDL 已整族退役）。
--
-- 条目：175 / 180（**非容错**：失败必须炸）
-- 守卫：`yarn run check:schema`（scripts/audit/check-schema-ownership.mjs）—— **只读**，不改任何文件。
--
-- ⭐ sidecar（node:sqlite）按文件名顺序应用这些 .sql 建表；Rust 侧**不再**有第二份 DDL 源。
--
-- ⭐ v1.0.38 / plan 166 W1-4 —— **空间向量层的开关**（默认关）。
--
-- ## 为什么开关的真值必须在 sidecar
--
-- 向量层的**索引执行**在渲染进程（W1-4 实测：embedding 端点绑定在渲染进程的
-- Tauri store 里，sidecar 读的是 pi-ai 的 `models.json` ⇒ sidecar **拿不到**
-- embedding 端点，详见 plan §4.11），但**「要不要做」这个决定**必须只有一份真值：
-- 渲染进程、cron、未来的 MCP 都要问同一个答案。⇒ 单行表。
--
-- ## 为什么只有三列（没有 baseUrl / apiKey / model）
--
-- · **端点与模型不落库** —— 它们是渲染进程「设置 → 模型管理」里已有的模型条目
--   （`activeModelByCapability.embedding`），再存一份就是第二个真值，而且会把
--   API key 写进一张普通业务表。sidecar **只存「开没开」**。
-- · **用了哪个模型**已经记在 `knowledge_chunks.embedding_model`（W0-1 加的列），
--   换模型时靠它把旧向量判成「待重建」，不需要在这里再记一份。
--
-- ## 为什么 `root_path` 要存
--
-- 空间根可以被用户换掉（`space_set_root`）。向量块的 kb_id 是**常量** `'space'`
-- （不把根路径编进 id，否则换根后老向量永远删不掉）⇒ 换根时靠这一列发现
-- 「这些向量属于另一个根」，然后整库清掉重建。
-- ⚠️ 与 W1-1 的 `kb_file_index` 同一处教训：库内身份用**原始路径**，不解 symlink。

CREATE TABLE IF NOT EXISTS space_vector_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  -- ⭐ **默认关**（plan §0.1 用户裁决 Q8 / D11「向量层是可选增强，不是底座」）。
  enabled    INTEGER NOT NULL DEFAULT 0,
  -- 这些向量是为哪个空间根建的；与当前根不一致 ⇒ 整库清掉重建。
  root_path  TEXT,
  updated_at TEXT NOT NULL
);

-- 幂等建行（迁移每次开库都重跑；`INSERT OR IGNORE` 不会覆盖用户改过的开关）。
INSERT OR IGNORE INTO space_vector_settings (id, enabled, root_path, updated_at)
VALUES (1, 0, NULL, '1970-01-01T00:00:00.000Z');
