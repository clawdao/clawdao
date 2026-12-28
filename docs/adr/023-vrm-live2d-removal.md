---
title: "ADR-023 — VRM/Live2D 一次性删干净（§10 单一机制收尾）"
type: adr
status: accepted
date: 2026-07-02
parent: docs/plans/v1/12-digital-employee-live-platform.md
sub_phase: v1.0.27
deciders: ClawDao Labs + 主要维护者
---

# ADR-023 — VRM/Live2D 一次性删干净

## 背景与问题

v1.0.25 B2 落地后，ClawDao 同时有 3 条数字人渲染路径：

| 路径 | 来源 | 状态 |
|---|---|---|
| VRM | 3D 模型 + 骨骼动画 | v1.0.0 ~ v1.0.22 主路径 |
| Live2D | 2D 模型 + 分层动画 | v1.0.0 ~ v1.0.22 主路径 |
| B2 LiveAct | 单图驱动 + 远程服务 | v1.0.25+ 新主路径 |

**3 套并存违反 [coding-standards.md §10](../coding-standards.md) 单一机制原则**。

## 决策

**VRM / Live2D 在 v1.0.27 一次性删干净，**lipSync 抽象保留给 B2 复用**。**

### 为什么不留兼容开关

| 选项 | 风险 | 收益 |
|---|---|---|
| A. 一次性删干净 | 用户必须配 liveact-server | §10 收尾；安装包 -50MB；维护成本归零 |
| B. 留兼容开关 | 双路径并存，§10 永远收不拢 | 极少数无 GPU 用户可临时用 VRM |
| C. 留兼容 1 版本 | 一次性删之前多 1 版本混乱 | 极少用户缓冲期 |

**选 A**：v1.0.25 跑通 2 周后 B2 已稳定；§10 必须彻底收拢。

### 删除清单（精确到 file:line）

```bash
# 整个目录
git rm -r packages/web/src/components/AvatarPanel/

# 单文件
git rm packages/web/src/services/avatar/live2dZipLoader.ts
git rm packages/web/src/components/VRMStage.tsx
git rm packages/web/src/components/Live2DStage.tsx
git rm packages/web/src/components/Overlay/VRMOverlay.tsx

# 资源
git rm -r apps/desktop/public/presets/  # 4 个 preset 模型

# 依赖（package.json）
# 删除: @pixiv/three-vrm / @react-three/fiber / three /
#       pixi.js / pixi-live2d-display / jszip / @types/three
```

### Overlay 浮窗改造

```typescript
// v1.0.22
import { VRMOverlay } from './VRMOverlay'
export const Overlay = () => <VRMOverlay />

// v1.0.27
import { StagePanel } from '@/components/StagePanel'
export const Overlay = () => <StagePanel mode="overlay" />
```

### lipSync 抽象保留

viseme 计算逻辑（A/E/I/O/U 权重）不变，**接口不变**。唯一改动：消费方从 VRM mouth shape 改为 liveact-server 驱动信号。

### 验证脚本

`scripts/check-v1027-cleanup.sh`（CI 硬阻断）：

```bash
# 1. 文件级检查：所有应该删除的文件是否还存在
# 2. 代码引用检查：git grep VRM/Live2D 在 apps/ 应为 0（除 allowlist 历史 plan 文档）
# 3. 依赖检查：package.json 不应包含 7 个 VRM/Live2D 依赖
# 4. 文档检查：README.md 0 个 YouTube 链接、ground-truth.md 0 个 VRM/Live2D 引用
```

### v1.0.27+ B2 不可用降级 = 引导页

**不**回退到 VRM（§10 收尾）。显示「未配置 liveact-server」引导页，引导用户：
1. 检查 liveact-server 是否运行（`docker ps`）
2. 检查网络连通性
3. 跳转设置页配置 `LIVEACT_SERVER_URL`

## 决策依据

### 为什么一次性删干净而非兼容开关

- v1.0.25 跑通 2 周 + 至少 50 个用户 dogfood 测试 → B2 已稳定
- §10 单一机制必须彻底收拢（不留口子）
- 用户升级到 v1.0.27 必须配 liveact-server（迁移成本可控）
- 兼容开关 = 双路径并存 = §10 永远收不拢 + 永远有人加 VRM fallback

### 为什么保留 lipSync 抽象

- viseme 计算逻辑 v1.0.0 ~ v1.0.22 已经在用
- 调用方从 VRM mouth shape 改为 liveact-server 驱动信号 = 接口不变，零迁移成本
- 删除 lipSync = 重新设计 = v1.0.25 推迟

### 为什么删除 4 段 demo 链接

- demo 基于 preset VRM 模型（爱丽丝 / 丽娜 / 小龙女）
- v1.0.27 后用户上传单图即可生成，preset 资产不再需要
- demo 链接占 README 篇幅且误导用户

### 为什么 v1.0.27 是 breaking change 但仍发版

- v1.0.27 主 tag 发布前必须：v1.0.25 B2 跑通 2 周 + 至少 50 个用户 dogfood
- CI 必须 100% 通过（含 macOS / Linux / Windows 三平台）
- 至少 2 名 maintainer code review
- CHANGELOG 醒目 + 升级对话框 + 引导页提示

## 替代方案（已拒绝）

### 拒绝方案 B：留兼容开关

**拒绝理由**：§10 永远收不拢；安装包 +50MB；维护成本 3 倍。

### 拒绝方案 C：留兼容 1 版本（v1.0.27 保留，v1.0.28 删除）

**拒绝理由**：多 1 个版本混乱；用户可能永远不升级 v1.0.28。

### 拒绝方案 D：只删 VRM 保留 Live2D（或反之）

**拒绝理由**：仍然是 2 套数字人渲染（VRM / B2 或 Live2D / B2）；§10 仍未收拢。

## 影响范围

### 直接影响

- `packages/web/src/components/AvatarPanel/` —— 整个 git rm
- `packages/web/src/components/VRMStage.tsx` / `Live2DStage.tsx` —— git rm
- `packages/web/src/services/avatar/live2dZipLoader.ts` —— git rm
- `packages/web/src/components/Overlay/` —— VRMOverlay.tsx 删除 + index.tsx 改订阅 StagePanel
- `apps/desktop/public/presets/` —— 4 个 preset 模型 git rm
- `apps/desktop/package.json` —— 删除 7 个依赖
- `README.md` —— 删除 4 段 demo 链接
- `docs/architecture/ground-truth.md` / `data-flow.md` —— 删除 VRM 子树
- `docs/getting-started.md` —— 删除「上传 VRM 模型」步骤
- `scripts/check-v1027-cleanup.sh` —— 新增验证脚本（CI 硬阻断）

### 间接影响

- lipSync 输出消费方改为 liveact-server（v1.0.25 B2 链路复用）
- v1.1+ C2 多端点推流：在 StagePanel 基础上扩展
- v1.1+ PersonaAgent 多 agent 编排：基于 B2 + A4

## 测试

- 无新测试（纯清理）
- `scripts/check-v1027-cleanup.sh`：CI 硬阻断（必跑）
- 跨平台 build + test：macOS / Linux / Windows 三平台
- 安装包体积减少 ≥ 50MB

## 风险

- **R1**：用户没注意到 VRM 删除 → CHANGELOG 醒目 + 升级对话框 + 引导页
- **R2**：liveact-server 启动失败 → StagePanel 显示引导页
- **R3**：4 段 YouTube demo 删除影响 SEO / 早期推广 → CHANGELOG 明示 + deployment doc 加 demo GIF
- **R4**：批量 git rm 误删其他文件 → 精确清单 + 验证脚本
- **R5**：yarn install 失败 → 删除依赖前先 `yarn remove`
- **R6**：跨平台 Overlay 兼容 → 三平台 build + test 验证

## 回滚

v1.0.27 是 breaking change，回滚成本较高。**建议 v1.0.27 之前不发**。

**回滚步骤**：
1. 立即发 v1.0.27-hotfix-1，revert 清理 commit
2. 保留清理 commit 作为 `chore/v1.0.27-vrm-cleanup` 分支
3. 3 天内重新实施 + 测试
4. hotfix 优先于回滚

**预防**：v1.0.27 之前必须 v1.0.25 B2 跑通 2 周 + 至少 50 个用户 dogfood 测试 + CI 100% 通过 + 至少 2 名 maintainer code review。

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §5
- Feature 文档：[docs/features/2026-08-06-vrm-live2d-removal.md](../features/2026-08-06-vrm-live2d-removal.md)
- 关联规范：[docs/coding-standards.md §10 单一机制](../coding-standards.md)
- v1.0.22 基线：`docs/v1.0.0-summary.md`
- v1.0.15 视频数字人 v2（被替代）：docs/plans/v1/06-multimodal-pipeline.md §v1.0.15
- v1.0.25 B2 详细：[docs/features/2026-07-16-photo-driven-stage-b2.md](../features/2026-07-16-photo-driven-stage-b2.md)
