---
title: "ADR-021 — B2 真实视频输出（远程 liveact-server）"
type: adr
status: partially-superseded（2026-08-13，ADR-028）
date: 2026-07-02
parent: docs/plans/v1/12-digital-employee-live-platform.md
sub_phase: v1.0.25
deciders: ClawDao Labs + 主要维护者
---

# ADR-021 — B2 真实视频输出（远程 liveact-server）

> **2026-08-13 状态说明**：本 ADR 的「远程服务决策 (c)」「不内嵌 Python」「GPU 要求」**仍然有效**；「ClawDao 调 gRPC / CyberVerse proto 对齐」**已被 ADR-028 取代**——B2 实现改归属 clawdao-live-studio，传输层 HTTP 起步不再强制 gRPC。

## 背景与问题

v1.0.15 视频数字人 v2 落地了 4 模型选择器（SadTalker / MuseTalk / ER-NeRF / Hallo2）但**未真实跑通**——因为这些是 PyTorch 模型，需要 GPU + Python 推理环境，集成到 Tauri 桌面应用代价大。

**用户硬需求**：「一张照片 → 实时数字人」（CyberVerse 卖点）。ToB 客户（CEO / 销售 / 教师）经常需要把老板 / 自己 / 名人照片变成数字人。VRM/Live2D 必须有 3D/2D 模型师预制，门槛太高。

## 决策

**B2 = 远程服务 (c)：用户自托管 `liveact-server` Docker 容器，ClawDao 调 gRPC。**

### 3 个集成路径对比（已选 (c)）

| 路径 | 安装包 | 启动 | 跨平台 | GPU 共享 | 风险 |
|---|---|---|---|---|---|
| (a) bundled（Tauri 内嵌 Python） | +5GB | +10s | 噩梦（3 套 wheel） | 独占 | 违反 §10 |
| (b) sidecar（用户自装 Python + ClawDao 起子进程） | +50MB | 0s | 用户装 Python 难 | 独占 | ToB 不友好 |
| (c) 远程服务（Docker liveact-server） | +50MB | +5s | Docker 跨平台 | 多容器共享 | **需要 GPU** |

**选 (c)**：ToB 客户可一台 GPU 工作站跑 liveact-server，多个客户端连；隔离（崩溃不影响 ClawDao）；可观测性（独立 service 监控）；符合 §10。

### gRPC 接口对齐 CyberVerse AvatarService

```protobuf
service AvatarService {
  rpc SetAvatar(SetAvatarRequest) returns (SetAvatarResponse);
  rpc GenerateStream(stream AudioChunk) returns (stream VideoChunk);
  rpc Reset(ResetRequest) returns (ResetResponse);
  rpc GetInfo(GetInfoRequest) returns (AvatarInfo);
}
```

参考 [CyberVerse proto/avatar.proto](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto)。

### 客户机 GPU 要求

| GPU 类型 | 最低要求 | LiveAct 可跑 |
|---|---|---|
| NVIDIA CUDA | ≥ 8GB VRAM | ✅ |
| Apple Silicon | M1 / M2 / M3 / M4 | ✅（PyTorch MPS） |
| 集成显卡 / 无 GPU | — | ❌ |

**B2 不可用时降级**：
- v1.0.25 ~ v1.0.26：v1.0.22 AvatarPanel VRM 临时降级
- v1.0.27+：显示引导页，**不**回退到 VRM（§10）

### lipSync 抽象复用

```typescript
// v1.0.22: viseme → VRM mouth shape
vrmModel.expressionManager.setValue('aa', viseme.A)

// v1.0.27: viseme → liveact-server 驱动信号
liveactClient.feedViseme(viseme)
```

viseme 计算逻辑不变，**接口不变**，调用方零修改（VRM 之外的调用方自动迁移）。

### WebCodecs 优先 + WebRTC fallback

- WebCodecs（Chrome / Edge / Safari 16.4+）：低延迟，硬件加速
- WebRTC fallback（更老浏览器）：兼容 Firefox / Safari 旧版

## 决策依据

### 为什么不在 ClawDao 进程内嵌 Python

**§10 单一机制 + 跨平台 + 安装包**：
- bundled Python wheel 三平台 5GB+，跨平台打包噩梦
- 启动慢 10s
- 独占 GPU，无法多客户端共享
- Tauri 桌面应用 + Python 运行时 = 违反 §10

### 为什么用 gRPC 对齐 CyberVerse（不自定义接口）

- 避免自定义接口的长期维护成本
- CyberVerse 已 ship，schema 稳定
- v1.1+ 可切换 backend（liveact → flash_head），proto 兼容

### 为什么用 Docker 而非裸进程

- Docker 跨平台（macOS / Linux / Windows 都用 Docker Desktop / Colima / OrbStack）
- 镜像包含所有依赖（用户 0 安装）
- 健康检查 + 自动重启（`HEALTHCHECK` + `restart: unless-stopped`）

### 为什么用 lipSync 抽象而非新设计

viseme 计算逻辑（A/E/I/O/U 权重）v1.0.0 ~ v1.0.22 已经在用，调用方从 VRM mouth shape 改为 liveact-server 驱动信号 = 接口不变，零迁移成本。

## 替代方案（已拒绝）

### 拒绝方案 A：bundled（Tauri 内嵌 Python）

**拒绝理由**：见上表 + §10 违反 + 跨平台噩梦。

### 拒绝方案 B：sidecar（用户自装 Python）

**拒绝理由**：ToB 客户不友好（不会装 conda）+ Python 版本管理混乱。

### 拒绝方案 C：自定义 gRPC 接口（不对齐 CyberVerse）

**拒绝理由**：长期维护成本 + 跨项目互操作困难。

### 拒绝方案 D：WebSocket 而非 gRPC

**拒绝理由**：gRPC 有 protobuf schema 校验；streaming 原生支持；性能更好。

## 影响范围

### 直接影响

- `apps/desktop/src-tauri/proto/avatar.proto` —— gRPC 接口
- `apps/desktop/src-tauri/src/services/liveact_client.rs` —— Rust client
- `packages/web/src/services/liveact/` —— TS 包装 + photoUpload + WebCodecs
- `packages/web/src/components/StagePanel/` —— 视频流渲染
- `infra/docker/liveact-server.Dockerfile` + `liveact-server-compose.yaml`
- `apps/desktop/src-tauri/migrations/2026_07_22_liveact.sql`
- `docs/extension/liveact-server-deployment.md`

### 间接影响

- v1.0.26 C3 录播：录制 B2 视频流
- v1.0.27 VRM 清理：删除 AvatarPanel，StagePanel 成为唯一主路径
- v1.1+ LiveKit SFU 多端点（C2 推到 v1.1+）

## 测试

- `liveact_client.test.rs`：4 个方法 mock 测试（≥ 10 场景）
- `photoUpload.test.ts`：1MB / 5MB / 10MB 上传
- `avatarWebCodecs.test.ts`：mock VideoDecoder
- `gpuDetect.test.ts`：mock navigator.gpu
- `StagePanel.test.tsx`：视频流渲染
- **集成测试**：仅 CI GPU runner（真实 liveact-server Docker）
- **端到端**：上传照片 → 5 秒内首帧 → 30s 流式
- **总测试 ≥ 30 个新场景**

## 风险

- **R1**：客户机无 GPU → 设置页明示 + 引导页；ToB 销售话术强调 GPU 要求
- **R2**：liveact-server 启动延迟（首次 5-10s 拉镜像）→ CI runner 预热；UI 显示「正在加载」
- **R3**：WebCodecs Safari 16.4+ → WebRTC fallback
- **R4**：gRPC 客户端体积大（~200KB）→ v1.1+ 评估 Connect-ES 替代
- **R5**：liveact-server 单点故障 → v1.0.25~v1.0.26 临时降级；v1.0.27 引导页
- **R6**：LiveAct 模型版权 + 体积大（5-10GB）→ 模型不入仓，volume mount

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §3
- Feature 文档：[docs/features/2026-07-16-photo-driven-stage-b2.md](../features/2026-07-16-photo-driven-stage-b2.md)
- 关联规范：[docs/coding-standards.md §B2](../coding-standards.md)
- CyberVerse AvatarService proto：[CyberVerse proto/avatar.proto](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto)
- LiveAct 项目：https://github.com/alibaba/ditto-talkinghead
