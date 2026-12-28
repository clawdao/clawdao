import { invoke } from './tauri';

export interface FFmpegInfo {
  available: boolean;
  version: string;
  path: string | null;
}

export interface HwaccelInfo {
  name: string;
  available: boolean;
  encoder: string;
}

export interface ConvertRequest {
  inputPath: string;
  outputPath: string;
  videoCodec?: string;
  audioCodec?: string;
  hwaccel?: string;
  extraArgs?: string[];
}

export interface ConvertResult {
  success: boolean;
  outputPath: string;
  stdout: string;
  stderr: string;
}

/**
 * 检测 FFmpeg 是否可用
 */
export async function detectFFmpeg(): Promise<FFmpegInfo> {
  return invoke<FFmpegInfo>('detect_ffmpeg');
}

/**
 * 检测可用的硬件加速编码器
 */
export async function detectHwaccel(): Promise<HwaccelInfo[]> {
  return invoke<HwaccelInfo[]>('detect_hwaccel');
}

/**
 * 音视频格式转换
 */
export async function ffmpegConvert(req: ConvertRequest): Promise<ConvertResult> {
  return invoke<ConvertResult>('ffmpeg_convert', { req });
}

/**
 * 音视频合并（将音频合并到视频）
 */
export async function ffmpegMerge(
  videoPath: string,
  audioPath: string,
  outputPath: string
): Promise<ConvertResult> {
  return invoke<ConvertResult>('ffmpeg_merge', {
    videoPath,
    audioPath,
    outputPath,
  });
}

/**
 * 解析 FFmpeg stderr 中的进度信息
 * 返回进度百分比（0-100）
 */
export function parseFFmpegProgress(stderr: string, durationSeconds?: number): number {
  if (!durationSeconds || durationSeconds <= 0) return 0;

  const timeMatch = stderr.match(/time=(\d+):(\d+):(\d+\.\d+)/);
  if (!timeMatch) return 0;

  const hours = parseInt(timeMatch[1], 10);
  const minutes = parseInt(timeMatch[2], 10);
  const seconds = parseFloat(timeMatch[3]);
  const currentTime = hours * 3600 + minutes * 60 + seconds;

  return Math.min(100, Math.round((currentTime / durationSeconds) * 100));
}

/**
 * Extract the first frame from a video file as a PNG screenshot.
 *
 * Uses ffmpeg to seek to the first keyframe and output a single frame.
 * The output is saved to the app's videos directory with a unique name.
 *
 * @param videoPath - Path to the video file
 * @returns Path to the extracted PNG frame
 */
export async function ffmpegScreenshot(videoPath: string): Promise<string> {
  const { getVideosDir } = await import('./workspace');
  const { join } = await import('@tauri-apps/api/path');
  const videosDir = await getVideosDir();
  const stamp = Date.now();
  const seed = Math.random().toString(36).slice(2, 7);
  const outputPath = await join(videosDir, `frame-${stamp}-${seed}.png`);
  const result = await invoke<ConvertResult>('ffmpeg_convert', {
    req: {
      inputPath: videoPath,
      outputPath,
      extraArgs: ['-vframes', '1', '-f', 'image2'],
    },
  });
  if (!result.success) {
    throw new Error(`FFmpeg screenshot failed: ${result.stderr?.slice(0, 200)}`);
  }
  return outputPath;
}
