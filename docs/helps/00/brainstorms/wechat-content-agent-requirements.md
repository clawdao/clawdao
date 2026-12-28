---
date: 2026-09-28
topic: wechat-content-agent
owner: @biz-owner
status: draft
---

# 公众号管理智能体 · 端到端内容生产流水线

> Demo 创意文案：把 `clawdao-wechat-agent` 包装成"尚未开发完成"的产品，按需求简报规范写完整 brainstorm。

---

## Summary

本需求来自「亿检链」内容团队：我们想要一款**公众号管理智能体**，让一个人用一条命令完成「选题 → GEO 优化文章 → 品牌封面/配图 → 微信草稿箱」全链路。Agent 集成 DeepSeek 文案、火山方舟 Seedream / MiniMax image-01 图像生成与微信开放平台草稿箱 API，输出可直接在公众号编辑器一键排版。**本期不做**评论区互动、留言管理、自动定时发布。

## Problem Frame

当前「亿检链」单篇文章生产链路是：**人工选题 → 人工写作 2-4 小时 → 设计做封面 30 分钟 → 手动排版 1 小时 → 手动上传草稿箱**。作者团队每周最多产出 2 篇，且封面风格不统一、配图依赖素材库、GEO 优化（实体词密度、问答模式、数据锚点）全靠作者自觉。**不解决**：作者产能瓶颈加剧、SEO / GEO 曝光受限、视觉风格飘移、运营人力成本每月超过 1.5 万元。

## Actors

- **A1. 内容主理人（@biz-owner）**：公众号 owner，负责选题签收、最终发布、质量把关。
- **A2. 运营编辑**：日常使用 CLI 一键生成 + 发布文章的人。
- **A3. 设计协作者（可选）**：对封面图做最后润色，覆盖范围 ≥ 10% 的封面。
- **A4. 终端读者**：公众号读者，受 GEO 优化间接影响。
- **A5. 微信开放平台**：草稿箱写入目标系统，提供 access_token。
- **A6. DeepSeek / MiniMax-M3 / Seedream**：AI 模型供应商（外部 API）。
- **A7. GEO 质检脚本**：内置 Gherkin 用例的 `pytest` 套件，对生成产物做断言。

## Key Flows

- **F1. 一键生成并发布**
  - Trigger: A2 在终端运行 `python3 main.py "<选题>" --style 轻松专业`
  - Actors: A2 → Agent → A6 (DeepSeek) → A6 (Seedream / MiniMax) → A5 (微信)
  - Steps:
    1. Agent 调 DeepSeek 生成 GEO 优化文章（实体词密度 ≥ 6%、问答模式 ≥ 1 处、数据锚点 ≥ 1 处）。
    2. Agent 抽标题、步骤、概念、金句，配 3 张内容配图。
    3. Agent 生成 900×383 头图横幅 + 900×500 文章封面，确保核心元素落在中心 500×500 安全区。
    4. Agent 调微信 API 上传素材 → 写入草稿箱，返回 `media_id`。
    5. Agent 输出回执：`标题 / 字数 / 配图数 / 草稿箱 media_id`。
  - Outcome: A2 在公众号编辑器看到一篇带封面、配图、标签完整可直接发布的草稿。
  - **Covered by: R1, R2, R3, R5, R6**

- **F2. 仅生成、不发布**
  - Trigger: A2 加 `--no-publish`，或传 `--article-file` 复用已有稿件
  - Actors: A2 → Agent → 本地文件系统
  - Steps:
    1. Agent 跳过微信发布，仅落盘 `output/article_<topic>.md` 与 `outputs/cover.png`、3 张 `inline_*.png`。
    2. Agent 输出回执：`本地路径 / 字数 / 配图数`。
  - Outcome: 运营可在本地预览后再决定发布。
  - **Covered by: R4, R7**

- **F3. 图片 provider 降级**
  - Trigger: Seedream 鉴权失败 / 网络超时 / 配额耗尽
  - Actors: Agent → MiniMax image-01 → 本地 PIL
  - Steps:
    1. Agent 优先尝试 MiniMax image-01（直连、零鉴权）。
    2. 失败则降级 Seedream（火山方舟）。
    3. 再失败降级本地 PIL（增强版 `covers/enhanced.py`）。
    4. 三层全部失败时给出 `❌ 封面生成失败` 报错，**不静默**。
  - Outcome: 任意一层失败都能 graceful degrade，且对运营透明。
  - **Covered by: R8, R3**

- **F4. 封面安全区自检**
  - Trigger: 每次生成封面后
  - Actors: Agent → 内置断言 `assert_safe_area()` → PIL
  - Steps:
    1. Agent 用 PIL 测算主/副标题在中心 500×500 区域内像素宽度。
    2. 超宽则 raise `CoverSafeAreaError` 并要求改文案。
    3. 同时输出中心裁剪预览（500×500 PNG）供运营核对。
  - Outcome: 1:1 分享图核心文字绝不丢失。
  - **Covered by: R3, R6**

## Requirements

- **R1. Agent 在收到选题后，必须在 60 秒内返回完整文章 Markdown；缺失则返回 HTTP-style 错误码 `E_TIMEOUT`。**
  - Example: R1. The agent must return a complete Markdown article within 60 seconds of receiving a topic; otherwise it returns error code `E_TIMEOUT`.

- **R2. 生成的 Markdown 必须包含 `# 标题`、至少 2 个 `## 小标题`、1 处 `> 金句`、1 处 `---` 分隔线。**
  - Example: R2. The generated Markdown must include a `#` title, ≥ 2 `##` subheadings, one `> quote` block, and one `---` separator.

- **R3. 封面图尺寸必须为 900×500（文章封面）或 900×383（头图横幅），且 LOGO / 主标题 / 副标题 / CTA 全部落在中心 500×500 安全区内；违反则拒绝生成。**
  - Example: R3. The cover must be 900×500 (article) or 900×383 (header); LOGO/title/subtitle/CTA must lie within the central 500×500 safe area; violations abort generation.

- **R4. 正文必须不嵌入任何封面图路径；只在文末或独立段落使用 `seedream_generator.py` 等工具按需生成的内容配图。**
  - Example: R4. The article body must not embed any cover image path; only on-demand generated inline images are allowed.

- **R5. GEO 优化必须在生成前由系统提示词硬约束：实体词密度 ≥ 6%、问答模式 ≥ 1 处、数据锚点 ≥ 1 处、互链概念 ≥ 2 处；不达标则重试一次。**
  - Example: R5. GEO optimization must enforce entity density ≥ 6%, Q&A pattern ≥ 1, data anchor ≥ 1, cross-link concepts ≥ 2; failure triggers one retry.

- **R6. 微信草稿箱写入必须依赖 access_token；token 失效时自动刷新并重试 1 次，仍失败则回显 `media_id` 缺失的错误。**
  - Example: R6. WeChat draft writes must use a valid access_token; expired tokens trigger a single refresh+retry, and failure surfaces the `media_id` error.

- **R7. `--article-file` 复用模式下，Agent 必须跳过文案内嵌图片，仅做封面生成 + 发布；违反则跳过发布并打印警告。**
  - Example: R7. In `--article-file` mode the agent must skip inline image insertion, only generating the cover and publishing; violations abort publish and log a warning.

- **R8. 三层图像 provider 降级必须按 MiniMax image-01 → Seedream → 本地 PIL 顺序；任何一层失败必须向 stderr 输出降级原因，不允许静默失败。**
  - Example: R8. Image providers must fall back in order: MiniMax image-01 → Seedream → local PIL; each failure must log to stderr, never silent.

## Acceptance Examples

- **AE1. Covers R1, R2.** Given `python3 main.py "AI时代如何提升个人效率" --style 轻松专业`, when 60s 内完成生成, then 文件 `output/article_AI*.md` 包含 `#` 标题、≥ 2 个 `##`、1 处 `>`、1 处 `---`，且字数 ≥ 600。

- **AE2. Covers R3, R6.** Given 已生成文章, when 生成封面 + 发布, then `outputs/cover.png` 尺寸为 900×500，PIL 断言显示主标题在 500×500 安全区内，且 `config.json` 微信凭证有效时返回 `media_id`。

- **AE3. Covers R3, R4.** Given 公众号文章草稿, when 中心裁剪 `(200, 0, 700, 500)` 生成 `outputs/cover_share_500x500.png`, then 该 1:1 图视觉上保留主标题、副标题、LOGO，且正文 Markdown 中 `grep -E "cover\.(png|jpg)" article.md` 结果为 0。

- **AE4. Covers R5, R8.** Given 选题含"AI"关键词, when 生成文章, then 实体词 "AI / DeepSeek / 大模型 / 自动化 / 效率" 至少出现 6 次，且当 Seedream 调用失败时 stderr 输出 `[fallback] Seedream → PIL`，本地 PIL 生成成功。

- **AE5. Covers R6.** Given `config.json` 中 `wechat.appsecret` 已过期, when 调 `save_as_draft`, then 触发 token 刷新一次，失败时回显 `E_WECHAT_AUTH` 且不写入草稿箱。

- **AE6. Covers R7.** Given `--article-file output/article_demo.md` 已存在, when 复用发布, then stderr 输出 `[skip] inline images not inserted (article-file mode)`，且发布动作仅触发封面 + 草稿箱两步。

- **AE7. Covers R1, R3, R5.** Given DeepSeek 接口超时 70s, when 运行 main.py, then 回执含 `E_TIMEOUT`、不写草稿箱、stderr 含降级日志，本地 `output/article_*.md` 仍可阅读（如果部分生成）。

## Success Criteria

1. **运营效率**：单人日产出文章从 0.3 篇提升到 ≥ 2 篇（提升 ≥ 6×），人工排版时间从 1 小时降至 ≤ 5 分钟。
2. **GEO 曝光**：在 DeepSeek / 微信"问一问"等生成式入口，「亿检链」品牌相关长尾问题的命中率（自然流量）季度环比提升 ≥ 30%。
3. **视觉一致性**：头图横幅 + 文章封面通过中心 500×500 安全区断言的比例 ≥ 99%，1:1 分享图人工复核不出现文字丢失。
4. **稳定性**：单条命令端到端成功率（生成 + 发布）≥ 95%，失败有可读 stderr 回执。
5. **成本可控**：单篇平均 API 成本 ≤ ¥0.6（DeepSeek + Seedream），覆盖全链路。

## Scope Boundaries

- **Out-of-scope 1：定时 / 预约发布** — 不做 cron / schedule，发布永远是"现在"；如需要，在下个 brainstorm `wechat-scheduled-publish` 中评审（≥ 2026-12）。
- **Out-of-scope 2：评论与留言回复** — 公众号评论拉取全部回复留到 `wechat-comment-loop`（≥ 2027-Q1）。
- **Out-of-scope 3：多账号矩阵** — 一份 config 对应一个公众号；多账号在 `wechat-multi-account`（≥ 2027-Q2）。
- **Out-of-scope 4：内容中台（CMS）** — 不做富文本编辑器 / 版本管理；输出 Markdown 文件 + 草稿箱已是终点。
- **Out-of-scope 5：读者数据看板** — 不做阅读量 / 在看数埋点；运营自行看公众号后台。
- **Out-of-scope 6：跨平台同步** — 不自动同步到头条 / 知乎 / 小红书。

## Key Decisions

- **决策 1：图像 provider 优先级 = MiniMax image-01 > Seedream > 本地 PIL**
  - 备选 A：只保留 Seedream（鉴权稳定，但每张约 ¥0.3）。
  - 备选 B：只保留本地 PIL（零成本，但视觉单一）。
  - 选 A 与 B 都舍弃：A 排除"快速试跑"，B 排除"品牌差异化"。三级级方案在三者单月造价 ≤ ¥18 的前提下给最大灵活性。
- **决策 2：GEO 优化放在系统提示词硬约束，而不是后置脚本校验**
  - 备选 A：后置 Python 脚本扫描词频（稳定，但 LLM 已经写完再修容易破坏行文）。
  - 备选 B：两者都做（提示词 + 后置扫描）。
  - 选 B：先用提示词让模型"想清楚"再写，再写脚本兜底；超出阈值则重新生成一次，仍不达标人工介入。
- **决策 3：本期不做定时发布**
  - 备选：cron / 内置 scheduler / 微信开放平台定时群发接口。
  - 选不做：业务 owner 倾向"先按需发布、攒一个月数据再决定节奏"，且微信定时接口对个人订阅号限制多。

## Dependencies / Assumptions

### Dependencies

- DeepSeek API（`api.chat_model`），需 `config.json#api.api_key`。
- MiniMax image-01（`MiniMax-M3` 直连）或火山方舟 Seedream（`seedream.access_key / secret_key`）。
- 微信公众平台 AppID / AppSecret，需具备「草稿箱」接口权限。
- Python 3.10+、Pillow、Pillow 字体文件（思源黑体 / 苹方）。
- `pytest` + `unittest.mock` 跑 GEO / 画像三类验收用例。

### Assumptions

- 运营编辑接受 Markdown 直送微信草稿箱（不在公众号编辑器改结构）。
- 公众号为已认证订阅号或服务号，未认证账号草稿箱接口受限。
- 单篇生成 + 发布端到端 P95 时延 ≤ 90s，网络正常情况下可达。
- 视觉品牌（亿检链 logo / 主色 `#1a1a2e` / 强调 `#e94560`）已沉淀为代码常量，不在本期动。
- 内容安全由微信侧审核，Agent 不做额外合规过滤。

---

## Sign-off

| 日期 | 决策 | 签字 | 备注 |
|------|------|------|------|
| _（待业务 owner 评审）_ | ⏳ | _@biz-owner_ | Demo 文案，待走真实评审 |

---

## Requirement → Implementation 映射（占位，阶段 3 入口）

| R | 实现位置（拟） | Commit（待填） | 验证（待填） |
|---|----------------|----------------|--------------|
| R1 | `core/article.py#generate_article` | _tbd_ | `tests/test_core_article.py::test_timeout_60s` |
| R2 | `core/article.py#_prompt_skeleton` | _tbd_ | `tests/test_core_article.py::test_markdown_skeleton` |
| R3 | `covers/enhanced.py#assert_safe_area` | _tbd_ | `tests/test_covers.py::test_safe_area_500x500` |
| R4 | `main.py#insert_images` (excludes cover) | _tbd_ | `tests/test_main.py::test_body_no_cover_image` |
| R5 | `core/article.py#_geo_constraints` | _tbd_ | `tests/test_core_article.py::test_geo_density` |
| R6 | `core/publisher.py#_refresh_token` | _tbd_ | `tests/test_core_publisher.py::test_token_retry` |
| R7 | `main.py#main` (`--article-file` 分支) | _tbd_ | `tests/test_main.py::test_article_file_skip_inline` |
| R8 | `main.py#main` (provider fallback) | _tbd_ | `tests/test_main.py::test_provider_fallback_logs` |
| AE1 | `tests/test_e2e.py::test_smoke_main` | _tbd_ | e2e green |
| AE3 | `tests/test_e2e.py::test_cover_one_two_use` | _tbd_ | e2e green |
| AE4 | `tests/test_main.py::test_seedream_fallback` | _tbd_ | unit green |