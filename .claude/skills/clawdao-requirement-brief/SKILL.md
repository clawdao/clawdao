---
name: clawdao-requirement-brief
description: Generate a 4-phase requirement brief (需求简报) — 10-section brainstorm format (需求 → 用户验证 → AI 开发 → 上线部署). Use when user asks to draft a requirement, brainstorm a feature, write a PRD, or kick off a new plan. Trigger phrases include "写个需求", "brainstorm", "需求简报", "PRD", "起个 plan", "新功能评估".
---

# clawdao-requirement-brief

按 4 阶段闭环规范生成 `docs/brainstorms/<topic>-requirements.md` 风格的 10 段式需求简报，并内置责任边界与 Sign-off 流程。

## When to use

- 用户说「写个需求」「做个 brainstorm」「新功能评估」「起个 plan」
- 工单/对话里有功能想法，需要先形成正式文档再开发
- 进入 AI 开发前需要业务 owner 签收

## When NOT to use

- 已有 brainstorm，只想写 plan（用 `clawdao-project-planning-orchestrator` 或 `clawdao-development-rules`）
- 只想跑测试或修 bug（直接走调试流程）
- 纯技术重构（直接走重构/简化流程）

## Input

用户给的话题 + 一段口语描述（可长可短）。如果信息不足，先追问 3 个最高价值问题：
1. **谁用**：目标用户/角色/系统
2. **做什么**：核心动作的 1 句话
3. **怎么算成功**：业务可感知的结果

## Workflow

1. **生成 brainstorm 文件** → `docs/brainstorms/<topic>-requirements.md`
   - frontmatter：`date` / `topic` / `owner` / `status: draft`
   - 必填 10 段（顺序固定）：Summary / Problem Frame / Actors / Key Flows / Requirements / Acceptance Examples / Success Criteria / Scope Boundaries / Key Decisions / Dependencies / Assumptions
   - 完整规范见本 skill 内置 `reference/clawdao-requirement-brief-spec.md`
2. **自检** §5 checklist，10 段齐全 / R≥5 / AE≥3 / AE 都标 Covers / Scope 不空
3. **输出到终端**：文件路径 + 必填 owner + Sign-off 链接锚点
4. **不进入阶段 3**：明确告诉用户「owner ✅ 签收后再用 `clawdao-project-planning-orchestrator` / `clawdao-development-rules` 生成实施 plan」

## Hard rules

- **不写代码、不写 SQL、不写 API 路径**：阶段 1 只定义「是什么 / 谁用 / 怎么做 / 怎么验」
- **Requirement 单句**：每条 R 一句话，主语 + 谓语 + 宾语 + 验收条件
- **Acceptance Example 标 Covers**：每条 AE 必须显式 `Covers R1,R3`
- **Success Criteria 业务视角**：写「P95 < 200ms」「投诉率 -30%」，不写「性能提升 50%」
- **Scope Boundaries 必填 ≥ 3 条**：防止 scope creep
- **owner 字段必填**：没 owner = 不算签收

## Output format

生成完成后，回复格式：

```
✅ 简报已生成: docs/brainstorms/<topic>-requirements.md
   - 10 段齐全 / R{N} 条 / AE{M} 条
   - 缺失字段: owner（请 @xxx 补）
   - 下一步: owner 在文末 ## Sign-off 写 ✅ 后，再用 clawdao-project-planning-orchestrator / clawdao-development-rules 起实施计划
```

## Bundled prompt（直接粘贴到任意 LLM 也可生成）

```
你是资深产品助理。按下方规范生成 10 段式需求简报，输出到
docs/brainstorms/<topic>-requirements.md。

## 10 段格式（顺序固定）

1. ## Summary         — 1 段，≤ 5 句：谁/做什么/为什么/谁用/不做什么
2. ## Problem Frame   — 1 段：现状 + 痛点 + 不解决的后果
3. ## Actors          — A1..An，每行：编号 + 角色名 + 一句话职责
4. ## Key Flows       — F1..Fn，每条含 Trigger / Actors / Steps / Outcome / Covered by: R1,R2
5. ## Requirements    — R1..Rn，每条**单句**：「主语 + 谓语 + 宾语 + 验收条件」
6. ## Acceptance Examples — AE1..AEm，Gherkin 风格，每个覆盖 1+ R（`Covers R1,R3`）
7. ## Success Criteria — 3-5 条业务可感知结果（DAU/收入/投诉率/P95 等）
8. ## Scope Boundaries — ≥ 3 条「不做什么 + 何时回评」
9. ## Key Decisions    — ≥ 2 条决策 + 备选 + 选择理由
10. ## Dependencies / Assumptions — 外部依赖 + 内部假设（分两块）

## frontmatter 必填
---
date: YYYY-MM-DD
topic: <kebab-case>
owner: <待业务 owner 补>
status: draft
---

## 硬约束
- 不写代码/SQL/API 路径，只定义「是什么/谁用/怎么做/怎么验」
- Requirement 单句，AE 必标 Covers，Scope Boundaries ≥ 3 条
- 自检: 10 段齐全 + R≥5 + AE≥3 + AE 全标 Covers + Scope 不空

## 用户输入
话题: <USER_TOPIC>
描述: <USER_DESCRIPTION>

## 输出
仅输出 markdown 文件内容，不要解释。完成后追加自检报告：
「10 段 ✓ / R{N} / AE{M} / Scope {K} 条 / owner 缺失」
```

## Reference

- 完整规范：`reference/clawdao-requirement-brief-spec.md`（随本 skill 附带）
- 范例：`docs/brainstorms/` 下已有的 10 段 + AE 模板（若目标项目已有）