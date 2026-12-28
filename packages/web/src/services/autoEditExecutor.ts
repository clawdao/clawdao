/**
 * AutoEdit Executor — 自动剪辑执行器
 *
 * 基于 Audio 源的 ASR 语音识别 + 字幕生成 + 封面提取 + 元数据增强。
 *
 * 核心逻辑：
 * 1. 如果是视频文件，先用 ffmpeg 提取音频
 * 2. 找到可用的 ASR 模型，运行语音识别
 * 3. 从 ASR 结果构建字幕段（含时间轴）
 * 4. 用 ffmpeg 从视频中提取封面帧
 * 5. 从转写文本自动生成标题/描述/标签
 * 6. 每个步骤独立容错，失败时优雅降级 + onProgress 报告
 *
 * 参考项目（NarratoAI / MoneyPrinterTurbo）：
 * - Whisper ASR（faster_whisper）做语音转文字
 * - ffmpeg 做音视频分离、帧提取
 * - SRT 格式做字幕输出
 * - 编辑距离校正辅助字幕修正
 *
 * ClawDao 集成点：
 * - asrExecutor.ts → 统一的 ASR 执行入口
 * - ffmpeg.ts → 音频提取 + 封面帧截取
 * - subtitle/postProcessor.ts → 字幕标点修复
 * - llm/catalog / store → ASR 模型解析
 */

import { store } from '../store';
import { ffmpegConvert, ffmpegScreenshot, type ConvertRequest } from './ffmpeg';
import { invoke } from './tauri';
import { processSubtitle, type SubtitleSegment as ProcessedSubtitleSegment } from './subtitle/postProcessor';
import { getVideosDir } from './workspace';

// ── Types ──

export interface AutoEditExecutionInput {
  /** 指定使用的 STT 模型条目 ID，为空时自动查找 */
  selectedSttEntryId?: string;
  /** 源文件路径（视频或音频） */
  sourcePath?: string;
  skillDescription?: string;
  /** 剪辑策略 */
  draftMode?: 'short' | 'standard' | 'platform';
  /** 字幕输出格式 */
  subtitleFormat?: 'burn' | 'srt' | 'both';
  /** 语言 */
  language?: string;
  /** 每行最大字符数 */
  maxChars?: number;
  /** 启用的生成项 */
  enabledItems?: string[];
  /** 当前标题 */
  currentTitle?: string;
  /** 当前描述 */
  currentDescription?: string;
  /** 当前标签 */
  currentTags?: string;
  /** 封面路径 */
  coverPath?: string;
  /** 宽高比 */
  aspectRatio?: string;
  /** 字幕样式 */
  subtitleStyle?: string;
  /** 目标时长 */
  durationTarget?: string;
  /** BGM 风格 */
  bgmStyle?: string;
  /** BGM 路径 */
  bgmPath?: string;
  /** BGM 混音配置 */
  bgmMixConfig?: Record<string, unknown>;
}

export interface BgmMixConfig {
  bgmPath?: string;
  bgmVolume?: number;
  mainVolume?: number;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  mixStartTime?: number;
  mixEndTime?: number;
  loopUntilEnd?: boolean;
}

export type AutoEditDraftMode = 'short' | 'standard' | 'platform';
export type AutoEditSubtitleFormat = 'burn' | 'srt' | 'both';

export interface AutoEditExecutionOutput {
  /** 烧录字幕后的新视频路径 */
  editedVideoPath?: string;
  /** 生成的标题 */
  title: string;
  /** 生成的描述 */
  description: string;
  /** 生成的标签列表 */
  tags: string[];
  /** 封面图片路径 */
  coverPath?: string;
  /** 视频路径 */
  videoPath?: string;
  /** 字幕段（带时间轴） */
  subtitles: Array<{
    start: string;
    end: string;
    text: string;
  }>;
  /** 完整转写文本 */
  transcript?: string;
  /** ASR 原始段 */
  asrSegments?: Array<{
    start: number;
    end: number;
    text: string;
  }>;
  /**
   * ASR 执行状态 — 用于执行摘要显示。
   * 避免仅靠 transcript 的有无推测状态导致的误导性消息。
   */
  asrStatus: 'skipped' | 'no-model' | 'running' | 'completed' | 'failed';
  /** ASR 详细消息（错误原因或状态说明） */
  asrMessage: string;
  /** 宽高比 */
  aspectRatio?: string;
  /** 字幕样式 */
  subtitleStyle?: string;
  /** 目标时长（秒） */
  durationTarget?: string;
  /** BGM 风格 */
  bgmStyle?: string;
  /** BGM 路径 */
  bgmPath?: string;
  /** BGM 混音配置 */
  bgmMixConfig?: BgmMixConfig;
}

export interface AutoEditExecutionOptions {
  /** 是否跳过 ASR（测试用） */
  skipAsr?: boolean;
  /** 预注入的 ASR 结果（测试用） */
  mockAsrResult?: { text: string; segments: Array<{ start: number; end: number; text: string }> };
  /** 进度回调 */
  onProgress?: (progress: number, message: string) => void;
  /** 最小执行时长（ms），默认 2000；测试环境设置为 0 可加速 */
  minExecutionMs?: number;
}

// ── Constants ──

const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'wma']);

const MODE_LABELS: Record<string, string> = {
  short: '短视频优先',
  standard: '标准口播',
  platform: '平台适配',
};

/**
 * 最小执行时长（毫秒）。
 * 确保 UI 层有足够时间渲染进度变更，避免「点击后闪一下」的体验。
 * 参考 Pixelle-Video 的做法：每个 pipeline 阶段都有显式的进度事件上报。
 */
const MIN_EXECUTION_MS = 2000;

// ── Helpers ──

function getExtension(path: string): string {
  const parts = path.split('.');
  return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
}

function isVideoFile(ext: string): boolean {
  return VIDEO_EXTENSIONS.has(ext);
}

function isAudioFile(ext: string): boolean {
  return AUDIO_EXTENSIONS.has(ext);
}

/**
 * 将秒级时间戳格式化为 SRT 时间字符串 (HH:MM:SS,mmm)
 */
function formatSrtTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

/**
 * 将 ASR 段转换为带时间轴的字幕快照。
 * 应用后处理：标点修复、行长度限制。
 */
function buildSubtitleSegments(
  asrSegments: Array<{ start: number; end: number; text: string }>,
  maxChars: number,
): Array<{ start: string; end: string; text: string }> {
  if (!asrSegments || asrSegments.length === 0) {
    return [];
  }

  // 用后处理器添加标点
  const processed: ProcessedSubtitleSegment[] = processSubtitle(
    asrSegments.map((seg) => ({
      start: Math.round(seg.start * 1000),
      end: Math.round(seg.end * 1000),
      text: seg.text.trim(),
    })),
    { autoPunctuation: true, sentencePauseMs: 800, commaPauseMs: 250 },
  );

  return processed.map((seg) => {
    let text = seg.text;
    // 限制每行字数
    const lineLimit = Math.max(8, maxChars) * 2;
    if (text.length > lineLimit) {
      text = text.slice(0, lineLimit - 3) + '...';
    }

    return {
      start: formatSrtTime(seg.start / 1000),
      end: formatSrtTime(seg.end / 1000),
      text,
    };
  });
}

/**
 * 从 ASR 转写文本自动生成标题/描述/标签。
 * 使用启发式方法：取前几句做标题和描述，提取关键词做标签。
 *
 * 当未配置 STT 模型（transcript 为空）时，generateMetadata 利用文件名
 * 通过 autoGenerateXXX 生成新鲜元数据，确保用户每次点击「生成」都能看到
 * 可见的变化，避免「没响应」的感知问题。
 */
function generateMetadataFromTranscript(
  transcript: string,
  mode: string,
  currentTitle?: string,
  currentDescription?: string,
  currentTags?: string,
  sourcePath?: string,
): { title: string; description: string; tags: string[] } {
  const title = currentTitle?.trim() || autoGenerateTitle(transcript, mode, sourcePath);
  const description = currentDescription?.trim() || autoGenerateDescription(transcript, mode);
  const tags = parseTags(currentTags) || autoGenerateTags(transcript, mode);
  return { title, description, tags };
}

/**
 * 从 transcript 或文件名中提取标题。
 * 参考 MoneyPrinterTurbo 的做法：优先用转录文本的第一句，
 * 无转录时从文件名或默认值生成，避免「没反应」。
 */
function autoGenerateTitle(transcript: string, _mode: string, sourcePath?: string): string {
  const clean = transcript.trim();
  if (clean) {
    const sentenceEnd = clean.search(/[。！？.!?]/);
    if (sentenceEnd > 0) {
      const title = clean.slice(0, sentenceEnd + 1);
      return title.length <= 30 ? title : title.slice(0, 27) + '...';
    }
    return clean.length <= 30 ? clean : clean.slice(0, 27) + '...';
  }

  // No transcript — try filename or default
  if (sourcePath) {
    const name = sourcePath.split('/').pop()?.replace(/\.[^.]+$/, '') || '';
    if (name) return name.length <= 30 ? name : name.slice(0, 27) + '...';
  }
  return 'AI 自动剪辑视频';
}

function autoGenerateDescription(transcript: string, _mode: string): string {
  const clean = transcript.trim();
  if (!clean) return '自动识别内容重点，生成字幕、标题、标签与封面建议。';

  let sentences: string[] = [];
  const cjkSentences = clean.split(/[。！？]/);
  if (cjkSentences.length >= 2) {
    sentences = cjkSentences.slice(0, 2).map((s) => s.trim() + '。');
  } else {
    const enSentences = clean.split(/[.!?]/);
    if (enSentences.length >= 2) {
      sentences = enSentences.slice(0, 2).map((s) => s.trim() + '.');
    } else {
      return clean.length <= 100 ? clean : clean.slice(0, 97) + '...';
    }
  }

  const desc = sentences.join(' ');
  return desc.length <= 150 ? desc : desc.slice(0, 147) + '...';
}

function autoGenerateTags(transcript: string, mode: string): string[] {
  const tags = new Set<string>();
  tags.add('AI剪辑');

  if (mode === 'short') tags.add('短视频');
  else if (mode === 'platform') tags.add('多平台发布');
  else tags.add('口播视频');

  if (transcript) {
    const cjkWords = transcript.match(/[\u4e00-\u9fff]{2,4}/g);
    if (cjkWords) {
      const freq = new Map<string, number>();
      for (const word of cjkWords) {
        freq.set(word, (freq.get(word) || 0) + 1);
      }
      const sorted = [...freq.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([word]) => word);
      for (const word of sorted) tags.add(word);
    }

    const enWords = transcript.match(/\b[A-Za-z]{3,}\b/g);
    if (enWords) {
      const freq = new Map<string, number>();
      const stopWords = new Set(['the', 'and', 'for', 'are', 'you', 'this', 'that', 'with', 'was', 'but', 'not']);
      for (const word of enWords) {
        const lower = word.toLowerCase();
        if (!stopWords.has(lower)) freq.set(lower, (freq.get(lower) || 0) + 1);
      }
      for (const [word] of [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2)) {
        tags.add(word);
      }
    }
  }

  return [...tags].slice(0, 8);
}

function parseTags(tagsStr?: string): string[] | null {
  if (!tagsStr?.trim()) return null;
  const tags = tagsStr.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean).slice(0, 8);
  return tags.length > 0 ? tags : null;
}

function resolveSourceType(ext: string): 'video' | 'audio' | 'unknown' {
  if (isVideoFile(ext)) return 'video';
  if (isAudioFile(ext)) return 'audio';
  return 'unknown';
}

/**
 * 从 store 查找可用的 ASR 模型条目及其运行端口。
 *
 * 参考 MoneyPrinterTurbo 的 whisper 模型管理方式：先定位模型条目，
 * 再从 aigc.instances / model.activePorts 中查找对应的运行端口。
 * 端口是 local 模型调用 runAsrExecution（proxy_http_request）的必需参数。
 */
function findAsrModel(selectedEntryId?: string): { entry: Record<string, unknown>; port: number } | null {
  try {
    const state = store.getState();
    const entries: Array<Record<string, unknown>> = state.model?.entries || [];
    const activeModelIds: Record<string, string | null> = state.model?.activeModelIds || {};

    // Resolve target entry id: priority = selected → active STT → first matching STT
    let targetId: string | undefined;

    if (selectedEntryId) {
      targetId = selectedEntryId;
    } else {
      const activeSttId = activeModelIds['stt'];
      if (activeSttId) {
        targetId = activeSttId;
      } else {
        const firstStt = entries.find(
          (e) => (e.type === 'stt' || (Array.isArray(e.capabilities) && e.capabilities.includes('speech-recognition')))
            && e.enabled !== false,
        );
        if (firstStt) targetId = firstStt.id as string;
      }
    }

    if (!targetId) return null;

    const entry = entries.find((e) => e.id === targetId && e.enabled !== false);
    if (!entry) return null;

    // ── 解析运行时端口 ──
    // 参考 aigcSlice 的 instances 结构：每个运行中的实例有 { id, pid, port, status }
    // local 模型需要端口才能通过 proxy_http_request 调用 ASR API。
    // 兼容两种存储位置：state.aigc.instances（旧） / state.model.instances（新迁移中）
    let port = 0;
    try {
      const aigcInstances: Array<Record<string, unknown>> = (state as any).aigc?.instances || [];
      const modelInstances: Array<Record<string, unknown>> = (state as any).model?.instances || [];
      const allInstances = [...aigcInstances, ...modelInstances];
      const instance = allInstances.find(
        (inst) => inst.id === targetId && ((inst as any).status === 'running' || (inst as any).status === 'ready'),
      );
      if (instance && (instance as any).port) {
        port = Number((instance as any).port);
      }
    } catch {
      // Non-critical: port stays 0, local model will skip with "未启动" message
    }

    return { entry, port };
  } catch {
    return null;
  }
}

/**
 * 短暂等待（让 UI 层有时间渲染进度变更）
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Main execution ──

/**
 * 使用 ffmpeg 将字幕烧录到视频中。
 * 生成临时 SRT 文件 → ffmpeg subtitles filter → 输出新视频。
 */
async function burnSubtitlesToVideo(
  videoPath: string,
  srtContent: string,
): Promise<string | null> {
  try {
    const videosDir = await getVideosDir();
    const stamp = Date.now();
    const seed = Math.random().toString(36).slice(2, 7);
    // Write temp SRT file via Tauri (root + relative path)
    const srtName = "subtitle-" + stamp + "-" + seed + ".srt";
    // ⚠️ Tauri command expects { root, path, content } — NOT { path, contents }
    await invoke("write_text_file", { root: videosDir, path: srtName, content: srtContent });
    // Construct full paths for ffmpeg
    const { join } = await import("@tauri-apps/api/path");
    const srtPath = await join(videosDir, srtName);
    const outName = "edited-" + stamp + "-" + seed + ".mp4";
    const outputPath = await join(videosDir, outName);
    // Run ffmpeg with subtitles filter
    const result = await ffmpegConvert({
      inputPath: videoPath,
      outputPath,
      extraArgs: ["-vf", "subtitles=" + srtPath, "-c:a", "copy", "-y"],
    });
    if (result.success) return outputPath;
    console.warn("[AutoEdit] Subtitle burn-in failed:", result.stderr?.slice(0, 200));
    return null;
  } catch (err) {
    console.warn("[AutoEdit] Subtitle burn-in error:", err);
    return null;
  }
}

export async function runAutoEditExecution(
  input: AutoEditExecutionInput,
  options?: AutoEditExecutionOptions,
): Promise<AutoEditExecutionOutput> {
  const startTime = Date.now();

  const {
    sourcePath = '',
    draftMode = 'short',
    subtitleFormat = 'both',
    language = 'zh-CN',
    maxChars = 18,
    currentTitle,
    currentDescription,
    currentTags,
    selectedSttEntryId,
  } = input;

  const onProgress = options?.onProgress || (() => {});
  const ext = getExtension(sourcePath);
  const sourceType = resolveSourceType(ext);

  onProgress(1, '准备分析素材...');
  await delay(400);

  // ── Phase 1: ASR (speech-to-text) ──
  let asrSegments: Array<{ start: number; end: number; text: string }> = [];
  let transcript = '';
  let asrSucceeded = false;
  let subtitleSegments: Array<{ start: string; end: string; text: string }> = [];
  // ASR 状态追踪 — 每个路径都设置明确的 status + message，避免「未运行」的误导消息
  let asrStatus: 'skipped' | 'no-model' | 'running' | 'completed' | 'failed' = 'skipped';
  let asrMessage = '';

  if (options?.mockAsrResult) {
    // Test mode: use injected ASR result
    onProgress(25, '处理测试 ASR 结果...');
    asrSegments = options.mockAsrResult.segments;
    transcript = options.mockAsrResult.text;
    asrSucceeded = transcript.length > 0;
    asrStatus = asrSucceeded ? 'completed' : 'failed';
    asrMessage = asrSucceeded ? `测试 ASR 完成 (${transcript.length}字)` : '测试 ASR 未返回有效文本';
  } else if (options?.skipAsr) {
    asrStatus = 'skipped';
    asrMessage = '已跳过（测试/调试模式）';
  } else if (!sourcePath) {
    asrStatus = 'skipped';
    asrMessage = '未选择素材文件';
  } else if (sourceType === 'unknown') {
    asrStatus = 'skipped';
    asrMessage = `不支持的文件格式（.${ext}）`;
  } else {
    // 有 sourcePath 且类型为 audio/video — 进入 ASR 流程
    asrStatus = 'running';
    try {
      const asrModel = findAsrModel(selectedSttEntryId);
      if (asrModel) {
        onProgress(10, '正在提取音频...');
        await delay(400);

        // For video, extract audio first
        const audioSource = sourceType === 'video'
          ? await extractAudioFromVideo(sourcePath)
          : sourcePath;

        if (audioSource) {
          onProgress(20, '正在读取音频文件...');
          await delay(400);

          const audioData = await readFileAsBytes(audioSource);
          if (audioData) {
            onProgress(30, '正在运行语音识别...');
            await delay(400);

            const { runAsrExecution } = await import('./asrExecutor');
            const result = await runAsrExecution({
              selectedEntry: asrModel.entry as any,
              audioFile: audioData,
              audioFileName: `audio.${ext}`,
              language,
              instancePort: asrModel.port || undefined,
            });

            transcript = result.text || '';
            asrSegments = (result.segments || []).map((seg) => ({
              start: seg.start,
              end: seg.end,
              text: seg.text,
            }));
            asrSucceeded = transcript.length > 0;

            if (asrSucceeded) {
              asrStatus = 'completed';
              asrMessage = `语音识别完成 (${transcript.length}字)`;
              onProgress(50, asrMessage);
            } else {
              asrStatus = 'failed';
              asrMessage = 'ASR 返回了空文本（检查音频是否包含有效语音）';
              onProgress(45, asrMessage);
            }
          } else {
            asrStatus = 'failed';
            asrMessage = `无法读取音频文件 (${audioSource})`;
            onProgress(25, asrMessage);
          }
        } else {
          asrStatus = 'failed';
          asrMessage = 'ffmpeg 音频提取失败 — 检查 ffmpeg 是否已安装';
          onProgress(15, asrMessage);
        }
      } else {
        asrStatus = 'no-model';
        asrMessage = '未找到可用/启用的 STT 模型';
        // 尝试给出具体原因提示
        const state = store.getState();
        const entries = (state as any).model?.entries || [];
        const sttEntries = entries.filter(
          (e: any) => e.type === 'stt' || (Array.isArray(e.capabilities) && e.capabilities.includes('speech-recognition')),
        );
        if (sttEntries.length > 0) {
          const disabled = sttEntries.filter((e: any) => e.enabled === false);
          if (disabled.length > 0) {
            asrMessage = `STT 模型存在但已禁用: ${disabled.map((e: any) => e.name || e.id).join(', ')}`;
          } else {
            asrMessage = `STT 模型 (${sttEntries.length}个) 已配置但匹配失败，请检查 activeModelIds 或手动选择模型`;
          }
        }
        onProgress(10, asrMessage);
        await delay(200);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '语音识别失败';
      console.warn('[AutoEdit] ASR step failed:', msg);
      asrStatus = 'failed';
      asrMessage = msg;
      onProgress(30, '语音识别出错: ' + msg);
    }
  }

  // ── Phase 2: Build subtitle segments ──
  if (asrSucceeded && asrSegments.length > 0) {
    onProgress(60, '正在构建字幕段...');
    subtitleSegments = buildSubtitleSegments(asrSegments, maxChars);
    onProgress(65, `字幕构建完成，共 ${subtitleSegments.length} 段`);
  } else if (asrSucceeded && transcript) {
    onProgress(60, 'ASR 未返回时间戳，按句号近似切分字幕...');
    const sentences = transcript.split(/[。！？.!?\n]+/).filter(Boolean);
    const totalDuration = asrSegments.length > 0
      ? asrSegments[asrSegments.length - 1].end
      : Math.max(2, sentences.length * 3);
    const step = totalDuration / Math.max(1, sentences.length);

    subtitleSegments = sentences.map((sentence, i) => {
      const text = sentence.trim();
      return {
        start: formatSrtTime(i * step),
        end: formatSrtTime((i + 1) * step),
        text: text.length > maxChars * 2 ? text.slice(0, maxChars * 2 - 3) + '...' : text,
      };
    });
  }

  // ── Phase 3: Cover extraction ──
  let coverPath = input.coverPath;
  if (!coverPath && sourceType === 'video' && sourcePath) {
    onProgress(70, '正在提取封面帧...');
    await delay(400);
    try {
      coverPath = await ffmpegScreenshot(sourcePath);
      if (coverPath) {
        onProgress(75, '封面帧提取完成');
      }
    } catch (err) {
      console.warn('[AutoEdit] Cover extraction failed:', err);
      onProgress(72, '封面帧提取失败（ffmpeg 可能未安装）');
    }
  }


  // ── Phase 3.5: Subtitle burn-in ──
  let editedVideoPath: string | undefined;
  const burnEnabled = subtitleFormat === 'burn' || subtitleFormat === 'both';
  if (burnEnabled && sourceType === 'video' && sourcePath) {
    let srtContent: string;
    if (subtitleSegments.length > 0) {
      // Real subtitles from ASR
      srtContent = generateSrtContent(subtitleSegments);
    } else {
      // No ASR - generate placeholder subtitles from filename
      const name = sourcePath.split('/').pop() || '视频';
      const placeholder: Array<{ start: string; end: string; text: string }> = [
        { start: '00:00:00,000', end: '00:00:05,000', text: name },
        { start: '00:00:05,000', end: '00:00:10,000', text: '语音识别待配置，请在设置中添加 STT 模型' },
      ];
      srtContent = generateSrtContent(placeholder);
    }
    onProgress(78, '正在烧录字幕到视频...');
    await delay(400);
    try {
      const burnedPath = await burnSubtitlesToVideo(sourcePath, srtContent);
      if (burnedPath) {
        editedVideoPath = burnedPath;
        onProgress(82, '字幕烧录完成');
      } else {
        onProgress(80, '字幕烧录失败（ffmpeg 可能不支持 subtitles filter）');
      }
    } catch (err) {
      console.warn('[AutoEdit] Subtitle burn-in failed:', err);
      onProgress(80, '字幕烧录失败');
    }
  }
  // ── Phase 4: Metadata generation ──
  //
  // 关键设计（参考 MoneyPrinterTurbo / NarratoAI 的做法）：
  // ASR 转录文本是元数据生成的核心素材。当 ASR 成功时优先使用转录文本；
  // 当 ASR 不可用时（未配置模型或模型未启动），从文件名或默认值生成，
  // 避免「点击后页面无变化」的感知问题。
  onProgress(85, '正在生成标题/描述/标签...');
  const metadataTranscript = transcript || '';
  const { title, description, tags } = generateMetadataFromTranscript(
    metadataTranscript,
    draftMode,
    currentTitle,        // 始终优先保留用户手动填写的内容
    currentDescription,  // （如果是空字符串，则尝试 autoGenerateXXX）
    currentTags,
    sourcePath,          // 无 ASR / 无用户输入时从文件名提取标题
  );

  onProgress(95, '正在整理输出...');
  await delay(400);

  // 最小执行时长保证：让 UI 层有时间渲染进度变更
  const minMs = options?.minExecutionMs ?? MIN_EXECUTION_MS;
  const elapsed = Date.now() - startTime;
  if (elapsed < minMs) {
    await delay(minMs - elapsed);
  }

  onProgress(99, '自动剪辑完成');

  return {
    title,
    description,
    tags,
    coverPath: coverPath || undefined,
    videoPath: editedVideoPath || sourcePath || undefined,
    editedVideoPath,
    subtitles: subtitleSegments,
    transcript: transcript || undefined,
    asrSegments: asrSegments.length > 0 ? asrSegments : undefined,
    asrStatus,
    asrMessage,
    aspectRatio: input.aspectRatio,
    subtitleStyle: input.subtitleStyle,
    durationTarget: input.durationTarget,
    bgmStyle: input.bgmStyle,
    bgmPath: input.bgmPath,
    bgmMixConfig: input.bgmMixConfig as BgmMixConfig | undefined,
  };
}

// ── Audio extraction ──

/**
 * Extract audio track from a video file using ffmpeg.
 * Returns the path to a temporary PCM WAV file, or null on failure.
 */
export async function extractAudioFromVideo(videoPath: string): Promise<string | null> {
  try {
    const { join } = await import('@tauri-apps/api/path');
    const videosDir = await getVideosDir();
    const stamp = Date.now();
    const seed = Math.random().toString(36).slice(2, 7);
    const outputPath = await join(videosDir, `temp-audio-${stamp}-${seed}.wav`);

    const result = await ffmpegConvert({
      inputPath: videoPath,
      outputPath,
      extraArgs: ['-vn', '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1'],
    });

    if (result.success) return outputPath;

    // Log full stderr for debugging
    const errTail = result.stderr?.slice(-300) || '(no stderr)';
    console.warn('[AutoEdit] Audio extraction failed — ffmpeg stderr:', errTail);
    return null;
  } catch (err) {
    console.warn('[AutoEdit] Audio extraction error:', err);
    return null;
  }
}

/**
 * Read a local file as Uint8Array for ASR processing.
 * Falls back gracefully.
 */
async function readFileAsBytes(filePath: string): Promise<Uint8Array | null> {
  try {
    // Try Tauri's read_file_bytes_unrestricted command
    const b64: string = await invoke('read_file_bytes_unrestricted', { path: filePath });
    const binaryStr = atob(b64);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return bytes;
  } catch {
    // Fallback: try Tauri FS plugin (v2.5.x exports readFile, returning Uint8Array)
    try {
      const { readFile } = await import('@tauri-apps/plugin-fs');
      return await readFile(filePath);
    } catch {
      return null;
    }
  }
}

// ── Pure utility functions (testable, no side effects) ──

/**
 * Generate SRT-formatted subtitle string from segments.
 */
export function generateSrtContent(
  segments: Array<{ start: string; end: string; text: string }>,
): string {
  return segments
    .map((seg, i) => `${i + 1}\n${seg.start} --> ${seg.end}\n${seg.text}`)
    .join('\n\n') + '\n';
}

/**
 * Format seconds to SRT timestamp (HH:MM:SS,mmm).
 */
export function formatSrtTimestamp(seconds: number): string {
  return formatSrtTime(seconds);
}
