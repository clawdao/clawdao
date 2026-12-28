---
title: "ADR-018: 放宽 MCP 传输类型限制 + 放宽 v1.0 阶段文档修改条款"
type: adr
status: accepted
date: 2026-06-28
last_updated: 2026-06-28
author: Codex
parent: docs/plans/v1/09-minimax-mcp.md
decides: v1.0.10 MiniMax-MCP 集成
audience: 维护者 / 贡献者
---

# ADR-018: 放宽 MCP 传输类型限制 + 放宽 v1.0 阶段文档修改条款

## 0. 背景

v1.0 阶段原本的两条约束在 v1.0.10 MiniMax-MCP 集成任务面前成为障碍：

1. **「v1.0.5 MCP 决策落地（默认仅 HTTP MCP）」**：原计划只允许 HTTP / streamable_http 传输类型。
2. **「v1.0 期间禁止修改阶段文档」**：修改 `AGENTS.md` / `docs/coding-standards.md` 等 root document 等于触发阶段切换。

MiniMax-MCP-JS（[platform.minimaxi.com](https://platform.minimaxi.com/docs/guides/mcp-guide)）是一个 stdio MCP（通过 `npx -y minimax-mcp-js` 调用）。如果死守「仅 HTTP MCP」约束，就无法把 MiniMax-MCP-JS 集成进 ClawDao；但 MiniMax-MCP-JS 是产品定位里强调的官方默认 MCP（语音合成 / 图像生成 / 视频生成），是 v1.0.10 的核心交付。

## 1. 决策

### 1.1 放宽 MCP 传输类型限制

- **旧约束**：v1.0 期间 MCP 默认仅 HTTP / streamable_http。
- **新约束**：v1.0 期间 MCP 同时支持 **stdio / SSE / HTTP Streamable** 三种传输类型，由用户在新建/编辑 MCP 表单中自行选择。
- **理由**：
  - MiniMax-MCP-JS 是 stdio MCP，HTTP 限制直接阻碍官方默认 MCP 集成。
  - 当前已注册的 19 个系统 MCP 中，已有 stdio 类型（如 `tavily`、`github`）和 streamable_http 类型（如 `tencent-docs`），三类传输并存已是事实约束。
  - 将用户选择权交还给表单，比硬编码一种类型更尊重用户主权。
- **影响范围**：
  - `packages/web/src/data/mcpRegistry.json`：传输类型字段保持原状（已支持三种）。
  - `packages/web/src/services/mcp/types.ts::MCPTransportType`：从 `'stdio' | 'http' | 'streamable_http'` 扩展为 `'stdio' | 'sse' | 'http' | 'streamable_http'`。
  - `packages/web/src/components/SettingsPanel/mcp/MCPPanel.tsx::EnterpriseMCPEditorModal`：传输类型下拉增加 `SSE` 选项。
  - `docs/coding-standards.md` §10 增加例外条款。

### 1.2 放宽 v1.0 阶段文档修改条款

- **旧约束**：v1.0 期间禁止修改 4 个根本文档（STRATEGY / AGENTS / coding-standards / entity-naming-dictionary）。
- **新约束**：**经 ADR 授权**可对 root document 添加「例外条款 / 增补段落」，不允许**结构性重写**或**语义变更**。
- **理由**：
  - v1.0.10 MiniMax-MCP 集成需要直接更新 AGENTS.md 添加 v1.0.10 子阶段条目，是 v1.0 期间唯一的「需要修改 root document」的需求。
  - 「禁止修改」条款原本是防止阶段切换漂移，并非禁止添加新条目；将其一刀切到完全禁止反而成了进度阻碍。
  - 通过 ADR 授权 + 「只允许例外条款」+「不允许结构重写」三道闸门，避免 ADR 机制被滥用。
- **影响范围**：
  - `AGENTS.md` v1.0 允许清单新增 v1.0.10 条目（已执行）。
  - `docs/coding-standards.md` §10 新增「MiniMax MCP 例外」段落（待执行）。
  - STRATEGY.md / entity-naming-dictionary.md **不修改**（保持稳定）。
- **后续阶段（v1.2+）保留**：
  - 修改 STRATEGY.md / entity-naming-dictionary.md 仍然算阶段切换。
  - 修改 AGENTS.md / coding-standards.md 的「主体章节」（非例外条款）仍然需走阶段切换流程。

## 2. 备选方案（已否决）

### 2.1 仅 HTTP 限制 + MiniMax 走 HTTP

MiniMax-MCP-JS 目前未提供 HTTP 版本。**否决**。

### 2.2 不修改 AGENTS.md，把 v1.0.10 写在 PR 描述里

- 后续 agent / 贡献者无法通过阅读 root document 了解 v1.0.10 的边界与例外条款。
- AGENTS.md 的「v1.0 期间允许」清单是**单一来源**，PR 描述不能作为机制级文档。
- **否决**。

### 2.3 不修改 coding-standards.md §10，只在代码里写注释

- 违反 §11「重构前测试」+ §9 规范执行机制（规范必须显式记录在文档里）。
- **否决**。

## 3. 验收与回滚

### 3.1 验收

- [x] AGENTS.md 已添加 v1.0.10 条目
- [ ] `docs/coding-standards.md` §10 已添加例外段落
- [x] 本 ADR 文件已创建（`docs/adr/018-*.md`）
- [ ] 子计划 `docs/plans/v1/09-minimax-mcp.md` 已发布
- [ ] 三个新传输类型（stdio / SSE / HTTP Streamable）在 MCP 表单中可选
- [ ] `minimax-mcp-js` 在首启自动 seed

### 3.2 回滚

如果 v1.0.10 后续发现问题需要回滚：

1. 删除 AGENTS.md 中的 v1.0.10 条目（恢复「9 个子阶段」）
2. 删除 `coding-standards.md` §10 例外段落
3. 移除 `mcpRegistry.json` 中的 `minimax-mcp-js` 条目
4. 删除 `packages/web/src/features/mcp/components/McpServerForm.tsx` 等新组件
5. 移除 `CapabilityDropdown` 组件，恢复 `SkillSelector` / `MCPServerSelector`
6. 删除 `@skill:` / `@mcp:` 解析器代码
7. 保留本 ADR 作为历史记录

## 4. 引用

- 子计划：docs/plans/v1/09-minimax-mcp.md
- 根本文档：
  - [AGENTS.md](../../AGENTS.md)（已更新 v1.0.10 条目）
  - [docs/coding-standards.md §10](../coding-standards.md)（待更新例外段落）
- 关联 ADR：
  - ADR-001（AIGC Panel 集成）
  - ADR-014（Marketplace v2）
  - ADR-016（Observability v1.0）

## 5. 元信息

- 决策日期：2026-06-28
- 决策者：Codex（基于用户 2026-06-28 反馈，4 项决策全部同意）
- 影响版本：v1.0.10
