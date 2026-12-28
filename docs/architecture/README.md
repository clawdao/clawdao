---
title: "ClawDao 架构总览"
type: architecture
status: drafting
date: 2026-06-24
owner: v1.0.8 代码考古
---

# ClawDao 架构总览

> **本文档是 v1.0 阶段 8（代码考古）的产出。** 当前为占位符，待 1.5 周代码考古完成后填充。

## 计划产出

| 文档 | 内容 | 阶段 |
|---|---|---|
| `overview.md` | 一图一文：从代码写出的真实架构 | v1.0.8 阶段 B |
| `module-map.md` | 每模块一行职责 | v1.0.8 阶段 C |
| `data-flow.md` | 7 个数据流（启动/输入/执行/语音/Avatar/本地模型/持久化） | v1.0.8 阶段 D |
| `ground-truth.md` | 阶段 A 产出：当前代码的事实表 | v1.0.8 阶段 A |

## 关键问题（考古期间要回答）

1. 当前 `lib.rs` 注册的 16 个 Tauri State 中，哪些是核心、哪些是业务？
2. `App.tsx` 1471 行中 20+ `useState` 散落的原因是什么？能否统一为 Context 或 Redux？
3. `database.rs` 4632 行的真实业务边界是什么？v2.11 规划的 8 子文件拆分是否符合实际？
4. 当前实际的事件总线拓扑：Module Bus 是单一 Rust 桥接，还是 N+1 Adapter WS？
5. Provider 注入：Pi / OpenClaw / OpenCode 各自的实际机制是什么？
6. 调度系统的真实运行情况：Rust 2s 轮询是否在跑？TS 30s 轮询是否在跑？localStorage 写入是否还在发生？
7. MCP：Rust 端 `mcp_manager.rs` 是什么状态？前端 `mcp.ts` 的 1s 超时是真的 reject 还是有 catch？

## 写作原则

- **从代码开始**：每条结论必须有 `file:line` 引用
- **承认偏差**：明确标出"目标架构 vs 实际架构"的差异
- **不修代码**：考古期间不修改任何业务逻辑
- **可被 review**：`ground-truth.md` 写到能照着 review 代码

## 与现有文档的关系

- **取代**：v2.11 审计中的"目标架构"描述（v2/2.11-test/audit-findings.md §3.1）
- **补充**：v1 README 中的"项目快照"（更细）
- **基础**：v1.0 阶段 3（超长文件拆分）的真实依据
