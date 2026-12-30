<!-- BEGIN clawcode-development-rules -->
> 当前代码版本：**`{{VERSION_BARE}}`**（以 `docs/plans/{{LINE}}/{{VERSION}}/` 目录名为准）。
> 正在开发：**{{VERSION}}** ｜ 最后同步：{{DATE}}。

## 🚫 版本号铁律（无例外）

- **版本号只有一个来源：`docs/plans/{{LINE}}/` 下的目录名。** 工作属于哪个版本，只看对应计划落在哪个 `vX.Y.Z/` 目录。
- **AI 不得自行发明版本号。** 不按“下一个大版本”“上一版 +0.0.1”推断，不从 `-rc` 后缀外推，不造 `v1.0.34+` 这类变体。
- commit message / release notes / 文档 / git tag 里的 `vX.Y.Z` **必须等于**对应 plan 所在目录名。
- 跨版本的工作拆开写，不要用一个版本号盖住。
- 落版前必须统一：`package.json` / workspace 包 / `tauri.conf.json` / `Cargo.toml` / AGENTS.md / release notes / tag。
- **查不到就问用户，不要猜。**

## 活跃版本

| 版本 | 状态 | 主题 | 入口 |
|---|---|---|---|
| {{VERSION}} | 📝 规划中 | {{PROJECT_NAME}} 首个版本 | [版本 README](docs/plans/{{LINE}}/{{VERSION}}/README.md) |

## 工作流（强制）

1. **确认归属版本**：查 `docs/plans/{{LINE}}/`；没有对应目录就先建版本或问用户。
2. **先写计划**：主计划 `NNN-*.md`，修复 `fix-NN-*.md`；至少先落 §0 取证与 §1 方案。
3. **实施**：单一真相源；断点列全；不顺手扩大范围。
4. **守卫**：行为级优先；读源码先剥注释；必须做 ABAB 变异（变异必须转红，再还原）。
5. **回归**：全量测试 + `tsc` 零新增 + 文件长度 / 断链 / 对账闸门。
6. **真机**：重建 + 重启 + 按用户路径验收，留截图/日志/数据证据。
7. **记录**：更新计划 §6 实施记录，诚实登记未做项。
8. **提交**：`<type>(<vX.Y.Z>): <摘要>（plan <NNN>）`；阶段完成即提交，不攒未跟踪文件。

## 质量闸门（不过不许合并/发布）

- 全量测试通过；关键包跑两次，失败逐条分类（本次 / 基线 / 环境 / 偶发）。
- `tsc` 零新增错误（记录基线错误数）。
- 文件长度：TS ≤ 800 行 / Rust ≤ 1200 行；超了**拆分**，不加豁免。
- 文档链接 0 断链；lint / schema / 命令对账 / manifest 全绿。
- 版本一致性：`node .claude/skills/clawdao-development-rules/scripts/check-version.mjs` 0 error。
- 真机验收已做，或明确标注“未做”。

## 工程纪律

- **单一机制**：同一能力只能有一处真实实现；两个消费者抽到 shared，不复制。
- **重构前测试**：结构性改动前先有覆盖其行为的测试。
- **证据优先**：不允许“应该”“可能”；先取证再动手。
- **不静默降级**：失败要显式、可操作，不假装成功。
- **不绕过 IPC / 鉴权 / 权限**：新增通道必须走统一入口。
- **安全相关 fail-closed**；不可逆操作必须确认。
- **计划是活文档**：实施中发现问题追加到计划，不暗改范围。

## 文档地图

- 计划总入口：`docs/plans/README.md`
- 当前版本看板：`docs/plans/{{LINE}}/{{VERSION}}/README.md`
- 发布说明：`docs/release-notes/RELEASE-NOTES-{{VERSION}}.md`
- 变更日志：`CHANGELOG.md`
- 事故复盘：`docs/audits/`

## 禁止事项

- 禁止自造版本号 / 自造 plan 目录。
- 禁止先写代码后补计划；紧急修复也要补 `fix-*.md`。
- 禁止把单测通过当作用户验收。
- 禁止把本次引入的失败藏进“已知问题”。
- 禁止未授权打 tag / force-push。
- 禁止把整版流水账追加到 AGENTS.md；历史放计划与发布说明。
<!-- END clawcode-development-rules -->

## 项目速览（初始化后填写）

- 技术栈：
- 启动：
- 测试：
- 构建：
- 关键目录：
