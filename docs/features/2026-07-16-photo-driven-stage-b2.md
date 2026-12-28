# v1.0.25 — 舞台 B2 真实视频（LiveAct 远程服务）

文档语言：中文 · 模板：CyberVerse 10 节 · 状态：relocated（2026-08-13，ADR-028）

> **改归属**：B2 舞台实现整体抽离到独立应用 **clawdao-live-studio**；ClawDao 侧只保留薄 StagePanel 壳。本文档保留作为 live-studio 侧实施的需求来源。传输层 HTTP 起步（ADR-021 gRPC 条款不再强制）。

## 基本信息

- 日期：2026-07-16（计划开工）
- 状态：active（v1.0.25 实施计划）
- 主题：用 LiveAct 真实视频输出替换 VRM/Live2D 主路径，单图驱动 + 远程 liveact-server（Docker）
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §3
- 关联 ADR：ADR-021（B2 真实视频输出架构）
- 关联规范：[docs/coding-standards.md §B2](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.48 / §3.49 / §3.50](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.15 视频数字人 v2（已 ship 4 模型选择器但未真实跑通）

## 背景与问题

v1.0.0 ~ v1.0.22 的数字人路径：

- **VRM**：3D 模型 + 骨骼动画 + 嘴型同步，需预制 .vrm 文件
- **Live2D**：2D 模型 + 分层动画 + 嘴型同步，需预制 .zip 文件
- **Real Avatar**：对接 Duix 等外部模型

v1.0.15 视频数字人 v2 落地了 4 模型选择器（SadTalker / MuseTalk / ER-NeRF / Hallo2）但**未真实跑通**——因为这些都是 PyTorch 模型，需要 GPU + Python 推理环境，ClawDao 是 Tauri 桌面应用（Rust + Node），集成代价大。

**问题 1：用户上传照片生成数字人是硬需求。** CyberVerse 的核心卖点就是「一张照片 → 实时数字人」。ToB 客户（CEO / 销售 / 教师）经常需要「把老板 / 我自己 / 名人的照片变成数字人」。VRM/Live2D 必须有 3D/2D 模型师预制，门槛太高。

**问题 2：PyTorch 模型集成到桌面应用不现实。** SadTalker / MuseTalk / ER-NeRF / Hallo2 / LiveAct / LivePortrait 都是 PyTorch 模型，每个 5-10GB，集成到 Tauri 桌面应用 = 安装包 +5GB + 启动慢 10s + 跨平台打包噩梦。

**问题 3：v1.0.24 A4 自演化需要 B2 真实对话。** A4 attemptState 引擎需要「对话中产生反馈 → attempt 记录」。B2 让员工能跟真人一样实时音视频对话，对话中的反馈才自然产生。

**问题 4：CyberVerse 已经验证过这套架构**。CyberVerse 用 Go + Python + LiveAct + LiveKit，远程服务 + gRPC client 是成熟模式。ClawDao 可以复用其 gRPC 接口对齐 + 单图驱动逻辑。

## 目标

- **G1**：`liveact-server` 远程服务（用户自托管 Docker）落地，提供 SetAvatar / GenerateStream / Reset / GetInfo 4 个 gRPC 方法
- **G2**：ClawDao Rust gRPC client 实现，配置 `LIVEACT_SERVER_URL` 默认 `http://localhost:50051`
- **G3**：`StagePanel` 组件接收 B2 视频流并渲染（WebCodecs + WebRTC fallback）
- **G4**：lipSync 抽象复用（audio → viseme 权重作为额外驱动信号送入 liveact-server）
- **G5**：v1.0.22 AvatarPanel 保留作为 v1.0.25 ~ v1.0.26 期间降级路径，**v1.0.27 删干净**
- **G6**：客户机 GPU 检测（NVIDIA 8GB+ 或 Apple Silicon M1+）；无 GPU 时显示引导页
- **G7**：测试覆盖 ≥ 30 个新场景（含 mock liveact-server）

## 非目标

- **N1**：不在 ClawDao 进程内嵌 Python / PyTorch（v1.0.25 严格约束）
- **N2**：不实现 LiveKit SFU 多端点（C2 推到 v1.1+）
- **N3**：不实现 voice cloning（C3 录播已经覆盖语音合成）
- **N4**：不实现自动选择 backend（用户手动在 settings 选 liveact / flash_head / live_act）
- **N5**：不实现 liveact-server 自动启动（用户自己跑 Docker）
- **N6**：不实现 OSS / S3 视频存储（C3 录播 + v1.1+ 计划）

## 核心设计决策

### 决策 1：B2 = 远程服务 (c)，不在 ClawDao 进程内嵌 Python

**3 个集成路径对比**：

| 路径 | 安装包 | 启动 | 跨平台 | GPU 共享 | 风险 |
|---|---|---|---|---|---|
| (a) bundled（Tauri 内嵌 Python） | +5GB | +10s | 噩梦（macos/win/linux 三套 wheel） | 独占 | 违反 §10 单一机制 |
| (b) sidecar（用户自装 Python + ClawDao 起 python 子进程） | +50MB | 0s | 需用户装 Python | 独占 | ToB 客户不友好 |
| (c) 远程服务（用户自托管 Docker liveact-server） | +50MB | +5s（首次拉镜像） | Docker 跨平台 | 多容器共享 | **需要 GPU** |

**选 (c)**，因为：
- ToB 客户可以一台 GPU 工作站跑 liveact-server，多个客户端连
- 隔离（liveact-server 崩溃不影响 ClawDao）
- 可观测性（独立 service 监控）
- 符合 §10 单一机制（liveact-server 是独立实现，ClawDao 是 client）

### 决策 2：gRPC 接口对齐 CyberVerse AvatarService

```protobuf
// 参考 https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto
syntax = "proto3";
package clawdao.avatar;
option go_package = "github.com/clawdao/desktop/internal/pb";

service AvatarService {
  rpc SetAvatar (SetAvatarRequest) returns (SetAvatarResponse);
  rpc GenerateStream (stream AudioChunk) returns (stream VideoChunk);
  rpc Reset (ResetRequest) returns (ResetResponse);
  rpc GetInfo (GetInfoRequest) returns (AvatarInfo);
}

message SetAvatarRequest {
  string session_id = 1;
  bytes image_data = 2;
  string image_format = 3;
  bool use_face_crop = 4;
}

message SetAvatarResponse {
  bool success = 1;
  string message = 2;
}

message ResetRequest {
  string session_id = 1;
}

message ResetResponse {
  bool success = 1;
}

message GetInfoRequest {}

message AvatarInfo {
  string model_name = 1;
  int32 output_fps = 2;
  int32 output_width = 3;
  int32 output_height = 4;
  int32 frames_per_chunk = 5;
  float chunk_duration_s = 6;
}
```

**理由**：
- 避免自定义接口（v1.1+ 跨项目互操作成本）
- CyberVerse 已 ship，schema 稳定
- 未来如果需要切换 backend（liveact → flash_head），proto 兼容

### 决策 3：lipSync 抽象复用

v1.0.0 ~ v1.0.22 的 lipSync：

```
audio (PCM) → RMS analysis → viseme weights (A/E/I/O/U/sil)
                  ↓
              VRM/Live2D mouth shape
```

v1.0.25+ 的 lipSync：

```
audio (PCM) → RMS analysis → viseme weights (A/E/I/O/U/sil)
                  ↓
              viseme 权重作为额外驱动信号
                  ↓
              liveact-server GenerateStream(audio, viseme_weights)
                  ↓
              实时视频流（H264/VP9 帧 + 音频同步）
```

**关键**：`packages/web/src/services/lipSync/` **保留**，viseme 计算逻辑不变，**接口不变**（输出 viseme 权重），调用方从「VRM/Live2D mouth shape」改为「liveact-server 驱动信号」。

### 决策 4：客户机 GPU 要求 + 引导页降级

| GPU 类型 | 最低要求 | LiveAct 可跑 |
|---|---|---|
| NVIDIA CUDA | ≥ 8GB VRAM | ✅ |
| Apple Silicon | M1 / M2 / M3 / M4 | ✅（PyTorch MPS 后端） |
| 集成显卡 / 无 GPU | — | ❌（B2 不可用） |

**B2 不可用时**（v1.0.25 ~ v1.0.26）：
- StagePanel 显示「未配置 liveact-server」引导页
- 跳转设置页让用户配置 `LIVEACT_SERVER_URL`
- **v1.0.25 ~ v1.0.26 期间**：可降级到 v1.0.22 AvatarPanel VRM（临时 fallback）
- **v1.0.27 之后**：VRM/Live2D 删除，**不回退**，仅显示引导页

### 决策 5：v1.0.22 AvatarPanel 保留作为 v1.0.25 ~ v1.0.26 临时 fallback

```typescript
// packages/web/src/components/StagePanel/fallback.ts
export const StagePanelFallback: React.FC = () => {
  const liveactAvailable = useAppSelector(s => s.liveact.health === 'ok')

  if (liveactAvailable) return <LiveActStage />  // v1.0.25 主路径

  // v1.0.25 ~ v1.0.26 期间：临时降级到 VRM
  return <AvatarPanel />  // v1.0.22 旧路径（v1.0.27 删除）
}
```

**理由**：v1.0.25 落地初期 LiveAct 可能不稳定，给用户兜底；v1.0.27 之后 v1.0.22 AvatarPanel git rm，强制用户配置 liveact-server。

### 决策 6：WebCodecs 优先 + WebRTC fallback

```typescript
// packages/web/src/services/liveact/avatarWebCodecs.ts
export const decodeVideoFrame = async (
  encodedFrame: ArrayBuffer,
  codec: 'vp9' | 'h264'
): Promise<VideoFrame | null> => {
  if ('VideoDecoder' in window) {
    // WebCodecs（Chrome / Edge / Safari 16.4+）
    const decoder = new VideoDecoder({
      output: frame => { /* ... */ },
      error: e => { /* ... */ },
    })
    decoder.configure({ codec })
    decoder.decode(new EncodedVideoChunk({
      type: 'key',
      timestamp: 0,
      data: encodedFrame,
    }))
    return null  // 异步返回
  } else if ('RTCPeerConnection' in window) {
    // WebRTC fallback（更老浏览器）
    return await decodeViaWebRTC(encodedFrame)
  }
  throw new Error('No video decoder available')
}
```

**理由**：
- WebCodecs 性能更好（低延迟、硬件加速）
- WebRTC fallback 兼容 Firefox / Safari 旧版
- WebCodecs 在 Safari 16.4+ 才支持

## 端到端时序图

### 首次启动：连接 liveact-server

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant SP as SettingsPanel
    participant LC as liveact_client.rs
    participant LS as liveact-server (Docker)

    U->>SP: 打开 Settings → Stage
    SP->>SP: 显示 LIVEACT_SERVER_URL 输入框（默认 http://localhost:50051）
    U->>SP: 输入 URL + 点击「测试连接」
    SP->>LC: get_info() via gRPC
    LC->>LS: GetInfo()
    LS-->>LC: AvatarInfo { model_name: 'liveact', output_fps: 30, ... }
    LC-->>SP: ✅ 连接成功
    SP->>U: 显示「✅ liveact-server 已就绪」+ backend 选择器

    Note over LS: 用户自己用 Docker 启动:
    Note over LS: docker run -d --gpus all -p 50051:50051 -p 8080:8080 clawdao/liveact-server:1.0
```

### 首次使用：上传 1 张照片

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant STP as StagePanel
    participant PU as photoUpload.ts
    participant LC as liveact_client.rs
    participant LS as liveact-server

    U->>STP: 点击「上传照片」
    STP->>PU: select file (image/jpeg, image/png)
    PU->>PU: validate format + size (< 10MB)
    PU->>LC: set_avatar(image_data, 'jpeg') via gRPC
    LC->>LS: SetAvatar(image_data=..., image_format='jpeg')
    LS->>LS: 检测人脸 + crop + 加载模型
    LS-->>LC: SetAvatarResponse { success: true }
    LC-->>PU: ✅ success
    PU-->>STP: 通知 photo uploaded
    STP->>STP: 缓存 photo session_id (后续 GenerateStream 需要)
    STP-->>U: 显示「✅ 照片已加载」
```

### 实时对话：音频驱动视频流

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant TST as TTS Service
    participant LSY as lipSync
    participant LC as liveact_client.rs
    participant LS as liveact-server
    participant STPR as StagePanel
    participant WC as WebCodecs

    U->>TST: 员工说 "你好" (TTS 合成 PCM)
    TST->>LSY: feed PCM audio chunks (20ms frames)
    LSY->>LSY: RMS analysis → viseme weights (A/E/I/O/U)
    LSY-->>LC: 发送 (audio_chunk, viseme_weights) 双向流
    LC->>LS: GenerateStream(audio_chunk, viseme_weights) via gRPC
    LS->>LS: LiveAct 模型推理 (audio + viseme → 视频帧)
    LS-->>LC: VideoChunk (H264/VP9 帧)
    LC-->>STPR: 实时视频流
    STPR->>WC: VideoDecoder.decode(EncodedVideoChunk)
    WC-->>STPR: VideoFrame
    STPR->>STPR: Canvas 渲染 (30fps)
    STPR-->>U: 显示数字人说话视频
```

### GPU 不可用降级

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant SP as SettingsPanel
    participant GD as GPU 检测

    U->>SP: 打开 Settings → Stage
    SP->>GD: detect GPU
    alt 有 GPU (NVIDIA 8GB+ / Apple Silicon M1+)
        GD-->>SP: ✅ GPU detected
        SP->>U: 显示 liveact-server URL 输入框
    else 无 GPU / 显存不足
        GD-->>SP: ❌ no GPU
        SP->>U: 显示「B2 需要 GPU」引导页
        SP->>U: 选项 A: 升级硬件（购买 NVIDIA 8GB+ GPU 或 Apple Silicon M1+ Mac）
        SP->>U: 选项 B: 切换到 C3 录播（无需 GPU，ToB 演示场景）
        SP->>U: 选项 C: 用 v1.0.22 AvatarPanel VRM（v1.0.27 之前临时）
    end
```

## 涉及模块

### 新增文件

- `apps/desktop/src-tauri/src/services/liveact_client.rs` —— Rust gRPC client
- `apps/desktop/src-tauri/proto/avatar.proto` —— gRPC 接口定义（对齐 CyberVerse）
- `apps/desktop/src-tauri/build.rs` —— tonic-build 自动生成 Rust 代码
- `packages/web/src/services/liveact/liveactClient.ts` —— TS 包装
- `packages/web/src/services/liveact/photoUpload.ts` —— 单图上传
- `packages/web/src/services/liveact/avatarWebCodecs.ts` —— WebCodecs 解码
- `packages/web/src/services/liveact/avatarWebRTC.ts` —— WebRTC fallback
- `packages/web/src/services/liveact/gpuDetect.ts` —— GPU 检测（WebGL + navigator.gpu）
- `packages/web/src/components/StagePanel/index.tsx` —— B2 视频流渲染主组件
- `packages/web/src/components/StagePanel/LiveActStage.tsx` —— LiveAct 视频流
- `packages/web/src/components/StagePanel/GpuWarning.tsx` —— GPU 不可用引导页
- `packages/web/src/store/liveactSlice.ts` —— liveact-server 连接状态 + photo session_id 缓存
- `infra/docker/liveact-server.Dockerfile` —— liveact-server Docker 镜像
- `infra/docker/liveact-server-compose.yaml` —— Docker Compose（含 GPU 配置）
- `docs/extension/liveact-server-deployment.md` —— 部署文档（5 分钟跑起来）

### 修改文件

- `apps/desktop/src-tauri/src/lib.rs` —— 注册 liveact 模块 + Tauri commands
- `apps/desktop/src-tauri/Cargo.toml` —— 加 tonic / prost / tower 依赖
- `packages/web/src/services/lipSync/index.ts` —— 改为输出 (audio, viseme_weights) 双向流
- `apps/desktop/src-tauri/src/services/tts_service.rs` —— 调用 lipSync 后推 viseme 到 liveact_client
- `packages/web/src/components/SettingsPanel/StageSettings/` —— 新增 Stage 设置 tab
- `packages/web/src/components/SettingsPanel/StageSettings/LiveActServerUrl.tsx` —— URL 输入 + 测试连接
- `packages/web/src/components/SettingsPanel/StageSettings/BackendSelector.tsx` —— liveact / flash_head / live_act 选择器
- `apps/desktop/src-tauri/src/database.rs` —— 加 liveact_settings 表（URL + backend + last_health_check）
- `apps/desktop/src-tauri/migrations/2026_07_22_liveact.sql` —— 新表

### 测试文件

- `apps/desktop/src-tauri/src/services/liveact_client.test.rs` —— 4 个方法 mock 测试
- `packages/web/src/services/liveact/photoUpload.test.ts` —— 1MB / 5MB / 10MB
- `packages/web/src/services/liveact/avatarWebCodecs.test.ts` —— mock VideoDecoder
- `packages/web/src/services/liveact/gpuDetect.test.ts` —— mock navigator.gpu
- `packages/web/src/components/StagePanel/LiveActStage.test.tsx` —— mock 视频流渲染
- `packages/web/src/components/StagePanel/GpuWarning.test.tsx` —— 引导页交互
- `apps/desktop/src-tauri/src/services/liveact_client.integration.test.rs` —— 真实 liveact-server 集成（仅在 CI GPU runner 跑）
- `tests/e2e/b2-photo-to-video.spec.ts` —— 端到端（上传照片 → liveact-server 启动 → 5 秒内首帧）

## 实现细节

### 1. Rust gRPC client

```rust
// apps/desktop/src-tauri/src/services/liveact_client.rs
use tonic::transport::Channel;
use crate::pb::avatar_service_client::AvatarServiceClient;
use crate::pb::{SetAvatarRequest, GetInfoRequest, ResetRequest};
use bytes::Bytes;

pub struct LiveActClient {
    client: AvatarServiceClient<Channel>,
    server_url: String,
}

impl LiveActClient {
    pub async fn connect(server_url: String) -> Result<Self, LiveActError> {
        let client = AvatarServiceClient::connect(server_url.clone()).await?;
        Ok(Self { client, server_url })
    }

    pub async fn set_avatar(&self, session_id: &str, image_data: Bytes, format: &str) -> Result<(), LiveActError> {
        let req = SetAvatarRequest {
            session_id: session_id.to_string(),
            image_data: image_data.to_vec(),
            image_format: format.to_string(),
            use_face_crop: true,
        };
        self.client.clone().set_avatar(req).await?;
        Ok(())
    }

    pub async fn get_info(&self) -> Result<AvatarInfo, LiveActError> {
        let req = GetInfoRequest {};
        let resp = self.client.clone().get_info(req).await?;
        Ok(resp.into_inner())
    }

    pub async fn reset(&self, session_id: &str) -> Result<(), LiveActError> {
        let req = ResetRequest {
            session_id: session_id.to_string(),
        };
        self.client.clone().reset(req).await?;
        Ok(())
    }

    pub async fn generate_stream(
        &self,
        session_id: &str,
    ) -> Result<impl Stream<Item = Result<VideoChunk, LiveActError>>, LiveActError> {
        // GenerateStream 是双向流，ClawDao 端发起，liveact-server 持续返回视频帧
        let req = tokio_stream::iter(vec![
            AudioChunk { /* session_id, pcm data */ },
        ]);
        let resp = self.client.clone().generate_stream(req).await?;
        Ok(resp.into_inner())
    }
}
```

### 2. TS 包装

```typescript
// packages/web/src/services/liveact/liveactClient.ts
import { invoke } from '@tauri-apps/api/tauri'

export class LiveActClient {
  constructor(private serverUrl: string) {}

  async connect(): Promise<{ ok: boolean; info?: AvatarInfo; error?: string }> {
    try {
      const info = await invoke('liveact_get_info')
      return { ok: true, info }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  }

  async setAvatar(sessionId: string, imageData: Uint8Array, format: 'jpeg' | 'png'): Promise<void> {
    await invoke('liveact_set_avatar', {
      sessionId,
      imageData: Array.from(imageData),
      format,
    })
  }

  async generateStream(sessionId: string): Promise<ReadableStream<VideoChunk>> {
    // 通过 Tauri event 订阅 liveact-server 推流
    return await invoke('liveact_generate_stream', { sessionId })
  }

  async reset(sessionId: string): Promise<void> {
    await invoke('liveact_reset', { sessionId })
  }
}
```

### 3. WebCodecs 解码

```typescript
// packages/web/src/services/liveact/avatarWebCodecs.ts
export const setupVideoDecoder = (
  onFrame: (frame: VideoFrame) => void
): VideoDecoder => {
  const decoder = new VideoDecoder({
    output: (frame) => {
      onFrame(frame)
      frame.close()  // 必须显式 close
    },
    error: (e) => {
      console.error('VideoDecoder error:', e)
    },
  })
  decoder.configure({
    codec: 'vp09.00.10.08',  // VP9 profile 0
    codedWidth: 512,
    codedHeight: 512,
    optimizeForLatency: true,
  })
  return decoder
}

export const feedEncodedChunk = (decoder: VideoDecoder, data: ArrayBuffer, timestamp: number) => {
  decoder.decode(new EncodedVideoChunk({
    type: 'key',  // LiveAct 输出每个 chunk 都是 keyframe
    timestamp: timestamp * 1000,  // ms → μs
    data,
  }))
}
```

### 4. GPU 检测

```typescript
// packages/web/src/services/liveact/gpuDetect.ts
export interface GpuInfo {
  available: boolean
  vendor: string
  renderer: string
  vramBytes?: number
}

export const detectGpu = async (): Promise<GpuInfo> => {
  // 1. 检测 WebGPU（最现代）
  if ('gpu' in navigator) {
    try {
      const adapter = await navigator.gpu.requestAdapter()
      if (adapter) {
        const info = adapter.info
        return {
          available: true,
          vendor: info.vendor,
          renderer: info.architecture,
        }
      }
    } catch {
      // WebGPU 不可用，继续 fallback
    }
  }

  // 2. fallback: WebGL renderer 字符串匹配
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
  if (!gl) return { available: false, vendor: 'unknown', renderer: 'unknown' }

  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
  if (!debugInfo) return { available: false, vendor: 'unknown', renderer: 'unknown' }

  const vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) as string
  const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) as string

  // 3. 启发式判断：NVIDIA / Apple Silicon
  const isNvidia = vendor.includes('NVIDIA') || renderer.includes('NVIDIA')
  const isAppleSilicon = vendor.includes('Apple') && /M[1-9]/.test(renderer)

  return {
    available: isNvidia || isAppleSilicon,
    vendor,
    renderer,
  }
}
```

### 5. StagePanel 主组件

```typescript
// packages/web/src/components/StagePanel/index.tsx
export const StagePanel: React.FC = () => {
  const liveactHealth = useAppSelector(s => s.liveact.health)
  const gpuInfo = useAppSelector(s => s.liveact.gpuInfo)
  const photoSession = useAppSelector(s => s.liveact.photoSession)

  // GPU 不可用 → 引导页
  if (!gpuInfo?.available) {
    return <GpuWarning />
  }

  // liveact-server 不可用 → 引导页
  if (liveactHealth !== 'ok') {
    return <LiveActSetupGuide />
  }

  // photo 未上传 → 上传按钮
  if (!photoSession) {
    return <PhotoUploadPrompt />
  }

  // 正常路径
  return <LiveActStage sessionId={photoSession.id} />
}
```

### 6. lipSync 抽象扩展

```typescript
// packages/web/src/services/lipSync/index.ts (modify)
export interface LipSyncOutput {
  audio: Float32Array    // 20ms PCM
  viseme: VisemeWeights  // { A: 0.1, E: 0.0, I: 0.8, O: 0.0, U: 0.1, sil: 0.0 }
}

export const lipSync = (audio: Float32Array): LipSyncOutput => {
  const viseme = computeViseme(audio)  // 现有 RMS 分析
  return { audio, viseme }
}

// 新用法：传给 liveact-server
export const feedLiveAct = (client: LiveActClient, sessionId: string, output: LipSyncOutput) => {
  client.generateStream(sessionId).then(stream => {
    stream.getWriter().write({
      sessionId,
      audio: output.audio,
      viseme: output.viseme,
      timestamp: Date.now(),
    })
  })
}
```

### 7. liveact-server Dockerfile

```dockerfile
# infra/docker/liveact-server.Dockerfile
FROM pytorch/pytorch:2.1.0-cuda11.8-cudnn8-runtime

WORKDIR /app

# 安装 LiveAct 依赖
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 复制 liveact-server 代码
COPY server/ /app/server/

# 复制 LiveAct 模型权重（从外部下载或 mount）
# 模型权重不入仓（太大 + 版权）
ENV LIVEACT_MODEL_PATH=/models/liveact
VOLUME ["/models"]

EXPOSE 50051 8080

# 健康检查
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3   CMD curl -f http://localhost:8080/health || exit 1

CMD ["python", "-m", "liveact_server", "--grpc-port", "50051", "--http-port", "8080"]
```

```yaml
# infra/docker/liveact-server-compose.yaml
version: '3.8'
services:
  liveact-server:
    build:
      context: .
      dockerfile: infra/docker/liveact-server.Dockerfile
    image: clawdao/liveact-server:1.0
    ports:
      - "50051:50051"
      - "8080:8080"
    environment:
      - LIVEACT_MODEL_PATH=/models/liveact
      - LIVEACT_LOG_LEVEL=info
    volumes:
      - liveact-models:/models
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
    restart: unless-stopped

volumes:
  liveact-models:
```

## 协议 / 数据结构 / 配置变更

### gRPC 接口

- 新增 `proto/avatar.proto`（参考 CyberVerse）
- 4 个方法：SetAvatar / GenerateStream / Reset / GetInfo
- 通过 tonic-build 自动生成 Rust 代码

### SQLite schema 新增

```sql
CREATE TABLE liveact_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),  -- 单行
  server_url TEXT NOT NULL,
  backend TEXT NOT NULL CHECK (backend IN ('liveact', 'flash_head', 'live_act')),
  last_health_check_at INTEGER,
  last_health_status TEXT,
  gpu_info_json TEXT
);
```

### Settings UI 新增

- 「Stage」tab（替换 v1.0.22 的「Avatar」tab）
- `LIVEACT_SERVER_URL` 输入框
- 「测试连接」按钮
- backend 选择器（liveact / flash_head / live_act）
- GPU 检测状态指示器

### Tauri commands 新增

```rust
#[tauri::command]
async fn liveact_get_info() -> Result<AvatarInfo, LiveActError>;

#[tauri::command]
async fn liveact_set_avatar(session_id: String, image_data: Vec<u8>, format: String) -> Result<(), LiveActError>;

#[tauri::command]
async fn liveact_generate_stream(session_id: String) -> Result<StreamId, LiveActError>;

#[tauri::command]
async fn liveact_reset(session_id: String) -> Result<(), LiveActError>;

#[tauri::command]
async fn liveact_health_check() -> Result<HealthStatus, LiveActError>;
```

### `.env` 新增

```bash
# 可选：liveact-server URL（默认 http://localhost:50051）
LIVEACT_SERVER_URL=http://localhost:50051
```

### Package 依赖

**Cargo.toml 新增**：
- `tonic = "0.10"`（gRPC）
- `prost = "0.12"`（protobuf）
- `tower = "0.4"`（gRPC 服务框架）
- `tokio-stream = "0.1"`（双向流）

**package.json 新增**：
- `@tauri-apps/api` 已有
- 无新增（WebCodecs 是浏览器原生 API）

## 风险、限制与未决问题

### 风险

- **R1**：客户机无 GPU 跑不起来 B2 → **缓解**：设置页明示 + 自动降级引导页（v1.0.27 后）；ToB 销售话术需要「需 NVIDIA 8GB+ GPU 或 Apple Silicon M1+」
- **R2**：liveact-server 启动延迟（首次 5-10s 拉镜像）→ **缓解**：CI runner 必须预热；UI 显示「正在加载 liveact-server」
- **R3**：WebCodecs 浏览器兼容性 → **缓解**：Safari 16.4+ 才支持；fallback 到 WebRTC
- **R4**：gRPC 客户端体积大（~200KB）→ **缓解**：考虑用 Connect-ES 替代（v1.1+ 评估）
- **R5**：liveact-server 单点故障 → **缓解**：v1.0.25 ~ v1.0.26 期间 v1.0.22 AvatarPanel 临时降级；v1.0.27 之后改引导页
- **R6**：LiveAct 模型版权 + 体积大（5-10GB）→ **缓解**：模型不入仓，用户 Docker volume mount

### 限制

- **L1**：v1.0.25 ~ v1.0.26 期间 B2 失败时降级到 v1.0.22 VRM（临时）；v1.0.27 之后强制用户配置 liveact-server
- **L2**：liveact-server 当前用 LiveAct 单一 backend；flash_head / live_act 通过相同 gRPC 接口（CyberVerse 验证过）
- **L3**：单 client 单 session（不支持多人连同一 liveact-server 同一 session）
- **L4**：照片大小限制 10MB（CyberVerse 经验值）
- **L5**：C2 多端点推流（LiveKit / RTMP）v1.1+ 计划

### 未决问题

- **Q1**：liveact-server 是用户自己跑还是 ClawDao 官方提供托管服务？**倾向** v1.0.25 用户自己跑（Docker），v1.1+ 评估官方托管
- **Q2**：liveact-server 是否开源？**倾向** 必须开源（用户能自己跑）+ 可选托管服务
- **Q3**：LiveAct 模型权重开源协议？**待查**（LiveAct 是 Alibaba 开源，Apache 2.0）
- **Q4**：liveact-server 是否支持 voice cloning？**倾向** 不支持（C3 录播已覆盖 TTS）

## 验证方式

```bash
# Rust gRPC client 单测
cargo test --package clawdao-desktop liveact_client  # 4 个方法 mock 测试

# TS 客户端单测
yarn workspace @clawdao/desktop test liveactClient
yarn workspace @clawdao/desktop test photoUpload  # 1MB / 5MB / 10MB
yarn workspace @clawdao/desktop test avatarWebCodecs  # mock VideoDecoder
yarn workspace @clawdao/desktop test gpuDetect  # mock navigator.gpu

# 组件测试
yarn workspace @clawdao/desktop test StagePanel
yarn workspace @clawdao-desktop test LiveActStage
yarn workspace @clawdao-desktop test GpuWarning

# 集成测试（仅 CI GPU runner）
cargo test --package clawdao-desktop liveact_client --features integration
docker run -d --gpus all -p 50051:50051 -p 8080:8080 clawdao/liveact-server:1.0
# 等待 30s（liveact-server 启动）
# 然后跑集成测试

# 端到端 demo（manual）
# 1. docker run liveact-server
# 2. 打开 ClawDao Settings → Stage，输入 http://localhost:50051
# 3. 点击「测试连接」→ 应显示「✅ liveact-server 已就绪」
# 4. 打开 StagePanel，上传 1 张照片
# 5. 5 秒内首帧显示
# 6. 按 🎤 录音 → StagePanel 显示数字人实时说话
# 7. 停止录音 → 数字人停止
```

### 验收清单

- [ ] `cargo test liveact_client` 全部通过；≥ 10 个 mock 测试
- [ ] `yarn test liveact` 全部通过；≥ 20 个 TS 测试
- [ ] `yarn test StagePanel` 全部通过；≥ 5 个组件测试
- [ ] 端到端 demo：上传 1 张照片 + liveact-server 启动 → 5 秒内首帧
- [ ] 跨平台测试：macOS / Linux / Windows 三平台 `yarn test` + `yarn build` 通过
- [ ] 客户机 GPU 检测准确（用开发机 + CI GPU runner 验证）
- [ ] WebCodecs 解码 30fps 持续 5 分钟无掉帧
- [ ] `docs/extension/liveact-server-deployment.md` 落地（5 分钟跑起来）
- [ ] `docs/architecture/module-map.md` 增量更新（加 liveact_client + StagePanel）
- [ ] `docs/architecture/data-flow.md` 增量更新 1 节（B2 端到端时序）
- [ ] ADR-021 落地

## 回滚思路

最小回滚面：

1. **gRPC client 回滚**：保留模块但禁用（settings `liveact.enabled = false`）；ClawDao 回退到 v1.0.22 AvatarPanel VRM（v1.0.27 之前临时）
2. **StagePanel 回滚**：保留 v1.0.22 AvatarPanel；StagePanel 整个目录 git rm
3. **liveact-server 回滚**：用户停 Docker 即可；ClawDao 检测 `liveact.enabled = false` 后回到 v1.0.22 路径
4. **proto 变更回滚**：保留 proto 文件但不使用；gRPC client 模块标记 `#[deprecated]`
5. **如需完全回滚到 v1.0.24**：revert commit v1.0.25，v1.0.22 的 1419 测试应保持全过

## 后续待办

- v1.0.26 C3 录播：录制 B2 视频流 + TTS 音频 + 转写字幕
- v1.0.27 VRM/Live2D 清理：git rm AvatarPanel + 4 preset + 3D 库
- v1.1+ LiveKit SFU 多端点（C2 推到 v1.1+）
- v1.1+ liveact-server 托管服务（ToB 客户可用）
- v1.1+ flash_head / live_act backend 切换

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §3 v1.0.25
- 关联 ADR：ADR-021（B2 真实视频输出架构，v1.0.25 落地时创建）
- 关联规范：[docs/coding-standards.md §B2](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.48 / §3.49 / §3.50](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.15 视频数字人 v2（已 ship 4 模型选择器，未真实跑通）
- CyberVerse AvatarService proto：[CyberVerse proto/avatar.proto](https://github.com/dsd2077/CyberVerse/blob/main/proto/avatar.proto)
- CyberVerse liveact_client.go：[CyberVerse inference/avatar_client.go](https://github.com/dsd2077/CyberVerse/blob/main/inference/services/avatar_service.py)
- CyberVerse mediapeer 抽象（参考）：[CyberVerse mediapeer/mediapeer.go](https://github.com/dsd2077/CyberVerse/blob/main/server/internal/mediapeer/mediapeer.go)
- LiveAct 项目：https://github.com/alibaba/ditto-talkinghead
- WebCodecs API：https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API
