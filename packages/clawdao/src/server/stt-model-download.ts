/**
 * `src/server/stt-model-download.ts` —— 本地语音**模型**的下载（ModelScope 纯 HTTP）。
 *
 * ## 为什么不用 `modelscope` python 包
 *
 * 真机实测（2026-11-26）：
 * - ModelScope 有**纯 HTTP** 的文件接口：
 *   `GET https://www.modelscope.cn/api/v1/models/{id}/repo?Revision=master&FilePath={file}`
 *   （实测 `tokens.json` 直下 352064 字节 ✓；大文件返回 302 ⇒ 跟随重定向即可）
 * - `modelscope` python 包本身 **60 MB**，而且会把它**所有**依赖
 *   （llvmlite / numba / scipy / sklearn / jieba…）一起拖进来。
 *
 * ⇒ sidecar 直接用 `fetch` 下载 ⇒ **模型下载不需要任何 python** ⇒
 *   「一键安装」的第一段（模型）彻底独立于运行时。
 *
 * ## 原子性
 *
 * 先下到 `<file>.part` ⇒ 成功后再 `rename` ⇒
 * **中断不会留下「看起来下好了」的半成品**（这正是 plan 150 §1.5 B 记的那个坑）。
 */

import { createWriteStream } from 'fs';
import { mkdirSync, renameSync, rmSync, statSync } from 'fs';
import { join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

import { getClawdaoAppDataDir } from './paths';

/* ------------------------------------------------------------------ 路径 */

/** 模型根目录（`<appData>/models/stt`）。 */
export function sttModelRoot(): string {
  return join(getClawdaoAppDataDir(), 'models', 'stt');
}

/** SenseVoice 模型目录。 */
export function senseVoiceModelDir(): string {
  return join(sttModelRoot(), 'sensevoice');
}

/** VAD 模型目录。 */
export function vadModelDir(): string {
  return join(sttModelRoot(), 'vad');
}

/** 桥接脚本目录。 */
export function sttBridgeDir(): string {
  return join(sttModelRoot(), 'bridge');
}

/* ------------------------------------------------------------------ 清单 */

/** SenseVoice（ONNX）仓库。 */
export const SENSEVOICE_REPO = 'iic/SenseVoiceSmall-onnx';
/** SenseVoice tokenizer 的 bpe 模型**只在 torch 仓库里**。 */
export const SENSEVOICE_BPE_REPO = 'iic/SenseVoiceSmall';
/** VAD（ONNX）仓库。 */
export const VAD_REPO = 'iic/speech_fsmn_vad_zh-cn-16k-common-onnx';
/** VAD 的 cmvn（`am.mvn`）**只在 torch 仓库里**。 */
export const VAD_CMVN_REPO = 'iic/speech_fsmn_vad_zh-cn-16k-common-pytorch';

/** SenseVoice 模型文件名。 */
export const SV_MAIN = 'model_quant.onnx';
export const SV_TOKENS = 'tokens.json';
export const SV_MVN = 'am.mvn';
export const SV_CONFIG = 'config.yaml';
export const SV_BPE = 'chn_jpn_yue_eng_ko_spectok.bpe.model';
/** VAD 模型文件名。 */
export const VAD_MAIN = 'model_quant.onnx';
export const VAD_CONFIG = 'config.yaml';
export const VAD_MVN = 'am.mvn';

/** 要下的文件清单（含期望最小字节数 ⇒ 用来判「下全了没」）。 */
export const DOWNLOAD_SPECS: ModelFileSpec[] = [
  { modelId: SENSEVOICE_REPO, filePath: SV_MAIN, minBytes: 200 * 1024 * 1024 },
  { modelId: SENSEVOICE_REPO, filePath: SV_TOKENS, minBytes: 300 * 1024 },
  { modelId: SENSEVOICE_REPO, filePath: SV_MVN, minBytes: 10 * 1024 },
  { modelId: SENSEVOICE_REPO, filePath: SV_CONFIG, minBytes: 1024 },
  { modelId: SENSEVOICE_BPE_REPO, filePath: SV_BPE, minBytes: 300 * 1024 },
  { modelId: VAD_REPO, filePath: VAD_MAIN, minBytes: 400 * 1024 },
  { modelId: VAD_REPO, filePath: VAD_CONFIG, minBytes: 1024 },
  { modelId: VAD_CMVN_REPO, filePath: VAD_MVN, minBytes: 7 * 1024 },
];

/**
 * 模型是不是**全部**就位（每个文件都在且不小于期望大小）。
 *
 * ⭐ 判据是「大小达标」而不是「存在」——
 *   下载中断会留下**存在但残缺**的文件（plan 150 §1.5 B 的坑）。
 */
export function sttModelsReady(svDir = senseVoiceModelDir(), vadDir = vadModelDir()): boolean {
  return (
    isFileReady(join(svDir, SV_MAIN), 200 * 1024 * 1024) &&
    isFileReady(join(svDir, SV_TOKENS), 300 * 1024) &&
    isFileReady(join(svDir, SV_MVN), 10 * 1024) &&
    isFileReady(join(svDir, SV_CONFIG), 1024) &&
    isFileReady(join(svDir, SV_BPE), 300 * 1024) &&
    isFileReady(join(vadDir, VAD_MAIN), 400 * 1024) &&
    isFileReady(join(vadDir, VAD_CONFIG), 1024) &&
    isFileReady(join(vadDir, VAD_MVN), 7 * 1024)
  );
}

/** ModelScope 的文件接口（`{modelId}` + `{filePath}`）。 */
const MODELSCOPE_FILE_URL =
  'https://www.modelscope.cn/api/v1/models/{modelId}/repo?Revision=master&FilePath={filePath}';

/** 一个要下载的文件。 */
export interface ModelFileSpec {
  /** ModelScope 仓库 id（如 `iic/SenseVoiceSmall-onnx`）。 */
  modelId: string;
  /** 仓库里的文件路径。 */
  filePath: string;
  /** ⭐ **期望的最小字节数** —— 小于它就当成「没下全」。 */
  minBytes: number;
}

/** 下载结果。 */
export interface DownloadOutcome {
  /** 全部成功？ */
  ok: boolean;
  /** 人话错误。 */
  error?: string;
}

/** 文件 URL（把路径里的 `/` 保持原样 —— ModelScope 用的是完整路径）。 */
export function modelScopeFileUrl(modelId: string, filePath: string): string {
  return MODELSCOPE_FILE_URL.replace('{modelId}', modelId).replace(
    '{filePath}',
    encodeURIComponent(filePath),
  );
}

/** 这个文件是不是已经下好了（存在 + 不小于期望大小）。 */
export function isFileReady(path: string, minBytes: number): boolean {
  try {
    const st = statSync(path);
    return st.isFile() && st.size >= minBytes;
  } catch {
    return false;
  }
}

/**
 * 下载一个文件（原子：先 `.part` 后 rename）。
 */
export async function downloadModelFile(
  spec: ModelFileSpec,
  destDir: string,
  timeoutMs = 30 * 60 * 1000,
): Promise<void> {
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const dest = join(destDir, spec.filePath.replace(/\//g, '__'));
  if (isFileReady(dest, spec.minBytes)) return;

  const part = `${dest}.part`;
  try {
    rmSync(part, { force: true });
  } catch {
    /* ignore */
  }

  const url = modelScopeFileUrl(spec.modelId, spec.filePath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}（${spec.modelId}:${spec.filePath}）`);
    }
    if (!resp.body) throw new Error('响应没有内容');
    await pipeline(Readable.fromWeb(resp.body as never), createWriteStream(part));
  } finally {
    clearTimeout(timer);
  }

  if (!isFileReady(part, spec.minBytes)) {
    try {
      rmSync(part, { force: true });
    } catch {
      /* ignore */
    }
    throw new Error(
      `文件不完整（期望 ≥ ${spec.minBytes} 字节）：${spec.modelId}:${spec.filePath}`,
    );
  }

  renameSync(part, dest);
}

/* -------------------------------------------------------------- 测试缝 */

/**
 * ⭐ 测试缝：替换「下载一组文件」的实现（单测里绝不能真的下 241 MB）。
 */
let downloadOverride: ((specs: ModelFileSpec[], destDir: string) => Promise<DownloadOutcome>) | null =
  null;

/** 测试用：钉死下载实现（传 `null` 取消）。 */
export function __setModelDownloadOverrideForTests(
  value: ((specs: ModelFileSpec[], destDir: string) => Promise<DownloadOutcome>) | null,
): void {
  downloadOverride = value;
}

/**
 * 下载一组文件（逐个 ⇒ 第一个失败就返回人话错误）。
 *
 * @param specs 要下的文件清单。
 * @param destDir 落盘目录。
 */
export async function downloadModelFiles(
  specs: ModelFileSpec[],
  destDir: string,
  onProgress?: (done: number, total: number, file: string) => void,
): Promise<DownloadOutcome> {
  if (downloadOverride) return downloadOverride(specs, destDir);
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    onProgress?.(i, specs.length, spec.filePath);
    try {
      await downloadModelFile(spec, destDir);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: `下载 ${spec.modelId}/${spec.filePath} 失败：${detail}`,
      };
    }
  }
  onProgress?.(specs.length, specs.length, '');
  return { ok: true };
}
