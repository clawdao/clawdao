---
title: "ADR-027: 响应式 fallback（auto-retry on param error）默认 ON"
type: adr
status: accepted
date: 2026-08-09
last_updated: 2026-08-13
author: Mavis (MiniMax Code)
parent: docs/plans/v1/v1.0.25/fix-llm-chat-params.md
decides: v1.0.25 chatParam error 行为
audience: 维护者 / 贡献者 / AI 编码助手
related: ADR-026（chatParams 数据驱动）/ CHAT_PARAM_ERROR_PATTERNS
---

# ADR-027: 响应式 fallback 默认 ON

## 0. 状态

**已接受** — 2026-08-09，作为 v1.0.25 fix-llm-chat-params 的一部分。

**修订（2026-08-13，用户拍板）**：默认 ON 不变；**移除用户可见 UI 开关**
（v1.0.25 落地的 `设置 → 模型管理 → 高级 · LLM 网关` 面板），理由：
开关 ON 时普通用户无感，放在 UI 只会造成困扰。全局开关改为开发者
专用 env（`VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR` /
`VITE_LLM_MAX_RETRY_ATTEMPTS`，见 §6）。`advancedSettings.llm`
持久化字段与 `updateLlmAdvanced` reducer 一并移除（§10 单一机制，
无消费者即死配置）；per-call `disableAdaptiveRetry` 保留。

**关联决策**：
- ADR-026（chatParams 数据驱动）— 与本 ADR 一同落地
- §10 单一机制（ClawDao coding-standards）— 响应式 fallback 行为本身是一种「自动重试机制」，不与既有 ADR 冲突

## 1. 背景

### 1.1 触发场景

2026-08-06 Kimi Coding k3-256k 把 `temperature: 0` 的请求直接 400。结果：
- 老板页（CEO chat）整条 LLM 链路挂掉
- 老板页本身发请求时，Pi session 给的默认 0 跟 Kimi 硬限制冲突
- 8 处 backend `temperature: 数字` 写死，**所有**调用方都受影响
- 一次性错误扩散到全链路

### 1.2 三种修复哲学

| 哲学 | 描述 | 优点 | 缺点 |
|------|------|------|------|
| **Fail fast** | 4xx 立刻 throw，让用户改 model/参数 | 错误明确 | 用户体验差；切换 model 必须手动改默认 |
| **Data-driven only** | 把 `entry.chatParams.temperature = 1` 填好，调用方用 chatParams 容器 | 数据驱动，问题出在源头 | 调用方一不小心传 `temperature: 0`，仍会 400 |
| **Reactive fallback** ⭐ | 数据驱动 **+** 错误模式库自动 retry | 兼容老调用方；用户体验好 | 有 retry 隐藏 bug 风险 |

## 2. 决策

**默认 ON**。当 llmGateway 收到 4xx 且 body 匹配 `CHAT_PARAM_ERROR_PATTERNS` 任一 pattern 时，自动 mutate request 重试（最多 3 次）。用户可在 `ChatOptions.disableAdaptiveRetry: true` 关闭。

```typescript
async function callWithAdaptiveRetry(req, maxAttempts = 3): Promise<ChatResult> {
  if (req.disableAdaptiveRetry || maxAttempts <= 1) {
    // opt-out: 一次尝试后 throw
    return callGatewayOnce(req);
  }
  // 默认 ON: 最多 3 次，按错误模式调整
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await callGatewayOnce(req);
    if (res.ok) return res.result;
    // 尝试按错误模式调整 chatParams
    for (const pattern of CHAT_PARAM_ERROR_PATTERNS) {
      if (pattern.match.test(res.bodyText ?? '')) {
        req.chatParams = pattern.adjust(req.chatParams);
        break;
      }
    }
  }
  throw lastError;
}
```

## 3. 选项对比

### 选项 A：默认 OFF（保守）

- **优点**：
  - 行为可预测
  - 错误立即 throw，便于调试
- **缺点**：
  - 用户每次切 model 都要手动改默认
  - 修复根因（数据驱动）的延迟被放大
- **结论**：❌ 与 v1.0.25 修复目标冲突

### 选项 B：**默认 ON**（已选）

- **优点**：
  - 与 §1.1 触发场景对齐：auto-retry 是修复关键（用户切到 Kimi Coding 不会因为老调用方传 0 而整条链路挂掉）
  - 用户在 settings 可关（opt-out）
  - 错误日志明确：`[llmGateway] vendor 拒绝 temperature，强制 1 重试 (attempt 1/3)`，调试友好
- **缺点**：
  - 隐藏 bug 风险：调用方写错参数被 auto-retry 静默修好
  - 多 1-2 次重试的延迟开销
- **缓解**：
  - 日志明确写出 pattern.describe + attempt N/M，CI/测试环境易监控
  - 错误模式库保守匹配（只匹配 vendor 官方 400 文本特征），避免 greedy regex 误判
  - 3 次后 throw，不静默吞错
- **结论**：✅ 选了

### 选项 C：默认 ON，但每次 retry 写 metric / 报警

- 优点：可观测
- 缺点：v1.0.25 没现成 metric 基础设施；后续 v1.1+ 加
- **结论**：🚧 留 v1.1+ 计划

## 4. 错误模式库设计

### 4.1 Pattern 匹配原则（保守）

只匹配 vendor 官方 400/422 文本的 **canonical 特征**，不通用 greedy regex：

```typescript
// ✅ 保守：匹配 vendor 已知固定文本
/invalid temperature|temperature must be|unsupported temperature/i

// ❌ 贪婪：会误判无关错误
/temperature/i
```

### 4.2 已实现的 6 个 pattern

1. `temperature` invalid → 强制 1（Kimi Coding 修复）
2. `reasoning_effort` not supported → 移除字段
3. `thinking.budget_tokens` too large → 减半（最少 1）
4. `max_tokens` too large → clamp 4096
5. `tool_calls` not supported → 移除 tools + tool_choice
6. `context length exceeded` → max_tokens 减半（最少 256）

### 4.3 添加新 pattern 的流程

1. 在生产/测试中发现新 vendor 错误
2. 在 `CHAT_PARAM_ERROR_PATTERNS` 加 pattern
3. **必须** 加单元测试（`chatParamErrorPatterns.test.ts`）
4. 目标：6 个月后覆盖 10+ 模式

## 5. 风险与缓解

| 风险 | 等级 | 缓解 |
|------|------|------|
| 误判：错把无关 4xx 当 param 错误 | 中 | 保守 regex；3 次后 throw；日志可审计 |
| 隐藏 bug：调用方传错参数被静默修好 | 中 | 日志显式输出 pattern.describe + attempt；v1.1+ 加 metric |
| 用户切 model 体验差（auto-retry 慢） | 低 | retry 只在 4xx 触发，正常路径无开销 |
| Retry 改坏了 request，导致后续请求也错 | 低 | adjust 总是返回合法 chatParams（基于原值 mutate，不引入新字段） |
| Retry 改坏了持久化数据（entry.chatParams） | **关键** | ✅ adjust **不写回** entry.chatParams，只 mutate per-call request。entry 是 long-term 事实源 |

## 6. 关闭路径（opt-out）

调用方：

```typescript
await llmGateway.chat({
  // ...
  disableAdaptiveRetry: true,  // 强制 fail fast
});
```

开发者全局开关（2026-08-13 修订后唯一全局入口，替代已移除的 UI 面板）：

```bash
# apps/desktop/.env.local（gitignored）或命令行内联
VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0   # 0/false/off/no → 全局关闭（fail fast）
VITE_LLM_MAX_RETRY_ATTEMPTS=5          # 1-10，覆盖默认 3 次上限

VITE_LLM_AUTO_RETRY_ON_PARAM_ERROR=0 yarn dev
```

解析逻辑：`packages/web/src/services/llm/adaptiveRetryConfig.ts`
（`resolveAdaptiveRetryMaxAttempts`）。打包产物不带这些变量时行为 =
默认 ON / 3 次，普通用户无感知。

## 7. 验收

- [x] `callWithAdaptiveRetry` 默认 ON
- [x] `ChatOptions.disableAdaptiveRetry: true` 可关闭
- [x] 6 个错误模式 + 7 个单元测试
- [x] 日志输出 `[llmGateway] <describe> (attempt N/M)`
- [x] 3 次后 throw，不静默吞错
- [x] 现有 35 个 test file 失败数不变（baseline 噪声）
- [x] ~~advancedSettings UI 入口~~（v1.0.25 落地，2026-08-13 按用户决策移除，改为开发者 env）
- [x] 开发者 env 开关 + `adaptiveRetryConfig` 单元测试

## 8. 未来工作

- v1.1+: metric 收集（retry 次数 / 命中 pattern 分布）
- v1.1+: 错误模式库扩展到 10+ pattern
