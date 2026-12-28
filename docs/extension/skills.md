---
title: "ClawDao Skill 编写指南"
type: extension
status: drafting (v1.0.9 阶段 B)
date: 2026-06-24
last_updated: 2026-06-24
phase: v1.0.9
parent: docs/plans/v1/03-doc-baseline.md
related: docs/extension/agent-sdk.md
---

# ClawDao Skill 编写指南

> **目标读者**：希望给 ClawDao Agent 增添能力的开发者。
> **前置**：熟悉 Markdown + 基本的 JSON Schema。

---

## 1. 概述

**Skill** 是 ClawDao 的一套可重用能力单元。每个 Skill 是一个 `SKILL.md` 文件 + 0+ 工具定义。Agent 调用 Skill 时，会看到 Skill 的提示 + 工具清单。

**与 Adapter 的区别**：

| 维度 | Adapter | Skill |
|---|---|---|
| **位置** | 独立的 Node 进程 / Tauri 进程 | `~/.clawdao/skills/*.md` |
| **协议** | Module Bus WebSocket | LLM tool definition |
| **激活** | 显式注册到 bus | 显式加载到 agent |
| **目的** | 让 Agent 接入新模型 / 数据源 | 让 Agent 获得提示 + 工具 |
| **执行** | 独立 Node 进程 | LLM 调用 + 内置 JS |

**典型 Skill 例子**：

- 天气查询（提示 + 调天气 API）
- 视频脚本写作（提示 + 调素材库）
- 代码搜索（提示 + ripgrep）
- Python 执行（提示 + 子进程 + sandbox）

---

## 2. SKILL.md 格式

### 2.1 最小 Skill

```markdown
---
name: weather
description: 查询城市天气
---

你可以查询城市天气。用户输入城市名后，调用 weather API。
```

### 2.2 带工具的 Skill

```markdown
---
name: weather
description: 查询城市天气
parameters: |
  type: object
  properties:
    city:
      type: string
      description: 城市名
  required: [city]
---

你可以查询城市天气。

调用 weather API（https://api.weather.example.com/v1/current?city={city}）。
把返回的 JSON 整理成"上午/下午/晚上"三段给用户。
```

### 2.3 Frontmatter 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | Skill 唯一标识 |
| `description` | ✅ | 一句话描述（LLM 用作触发判断） |
| `parameters` | ❌ | JSON Schema 字符串，定义工具参数 |
| `version` | ❌ | 版本号 |
| `tags` | ❌ | 分类标签 |
| `author` | ❌ | 作者 |

---

## 3. 安装

### 3.1 本地安装

把 SKILL.md 放到 `~/.clawdao/skills/` 目录：

```bash
mkdir -p ~/.clawdao/skills
cp weather.md ~/.clawdao/skills/
```

重启 ClawDao 或等待 30 秒（热刷新）。

### 3.2 远程 URL

```bash
# 在 Skill Center 里点 "Add from URL"
# 填入 https://example.com/weather.md
# 系统会下载并放入本地 skills/ 目录
```

### 3.3 内部 Registry

```yaml
# registry/skills/weather.yml
apiVersion: v1
kind: Skill
metadata:
  name: weather
  displayName: 天气查询
  description: "查询城市天气"
  version: "1.0.0"
  author: "Your Name"
spec:
  source: "https://example.com/weather.md"
  parameters: |
    type: object
    properties:
      city: { type: string }
    required: [city]
```

提交 PR 到 `registry/skills/` 即可收录。

---

## 4. 工具调用

### 4.1 工具参数（parameters）

`parameters` 是 JSON Schema 字符串：

```yaml
parameters: |
  type: object
  properties:
    city:
      type: string
      description: 城市名
    unit:
      type: string
      enum: [celsius, fahrenheit]
      default: celsius
  required: [city]
```

### 4.2 工具执行

Skill 的工具默认是"内置 JS 执行"。实现位置在 `packages/web/src/services/skills/<name>.ts`：

```typescript
// skills/weather.ts
import { Type, type TSchema } from 'typebox'

export const weatherTool = {
  name: 'weather',
  description: '查询城市天气',
  parameters: Type.Object({
    city: Type.String(),
  }),
  handler: async (args: { city: string }) => {
    const res = await fetch(
      `https://api.weather.example.com/v1/current?city=${encodeURIComponent(args.city)}`
    )
    return await res.json()
  },
}
```

工具会作为 `ToolDefinition` 注册到 Pi Agent 的工具列表。

### 4.3 内置 Skill 列表

| Skill | 文件 |
|---|---|
| `kb_search` | `packages/web/src/services/adapters/kbSearch.ts` |
| `kb_add` | `packages/web/src/services/adapters/kbAdd.ts` |
| `suggest_capability` | `packages/web/src/services/adapters/suggestCapability.ts` |
| `memory` 系列 | `packages/web/src/services/adapters/memoryTools.ts` |
| 技能库（17 个内置）| `packages/web/src/services/skills/*` |

---

## 5. 高级用法

### 5.1 多工具 Skill

一个 SKILL.md 可以定义多个工具（在 `parameters` 用 oneOf / anyOf）。或者为同一 skill 写多个 .md 文件共享 `name`。

### 5.2 上下文注入

Skill 的 body 部分会被注入到 LLM 的 system message。可以用 YAML / Markdown 注入上下文：

```markdown
---
name: project-context
description: 注入当前项目结构
---

当前项目是一个 ClawDao 桌面应用，包含以下目录：
- `packages/web/src/` — React 19 + TS 5.7
- `apps/desktop/src-tauri/src/` — Rust 后端
- `packages/` — 共享 npm 包
```

### 5.3 工具返回值

工具返回值会被 LLM 看到。建议返回结构化数据：

```json
{
  "city": "上海",
  "temp": 22,
  "condition": "sunny",
  "humidity": 65
}
```

### 5.4 多语言

`description` 字段可以写中英双语，方便 LLM 多语言触发：

```yaml
description: |
  Weather query. 查询城市天气。
  Use when user asks about temperature, rain, or climate.
```

---

## 6. 测试

### 6.1 单元测试

Skill 的实现文件应配套单元测试：

```typescript
// skills/__tests__/weather.test.ts
import { weatherTool } from '../weather'

test('weather tool returns temp', async () => {
  const result = await weatherTool.handler({ city: '上海' })
  expect(result).toHaveProperty('temp')
})
```

### 6.2 集成测试

用 Skill Center 加载 SKILL.md → 启动 Agent → 在 SessionPanel 触发 → 验证输出。

### 6.3 E2E

```typescript
// e2e/skills.test.ts
test('weather skill works end-to-end', async () => {
  await page.goto('/skills')
  await page.fill('[data-testid="skill-input"]', '/weather 上海')
  await expect(page.locator('[data-testid="skill-output"]')).toContainText('22')
})
```

---

## 7. 发布

### 7.1 本地导入

仅本人使用：直接复制 SKILL.md 到 `~/.clawdao/skills/`。

### 7.2 团队共享

提交 PR 到 `registry/skills/<name>.yml`。

### 7.3 社区市场（v1.4）

未来 ClawDao Skill 市场支持评分 / 评论 / 付费。当前阶段（v1.0）仅本地 + 内部 Registry。

---

## 8. 调试

### 8.1 加载失败

检查 SKILL.md 路径 + YAML frontmatter 格式：

```bash
# 查看加载日志
yarn dev  # 在 ClawDao 仓库根
# 在 console 看 [skillMdLoader] 日志
```

### 8.2 工具未触发

- 检查 `description` 是否清楚（LLM 据此判断是否调用）
- 检查 `parameters` 字段名与 LLM 输出字段名匹配

### 8.3 工具报错

工具 handler 抛错会被 LLM 看到。返回结构化错误：

```typescript
handler: async (args) => {
  try {
    return await apiCall(args)
  } catch (e) {
    return { error: e.message }
  }
}
```

---

## 9. 资源

- Skill 加载器源码：`packages/web/src/services/skillMdLoader.ts`
- 内置 Skill 注册表：`packages/web/src/services/skills/skills.ts`
- 单元测试示例：`packages/web/src/services/__tests__/skillMdLoader.test.ts`
- 用户 Skill 写入：`packages/web/src/services/skills/userSkillService.ts`

---

> **v1.0.9 阶段 B 产出。** 与 `docs/extension/{agent-sdk,embedded-services,provider-integration}.md` 共同构成扩展文档。
