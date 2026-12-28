---
title: "ADR-035: IM Gateway 抽离通用 runtime（v1.0.29 收尾，限定 wechat-work）"
type: adr
status: accepted
date: 2026-09-04
parent: plan 041 (v1.0.29)
related: plan 041, packages/im-gateway-generic/src/core (new internal module)
---

# ADR-035: IM Gateway 抽离通用 runtime

## 状态

**accepted** — 2026-09-04（plan 041 / 042 / 043 评审通过）

## 目标 (OKR)

**v1.0.29 minor 整体 Objective**: 把 IM Gateway 改造为"通用 runtime + 9 个瘦 platform adapter"两层架构，让 10 个 IM 平台共享同一套 retry / ACK 匹配 / dedup / status 收发的可信实现——**任何 IM bug 一次修全平台受益**。

**v1.0.29 minor 整体 Key Results**：

| KR | 目标 | 现状 | 衡量 |
|---|---|---|---|
| 1 | 9 个 platform adapter 全部 PlatformAdapter v2 | 0/9 | plan 042 ship 后 9/9 走 runtime |
| 2 | v1.0.29 暴露的 3 个同类 bug 根因消除 | 4 个 hotfix commit 临时修 | plan 041 ship 后**新加 platform 不重蹈覆辙** |
| 3 | 新加 IM 平台工作量 | 1-2 周 | **≤ 1 天**（只写 parse + send + capabilities）|
| 4 | runtime 单元测试覆盖率 | 0% | **≥ 80%** |
| 5 | 真实环境回归 | 0 | **9 platform × 20 条 = 180 条消息**无报错 |
| 6 | frontend IM 发送 API | 2 个 | **1 个**（sendImReply + options.stream）|

每个 plan 的具体 Objective / Key Results 见 plan 041 / 042 / 043 各自的 §0.5 节。

## 背景

ClawDao 通过 `packages/im-gateway-generic` 这个 sidecar 包支持 10 个 IM 平台（wechat-work、dingtalk、feishu、wechat、qq、xiaomifeng、yunxin、popo、lobster-mail、telegram、discord、twitter）。每个平台的接入代码（`packages/im-gateway-generic/src/adapters/<platform>.ts`）**自己**实现：

| "通用"逻辑 | 每个 adapter 都重写一遍？ |
|---|---|
| WebSocket / HTTP 连接管理 | 是 |
| 心跳 + 指数退避重连 | 是 |
| `pendingReplies` Map + 5s ACK 超时 | 是 |
| `reqId` 透传 incoming callback 关联 | 是（且每个 adapter 都有自己风格的 bug） |
| `conversationReqIds` / `conversationResponseUrls` 模块级缓存 | 是 |
| sendReply 同步返回 + status events emit | 是 |
| stream 消息（start / update / finish）状态机 | wechat-work 有（刚加），其它都没有 |
| dedup（同 (conv, content) 30s 内不重发） | 仅 `index.ts` 通用层有 |

**触发本次决策的具体 bug 链**（v1.0.29 在 wechat-work 上 1 周内连续踩的 3 个同类 bug）：

| Commit | 根因 | 影响 |
|---|---|---|
| `308a85d5` | wechat-work 不知道 aibot_respond_msg 协议要求 body 扁平 | 仅 wechat-work |
| `0967f7a9` | 5s timeout 把成功误报为失败（旧 `resolve(true)`） | 仅 wechat-work |
| `26938d96` | `headers.req_id` 透传 incoming req_id，但 `pendingReplies` 用新 req_id 存 — server echo 永远找不到 entry | **任何走 WS 的 IM 平台** |

按用户原话（2026-09-04 IM Gateway bug 反馈后提出）：

> "这个IM消息收发其实可以独立出来作为一个应用模块，所有IM根据自己的情况适配即可，避免每个IM都重新开发一套，反复调试消息收发。"

具体来讲，这次的 3 个 bug 都是同一个反模式的不同表现：**通用 runtime 逻辑被分散在每个 adapter 里重写一遍**。修一个 bug 不影响其它 adapter（同套 bug 还在），加一个新能力要重写 10 遍。

## 决策

**v1.0.29 minor 范围内**（plan 041 / 042 / 043 三个 plan 串行）：在 `packages/im-gateway-generic/src/core/` 内部建立独立模块（**不**建新 package — 同一 monorepo 私有包，没有独立发布需求），把通用 runtime 抽离，把 8 个其它 platform adapter 全部迁移到新接口，把 frontend send API 收敛到一个。**v1.0.29 minor 一次性 ship 解决全部 IM 改造**，避免"runtime 在 v1.0.30 才上、8 个 adapter 还要分 4 个 minor 慢慢迁"的中间态。

具体结构：

```
packages/im-gateway-generic/src/
├── core/                          ← 新增（同一 package 内部）
│   ├── adapter.ts                 PlatformAdapter interface + AdapterCapabilities
│   ├── types.ts                   NormalizedMessage / NormalizedReply / StreamFrame / SendResult
│   ├── runtime.ts                 IMGatewayCore 单例：连接管理 / ACK / retry / dedup / status
│   ├── dedup.ts                   recentReplies dedup（30s 窗口）
│   ├── retry.ts                   retry with exponential backoff
│   ├── status.ts                  status event 类型
│   └── __tests__/                 mock adapter 集成测试
├── adapters/
│   ├── wechat-work.ts             ← plan 041 重写用新 PlatformAdapter
│   ├── wechat.ts                  ← plan 042 wave 1 (webhook 简单)
│   ├── telegram.ts                ← plan 042 wave 1
│   ├── discord.ts                 ← plan 042 wave 1
│   ├── onebot.ts                  ← plan 042 wave 2 (长连接标准)
│   ├── feishu.ts                  ← plan 042 wave 2
│   ├── dingtalk.ts                ← plan 042 wave 3 (流式 + WS)
│   ├── qq.ts                      ← plan 042 wave 4 (条件性 — 业务量 < 100 DAU 砍掉)
│   └── twitter.ts                 ← plan 042 wave 4 (条件性)
├── index.ts                       ← 改造为持有 IMGatewayCore（~100 行）
└── ... 其它已有文件
```

**v1.0.29 minor 总工作量 = 7-8 周**，3 个 plan 串行：

| Plan | 范围 | 时间 | ship window |
|---|---|---|---|
| 041 | runtime 抽离 + wechat-work 重写 | W1-3 (2-3 周) | v1.0.29 |
| 042 | 8 个其它 adapter 迁移（4 个 wave） | W4-7 (4 周) | v1.0.29 |
| 043 | frontend `imReplyService.send()` 统一 | W8 (1 周) | v1.0.29 |

**关键修复点**：v1.0.29 的 3 个 bug 在 runtime 集中后自动消失——
- body shape 由 runtime 统一规范（adapter 不知道 body 长什么样）
- 5s timeout 由 runtime 集中（**所有** adapter 行为一致）
- reqId correlation 由 runtime 集中（**所有** adapter 用统一的 `pendingReplies` key）

**为什么不延后到 v1.0.30+**：用户原话"v1.0.29 主版本彻底解决 IM 问题"。理由：
1. v1.0.29 已经暴露 3 个同类 bug（commit 308a85d5 / 0967f7a9 / 26938d96 / ad0dfdfa），根因是 runtime 逻辑分散
2. 中间态（runtime 在 v1.0.30 上、8 个 adapter 还在用旧 sendReply）是最脆弱的，新旧两套逻辑并存
3. 一次 ship 避免 v1.0.30/31/32 反复协调

**业务量风险**（plan 042 wave 4 砍掉条件）：qq / twitter 如果 < 100 DAU，砍 wave 4 节省 1 周。

**核心抽象**（最小化）：

```ts
// packages/im-gateway-generic/src/core/adapter.ts
export interface PlatformAdapter {
  readonly name: string;
  readonly capabilities: AdapterCapabilities;
  validate(config: Record<string, unknown>): boolean;
  init(config: Record<string, unknown>): Promise<AdapterInit>;
  parseInbound(raw: unknown): NormalizedMessage | null;
  sendOneShot(reply: NormalizedReply): Promise<SendResult>;
  sendStreamFrame(frame: StreamFrame): Promise<SendResult>;
  start(options: AdapterStartOptions): Promise<void>;
  stop(): Promise<void>;
}

export class IMGatewayCore {
  constructor(adapter: PlatformAdapter, config: Record<string, unknown>) {}
  async start(): Promise<void>;
  async stop(): Promise<void>;
  /** 集中实现 retry / ACK / dedup / status — adapter 不知道这些 */
}
```

**关键修复点**：v1.0.29 的 3 个 bug 在 runtime 集中后自动消失——
- body shape 由 runtime 统一规范（adapter 不知道 body 长什么样）
- 5s timeout 由 runtime 集中（**所有** adapter 行为一致）
- reqId correlation 由 runtime 集中（**所有** adapter 用统一的 `pendingReplies` key）

## 替代方案

### 替代 A：保持现状，每个 adapter 继续重写通用逻辑

- **优点**：无迁移成本
- **缺点**：3 个同类 bug 反复出现；新加 IM 平台 1-2 周；流式升级等新能力要 10 遍
- **否决理由**：用户原话已指出"反复调试消息收发"是核心痛点

### 替代 B：建独立 `packages/im-gateway-core/` package

- **优点**：模块边界清晰，可独立 build / test
- **缺点**：每个 package 多一份 `package.json` / `tsconfig.json` / build pipeline；monorepo 私有包没有独立发布需求
- **否决理由**：用户原话"不建议维护太多的 packages" — 同 package 内 `core/` 子目录达到同样效果且更简洁

### 替代 C：把通用逻辑抽成函数库，adapter 调用

```ts
export function withAckTimeout(ws, frame, timeout): Promise<boolean> { ... }
export function withRetry(fn, maxRetries): Promise<...> { ... }
```

- **优点**：adapter 仍主导，迁移成本低
- **缺点**：每个 adapter 仍要自己调函数 + 维护 `pendingReplies` Map + 状态机；容易写漏
- **否决理由**：抽象粒度太细，bug 仍会发生在"函数调用顺序"层面（如这次 reqId 不匹配就是 `pendingReplies.set(reqId, ...)` 和 `headers.req_id = frameReqId` 的次序问题）

### 替代 D：runtime 抽到独立微服务（gRPC / HTTP）

- **优点**：sidecar 进一步解耦；可以独立 scale
- **缺点**：新加一层 RPC，调试 / 部署复杂度 ×2；本地优先运行时不需要分布式
- **否决理由**：over-engineering，本地优先架构下同进程库调用更直接

## 落地

详细见 v1.0.29 minor 的 3 个 plan：

| Plan | 范围 | 时间 | 文件 |
|---|---|---|---|
| 041 | runtime 抽离 + wechat-work 重写 | W1-3 (2-3 周) | `docs/plans/v1/v1.0.29/41-im-gateway-core.md` |
| 042 | 8 个其它 adapter 迁移（4 个 wave） | W4-7 (4 周) | `docs/plans/v1/v1.0.29/42-platform-adapter-migration.md` |
| 043 | frontend `imReplyService.send()` 统一 | W8 (1 周) | `docs/plans/v1/v1.0.29/43-im-frontend-unify.md` |

**v1.0.29 minor ship window = 7-8 周**（三个 plan 串行执行，最终一次性 ship）。

**双轨期**：v1.0.29 minor ship 时 PlatformAdapter v1（旧 sendReply）+ v2（新 runtime）都支持。`DAOCALW_CONFIG` 配置 `imApiVersion: 2` 走新接口，缺省走旧接口。**原定 v1.0.31 砍 v1** —— ⚠️ v1.0.31 已改定为「数字员工团队升级专项」，此项**已失锚、未重新排期**（见 plan 042 §10）。

**回归测试要求**：每个 platform 真实跑 20-50 条消息。9 个 platform × 20 条 = 180 条最低线，9 个真实平台测试账号 / 文档 / token 必须在 W1 启动前就位（前置条件）。

## 反例 / 不该做的

- ❌ **不要**让 adapter 自己实现 retry / ACK 匹配 — 这正是这次 bug 的来源
- ❌ **不要**让 adapter 知道 stream 状态机的存在 — adapter 只看到单帧 `sendStreamFrame({ streamId, content, finish })`
- ❌ **不要**让 adapter 直接 emit status events — status 由 runtime 统一 emit
- ❌ **不要**在 wechat-work 重写时"顺手"补 capability 抽象 — 先 hard-coded wechat-work 能跑通，capability 抽象放 plan 042+ wave 中按需扩展
- ❌ **不要**v1.0.29 minor 推迟 ship 接收新需求 — 一旦 8 周工作量确定，3 个 plan 串行执行，不接中间新增
- ❌ **不要**plan 042 wave 4（qq / twitter）盲目做 — 前置条件是用户确认业务量 > 100 DAU，否则砍掉

## 影响面（v1.0.29 minor ship 后）

- **新加 IM 平台工作量**（v1.0.30+ 之后）：1-2 周 → **半天**（写 1 个 adapter）
- **修 1 个 runtime bug 的影响**：所有 10 个 IM 平台**无需**重新测试
- **新加 IM 能力**（如 voice / file / reaction）：runtime 实现 → 全部 IM 通过 capability 可选
- **frontend IM 发送统一**：1 个 `sendImReply(conv, content, options?)` API，options.stream 选路径

## 关联

- `docs/plans/v1/v1.0.29/41-im-gateway-core.md` — plan 详细阶段 / 验收 / 风险
- 触发的 3 个 v1.0.29 bug commits：`308a85d5` / `0967f7a9` / `26938d96` / `ad0dfdfa`
- 上下文 plan：plan 039（extension tool event channel）/ plan 040（convergent toolCallId pairing）
- 后续 plan：plan 042+（其它 adapter 迁移 / frontend 统一 / capability 检测）

## 状态变更

- 2026-09-04：proposed → accepted（用户确认）
  - v1.0.29 minor 含 plan 041 / 042 / 043（不是单 plan 040）
  - 不建独立 `packages/im-gateway-core/`，同 package 内 `core/` 子目录
  - plan 042 wave 4（qq / twitter）条件性 — 业务量 < 100 DAU 砍掉
