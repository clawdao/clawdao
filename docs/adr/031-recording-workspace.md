---
title: "ADR-022 — C3 录播架构（workspace + 视频合成）"
type: adr
status: partially-superseded（2026-08-13，ADR-028）
date: 2026-07-02
parent: docs/plans/v1/12-digital-employee-live-platform.md
sub_phase: v1.0.26
deciders: ClawDao Labs + 主要维护者
---

# ADR-022 — C3 录播架构（workspace + 视频合成）

> **2026-08-13 状态说明**：本 ADR 的「三件套格式（mp4 + srt + json）」「workspace 路径约定」「手动 + 自动双触发」**仍然有效**，但作为 clawdao-live-studio 侧的实施规范；「ClawDao 内 ffmpeg sidecar 合成」**已被 ADR-028 取代**——录播实现改归属 clawdao-live-studio，合成消费 video-factory。

## 背景与问题

v1.0.22 之前 ClawDao **零录播机制**。ToB 客户硬需求：客服 / 销售 / 教师需要把对话录像给老板看 / 培训新员工 / 给客户看。

**问题**：
- v1.0.25 B2 上线后没有录播，浪费对话数据
- 手动 OBS / 系统录屏不会同步字幕和元数据
- 录播 workspace 路径跨平台不一致
- 录播格式不标准（缺字幕 + 元数据）

## 决策

**C3 = ffmpeg sidecar 合成 mp4 + srt + json 三件套；workspace 默认系统路径 + 用户可配置；本地 file:// 分享。**

### 录播输出三件套

| 文件 | 内容 | 格式 |
|---|---|---|
| `recording.mp4` | B2 视频流（H264/VP9）+ TTS 音频（AAC） | 30fps / ~2Mbps / 128kbps |
| `recording.srt` | ASR 转写 + 句子时间戳 | SubRip |
| `recording.json` | session_id / employee_id / 时长 / provider 配置 / 字幕偏移 / attemptCount | JSON UTF-8 |

### workspace 默认 + 用户可配置

| OS | 默认 workspace |
|---|---|
| macOS | `~/Movies/clawdao/recordings/` |
| Linux | `~/Movies/clawdao/recordings/` |
| Windows | `%USERPROFILE%\\Videos\\clawdao\\recordings\\` |

**用户配置**：settings UI `recording.workspace_path`。

### ffmpeg sidecar 命令模板

```bash
ffmpeg \
  -f rawvideo -pix_fmt rgb24 -s 512x512 -r 30 -i pipe:0 \   # stdin: 视频帧
  -f s16le -ar 24000 -ac 1 -i pipe:1 \                      # stdin: PCM 音频
  -c:v libx264 -preset ultrafast -tune zerolatency \
  -b:v 2000k -maxrate 2000k -bufsize 4000k \
  -g 30 -keyint_min 30 \
  -c:a aac -b:a 128k \
  -movflags +faststart \
  -f mp4 pipe:1                                               # stdout: mp4
```

### 手动 + 自动双触发

- **手动**：老板页 / StagePanel / SessionPanel 都加 "● REC" 按钮
- **自动**（默认开启）：满足 3 条件时自动开始
  - 条件 1：用户说话 ≥ 30s
  - 条件 2：员工回复 ≥ 30s
  - 条件 3：用户没有显式 cancel
- **本会话禁用**：老板页 / StagePanel 加开关

### SRT 时间戳用 B2 视频流时间戳

**关键**：srt 时间戳用 liveact-server 返回的 `VideoChunk.timestampMs`，**不用本地时钟**（防漂移）。

### ffmpeg sidecar 失败恢复

- `kill_on_drop(true)` = 进程崩溃时自动清理
- SIGCHLD 监听 = 实时检测 ffmpeg 崩溃
- 标记 corrupt 让用户知道 mp4 不可用

## 决策依据

### 为什么用 ffmpeg sidecar 而非内置

- ffmpeg 跨平台二进制 ~80MB（Tauri sidecar 资源）
- 不假设 macOS / Linux / Windows 已装 ffmpeg（ToB 部署友好）
- 与 CyberVerse `mediapeer/segment.go` 思路一致

### 为什么 mp4 + srt + json 三件套

- **mp4**：视频标准，所有 player 支持
- **srt**：字幕标准，客户可能不方便听音频
- **json**：元数据，含 attemptCount（可作为 A4 attempt 触发依据）

### 为什么默认 ~/Movies/clawdao/

- macOS / Linux 用户对 `~/Movies/` 习惯（iMovie / Photos 默认）
- Windows 用户对 `~/Videos/` 习惯（Windows Media Player 默认）
- 用户可改 settings 配到 NAS / 外接 SSD

### 为什么 srt 用 B2 视频流时间戳不用本地时钟

本地时钟可能漂移（kill -9 后不准），网络延迟导致本地时钟 vs 视频流时间戳不一致。**用视频流时间戳 = 字幕永远与画面同步（≤ 100ms 误差）**。

### 为什么本地 file:// 分享而非 OSS / S3

- v1.0.26 阶段限制（OSS / S3 留到 v1.1+）
- ToB 客户可自己挂 NAS / 内网共享
- 跨平台 file:// URL 处理（Windows 盘符特殊处理）

## 替代方案（已拒绝）

### 拒绝方案 A：仅 mp4，无字幕 / 元数据

**拒绝理由**：ToB 客户需要字幕（不方便听音频）+ 元数据（audit / 培训用）。

### 拒绝方案 B：自动上传 OSS / S3

**拒绝理由**：v1.0.26 阶段限制；OSS / S3 引入云依赖，违反本地优先；ToB 客户可能在内网部署。

### 拒绝方案 C：WebM 格式

**拒绝理由**：mp4 兼容性更广（QuickTime / iOS 原生支持）；WebM 主要在浏览器。

### 拒绝方案 D：本地视频编辑器集成

**拒绝理由**：v1.0.26 只录不剪；编辑器集成是 v1.1+ 计划。

## 影响范围

### 直接影响

- `apps/desktop/src-tauri/src/recording/videoRecorder.rs` —— Rust 合成
- `apps/desktop/src-tauri/src/recording/workspace.rs` —— 路径检测
- `apps/desktop/src-tauri/migrations/2026_08_05_recording.sql` —— 2 张新表
- `packages/web/src/services/recording/recordingService.ts`
- `packages/web/src/services/recording/autoEvaluator.ts` —— 3 条件判断
- `packages/web/src/components/RecordingPanel/`
- `packages/web/src/components/BossPage/RecordingsTab.tsx`
- `scripts/setup-ffmpeg-sidecar.mjs`

### 间接影响

- v1.0.27 lipSync 保留：viseme 触发 micro attempt，attemptCount 计入 recording json
- v1.1+ OSS / S3 分享（C3 升级）
- v1.1+ 字幕编辑（用户手动校正 ASR）

## 测试

- `videoRecorder.test.rs`：合成单元（5 个场景）
- `workspace.test.rs`：跨平台路径（3 平台 mock）
- `srtEncoder.test.ts`：时间戳生成
- `autoEvaluator.test.ts`：3 条件判断
- `recordingService.test.ts`：触发 + 状态
- `failureRecovery.test.rs`：磁盘满 / ffmpeg 崩溃
- **总测试 ≥ 25 个新场景**

## 风险

- **R1**：ffmpeg sidecar 进程崩溃 → SIGCHLD 监听 + 标记 corrupt
- **R2**：30 分钟 mp4 ≈ 500MB → `max_storage_gb` 默认 10GB，超出自动清理最旧
- **R3**：自动录制可能录到敏感对话 → 本会话禁用按钮必加
- **R4**：字幕同步漂移 → SRT 用 B2 视频流时间戳
- **R5**：ffmpeg 二进制下载失败 → UI 提示 + manual download 链接
- **R6**：录制中 workspace 路径被改 → 当前 recording 继续用旧路径
- **R7**：ffmpeg 版本不一致 → 固定 v6.x

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §4
- Feature 文档：[docs/features/2026-07-30-recording-c3.md](../features/2026-07-30-recording-c3.md)
- 关联规范：[docs/coding-standards.md §C3](../coding-standards.md)
- CyberVerse VideoRecorder 参考：CyberVerse recording/（外部仓库 `ai/apps/CyberVerse/server/internal/recording/`，不在本仓）
- ffmpeg 命令文档：https://ffmpeg.org/documentation.html
