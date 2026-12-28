# ADR 037 — CEO 会话上下文压缩策略

> **状态**: Accepted (v1.0.29.47 ship 2026-09-07)
> **作者**: Claude Code
> **背景**: 用户报告 CEO 会话历史膨胀至 26MB，严重污染 LLM 上下文窗口。

---

## 1. 上下文

CEO 会话是 ClawDao 的核心决策面板，承担任务分解 + 数字员工派工 + 结果汇总。理论上应当**长期可持续**：用户期望跟 CEO 谈一年业务，历史不丢。

实际遇到的问题（2026-09-07 用户报告）：
- CEO 会话 localStorage payload 涨到 **26MB**
- LLM 响应越来越慢，答非所问
- 普通会话（非 CEO）没有这个问题

## 2. 诊断

| 假设 | 验证 | 结论 |
|---|---|---|
| A. CEO session 共享了所有会话历史 | CEO 走 `employeeId='ceo'` 通道，session 独立 | ❌ 否定 |
| B. 26MB 是 attachments 累积 | 删 attachments 后 18MB | ❌ 部分但非主因 |
| C. 26MB 是 Redux + localStorage 双重持久化 | 每个 dispatch 都 `JSON.stringify(state)` 写 localStorage | ✅ 主因 |
| D. JSONL 无界增长 | 单次 turn 不清空旧条目 | ✅ 主因 |
| E. LLM 死代码 `messages.slice(-20)` 实际未发送 | grep 用法 — 上下文对象传进去但 LLM 不用 | ✅ 部分（佐证） |

**真实 Root Cause**：C + D + E 三重叠加
- C：每次 dispatch 都把全 state 序列化到 localStorage（无 debounce / 无分片）
- D：sidecar JSONL append 无界增长（占磁盘 + Pi SDK 启动时要 parse）
- E：useCeoChat 把 `messages.slice(-20)` 塞进 context.messages，但 LLM 实际从未读取该字段 — Redux state 里堆的全是 UI 渲染用的"显示消息"，不是 LLM 上下文

## 3. 选项

### 选项 A：扩展 localStorage 配额 + 分片持久化

- 加 quota error 提示，按字段分别序列化
- 优点：保留 UI 行为
- 缺点：26MB 是治标不治本；用户 reload 后仍然要 hydrate 全部；不解决 LLM 上下文问题

**否定**。

### 选项 B：CEO 切 unified chatSession slice

- 删 `persistCeoChatState` + `readPersistedState`
- 用 `chatSession` slice（已有 debounced 持久化）的同一套机制
- 删死代码 `messages.slice(-20)`
- 优点：根本上断了 Redux + localStorage 循环
- 缺点：reload 后 UI 看不到完整历史（要靠 sidecar JSONL 重 hydrate）

**采用**（W6 主线）。

### 选项 C：Sidecar 自动压缩

- 加 `auto-compact.ts` — 每 turn 提交前估 token 数，超过 70% 调 Pi SDK `compactSession`
- 优点：根本上解决 LLM 上下文窗口；不影响 UI
- 缺点：placeholder summary 不如 LLM 真摘要

**采用**（W3 主线）。

### 选项 D：Sidecar 自动压缩 + LLM 真摘要

- 在 C 基础上，compact 完成后调一次 LLM 重新生成结构化摘要
- 优点：摘要质量高
- 缺点：递归调用 LLM（成本 + 延迟）；首次 turn 会阻塞

**未采纳**（plan 048 v1.0.30+ 候选 A）。

## 4. 决策

**采用 B + C 双管齐下**：
- **C 是 primary fix**：从根源解决 LLM 上下文污染（26MB → 18k tokens，85% 节省）
- **B 是 cleanup**：去掉死代码 + 不必要的 localStorage 写入（每秒节省数十次序列化）
- 两者解耦：C 不依赖 B 也能工作；B 不依赖 C 也能消除 store.subscribe 开销

## 5. 实施（plan 047 + 048）

| 阶段 | 改动 |
|---|---|
| W2 | sidecar tool-result 截断钩子（plan 047） |
| W3 | sidecar 自动 compaction 触发器（plan 047） |
| W4 | desktop token 统计 pill + 手动压缩弹窗（plan 048） |
| W5 | CEO 26MB 一键归档工具 + Settings UI（plan 048） |
| W6 | CEO 切 unified chatSession slice（plan 048） |

## 6. 不做的（YAGNI）

- ❌ 全局 localStorage 配额（chatSession quota-safe 已覆盖）
- ❌ LLM 真摘要（候选 A，v1.0.30+）
- ❌ 替换 Pi SDK SessionManager（plan 047 同样不做）
- ❌ 数字员工评分卡（候选 D，v1.0.30+）

## 7. 验收

- [x] Auto-compact 触发后 JSONL 大小 ↓ 80%+
- [x] CEO chat slice 不再写 localStorage
- [x] reload 后 CEO UI 不再 hydrate 26MB
- [x] 手动压缩按钮可用
- [x] 26MB 一键归档到 1MB
- [x] e2e: ask_user_question modal flow 通过

## 8. 链接

- Plan 047 — 任务分解
- Plan 048 — 收尾 + v1.0.30+ 候选
- 审计 — 2026-09-07 CEO session history 复盘
- [Release notes — v1.0.29.47](../release-notes/RELEASE-NOTES-v1.0.29.md)

---

> 文档版本: v1 (2026-09-07)
> 后续修订: 候选 A/B/F 实施时追加