# 需求简报规范（亿检链 · 四阶段闭环）

> 版本：v1.0 · 适用仓库：`ddn-hub`、`clawdao`
> 适用场景：从用户需求到上线部署的端到端协作闭环
> 单一格式来源：`docs/brainstorms/*.md`（已存在的高质量范例：`api-access-token-requirements.md`）

---

## 1. 四阶段闭环与责任边界

```
┌─────────────┐    ┌──────────────┐    ┌──────────────┐    ┌──────────────┐
│  1. 需求     │ →  │ 2. 用户验证  │ →  │ 3. AI 开发   │ →  │ 4. 上线部署  │
│ Requirements│    │ User Verify  │    │ AI Dev       │    │ Deploy       │
└─────────────┘    └──────────────┘    └──────────────┘    └──────────────┘
 产物: brainstorm   产物: ✅ 签收       产物: plan + PR    产物: tag + release
 责任: 产品/业务    责任: 业务 owner    责任: AI + 人审    责任: 运维 + AI
```

| 阶段 | 入口 | 产物 | 验收门 | 失败处理 |
|------|------|------|--------|----------|
| **1. 需求** | 用户口头/邮件/工单 | `docs/brainstorms/<topic>-requirements.md` | 必填 10 段齐全 + AE 至少 3 条 | 退回补充，不进下一阶段 |
| **2. 用户验证** | brainstorm 链接 | 业务 owner 在文末 `## Sign-off` 写日期 + 决策 | owner 显式 ✅ 或 ✗ 修订意见 | ✗ 回到阶段 1 修订 |
| **3. AI 开发** | 已签收 brainstorm | `docs/plans/<version>/<topic>-plan.md` + PR | plan 内每条 R 对应 1 个 commit；AE 自动成 test case | 测试失败 = 退回 AI |
| **4. 上线部署** | 合入 dev 的 PR | git tag + release notes | smoke test + 灰度开关 | 回滚 tag，hotfix 重走阶段 3 |

**铁律**：
- 阶段 1 不写代码，只写「是什么 / 谁用 / 怎么做 / 怎么验」。
- 阶段 2 没签收 = 阶段 3 不许开工。
- 阶段 3 的 plan 必须把 brainstorm 的 R1..Rn **逐条映射**到 commit。
- 阶段 4 不许跳过阶段 3 单独上线（hotfix 除外，需在 PR 注明 hotfix 缘由）。

---

## 2. 必填 10 段格式（brainstorm 模板）

文件命名：`docs/brainstorms/<topic>-requirements.md`，frontmatter 必填。

```markdown
---
date: YYYY-MM-DD
topic: <kebab-case-topic>
owner: <业务 owner @github-username>
status: draft | verifying | signed-off | implementing | shipped
---

# <中文标题>

## Summary                          ← 1 段，不超过 5 句
## Problem Frame                    ← 今天的问题，不超过 1 段
## Actors                           ← A1 / A2 / … 角色清单
## Key Flows                        ← F1 / F2 / … 每个流程含 Trigger / Actors / Steps / Outcome / Covered by
## Requirements                     ← R1 / R2 / … 每条「可验证、可阻塞、可独立 merge」
## Acceptance Examples              ← AE1 / AE2 / … Gherkin 风格，每个覆盖 1+ R
## Success Criteria                 ← 3-5 条业务可感知结果
## Scope Boundaries                 ← Out-of-scope 清单（必填，避免 scope creep）
## Key Decisions                    ← 关键决策 + 备选 + 选择理由
## Dependencies / Assumptions       ← 外部依赖 + 假设条件
```

### 2.1 每段硬约束

| 段 | 长度 | 必须字段 | 常见错误 |
|----|------|---------|----------|
| **Summary** | ≤ 5 句 | 谁、做什么、为什么、谁用、不做什么 | 把整段 Problem Frame 复制过来 |
| **Problem Frame** | 1 段 | 现状 + 痛点 + 不解决的后果 | 写成「产品介绍」而不是「问题」 |
| **Actors** | A1..An | 每行：编号 + 角色名 + 一句话职责 | 漏掉外部系统 / middleware |
| **Key Flows** | ≥ 2 条 | 每条：Trigger / Actors / Steps / Outcome / `Covered by: R1,R2` | Steps 写成伪代码而不是动作 |
| **Requirements** | ≥ 5 条 R | 每条：**单句**「主语 + 谓语 + 宾语 + 验收条件」 | 写成「应该支持 XX」没边界 |
| **Acceptance Examples** | ≥ 3 条 AE | `Given/When/Then` + `Covers: R1,R3` | AE 与 R 不挂钩 |
| **Success Criteria** | 3-5 条 | 用户视角（DAU/收入/投诉率），不是技术视角 | 写「性能提升 50%」 |
| **Scope Boundaries** | ≥ 3 条 | 每条「不做什么 + 何时回评」 | 留空 = scope creep 温床 |
| **Key Decisions** | ≥ 2 条 | 决策 + 备选 + 选/不选理由 | 没有备选项的单方面宣告 |
| **Dependencies / Assumptions** | 分两块 | 外部依赖（其他系统/团队）+ 内部假设 | 把假设混进依赖 |

### 2.2 Requirement 单条模板

```markdown
- R{N}. <主语> <谓语> <宾语> <可测量的验收条件>.
        Example: R3. Regular users must specify a DAO when creating a token; missing daoId returns HTTP 400.
```

### 2.3 Acceptance Example 单条模板

```markdown
- AE{N}. **Covers R{a}, R{b}.** Given <前置>, when <动作>, then <可观察结果>.
        Example: AE2. Covers R3, R7. Given a platform admin has no DAO membership, when they POST without daoId, then a row is created with dao_id = NULL and the plaintext is returned once.
```

---

## 3. Sign-off 模板（阶段 2）

签收追加在 brainstorm 文末：

```markdown
## Sign-off

| 日期 | 决策 | 签字 | 备注 |
|------|------|------|------|
| 2026-09-28 | ✅ 通过，按 R1-R15 实施 | @biz-owner | AE7/AE8 需 dev 环境复测 |
| 2026-09-30 | 🔄 修订：R3 增加「platform admin 二次确认」分支 | @biz-owner | 见 issue #123 |
```

---

## 4. Plan 映射模板（阶段 3 入口）

阶段 3 的 plan 文件必须用下表把 R1..Rn **逐条追踪**：

```markdown
## Requirement → Implementation 映射

| R | 实现位置 | Commit | 验证 |
|---|----------|--------|------|
| R1 | server/app/model/sys_api_token.js | abc1234 | unit: model.test.js |
| R2 | server/app/service/api_token.js#hash | def5678 | unit: service.test.js |
| R3 | server/app/middleware/auth/appAuth.js | ghi9012 | e2e: api-token-flow.test.js |
| AE1 | server/test/e2e/api-token-no-daoid.test.js | jkl3456 | e2e green |
```

---

## 5. 自检 Checklist（写完 brainstorm 后必跑）

```bash
# 1. 10 段齐全
grep -E "^## (Summary|Problem Frame|Actors|Key Flows|Requirements|Acceptance Examples|Success Criteria|Scope Boundaries|Key Decisions|Dependencies)" docs/brainstorms/<topic>.md | wc -l
# 期望: 10

# 2. 每条 R 有 Cover
grep -cE "^- R[0-9]+\." docs/brainstorms/<topic>.md   # ≥ 5

# 3. 每条 AE 标了 Covers
grep -cE "Covers R[0-9]+" docs/brainstorms/<topic>.md # ≥ AE 数量

# 4. Scope Boundaries 不为空
awk '/^## Scope Boundaries/,/^## /' docs/brainstorms/<topic>.md | grep -v "^##" | grep -c "."

# 5. Owner 填了
grep "owner:" docs/brainstorms/<topic>.md
```

---

## 6. 反模式（看到立即重写）

| 反模式 | 坏在哪 | 怎么改 |
|--------|--------|--------|
| 在 brainstorm 里写 SQL/代码片段 | 阶段 1 不写实现 | 移到阶段 3 的 plan |
| Requirements 写「系统应该好用」 | 不可验证 | 拆成 3 条具体行为 |
| 没 Actors 段直接写 Requirements | 漏了谁在用 | 补 A1/A2/... |
| Acceptance Examples 用「应该正常」 | 没法跑 | 改 Given/When/Then |
| Success Criteria 写「提升性能 50%」 | 不可归因 | 改成「P95 延迟 < 200ms」 |
| 跨阶段合并（brainstorm + plan 一锅炖） | 业务还没签收就在改代码 | 强拆两文件 |

---

## 7. 提示词（粘贴到 AI 对话框即可生成 brainstorm）

> 见 §8 skill 里嵌入的 prompt，直接 `/requirement-brief <topic>` 更省事。

---

## 8. Skill 定义

把下面整段保存为 `.claude/skills/requirement-brief/SKILL.md` 即可作为 slash command 调用。