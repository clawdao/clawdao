# ADR-019 — v1.0 期 Pi-Native Capabilities 重构例外

> **状态**：提议 → 待 Phase B 完成 1 stage 验证后转为「已接受」
> **日期**：2026-06-29
> **作用域**：v1.0.x

## 背景

ClawDao v1.0 在最初一年里按"自建并行基础设施"的思路实现了 Skills / MCP / 工具调用 / 会话层（详见 v1.0.10 重构规划），累积约 7500 行硬编码（`services/skills/scannedSkills.ts` 2198 行、`tauri/plugins/mcp.rs` 438 行、6 个 `features/capabilities/dispatcher/*.ts`、侧车 `tool-registry.ts` 390 行 + 24 个 ToolDefinition 文件，等等）。

这些实现与 Pi Agent v0.75.1 原生能力大量重合。Pi 已经原生支持：

- Agent Skills 标准（`SKILL.md` 自动发现 + 校验 + XML 注入 + `/skill:` 命令）
- 多轮 tool calls（Pi 的 `session.prompt()` 自动循环；execute 闭包在侧车内部永不出 HTTP）
- `pi.registerTool()` Extensions（自带 `withFileMutationQueue`、自带 TypeBox schema 校验、自带 `promptSnippet` / `promptGuidelines`）
- `createAgentSession()` + JSONL 会话持久化 + `compact()` 压缩 + 自定义压缩钩子
- `SessionManager` / `AgentSessionRuntime` / `session.subscribe()` 事件流

## 决议

**v1.0 期放开 §10.6「禁止结构性重构」条款**，授权本次重构，原因：

1. **非新功能**：现有 Skills/MCP/工具调用功能不变 — 只是把"在 ClawDao 端硬编码"换成"在 Pi 端用 Extension 实现"，用户感知的功能和 API 完全等价。
2. **可逆**：每 Stage 都有 sidecar 灰度开关（`CLAWDAO_PI_NATIVE=0` 可回退到旧 dispatcher），出错可立即降级。
3. **跨阶段合规**：每个 Stage 都有完整测试保护（不破坏 §11「重构前测试」精神）。
4. **5 个根本文档不动**：本次重构改的是基础设施实现路径，不动 `STRATEGY.md` / `AGENTS.md` / `coding-standards.md` / `entity-naming-dictionary.md`。
5. **新增 Capability 类型**但仅在 Pi 侧（不在 ClawDao 端注入 Redux 类型）：因为 LLM 看到的工具集合由 Pi extension 注册，ClawDao 端的 `providerCatalog` / `capabilities` Redux slice 不增加新类型。

## 进度闸门

每个 Stage 必须满足下列条件才能进下一阶段：

| 闸门 | 验证 |
|---|---|
| Sidecar build 通过 | `pnpm tauri build --debug` |
| Sidecar 单测全过 | `cd agent-server && bun test` |
| Renderer 单测全过 | `pnpm --filter @clawdao/desktop test` |
| TypeScript 类型检查全过 | `pnpm --filter @clawdao/desktop typecheck` |
| Manual smoke | 真机：会话 → 调 MCP 工具 → 出工具卡片 |
| 回归测试 | `pnpm test:e2e` |

## 反向兼容

保留以下**降级开关**：

- `CLAWDAO_PI_NATIVE_SKILLS=0` — Stage A 退回 ClawDao 自家扫描
- `CLAWDAO_PI_NATIVE_MCP=0` — Stage B 退回 Rust plugin MCP 桥接
- `CLAWDAO_PI_NATIVE_TOOL_LOOP=0` — Stage C 退回 dispatcher + chatWithToolLoop

每个开关独立存在，某个 Stage 出问题不会污染其他 Stage。

## 后续

重构最终发布时（计划 v1.0.10 之后），将：
1. `AGENTS.md` 删除「禁止结构性重构」v1.0 例外条款
2. 把已迁走的硬编码从 grep / AGENTS 引用里移除
3. 在主 `README.md` 加"Pi 扩展开发指引"章节

## 实施计划

详见 v1.0.10 重构规划。共 5 个 Stage，每个 1–2 周。
