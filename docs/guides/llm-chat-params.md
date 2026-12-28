# LLM 推理参数配置驱动指南

> 版本：v1.0.25（fix-llm-chat-params）  
> 配套 ADR：[ADR-026](../adr/026-chat-params-data-driven.md)（数据驱动）/ [ADR-027](../adr/027-auto-retry-default-on.md)（auto-retry 默认 ON）  
> 配套计划：docs/plans/v1/v1.0.25/fix-llm-chat-params.md

本文档回答四个常见问题：

1. **怎么调 LLM 推理参数**（UI / 配置文件）
2. **怎么读错误日志**（"attempt 1/3: vendor 拒绝 temperature，强制 1 重试"）
3. **怎么给新 vendor 加 chatParams 模板**
4. **怎么报"vendor 拒绝参数"的问题**

---

## 0. 一句话总结

| 改动 | 之前（v1.0.22） | 之后（v1.0.25） |
|------|----------------|-----------------|
| Temperature / top_p / max_tokens | 代码里写死 + 自由 map | **ModelEntry.chatParams 数据驱动 + 3 段合并** |
| Vendor 硬限制（如 Kimi k3-256k 强制 temperature=1） | 整条 LLM 链路 400 雪崩 | **自适应兜底（默认 ON）**：错误模式库自动 retry 3 次 |
| UI 渲染参数面板 | 写一堆 `if (param === 'temperature')` | **`CHAT_PARAM_META` 查表**，新增字段只加 META entry |
| 8 处 backend `temperature: 数字` 写死 | 散落各调用方 | **抽到 `CHAT_PARAM_DEFAULTS` + chatParams 容器**（grep 验收 0 命中） |

---

## 1. 怎么调 LLM 推理参数

### 1.1 UI 入口（v1.0.26 后续）

v1.0.25 已落地 `ChatParamsEditor` 组件（`packages/web/src/components/model-management/ChatParamsEditor.tsx`），可独立使用。v1.0.26+ 计划在 ModelTab 嵌入：

```
设置 → 模型管理 → 选择 provider → 展开 "高级 chatParams"
  ├─ 采样参数 (Temperature / Top P / Top K / Frequency Penalty / ...)
  ├─ 输出长度 (Max Tokens / Stop Sequences)
  ├─ 推理 / 思考 (Reasoning Effort / Thinking Enabled / Thinking Budget)
  └─ 高级 / vendor 私有 (RawKVEditor)
```

### 1.2 编程式（推荐新代码用）

```typescript
import { chat } from 'packages/web/src/services/llm/chat';
import { resolveChatParams } from 'packages/web/src/services/resolveChatParams';

const result = await chat({
  provider: activeProvider,
  model: 'gpt-4o',
  messages: [...],
  // 业务意图（最高优先级）
  chatParams: { temperature: 0.2, max_tokens: 1024 },
});
```

### 1.3 3 段合并优先级

`resolveChatParams(entry, userOverrides, perCallOptions)`：

| 优先级 | 层 | 来源 | 典型用法 |
|--------|----|----|---------|
| 🥇 高 | `perCallOptions` | `ChatOptions.chatParams` | cron 触发器要确定性（temperature: 0） |
| 🥈 中 | `userOverrides` | `ChatOptions.userOverrides` | 用户在 ModelTab 覆盖默认 |
| 🥉 低 | `entry.chatParams` | builtin template（catalog） | Kimi Coding 强制 temperature: 1 |

**undefined 不覆盖**（defer 到下一层）；显式 `false` / `0` / `''` **会**覆盖。

---

## 2. 怎么读错误日志

`callWithAdaptiveRetry` 在触发自动 retry 时会输出 `console.warn`：

```
[llmGateway] vendor 拒绝当前 temperature，强制 1 重试 (attempt 1/3)
[llmGateway] thinking.budget_tokens 太大，减半重试 (attempt 1/3)
[llmGateway] vendor 不支持 tool calls，移除 tools 重试 (attempt 2/3)
```

3 次后仍失败 → throw 原始错误（**不静默吞错**）。

### 2.1 常见错误模式

| 错误模式 | 含义 | auto-fix |
|---------|------|---------|
| `invalid temperature` / `temperature must be` | vendor 拒绝当前 temperature | 强制 1 |
| `reasoning_effort.*not supported` | vendor 不支持 reasoning effort | 移除字段 |
| `thinking.*budget.*too (high\|large)` | thinking budget 超限 | 减半（最少 1） |
| `max_tokens.*too large` | max_tokens 超 vendor 限制 | clamp 4096 |
| `tool_calls not supported` | vendor 不支持 function calling | 移除 tools + tool_choice |
| `context length exceeded` | prompt + 响应超 context | max_tokens 减半（最少 256） |

---

## 3. 怎么给新 vendor 加 chatParams 模板

在 `packages/web/src/services/modelCatalog.ts` 的 `BUILTIN_MODEL_TEMPLATES` 找你的 vendor，加 `chatParams` 字段：

```typescript
{
  name: 'NewVendor',
  type: 'llm',
  category: 'api',
  baseUrl: 'https://api.newvendor.com',
  models: ['newvendor-pro'],
  defaultModel: 'newvendor-pro',
  isSystem: true,
  // ⭐ 新增：per-model 安全默认值
  chatParams: {
    temperature: 0.7,
    top_p: 0.95,
    max_tokens: 4096,
    'thinking.enabled': false,
    // vendor 私有字段（不在 CHAT_PARAM_META 注册的）
    'newvendor.specific_quirk': 'value',
  },
},
```

UI 渲染会自动处理：
- 注册过的字段（`temperature` / `top_p` / ...）→ 走 `CHAT_PARAM_META` 渲染对应控件
- 未注册的字段 → 走"高级 / vendor 私有"折叠区，RawKVEditor

**新 vendor 字段** 需要在 `CHAT_PARAM_META` 加 entry：

```typescript
// packages/web/src/services/chatParamsMeta.ts
[CHAT_PARAM_KEYS.NEW_FIELD]: {
  key: 'new.field',
  kind: 'slider',  // 'slider' | 'number' | 'select' | 'toggle' | 'text'
  label: 'New Field',
  hint: '解释字段作用',
  min: 0, max: 100, step: 1,
  group: 'sampling',
  // locked: true,  // vendor 硬限制时锁定
  // lockReason: 'vendor 强制 X',
},
```

不打算加 META entry 的纯 vendor 私有字段会自动进"高级"区。

---

## 4. 怎么报"vendor 拒绝参数"的问题

### 4.1 收集信息

```bash
# 1. 触发该错误的 console.log（包含 LLM gateway 输出）
# 看到类似：
#   [llmGateway] buildRequest: { provider: 'newvendor', model: 'newvendor-pro', chatParamKeys: [...] }
#   [llmGateway] vendor 拒绝当前 temperature，强制 1 重试 (attempt 1/3)

# 2. 完整 error body
#   Agent服务 error 400: {"error": "...vendor 错误文本..."}

# 3. 复现步骤
#   - 哪个 provider / model
#   - 哪个调用方（CEO chat / cron / IM Session / ...）
#   - 触发前后的 chatParams 值
```

### 4.2 提交 issue

在 GitHub issue 里附：
- 错误 body 文本
- 期望的 auto-fix（如有）
- repro 步骤

### 4.3 加新错误模式（PR）

如果发现新 vendor 错误 + 合理 fix，在 `packages/web/src/services/llm/chatParamErrorPatterns.ts` 加 pattern + 单元测试：

```typescript
// chatParamErrorPatterns.ts
{
  match: /new vendor error pattern/i,
  describe: '人类可读描述',
  adjust: (req) => ({ ...req, /* mutate */ }),
}
```

```typescript
// chatParamErrorPatterns.test.ts
it('matches new vendor error → adjust to X', () => {
  const p = matchFirst('{"error":"new vendor error pattern"}')
  expect(p).toBeDefined()
  const adjusted = p!.adjust({ /* input */ })
  expect(adjusted).toEqual({ /* expected */ })
})
```

**目标**：6 个月覆盖 10+ 模式。

---

## 5. 故障排查

### 5.1 切到新 model 后整条链路 400

1. 看 console：是否有 `[llmGateway] vendor 拒绝 ...` 的 auto-retry 日志
2. 如果有：auto-retry 应该 1-3 次后恢复；如果仍 400，看最后一次的原始 error
3. 如果没有：检查 `BUILTIN_MODEL_TEMPLATES` 的 `chatParams` 是否合理

### 5.2 用户覆盖的 temperature 没生效

按 3 段合并优先级排查：
- perCallOptions > userOverrides > entry.chatParams
- 如果 entry 强制 1（Kimi），用户设 0.5 在 perCallOptions 才会生效；在 userOverrides 也会生效（perCall 不会覆盖 user）
- 在 entry 写 1 的情况，user 改 0 也会被 auto-retry 拉回 1

### 5.3 关闭 auto-retry（fail fast）

```typescript
await chat({
  // ...
  disableAdaptiveRetry: true,  // 4xx 立刻 throw
});
```

开发者全局开关（2026-08-13 起，替代已移除的 `设置 → 模型管理` UI 面板）：

```bash
# apps/desktop/.env.local（gitignored）或命令行内联
VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0   # 全局关闭 auto-retry（fail fast）
VITE_LLM_MAX_RETRY_ATTEMPTS=5          # 覆盖默认 3 次上限（范围 1-10）
```

普通用户无入口、行为恒为默认 ON / 3 次；per-call
`disableAdaptiveRetry` 始终优先。解析逻辑见
`packages/web/src/services/llm/adaptiveRetryConfig.ts`。

---

## 6. 设计哲学

**配置驱动 + 数据驱动 + 自适应兜底**（plan §0）：

| 原则 | 含义 |
|------|------|
| F1 | 不写死 model/provider 白名单 |
| F2 | 数据驱动优先（`Record<string, unknown>` 自由通道） |
| F3 | 能力声明 + 静默 ignore |
| F4 | 三段合并，优先级清晰（per-call > user > entry） |
| F5 | 响应式 fallback 可选 opt-in（默认 ON） |
| F6 | 业务意图保留（cron 想要的确定性不丢） |
| F7 | UI 元数据驱动（`CHAT_PARAM_META` 查表） |

参考：pi-ai（自由通道 + 3 层合并）+ OpenAI codex（能力声明 + 静默 ignore）+ ClawDao 创新（响应式 fallback）。

---

## 7. 关联文档

- [ADR-026: chatParams 数据驱动](../adr/026-chat-params-data-driven.md)
- [ADR-027: auto-retry 默认 ON](../adr/027-auto-retry-default-on.md)
- plan: fix-llm-chat-params
- [CHAT_PARAM_KEYS](../../packages/web/src/services/llm/chatParams.ts)
- `CHAT_PARAM_META`
- `resolveChatParams`
- `CHAT_PARAM_ERROR_PATTERNS`
