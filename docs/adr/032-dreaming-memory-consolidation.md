# ADR-032：梦境（Dreaming）后台记忆巩固

> **状态**：已接受（2026-08-27 提议；2026-08-29 U1-U6 全部落地后转正，目标版本 v1.0.28）
> **计划**：docs/plans/v1/v1.0.28/2026-08-27-001-feat-dreaming-memory-consolidation-plan.md

## 背景

2026-08-27 记忆功能审计发现：ClawDao 记忆系统只有「写入」（提取）和「合并」（语义去重），缺「价值判断」——哪些记忆值得留下、晋升、遗忘。已有 consolidator 只做 LLM 语义合并，无量化晋升门，无巩固叙事产出。

参考范式：OpenClaw memory-core 的 **Dreaming**（LobsterAI 已集成展示壳）——睡眠时按 Light / REM / Deep 三阶段处理短期记忆信号，多信号加权打分过阈值门后晋升永久记忆，并生成 Dream Diary（`DREAMS.md`）。灵感来自 sleep-time compute（arXiv:2504.13171）。

## 决策

1. **三阶段管线：Light（确定性信号聚合）→ REM（LLM 反思 + 日记）→ Deep（确定性打分门 + LLM 晋升重写）**。确定性与智能的边界对齐 §6 分层：打分门可单测可复现，prompt 可独立迭代。
2. **执行位置：渲染侧编排，Pi Gateway 只做 cron tick**（hourly `dreaming-tick`）。SQLite 句柄在渲染侧 Tauri invoke 之后，gateway 无 DB 访问；沿用 daily-consolidate 已验证的分工。频率由渲染侧 shouldRun 门判断（5 档预设），gateway 不支持动态改 cron。
3. **信号存储新增两张 SQLite 表**：`memory_recall_events`（recall 埋点事件流，挂在 `retrieval.ts` `bumpAccessAsync` fire-and-forget 埋点）+ `dream_runs`（运行记录 + 阶段信号 + preimage 快照）。DDL 追加进 `migrations.rs` 幂等迁移。
4. **打分公式借鉴 openclaw 6 信号加权**（relevance 0.30 / frequency 0.24 / queryDiversity 0.15 / recency 0.15 / consolidation 0.10 / conceptualRichness 0.06）+ 参数化阈值门（minScore / minRecallCount / minUniqueQueries）。
5. **provenance taint 门**：`source ∈ {auto_sync, dev_seed}` 及 SESSION scope 记忆结构性排除出候选集，防止"复习噪音"（对齐 §5.3 scope 分配规则）。
6. **晋升安全闸**：重写前 preimage 快照落 `dream_runs`；校验旧内容丢失率 ≤25%、每条晋升必须带源记忆 id 引用；失败放弃写回，错误留痕。写回走 `memoryManager` 唯一入口（§5.9），MEMORY.md 刷新复用 consolidator 的 workspace-refresh。
7. **梦境日记 `DREAMS.md`**：写到 workspace（目录约定同 MEMORY.md），格式对齐 openclaw（marker 包裹 + `*日期*` 首行 + `\n---\n` 分隔 + 四小节），跨工具可迁移。
8. **展示：能力中心一级「梦境」tab**（2026-08-29 用户拍板从 MemoryTab 5 级子 tab 升级；与技能 / MCP / 记忆同级），含拟人化睡眠场景（纯 CSS keyframes + 自有吉祥物资产，零新依赖）、日记视图、信号列表、频率设置。

## 备选方案

- **梦境计算放 gateway 侧**：否决——gateway 无 SQLite 句柄，违背已验证的 daily-consolidate 分工。
- **扩展既有 consolidator 而非独立机制**：否决——合并（去重导向）与晋升（价值判断导向）是不同机制；但晋升写回复用 consolidator 的 workspace-refresh，不重复造轮子（§10 单一机制）。
- **新开 bus topic / SSE**：否决——WKWebView SSE 坑（cronBridge.ts 注释），复用 `clawdao:memory:cron` topic。
- **Lottie 动画库**：否决——引入新依赖违反 §9；纯 CSS keyframes 已被 LobsterAI 验证。
- **支持自定义 cron 频率**：延后——需 cron 解析库，v1 只支持 5 档预设。

## 影响

- 新增模块：`services/memory/dreaming/`（orchestrator / scoring / promotion / status / types）、`database/dream_repo.rs`、`scripts/dreaming-reflect|promote.mjs`（+ 配套 .skill.md）、`capabilities/components/DreamingTab/` UI（2026-08-29 提为能力中心一级 tab）
- 新增 SQLite 表：`memory_recall_events`、`dream_runs`（幂等迁移）
- 改动面：`memory-cron.ts`（+1 JOBS 条目）、`cronBridge.ts`（+1 event case）、`retrieval.ts`（埋点，fire-and-forget 不影响主链路）；DreamingTab 提级时 MemoryTab 回滚 3 处（types.ts TabType / MemoryFilters.tsx 列表 / index.tsx 路由分支）
- 根本文档：实体字典新增「梦境 / Dreaming / DREAMS.md / 睡眠信号」条目；AGENTS.md v1.0.28 阶段说明（均按 §9.3 先经用户确认）
- 测试：scoring 纯函数全覆盖；orchestrator / promotion / diary 解析 / status 装配新增测试；1419+82 基线保持 0 失败
- 依赖前置：「修复记忆管道 bug」任务（LLM 凭证链路 / 跨 scope 去重 / devSeed 禁用）先合入
