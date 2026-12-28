# Wav2Lip / MuseTalk 视频生成 CORS 及 IPC 问题记录

## 背景

数字人口播功能调用本地模型（Wav2Lip / MuseTalk）生成视频时，前端通过浏览器 `fetch()` 直接请求本地模型进程的 HTTP 服务（端口 40006），触发了一系列跨域和序列化问题。

## 问题 1：CORS 跨域错误

### 现象

```
Origin http://127.0.0.1:6001 is not allowed by Access-Control-Allow-Origin.
Fetch API cannot load http://127.0.0.1:40006/video_generate due to access control checks.
TypeError: Load failed
```

### 根因

前端在 `talkingHead.ts` 中使用浏览器的 `fetch()` 直接调用视频模型的 HTTP 接口。前端运行在 `http://127.0.0.1:6001`，模型进程运行在动态端口（如 `http://127.0.0.1:40006`），属于跨域请求。而模型端的 Python HTTP bridge（如 `musetalk_http_bridge.py`，在下载的模型包中）没有返回 `Access-Control-Allow-Origin` 头部。

### 修复方案

**将直接 `fetch()` 替换为走 Tauri Rust HTTP 代理（`proxy_http_request`）。**

```typescript
// ❌ 之前：浏览器直接 fetch（触发 CORS）
const response = await fetch(endpoint, { method: 'POST', body: form });

// ✅ 之后：走 Rust 后端代理（绕过浏览器 CORS）
const result = await invoke<ProxyHttpResponse>('proxy_http_request', { req });
```

Rust 后端的 `proxy_http_request` 命令（定义在 `commands/system.rs`）使用 `ureq` 库从 Rust 进程发起 HTTP 请求，彻底绕开了浏览器的同源策略。

### Rust proxy 的优势

- 从 Rust 后端进程发起请求，无 CORS 限制
- 支持 multipart/form-data 文件上传（`file_field` + `form_fields`）
- 可配置全局超时（已改为 600 秒，覆盖视频生成的长时间推理）
- 支持 `file_path` 从磁盘读取文件，避免大文件 JSON IPC 传输

### 对比其他 AIGC 服务

| 服务 | 文件 | 方式 | CORS 问题 |
|------|------|------|-----------|
| TTS | `aigc.ts` | Rust proxy | ✅ 无 |
| ASR | `modelRunner.ts` | Rust proxy | ✅ 无 |
| 视频生成 | `talkingHead.ts` | Rust proxy | ✅ 无 (已修复) |
| FunASR | `funasr_http_bridge.py` | 直接 `fetch()` | ✅ 有 CORS 头部 |

FunASR 的 Python bridge 在响应中手动设置了 `Access-Control-Allow-Origin: *`，所以直接 `fetch()` 能工作。视频模型的 Python bridge 没有这个设置，所以会失败。

---

## 问题 2：`ProxyFileField` 缺少 `data` 字段

### 现象

```
Error: invalid args `req` for command `proxy_http_request`: missing field `data`
```

### 根因

Rust 端的 `ProxyFileField` 结构体定义了 `data: Vec<u8>`（必填字段），但前端的 `invoke` 调用只传了 `filePath`，没有传 `data`。

### 修复方案

**将 `data` 改成 `Option<Vec<u8>>`，并增加 `#[serde(default)]`。**

```rust
pub struct ProxyFileField {
    pub field_name: String,
    pub file_name: String,
    pub content_type: String,
    pub file_path: Option<String>,  // 优先从磁盘读取
    #[serde(default)]
    pub data: Option<Vec<u8>>,      // 回退到内联数据
}
```

同时修改 Rust 侧的数据获取逻辑：

```rust
let file_data = if let Some(ref path) = file.file_path {
    std::fs::read(path).map_err(|e| format!("读取文件失败: {}", e))?
} else if let Some(data) = file.data {
    data
} else {
    return Err("需要提供 filePath 或 data".to_string());
};
```

### 说明

之所以要支持 `file_path` 而不是全部用 `data`，是因为 Tauri IPC 序列化为 JSON 时，`Vec<u8>` 会被编码为数字数组。一张 2MB 的 PNG 图片会产生 ~6MB 的 JSON 负载（每个 byte 变成 1-3 个数字+逗号），序列化/反序列化开销很大。通过 `file_path` 让 Rust 直接读磁盘，既高效又简洁。

---

## 问题 3：`ffmpeg_convert` 键名大小写不匹配

### 现象

```
Error: invalid args `req` for command `ffmpeg_convert`: missing field `inputPath`
```

### 根因

Rust 端 `ConvertRequest` 使用了 `#[serde(rename_all = "camelCase")]`，即期望 JSON 键名为 `inputPath`、`outputPath` 等 camelCase 格式。但 `ffmpeg.ts` 的原始代码手动转成了 snake_case 键名：

```typescript
// ❌ 手动转换（与 Rust serde rename 冲突）
invoke('ffmpeg_convert', {
  req: {
    input_path: req.inputPath,   // Rust 期望的是 inputPath
    output_path: req.outputPath,
    // ...
  },
});
```

### 修复方案

**直接传递对象，不做多余转换。**

```typescript
// ✅ Rust serde 已处理 camelCase，前端直接传递即可
invoke('ffmpeg_convert', { req });
```

TypeScript 侧的 `ConvertRequest` 接口本身就是 camelCase 命名（`inputPath`、`outputPath`……），与 Rust 的 `#[serde(rename_all = "camelCase")]` 完全匹配。

---

## 经验教训与最佳实践

### 1. CORS 策略选择

在 Tauri 应用中，调用本地服务有以下三种 CORS 策略：

| 策略 | 适用场景 | 优点 | 缺点 |
|------|---------|------|------|
| **Tauri Rust proxy** | 通用，推荐 | 无 CORS 限制，可处理超时和二进制 | 通过 IPC 有序列化开销 |
| **CORS 头部** | 能控制的后端脚本 | 简单，前端无需修改 | 需要每个端点手动设置 |
| **直接 `fetch()`** | 不推荐（除非有 CORS） | 原生浏览器 API | 受同源策略限制 |

**建议：所有本地模型 HTTP 调用优先走 Rust proxy。**

### 2. IPC 二进制数据传输

Tauri v2 的 `invoke` 使用 JSON 序列化传递参数。对于大文件：

- **❌ 不推荐：** 前端读取文件后通过 `Uint8Array` / `number[]` 传入 IPC
- **✅ 推荐：** 传文件路径，让 Rust 端直接读取

参见 `ProxyFileField.file_path` 的设计模式。

### 3. serde 命名规范

当 Rust 结构体使用 `#[serde(rename_all = "camelCase")]` 时：

- TypeScript 端传 camelCase 键名
- Rust 端保持 snake_case 字段名
- **不要在前端手动做大小写转换**——那会与 serde rename 冲突

### 4. 超时配置

视频生成（Wav2Lip / MuseTalk）的推理耗时较长：

- 草稿模式（draft）：~30 秒
- 普通模式（normal）：~1-2 分钟
- 高质量模式（high）：~3-5 分钟

`proxy_http_request` 的 `ureq` 全局超时建议设为 **600 秒**（10 分钟），预留足够余量。

### 5. 端口分配

模型服务端口由 `PortAllocator` 动态分配（从 40000 开始递增）。前端不应硬编码端口，必须通过 `modelRunner.status(modelId)` 获取实时分配的端口号。

---

## 涉及的文件

| 文件 | 作用 | 修改内容 |
|------|------|---------|
| `packages/web/src/services/talkingHead.ts` | 视频生成 API 调用 | `fetch()` → `invoke('proxy_http_request')` |
| `packages/web/src/services/ffmpeg.ts` | FFmpeg 转换 API 调用 | 移除手动 snake_case 转换 |
| `apps/desktop/src-tauri/src/commands/system.rs` | Rust HTTP 代理 | 超时 300s→600s；`data` 改为 `Option`；新增 `file_path` |
| `apps/desktop/src-tauri/scripts/funasr_http_bridge.py` | FunASR HTTP bridge（参考） | 展示了正确的 CORS 头部设置方式 |

---

## LatentSync 模型分析

### 现状

LatentSync 在代码中仅有 `VideoGenPanel.tsx` 的描述文字提及，**没有实际的集成代码**（无后端 HTTP bridge、无前端 model type 枚举值）。

### 是否同样存在 Wav2Lip 的 3 个问题

| 问题 | LatentSync 状态 | 说明 |
|------|----------------|------|
| ① CORS 跨域 | ✅ 不适用 | `talkingHead.ts` 已全部改为 Rust proxy，后续新模型自动受益 |
| ② `ProxyFileField` 缺少 `data` | ✅ 不适用 | 已改用 `filePath` 从磁盘读取 |
| ③ `ffmpeg_convert` 键名不匹配 | ✅ 不适用 | 已移除手动 snake_case 转换 |

### 实际发现的问题及修复

**问题：`AIGCPanel/index.tsx` 中桥接脚本分配写死为 `wav2lip`/`musetalk` 二选一**

```typescript
// ❌ 之前：所有非 wav2lip 的 videoGen 模型都会被错配为 musetalk
const bridgeScript = pkg.name?.toLowerCase().includes('wav2lip')
  ? 'wav2lip_http_bridge.py'
  : 'musetalk_http_bridge.py';

// ✅ 之后：使用可扩展的映射表
const MODEL_BRIDGE_MAP: Record<string, string> = {
  wav2lip: 'wav2lip_http_bridge.py',
  musetalk: 'musetalk_http_bridge.py',
  latentsync: 'latentsync_http_bridge.py',
  flashhead: 'flashhead_http_bridge.py',
  heygem: 'heygem_http_bridge.py',
};
```

### 已完成的修复

| 文件 | 修改 |
|------|------|
| `packages/web/src/components/AIGCPanel/index.tsx` | 桥接脚本分配改用 `MODEL_BRIDGE_MAP`，新增 `latentsync`/`flashhead`/`heygem` 映射 |
| `packages/web/src/services/talkingHead.ts` | `VideoModelType` 联合类型新增 `'latentsync'` |
| `packages/web/src/components/AIGCPanel/TalkingHeadStudio.tsx` | 质量选项增加 `modelType` 字段，模型映射从硬编码改为查表 |
| `apps/desktop/src-tauri/src/aigc/easy_server.rs` | 已有通用逻辑（config.json 修复、HTTP bridge 自动检测）已覆盖所有模型 |

### 后续集成 LatentSync 需做的事情

1. 创建 `latentsync_http_bridge.py` Python HTTP bridge（参考 FunASR 或 MuseTalk 模式）
2. 在 `TalkingHeadStudio.tsx` 的质量选项中添加 LatentSync 条目（可对应 `normal` 或新增 `preview` 档次）
3. 模型包 `config.json` 中需含 `"functions": ["videoGen"]`，以便自动注册到 `modelRunner`

---

## CUDA 兼容性检测

### 背景

LatentSync 等视频模型深度依赖 NVIDIA CUDA（`device="cuda"`、`CUDAExecutionProvider` 等），在 Apple Silicon Mac (MPS) 上无法运行推理，即使 `easyServer` 启动成功。

### 自动兼容性检测机制

系统在以下两个层面对 CUDA 依赖进行检测：

**Rust 后端（`commands/gpu.rs`）**：
- `check_cuda_available`：通过模型 Python 环境运行 `torch.cuda.is_available()`，结果会话级缓存
- `check_model_compatibility`：综合 CUDA 可用性 + 模型 GPU 需求，给出兼容性结论

**前端展示**：
- `AIGCPanel/index.tsx` 模型卡片 → 显示 "⚠️ 不兼容" 徽标，启动按钮灰化
- `TalkingHeadStudio.tsx` 模型状态区 → 显示 "⚠️ 不兼容" 标签

### GPU 需求判断逻辑

前端通过以下启发式判断模型是否需要 GPU：
1. `config.settings` 是否包含 `name === 'gpu'` 或 `type === 'gpuSelector'` 的设置
2. `config.deviceDescription` 是否包含 "GPU"（不区分大小写）

满足任一条件 + CUDA 不可用 = "不兼容"

### Apple Silicon Mac 用户提示

使用 LatentSync 等需要 CUDA 的模型时，会在界面中显示 "不兼容" 提示。如需在 Mac 上使用，需要通过 HTTP bridge 方式运行，这需要额外的模型适配工作。
