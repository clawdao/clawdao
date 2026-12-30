---
name: publish-to-market
description: 帮助用户把本机的员工模板、技能、MCP 或应用发布到「发现」市场。读取源文件（SKILL.md / 员工模板 / mcpRegistry.json 项 / clawdao.project.json），逐条校验发布必填字段，只针对缺失字段起草源文件补丁（不编造 url / projectUuid / 本机知识库，不改定价），交用户确认后写回源文件并重新解析。When the user wants to publish an employee, skill, MCP server, or app to the marketplace, use this skill to validate the source file and draft a source-file patch.
system: true
category: productivity
version: 1.0.0
---

# 发布到市场（publish-to-market）

「去发布」页右侧的「🤖 让 AI 帮我发布」调用本技能。它**不改表单**（发布页没有内容输入框），只做四件事：

1. **读源文件**：当前选中项的源文件全文（`SKILL.md` / 员工模板 / `mcpRegistry.json` 项 / `clawdao.project.json`）。
2. **校验字段**：逐条对照发布必填字段，列出缺哪个字段、在哪个文件的什么位置改。
3. **起草源文件补丁**：只补缺失字段，输出 `{"fields": {...}, "note": "..."}`；每个字段的值必须能在源文件里找到依据。
4. **交用户确认**：发布页展示 diff，用户点「写回源文件并重新解析」或「写回、重解析并提交审核」。

## 四类来源的必填字段

| 类型 | 源文件 | 必填字段 |
|---|---|---|
| 技能 `skill` | `~/.clawdao/skills/<id>/SKILL.md` frontmatter | `name` / `version` / `display_name` / `display_name_en` / `description_zh` / `description_en` / `metadata.permissions`（至少一项：`network` / `exec` / `read` / `write`） + 正文非空 |
| 员工 `employee` | 员工模板记录 | `name` / `description` |
| MCP `mcp` | `~/.clawdao/mcpRegistry.json › servers[id]` | `name_zh` / `description_zh` / `transportType`；`stdio` 需 `command`，`http` / `streamable_http` 需 `url` |
| 应用 `app` | `clawdao.project.json` + `.clawdao/source.json` | `name` / `description` / `projectUuid`（平台项目绑定） |

## 硬规则（不可违反）

- **不编造**：MCP 的 `url` / `command`、应用的 `projectUuid`、员工引用的本机知识库（`knowledge_base`）——这些不能靠补字段解决，AI 只提示原因并让提交保持禁用，**绝不猜一个值填进去**。
- **不改价**：定价（免费 / 积分 / 付费金额）是平台发布策略，由用户在「发布设置」里填，AI 不读也不改。
- **不绕过审核**：写回源文件后仍走同一套解析器重新校验，再按正常 create → submit 流程提审。
- **有依据才写**：补丁值必须来自源文件已有内容（正文 / 其它字段 / 目录名）；拿不到依据时宁可留空并在 `note` 里说明。
