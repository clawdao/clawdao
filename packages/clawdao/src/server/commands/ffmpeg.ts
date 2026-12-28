/**
 * `ffmpeg_*` / `detect_*` 命令的 **sidecar 原生实现** —— plan 076 W3。
 *
 * 4 条命令：`detect_ffmpeg` · `detect_hwaccel` · `ffmpeg_convert` · `ffmpeg_merge`。
 *
 * ## 契约逐字对齐 Rust `ffmpeg.rs`
 *
 * ⭐ `FFmpegInfo` / `HwaccelInfo` / `ConvertRequest` / `ConvertResult`
 *   **都带** `rename_all = "camelCase"` ⇒ 接口字段是驼峰。
 * ⭐ `detect_ffmpeg` 的 `path` **恒为 null**（Rust 侧没填）。
 * ⭐ `detect_hwaccel` 的候选**固定 5 个**（NVENC/AMF/QSV/VideoToolbox/VAAPI），
 *   「可用」= `ffmpeg -encoders` 的输出里**含**对应编码器名。
 * ⭐ `ffmpeg_convert` 的参数顺序与优先级：
 *   `-hide_banner -y -i <input>` → **hwaccel 优先于** videoCodec（两者都给时用 hwaccel）
 *   → audioCodec → extraArgs → outputPath。
 * ⭐ `ffmpeg_merge` 是固定的：`-i video -i audio -c:v copy -c:a aac -shortest`。
 *
 * ⚠️ 与 Rust 的**一处差别**：Rust 直接 `Command::new("ffmpeg")`（只查 PATH）；
 *   这里优先用 `findFfmpeg()`（含 `CLAWDAO_FFMPEG_PATH` 与 homebrew 路径）
 *   ⇒ 在 ffmpeg 只装了但不在 PATH 的机器上**反而更可用**。
 */

import { spawnSync } from 'child_process';

import { findFfmpeg } from '../routes/media';

/* ------------------------------------------------------------------ 类型 */

/** Rust `FFmpegInfo`（camelCase）。 */
export interface FFmpegInfo {
  available: boolean;
  version: string;
  path: string | null;
}

/** Rust `HwaccelInfo`（camelCase）。 */
export interface HwaccelInfo {
  name: string;
  available: boolean;
  encoder: string;
}

/** Rust `ConvertRequest`（camelCase）。 */
export interface ConvertRequest {
  inputPath: string;
  outputPath: string;
  videoCodec?: string | null;
  audioCodec?: string | null;
  hwaccel?: string | null;
  extraArgs?: string[] | null;
}

/** Rust `ConvertResult`（camelCase）。 */
export interface ConvertResult {
  success: boolean;
  outputPath: string;
  stdout: string;
  stderr: string;
}

/* ------------------------------------------------------------- 内部工具 */

/** 跑 ffmpeg（拿不到二进制 ⇒ 返回 null）。 */
function runFfmpeg(args: string[]): { status: number; stdout: string; stderr: string } | null {
  const bin = findFfmpeg() ?? 'ffmpeg';
  try {
    const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) return null;
    return {
      status: r.status ?? 0,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ 命令实现 */

/** `detect_ffmpeg` —— ffmpeg 能不能用、什么版本。 */
export function detectFfmpeg(): FFmpegInfo {
  const out = runFfmpeg(['-version']);
  if (!out || out.status !== 0) {
    return { available: false, version: '', path: null };
  }
  const firstLine = out.stdout.split('\n')[0] ?? '';
  // ⭐ Rust：`split_whitespace().nth(2)` ⇒ 第三段（"ffmpeg version 6.0" ⇒ "6.0"）
  const version = firstLine.split(/\s+/).filter(Boolean)[2] ?? 'unknown';
  return { available: true, version, path: null };
}

/** `detect_hwaccel` —— 5 个硬件加速的可用性。 */
export function detectHwaccel(): HwaccelInfo[] {
  const hwaccels: HwaccelInfo[] = [
    { name: 'NVENC', available: false, encoder: 'h264_nvenc' },
    { name: 'AMF', available: false, encoder: 'h264_amf' },
    { name: 'QSV', available: false, encoder: 'h264_qsv' },
    { name: 'VideoToolbox', available: false, encoder: 'h264_videotoolbox' },
    { name: 'VAAPI', available: false, encoder: 'h264_vaapi' },
  ];
  const out = runFfmpeg(['-hide_banner', '-encoders']);
  if (out) {
    for (const hw of hwaccels) {
      hw.available = out.stdout.includes(hw.encoder);
    }
  }
  return hwaccels;
}

/**
 * `ffmpeg_convert` —— 音视频转换。
 *
 * ⭐ 参数顺序照搬 Rust；**hwaccel 优先于** videoCodec。
 */
export function ffmpegConvert(args: Record<string, unknown>): ConvertResult {
  const req = (args.req ?? args) as ConvertRequest;
  const inputPath = String(req.inputPath ?? '');
  const outputPath = String(req.outputPath ?? '');

  const ffmpegArgs: string[] = ['-hide_banner', '-y', '-i', inputPath];

  const hwaccel = req.hwaccel ?? null;
  if (hwaccel) {
    const map: Record<string, string> = {
      nvenc: 'h264_nvenc',
      amf: 'h264_amf',
      qsv: 'h264_qsv',
      videotoolbox: 'h264_videotoolbox',
      vaapi: 'h264_vaapi',
    };
    const encoder = map[hwaccel];
    if (encoder) ffmpegArgs.push('-c:v', encoder);
  } else if (req.videoCodec) {
    ffmpegArgs.push('-c:v', String(req.videoCodec));
  }

  if (req.audioCodec) {
    ffmpegArgs.push('-c:a', String(req.audioCodec));
  }
  if (Array.isArray(req.extraArgs)) {
    for (const a of req.extraArgs) ffmpegArgs.push(String(a));
  }
  ffmpegArgs.push(outputPath);

  const out = runFfmpeg(ffmpegArgs);
  if (!out) {
    throw new Error('Failed to run ffmpeg: 找不到 ffmpeg 可执行文件');
  }
  return {
    success: out.status === 0,
    outputPath,
    stdout: out.stdout,
    stderr: out.stderr,
  };
}

/** `ffmpeg_merge` —— 把音频轨合并到视频（固定参数）。 */
export function ffmpegMerge(args: Record<string, unknown>): ConvertResult {
  const videoPath = String(args.videoPath ?? args.video_path ?? '');
  const audioPath = String(args.audioPath ?? args.audio_path ?? '');
  const outputPath = String(args.outputPath ?? args.output_path ?? '');

  const out = runFfmpeg([
    '-hide_banner',
    '-y',
    '-i',
    videoPath,
    '-i',
    audioPath,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-shortest',
    outputPath,
  ]);
  if (!out) {
    throw new Error('Failed to run ffmpeg: 找不到 ffmpeg 可执行文件');
  }
  return {
    success: out.status === 0,
    outputPath,
    stdout: out.stdout,
    stderr: out.stderr,
  };
}
