# ClawDao — 版本计划

> 本目录是研发承诺的唯一入口。版本号以 `docs/plans/<版本线>/` 下的目录名为准。

## 四段闭环

```
版本 plan / checklist  →  版本控制  →  版本执行  →  版本审计验收
        ↑                                                    │
        └──────────── 延期项进入下一版本 backlog ←──────────┘
```

| 阶段 | 产物 | 判据 |
|---|---|---|
| 版本 plan / checklist | `vX.Y.Z/README.md` + `NNN-*.md` | 范围、计划索引、验收门槛齐全 |
| 版本控制 | commit / tag / release notes | 版本号 = 目录名，包版本全同步 |
| 版本执行 | 代码 + 守卫 + ABAB + 回归 | 不变量被守卫钉住，变异能转红 |
| 版本审计验收 | 审计报告 + 验收矩阵 + 收口记录 | 每条 ✅ 有证据，未做项有去向 |

## 版本索引

<!-- VERSION-INDEX:BEGIN -->
| 版本 | 状态 | 入口 |
|---|---|---|
| v1.0.41 | 📝 | [README](v1/v1.0.41/README.md) |
<!-- VERSION-INDEX:END -->

## 新建计划

```bash
# 主计划
node .claude/skills/clawdao-development-rules/scripts/new-plan.mjs \
  --type plan --title "计划标题" --slug plan-slug

# 修复计划
node .claude/skills/clawdao-development-rules/scripts/new-plan.mjs \
  --type fix --title "修复标题" --slug fix-slug
```

## 规范

- 计划目录与编号：`references/01-version-plan-and-checklist.md`
- 版本号 / commit / tag：`references/02-version-control.md`
- 执行 / 守卫 / ABAB：`references/03-version-execution.md`
- 审计 / 验收：`references/04-version-audit-and-acceptance.md`
- AGENTS.md：`references/05-agents-md-contract.md`
