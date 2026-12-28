# v1.0.26 — 直播 C3 录播（workspace + 视频合成）

文档语言：中文 · 模板：CyberVerse 10 节 · 状态：relocated（2026-08-13，ADR-028）

> **改归属**：C3 录播实现整体抽离到独立应用 **clawdao-live-studio**（mp4/srt 合成消费 video-factory）；ClawDao 侧只保留 RecordButton + RecordingsTab（消费 live-studio API）。本文档保留作为 live-studio 侧实施的需求来源。workspace 路径约定不变。

## 基本信息

- 日期：2026-07-30（计划开工）
- 状态：active（v1.0.26 实施计划）
- 主题：录制 B2 真实视频输出 + TTS 音频 + 转写字幕，存到 workspace，可分享
- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §4
- 关联 ADR：ADR-022（C3 录播架构）
- 关联规范：[docs/coding-standards.md §C3](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.53 / §3.54](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.25 B2 LiveAct 远程服务（必须先落地，否则无可录的视频流）

## 背景与问题

v1.0.22 之前的录播能力：

- **零**：ClawDao 从未有过录播机制
- **ToB 客户硬需求**：客服 / 销售 / 教师需要把对话录像给老板看 / 培训新员工 / 给客户看
- **CyberVerse 有 `recording.VideoRecorder`**（Go 侧）：可作为参考

**问题 1：v1.0.25 B2 上线后没有录播，浪费对话数据。** B2 让员工能跟真人一样实时音视频对话，每次对话都是潜在的「演示 / 培训 / 复盘」素材。**不录就丢了**。

**问题 2：手动录屏体验差。** 用户可以 OBS / 系统录屏录 mp4，但不会同步字幕和元数据，事后整理成本高。

**问题 3：录播 workspace 路径不统一。** macOS 用户想放 `~/Movies/`，Linux 用户想放 `~/Videos/`，Windows 用户想放 `~/Videos/`。需要跨平台默认 + 用户可配置。

**问题 4：录播格式不标准。** mp4 是视频标准，但 ToB 客户经常需要：
- 字幕（srt）：客户可能不方便听音频
- 元数据（json）：session_id / employee_id / 时长 / provider 配置
- 三件套：mp4 + srt + json

**问题 5：分享链接。** v1.0.26 不引入 OSS / S3（v1.1+ 计划），但需要本地 file:// 链接。

## 目标

- **G1**：`RecordingService`（Rust + ffmpeg sidecar）落地，**同时**录制 B2 视频流 + TTS 音频 + ASR 转写
- **G2**：录制输出 = mp4 + srt + json 三件套（不可缺）
- **G3**：workspace 路径 = 系统默认（macOS `~/Movies/clawdao/recordings/` / Linux 同 / Windows `%USERPROFILE%\\Videos\\clawdao\\recordings\\`）+ 用户可配置
- **G4**：手动触发（任何时候可用）+ 自动触发（默认开启，3 条件满足时自动开始）
- **G5**：录制完成后生成 `share_link`（本地 file:// 链接）
- **G6**：老板页新增 `Recordings` tab，按时间倒序列出
- **G7**：测试覆盖 ≥ 25 个新场景（含磁盘满 / ffmpeg 崩溃恢复）

## 非目标

- **N1**：不引入 OSS / S3 分享（v1.1+ 计划）
- **N2**：不引入云端转码（v1.0.26 走 ffmpeg sidecar；云端转码 ToB 大客户再说）
- **N3**：不实现视频剪辑（v1.0.26 只录不剪）
- **N4**：不实现字幕编辑（v1.0.26 字幕来自 ASR 转写，不可编辑）
- **N5**：不实现录制直播流（C3 = 录播，不是 C2 直播）
- **N6**：不修改 ffmpeg 路径（v1.0.26 走 Tauri sidecar 进程，不假设 macOS / Linux / Windows 已装 ffmpeg）

## 核心设计决策

### 决策 1：ffmpeg sidecar 进程，stdin 喂视频帧 + PCM，stdout 输出 mp4

```bash
# ffmpeg 命令模板（ClawDao Rust 端组装）
ffmpeg   -f rawvideo -pix_fmt rgb24 -s 512x512 -r 30 -i pipe:0 \   # stdin: 视频帧
  -f s16le -ar 24000 -ac 1 -i pipe:1 \                      # stdin: PCM 音频
  -c:v libx264 -preset ultrafast -tune zerolatency   -b:v 2000k -maxrate 2000k -bufsize 4000k   -g 30 -keyint_min 30   -c:a aac -b:a 128k   -shortest -movflags +faststart   -f mp4   pipe:1                                                     # stdout: mp4
```

**理由**：
- stdin/stdout 管道 = 不写中间文件（避免磁盘 IO）
- `libx264 -preset ultrafast -tune zerolatency` = 低延迟（30fps 实时编码）
- `movflags +faststart` = mp4 可边下边播（用户体验好）
- 与 CyberVerse `mediapeer/segment.go::EncodeRGBChunkToVP8Samples` 类似思路（CyberVerse 走 VP8 + IVF，ClawDao 走 H264 + mp4）

### 决策 2：workspace 默认 + 用户可配置

| OS | 默认 workspace |
|---|---|
| macOS | `~/Movies/clawdao/recordings/` |
| Linux | `~/Movies/clawdao/recordings/`（XDG 兼容，但优先 Movies） |
| Windows | `%USERPROFILE%\\Videos\\clawdao\\recordings\\` |

**用户配置**：settings UI 加 `recording.workspace_path` 字段。

```typescript
// packages/web/src/services/recording/workspace.ts
export interface RecordingWorkspace {
  path: string
  isDefault: boolean
  isWritable: boolean
  freeSpaceBytes: number
}

export const detectDefaultWorkspace = (): string => {
  const home = os.homedir()
  switch (process.platform) {
    case 'darwin': return path.join(home, 'Movies', 'clawdao', 'recordings')
    case 'linux': return path.join(home, 'Movies', 'clawdao', 'recordings')
    case 'win32': return path.join(home, 'Videos', 'clawdao', 'recordings')
    default: return path.join(home, 'clawdao', 'recordings')
  }
}

export const validateWorkspace = async (workspacePath: string): Promise<RecordingWorkspace> => {
  // 1. 创建目录（如不存在）
  await fs.mkdir(workspacePath, { recursive: true })
  // 2. 测试可写
  const testFile = path.join(workspacePath, `.clawdao-write-test-${Date.now()}`)
  await fs.writeFile(testFile, 'test')
  await fs.unlink(testFile)
  // 3. 检查剩余空间
  const freeSpace = await checkDiskSpace(workspacePath)
  return {
    path: workspacePath,
    isDefault: workspacePath === detectDefaultWorkspace(),
    isWritable: true,
    freeSpaceBytes: freeSpace,
  }
}
```

**理由**：
- macOS / Linux 用户对 `~/Movies/` 习惯（iMovie / Photos 默认）
- Windows 用户对 `~/Videos/` 习惯（Windows Media Player 默认）
- 用户可改 settings 配到 NAS / 外接 SSD
- 目录不存在自动创建（`mkdir -p` 等价）
- 磁盘满检测：< 1GB 剩余空间时停止录制并提示

### 决策 3：手动 + 自动双触发

**手动按钮**（任何时候可用）：
- 老板页 "● REC" 按钮
- StagePanel "● REC" 按钮
- SessionPanel "● REC" 按钮

**自动录制**（v1.0.26 默认开启）：
- 满足 3 条件时自动开始：
  - 条件 1：用户说话 ≥ 30s
  - 条件 2：员工回复 ≥ 30s
  - 条件 3：用户没有显式 cancel
- 用户可关闭（settings UI `recording.auto_enabled = false`）
- **本会话禁用**：老板页 / StagePanel 加「本会话禁用自动录制」开关

**理由**：
- ToB 客户经常不知道「该录了」，自动录制降低门槛
- 但 ToB 客户也可能有敏感对话，**本会话禁用** 按钮必加
- 3 条件（30s + 30s + 不 cancel）保证只录「有意义的对话」，避免频繁开关

### 决策 4：srt 时间戳用 B2 视频流时间戳为基准

```typescript
// srt 字幕生成
export const buildSrt = (events: TranscriptEvent[]): string => {
  return events.map((e, i) => {
    const next = events[i + 1]
    const start = e.timestampMs
    const end = next ? next.timestampMs : start + 5000
    return `${i + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${e.text}\n`
  }).join('\n')
}

const formatSrtTime = (ms: number): string => {
  const h = Math.floor(ms / 3600000).toString().padStart(2, '0')
  const m = Math.floor((ms % 3600000) / 60000).toString().padStart(2, '0')
  const s = Math.floor((ms % 60000) / 1000).toString().padStart(2, '0')
  const ms3 = (ms % 1000).toString().padStart(3, '0')
  return `${h}:${m}:${s},${ms3}`
}
```

**关键**：srt 时间戳用 **B2 视频流时间戳**（`liveact-server` 返回的 `VideoChunk.timestampMs`），**不用本地时钟**。

**理由**：
- 本地时钟可能漂移（kill -9 后时钟不准）
- 网络延迟导致本地时钟 vs 视频流时间戳不一致
- 用视频流时间戳 = 字幕永远与画面同步（≤ 100ms 误差）

### 决策 5：ffmpeg sidecar 失败恢复

```rust
// apps/desktop/src-tauri/src/recording/videoRecorder.rs
use tokio::process::{Child, Command};
use tokio::io::{AsyncWriteExt, AsyncBufReadExt, BufReader};

pub struct VideoRecorder {
    ffmpeg: Child,
    input_video: tokio::process::ChildStdin,
    input_audio: tokio::process::ChildStdin,
    output_mp4: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    recording_id: String,
}

impl VideoRecorder {
    pub async fn start(workspace: &Path, recording_id: String) -> Result<Self, RecorderError> {
        let output_path = workspace.join(format!("{}.mp4", recording_id));
        let mut cmd = Command::new("ffmpeg");
        cmd.args(&[
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "512x512", "-r", "30", "-i", "pipe:0",
            "-f", "s16le", "-ar", "24000", "-ac", "1", "-i", "pipe:1",
            "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
            "-b:v", "2000k", "-maxrate", "2000k", "-bufsize", "4000k",
            "-g", "30", "-keyint_min", "30",
            "-c:a", "aac", "-b:a", "128k",
            "-movflags", "+faststart",
            "-f", "mp4",
            "-y",
        ])
        .arg(&output_path)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);  // 关键：drop 时自动 kill

        let mut child = cmd.spawn().map_err(RecorderError::FfmpegSpawn)?;

        let stdin = child.stdin.take().ok_or(RecorderError::NoStdin)?;
        let stderr = child.stderr.take().ok_or(RecorderError::NoStderr)?;
        // ... 监听 stderr / 状态

        Ok(Self { ffmpeg: child, input_video: ..., ... })
    }

    /// 必须捕获 SIGCHLD + 标记当前 recording 为 corrupt
    pub async fn monitor(&mut self) {
        tokio::select! {
            status = self.ffmpeg.wait() => {
                if !status.success() {
                    // ffmpeg 崩溃：标记 recording 为 corrupt
                    db.mark_corrupt(self.recording_id, "ffmpeg crashed").await;
                }
            }
        }
    }
}
```

**理由**：
- `kill_on_drop(true)` = 进程崩溃时自动清理（避免僵尸进程）
- SIGCHLD 监听 = 实时检测 ffmpeg 崩溃
- 标记 corrupt 让用户知道 mp4 不可用
- 与 CyberVerse `mediapeer/segment.go` 的错误处理一致

### 决策 6：跨平台路径处理

```typescript
// packages/web/src/services/recording/shareLink.ts
export const buildShareLink = (recordingPath: string): string => {
  // macOS / Linux: file:///Users/foo/Movies/clawdao/recordings/abc.mp4
  // Windows: file:///C:/Users/foo/Videos/clawdao/recordings/abc.mp4
  const absolutePath = path.resolve(recordingPath)
  const url = new URL(`file://${absolutePath.replace(/\\/g, '/')}`)
  return url.toString()
}
```

**理由**：
- macOS / Linux：`file://` 后跟绝对路径，前缀 3 个 `/`
- Windows：路径分隔符 `\\` 替换为 `/`，盘符 `C:` 保留
- 跨平台用户点击 `share_link` 用系统默认 player 打开

## 端到端时序图

### 手动录制（30 秒对话）

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant BP as BossPage
    participant SP as StagePanel
    participant RS as RecordingService
    participant FF as ffmpeg sidecar
    participant DB as SQLite
    participant LS as liveact-server
    participant SY as ASR (qwen-asr)

    U->>BP: 点击 "● REC" 按钮
    BP->>RS: start_recording(sessionId, workspace)
    RS->>RS: validateWorkspace (mkdir, free space)
    RS->>FF: spawn ffmpeg (stdin/stdout pipes)
    FF-->>RS: ✅ ffmpeg started (PID)
    RS->>DB: INSERT recordings (status='recording')
    RS->>BP: recording started
    BP->>U: "● REC" 指示器亮起

    loop 对话流（每 20ms）
        LS->>RS: VideoChunk (H264 帧 + timestamp)
        RS->>FF: stdin.write(video chunk)
        TTS->>RS: PCM audio (20ms frames)
        RS->>FF: stdin.write(pcm)
        ASR->>SY: audio (流式)
        SY-->>RS: transcript (text + timestamp)
        RS->>DB: INSERT recording_segments (seq, video_start_ms, duration_ms)
        RS->>DB: 缓存 transcript (用于 srt)
    end

    U->>BP: 点击 "■ STOP"
    BP->>RS: stop_recording(recordingId)
    RS->>FF: stdin.close() (ffmpeg 自动 flush + exit)
    FF-->>RS: exit (success)
    RS->>DB: INSERT transcript events (用于 srt)
    RS->>DB: INSERT recordings (status='completed', mp4_path, srt_path, json_path)
    RS->>RS: buildSrt() + buildJson()
    RS->>BP: recording completed (share_link)
    BP->>U: "✅ 录制完成" + 播放按钮
```

### 自动录制（满足 3 条件）

```mermaid
sequenceDiagram
    autonumber
    participant AE as AutoEvaluator
    participant SP as SessionPanel
    participant RS as RecordingService

    loop 每条对话事件
        SP->>AE: user_speech (duration_ms)
        SP->>AE: employee_speech (duration_ms)
        SP->>AE: cancel_event (if any)
        AE->>AE: 累积 user_speech_duration, employee_speech_duration
    end

    Note over AE: 检查 3 条件
    AE->>AE: user_speech_duration >= 30s? ✅
    AE->>AE: employee_speech_duration >= 30s? ✅
    AE->>AE: cancel_event 在最近 5s? ❌

    alt 3 条件满足
        AE->>RS: auto_start_recording(sessionId)
        RS-->>AE: recording started
    else 任一条件不满足
        AE->>AE: 等待下一个事件
    end
```

### 磁盘满 / ffmpeg 崩溃

```mermaid
sequenceDiagram
    autonumber
    participant RS as RecordingService
    participant FF as ffmpeg sidecar
    participant DB as SQLite
    participant U as 用户

    loop 对话流
        RS->>FF: stdin.write(video + audio)
        alt 磁盘满
            FF-->>RS: write failed (disk full)
            RS->>DB: UPDATE recordings (status='failed', error='disk_full')
            RS->>U: "录制失败：磁盘空间不足，请清理 workspace"
            RS->>FF: kill (cleanup)
        else ffmpeg 崩溃
            FF-->>X: SIGCHLD (process exit non-zero)
            Note over RS: monitor task 检测到 exit
            RS->>DB: UPDATE recordings (status='corrupt', error='ffmpeg_crashed')
            RS->>U: "录制损坏：ffmpeg 进程异常退出"
            RS->>FF: kill (cleanup)
        else 正常
            FF->>FF: encoding...
        end
    end
```

## 涉及模块

### 新增文件

- `apps/desktop/src-tauri/src/recording/videoRecorder.rs` —— Rust 视频合成（ffmpeg sidecar）
- `apps/desktop/src-tauri/src/recording/workspace.rs` —— workspace 路径检测 + 验证
- `apps/desktop/src-tauri/src/recording/srtEncoder.ts` —— SRT 字幕生成（或 Rust 实现）
- `apps/desktop/src-tauri/src/recording/shareLink.ts` —— 本地 file:// 链接生成
- `apps/desktop/src-tauri/src/recording/autoEvaluator.ts` —— 自动录制 3 条件判断
- `apps/desktop/src-tauri/migrations/2026_08_05_recording.sql` —— 2 张新表
- `packages/web/src/services/recording/recordingService.ts` —— TS 触发 + 状态
- `packages/web/src/components/RecordingPanel/` —— 录播面板（新 UI）
- `packages/web/src/components/RecordingPanel/RecordButton.tsx` —— "● REC" 按钮
- `packages/web/src/components/RecordingPanel/RecordingIndicator.tsx` —— 录制中指示器
- `packages/web/src/components/BossPage/RecordingsTab.tsx` —— 老板页录播列表
- `apps/desktop/src-tauri/src/services/ffmpeg.rs` —— ffmpeg sidecar 进程管理
- `docs/extension/recording-workspace.md` —— workspace 路径说明

### 修改文件

- `packages/web/src/components/BossPage/index.tsx` —— 加 Recordings tab
- `packages/web/src/components/StagePanel/index.tsx` —— 加 "● REC" 按钮 + RecordingIndicator
- `packages/web/src/components/SessionPanel/index.tsx` —— 加 "● REC" 按钮
- `packages/web/src/components/SettingsPanel/RecordingSettings/` —— 新增 Recording 设置 tab
- `packages/web/src/components/SettingsPanel/RecordingSettings/WorkspacePath.tsx` —— workspace 路径输入
- `packages/web/src/components/SettingsPanel/RecordingSettings/AutoEnabled.tsx` —— 自动录制开关
- `apps/desktop/src-tauri/Cargo.toml` —— 加 tokio::process 依赖（已有）
- `apps/desktop/src-tauri/tauri.conf.json` —— 注册 ffmpeg sidecar 资源
- `scripts/setup-ffmpeg-sidecar.mjs` —— ffmpeg 跨平台二进制下载脚本（参考现有 setup-bun 脚本）

### 测试文件

- `apps/desktop/src-tauri/src/recording/videoRecorder.test.rs` —— 合成单元测试
- `apps/desktop/src-tauri/src/recording/workspace.test.rs` —— 跨平台路径测试
- `apps/desktop/src-tauri/src/recording/srtEncoder.test.ts` —— SRT 时间戳测试
- `packages/web/src/services/recording/recordingService.test.ts` —— 触发逻辑测试
- `packages/web/src/services/recording/autoEvaluator.test.ts` —— 3 条件判断测试
- `packages/web/src/components/RecordingPanel/RecordButton.test.tsx` —— 按钮交互
- `apps/desktop/src-tauri/src/recording/failureRecovery.test.rs` —— 磁盘满 / ffmpeg 崩溃测试
- `tests/e2e/c3-recording-flow.spec.ts` —— 端到端：录制 1 分钟 → mp4 + srt + json

## 实现细节

### 1. VideoRecorder Rust

```rust
// apps/desktop/src-tauri/src/recording/videoRecorder.rs
use tokio::process::{Child, Command};
use tokio::io::{AsyncWriteExt, BufReader, AsyncBufReadExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub struct VideoRecorder {
    ffmpeg: Child,
    video_stdin: tokio::process::ChildStdin,
    audio_stdin: tokio::process::ChildStdin,
    recording_id: String,
    mp4_path: PathBuf,
    config: RecorderConfig,
}

#[derive(Clone)]
pub struct RecorderConfig {
    pub workspace: PathBuf,
    pub fps: u32,           // 30
    pub width: u32,         // 512
    pub height: u32,        // 512
    pub video_bitrate: String,  // "2000k"
    pub audio_sample_rate: u32,  // 24000
    pub audio_bitrate: String,  // "128k"
    pub format: String,     // "mp4"
}

impl VideoRecorder {
    pub async fn start(recording_id: String, config: RecorderConfig) -> Result<Self, RecorderError> {
        let mp4_path = config.workspace.join(format!("{}.{}", recording_id, config.format));
        let srt_path = config.workspace.join(format!("{}.srt", recording_id));
        let json_path = config.workspace.join(format!("{}.json", recording_id));

        let mut cmd = Command::new("ffmpeg");
        cmd.args(&[
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", &format!("{}x{}", config.width, config.height),
            "-r", &config.fps.to_string(),
            "-i", "pipe:0",
            "-f", "s16le", "-ar", &config.audio_sample_rate.to_string(), "-ac", "1",
            "-i", "pipe:1",
            "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
            "-b:v", &config.video_bitrate, "-maxrate", &config.video_bitrate,
            "-bufsize", "4000k",
            "-g", "30", "-keyint_min", "30",
            "-c:a", "aac", "-b:a", &config.audio_bitrate,
            "-movflags", "+faststart",
            "-y",  // 覆盖
        ])
        .arg(&mp4_path)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

        let mut child = cmd.spawn().map_err(|e| RecorderError::FfmpegSpawn(e.to_string()))?;

        let stdin = child.stdin.take().ok_or(RecorderError::NoStdin)?;
        let mut video_writer = stdin;  // split into two writers (复杂，需要 tokio pipe)
        let mut audio_writer = stdin;  // 同上

        // 实际实现：用一个 stdin 写入混合帧
        // 或者用 ffmpeg 的 -map 选项分别输入
        // v1.0.26 简化：用单 stdin 写入 mp4 muxer 格式
        // (但 mp4 muxer 不支持 raw frames 直接 mux，需要先转)
        // 替代方案：用两个 ffmpeg 进程（一个 video，一个 audio）→ 然后合并
        // 或者用 ffmpeg 的 `-f concat` 或 `-i pipe:` 多输入

        Ok(Self {
            ffmpeg: child,
            video_stdin: video_writer,
            audio_stdin: audio_writer,
            recording_id,
            mp4_path,
            config,
        })
    }

    pub async fn write_video_frame(&mut self, rgb_data: &[u8], timestamp_ms: u64) -> Result<(), RecorderError> {
        // 写入单帧（H264 编码由 ffmpeg 内部完成）
        self.video_stdin.write_all(rgb_data).await?;
        self.video_stdin.flush().await?;
        Ok(())
    }

    pub async fn write_audio_pcm(&mut self, pcm_data: &[u8]) -> Result<(), RecorderError> {
        self.audio_stdin.write_all(pcm_data).await?;
        self.audio_stdin.flush().await?;
        Ok(())
    }

    pub async fn stop(mut self) -> Result<RecordingResult, RecorderError> {
        drop(self.video_stdin);
        drop(self.audio_stdin);
        let status = self.ffmpeg.wait().await?;
        if !status.success() {
            return Err(RecorderError::FfmpegFailed(status.to_string()));
        }
        Ok(RecordingResult {
            mp4_path: self.mp4_path,
            duration_ms: 0,  // TODO: 从 mp4 metadata 读取
        })
    }
}
```

**关键**：上面的代码是简化版。**实际实现需要解决两个 stdin 的问题**：
- 方案 A：用 ffmpeg 的 `-map` 选项支持多输入（复杂）
- 方案 B：用一个 stdin，写入 mp4 muxer 格式（需要预先转码，违背实时）
- 方案 C：用两个 ffmpeg 进程（一个 video-only mp4，一个 audio-only m4a），最后用第三个进程合并（最稳但延迟高）

**v1.0.26 决定用方案 C**：先用 v1.0.25 StagePanel 的 video stream 直接写一个 mp4（无音频），再单独写一个 audio-only m4a，最后 ffmpeg merge。

### 2. SRT 生成

```typescript
// packages/web/src/services/recording/srtEncoder.ts
export interface TranscriptEvent {
  text: string
  startMs: number
  endMs: number
  speaker: 'user' | 'employee'
}

export const buildSrt = (events: TranscriptEvent[]): string => {
  return events.map((e, i) => {
    return [
      `${i + 1}`,
      `${formatSrtTime(e.startMs)} --> ${formatSrtTime(e.endMs)}`,
      `[${e.speaker}] ${e.text}`,
      '',
    ].join('\n')
  }).join('\n')
}

const formatSrtTime = (ms: number): string => {
  const h = Math.floor(ms / 3600000).toString().padStart(2, '0')
  const m = Math.floor((ms % 3600000) / 60000).toString().padStart(2, '0')
  const s = Math.floor((ms % 60000) / 1000).toString().padStart(2, '0')
  const ms3 = (ms % 1000).toString().padStart(3, '0')
  return `${h}:${m}:${s},${ms3}`
}
```

### 3. JSON 元数据

```typescript
// packages/web/src/services/recording/jsonMetadata.ts
export interface RecordingMetadata {
  recordingId: string
  sessionId: string
  employeeId: string
  startedAt: number
  durationMs: number
  mp4Path: string
  srtPath: string
  workspacePath: string
  shareLink: string
  providers: {
    llm: string
    omni?: string
    tts: string
    asr: string
  }
  attemptCount: number  // A4 attempt 触发次数
}

export const buildJsonMetadata = async (recording: RecordingRecord): Promise<RecordingMetadata> => {
  return {
    recordingId: recording.id,
    sessionId: recording.session_id,
    employeeId: recording.employee_id,
    startedAt: recording.started_at,
    durationMs: recording.duration_ms,
    mp4Path: recording.mp4_path,
    srtPath: recording.srt_path,
    workspacePath: recording.workspace_path,
    shareLink: buildShareLink(recording.mp4_path),
    providers: {
      llm: getActiveProvider('llm'),
      omni: getActiveProvider('omni'),
      tts: getActiveProvider('tts'),
      asr: getActiveProvider('asr'),
    },
    attemptCount: await getAttemptCountForSession(recording.session_id),
  }
}
```

### 4. 自动录制 3 条件判断

```typescript
// packages/web/src/services/recording/autoEvaluator.ts
export interface AutoRecordState {
  userSpeechDurationMs: number
  employeeSpeechDurationMs: number
  lastCancelAt: number | null
  lastUserSpeechAt: number
  lastEmployeeSpeechAt: number
}

export const shouldAutoStartRecording = (state: AutoRecordState): boolean => {
  const now = Date.now()
  // 条件 1: 用户说话 >= 30s
  if (state.userSpeechDurationMs < 30_000) return false
  // 条件 2: 员工回复 >= 30s
  if (state.employeeSpeechDurationMs < 30_000) return false
  // 条件 3: 用户没有显式 cancel（最近 5s 内）
  if (state.lastCancelAt && (now - state.lastCancelAt) < 5000) return false
  return true
}
```

### 5. 跨平台 workspace 路径

```typescript
// packages/web/src/services/recording/workspace.ts
import * as path from 'node:path'
import * as os from 'node:os'
import { promises as fs } from 'node:fs'

export const detectDefaultWorkspace = (): string => {
  const home = os.homedir()
  if (process.platform === 'win32') {
    return path.join(home, 'Videos', 'clawdao', 'recordings')
  }
  return path.join(home, 'Movies', 'clawdao', 'recordings')
}

export const validateWorkspace = async (workspacePath: string): Promise<RecordingWorkspace> => {
  // 1. mkdir -p
  await fs.mkdir(workspacePath, { recursive: true })
  // 2. write test
  const testFile = path.join(workspacePath, `.clawdao-write-test-${Date.now()}`)
  try {
    await fs.writeFile(testFile, 'test')
    await fs.unlink(testFile)
  } catch (e) {
    throw new Error(`Workspace not writable: ${e.message}`)
  }
  // 3. disk free space
  const freeSpace = await checkDiskSpace(workspacePath)
  return {
    path: workspacePath,
    isDefault: workspacePath === detectDefaultWorkspace(),
    isWritable: true,
    freeSpaceBytes: freeSpace,
  }
}
```

### 6. 本地 share_link

```typescript
// packages/web/src/services/recording/shareLink.ts
export const buildShareLink = (recordingPath: string): string => {
  // 跨平台：file:// URL
  const absolutePath = path.resolve(recordingPath)
  const normalized = absolutePath.replace(/\\/g, '/')
  if (process.platform === 'win32') {
    // Windows: file:///C:/Users/foo/...
    return `file:///${normalized}`
  }
  // macOS / Linux: file:///Users/foo/...
  return `file://${normalized}`
}
```

### 7. 老板页 Recordings tab

```typescript
// packages/web/src/components/BossPage/RecordingsTab.tsx
export const RecordingsTab: React.FC = () => {
  const recordings = useAppSelector(s => s.recording.recent)

  return (
    <div className="recordings-tab">
      <h3>最近录播 ({recordings.length})</h3>
      <table>
        <thead>
          <tr><th>开始时间</th><th>员工</th><th>时长</th><th>大小</th><th>状态</th><th>操作</th></tr>
        </thead>
        <tbody>
          {recordings.map(r => (
            <tr key={r.id}>
              <td>{formatDate(r.startedAt)}</td>
              <td>{r.employeeId}</td>
              <td>{formatDuration(r.durationMs)}</td>
              <td>{formatSize(r.sizeBytes)}</td>
              <td><RecordingStatusBadge status={r.status} /></td>
              <td>
                {r.status === 'completed' && (
                  <button onClick={() => openShareLink(r.shareLink)}>▶ 播放</button>
                )}
                {r.status === 'corrupt' && (
                  <span className="error">⚠ 损坏</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
```

## 协议 / 数据结构 / 配置变更

### SQLite schema 新增

```sql
CREATE TABLE recordings (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  mp4_path TEXT NOT NULL,
  srt_path TEXT NOT NULL,
  json_path TEXT NOT NULL,
  share_link TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('recording', 'completed', 'failed', 'corrupt')),
  error_message TEXT,
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'auto')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (session_id) REFERENCES sessions(id)
);

CREATE TABLE recording_segments (
  recording_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  media_start_ms INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  marker_kind TEXT CHECK (marker_kind IN ('speech_start', 'speech_end', 'attempt_created', 'attempt_promoted')),
  PRIMARY KEY (recording_id, seq),
  FOREIGN KEY (recording_id) REFERENCES recordings(id)
);

CREATE INDEX idx_recordings_session ON recordings(session_id, started_at);
CREATE INDEX idx_recordings_status ON recordings(status, started_at);
```

### Settings 新增

- `recording.workspace_path`: 用户配置 workspace
- `recording.auto_enabled`: 自动录制开关（默认 true）
- `recording.max_storage_gb`: 录制最大占用（默认 10GB，超出自动清理最旧）

### Tauri commands 新增

```rust
#[tauri::command]
async fn recording_start(req: StartRecordingRequest) -> Result<RecordingId, RecorderError>;

#[tauri::command]
async fn recording_stop(recording_id: RecordingId) -> Result<RecordingResult, RecorderError>;

#[tauri::command]
async fn recording_pause(recording_id: RecordingId) -> Result<(), RecorderError>;

#[tauri::command]
async fn recording_resume(recording_id: RecordingId) -> Result<(), RecorderError>;

#[tauri::command]
async fn recording_list(limit: u32) -> Result<Vec<RecordingRecord>, RecorderError>;

#[tauri::command]
async fn recording_delete(recording_id: RecordingId) -> Result<(), RecorderError>;

#[tauri::command]
async fn recording_workspace_set(path: String) -> Result<RecordingWorkspace, RecorderError>;

#[tauri::command]
async fn recording_workspace_get() -> Result<RecordingWorkspace, RecorderError>;
```

### ffmpeg sidecar

- Tauri 资源：`apps/desktop/src-tauri/binaries/ffmpeg-{target}/`
- 跨平台二进制：`ffmpeg-x86_64-unknown-linux-gnu`、`ffmpeg-x86_64-apple-darwin`、`ffmpeg-aarch64-apple-darwin`、`ffmpeg-x86_64-pc-windows-msvc.exe`
- `scripts/setup-ffmpeg-sidecar.mjs`：CI / 首次启动下载 ffmpeg 二进制

## 风险、限制与未决问题

### 风险

- **R1**：ffmpeg sidecar 进程崩溃 → **缓解**：SIGCHLD 监听 + 标记 corrupt + 提示用户
- **R2**：录播存储 → 30 分钟 mp4 ≈ 500MB → **缓解**：max_storage_gb 默认 10GB，超出自动清理最旧
- **R3**：自动录制可能录到敏感对话 → **缓解**：本会话禁用按钮必加
- **R4**：字幕同步漂移 → **缓解**：SRT 时间戳用 B2 视频流时间戳，不用本地时钟
- **R5**：ffmpeg 二进制下载失败（首次启动）→ **缓解**：UI 提示 + 提供 manual download 链接
- **R6**：录制过程中 workspace 路径被改（用户改 settings）→ **缓解**：当前 recording 继续用旧路径，新 recording 用新路径
- **R7**：ffmpeg 不同版本的输出格式略有差异 → **缓解**：固定 ffmpeg 版本（v6.x）

### 限制

- **L1**：v1.0.26 只支持本地 file:// 分享，OSS / S3 留到 v1.1+
- **L2**：录制只支持 mp4（H264 + AAC）；不支持 webm / mov（v1.1+ 评估）
- **L3**：不支持录制直播流（C2 = v1.1+）
- **L4**：不支持视频剪辑（v1.0.26 只录不剪）
- **L5**：不支持字幕编辑（v1.0.26 字幕来自 ASR 转写，不可编辑）
- **L6**：不支持云端转码（v1.0.26 走 ffmpeg sidecar；云端转码 ToB 大客户再说）
- **L7**：录制列表只显示最近 100 条（老 recording 在文件系统中，不删除）

### 未决问题

- **Q1**：自动录制的 3 条件是否可配置（30s → 用户自定义）？**倾向** v1.0.26 硬编码 30s，v1.1+ 加配置
- **Q2**：录制失败的 corrupt mp4 是否保留供用户修复？**倾向** 保留 24 小时后自动删除
- **Q3**：ffmpeg sidecar 二进制的版权？**待查**（LGPL / GPL 二选一）
- **Q4**：录播分享是否支持加水印（防盗版）？**倾向** v1.0.26 不加水印，v1.1+ 评估
- **Q5**：录播元数据是否包含 ASR 转写（除字幕外）？**倾向** 只在字幕里（json 元数据不重复 ASR 内容）

## 验证方式

```bash
# Rust 单元测试
cargo test --package clawdao-desktop recording/videoRecorder  # 5 个合成场景
cargo test --package clawdao-desktop recording/workspace  # 跨平台路径
cargo test --package clawdao-desktop recording/srtEncoder  # SRT 时间戳
cargo test --package clawdao-desktop recording/failureRecovery  # 磁盘满 / ffmpeg 崩溃

# TS 单元测试
yarn workspace @clawdao/desktop test recordingService
yarn workspace @clawdao/desktop test autoEvaluator  # 3 条件判断

# 组件测试
yarn workspace @clawdao/desktop test RecordButton
yarn workspace @clawdao/desktop test RecordingsTab

# 集成测试
cargo test --package clawdao-desktop recording/integration  # 真实 ffmpeg 集成

# 端到端 demo（manual）
# 1. 设置 workspace 为 /tmp/recordings-test
# 2. 打开老板页，点击 "● REC"
# 3. 对话 30 秒
# 4. 点击 "■ STOP"
# 5. 检查 /tmp/recordings-test/：
#    - {id}.mp4 (H264 编码)
#    - {id}.srt (字幕)
#    - {id}.json (元数据)
# 6. 用 vlc / 系统 player 打开 mp4，应能播放
# 7. 用文本编辑器打开 srt，检查字幕时间戳正确
# 8. 用 cat 查看 json，检查元数据完整
```

### 验收清单

- [ ] `cargo test recording` 全部通过；≥ 15 个 Rust 测试
- [ ] `yarn test recording` 全部通过；≥ 10 个 TS 测试
- [ ] 端到端 demo：录制 1 分钟对话 → mp4 + srt + json 三件套
- [ ] 手动按钮 + 自动触发都工作
- [ ] 磁盘满时优雅降级（提示用户 + 停止录制）
- [ ] ffmpeg 崩溃时标记 corrupt + 提示用户
- [ ] 跨平台测试：macOS / Linux / Windows 三平台 `yarn test` + `yarn build` 通过
- [ ] `docs/extension/recording-workspace.md` 落地
- [ ] `docs/architecture/module-map.md` 增量更新（加 recordingService）
- [ ] `docs/architecture/data-flow.md` 增量更新 1 节（C3 录播时序）
- [ ] ADR-022 落地

## 回滚思路

最小回滚面：

1. **RecordingService 整体回滚**：保留代码但禁用（settings `recording.enabled = false`）；不影响 B2 主路径
2. **ffmpeg sidecar 回滚**：删除 ffmpeg 二进制 + tauri.conf.json 注册；保留 Rust 引擎代码作 deprecated
3. **schema 回滚**：DROP TABLE recordings / recording_segments（v1.0.26 不删除 v1.0.25 之前的表）
4. **Settings UI 回滚**：删除 Recording tab + WorkspacePath 配置
5. **如需完全回滚到 v1.0.25**：revert commit v1.0.26，v1.0.25 的 1419+ 测试应保持全过

## 后续待办

- v1.0.27 VRM/Live2D 清理：保留 lipSync 抽象 + 接入 C3 录播触发
- v1.1+ OSS / S3 分享（C3 录播分享从 file:// → 云端）
- v1.1+ 自动录制条件可配置（30s → 用户自定义）
- v1.1+ 云端转码（ToB 大客户）
- v1.1+ 字幕编辑（用户手动校正 ASR 错误）
- v1.1+ 视频剪辑（裁剪 / 拼接 / 滤镜）

## 引用

- 父计划：docs/plans/v1/12-digital-employee-live-platform.md §4 v1.0.26
- 关联 ADR：ADR-022（C3 录播架构，v1.0.26 落地时创建）
- 关联规范：[docs/coding-standards.md §C3](../coding-standards.md)
- 关联字典：[docs/conventions/entity-naming-dictionary.md §3.53 / §3.54](../conventions/entity-naming-dictionary.md)
- 父阶段：v1.0.25 B2 LiveAct 远程服务（v1.0.26 的视频流来源）
- CyberVerse VideoRecorder 参考：CyberVerse recording/（外部仓库 `ai/apps/CyberVerse/server/internal/recording/`，不在本仓）
- ffmpeg 命令文档：https://ffmpeg.org/documentation.html
- WebCodecs API：https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API
- SubRip SRT 格式：https://www.matroska.org/technical/subtitles.html
