/**
 * services/telemetry/crashScreenshot.ts —— v1.0.35 / plan 131 W3
 *
 * 崩溃上报的**截图**能力（**用户主动点**才会截 ⇒ 绝不自动截屏）。
 *
 * ── 为什么要有它 ─────────────────────────────────────────────────────────
 *   用户 2026-11-18：「如果带上操作的位置、**截图**或描述是否更好？」
 *   ⇒ 文本描述能说清「我在删任务」，但说不清「弹窗长什么样、界面卡在哪」。
 *   ⇒ 截图是**唯一**能表达「界面长什么样」的信息。
 *
 * ── ⭐ 边界 ─────────────────────────────────────────────────────────────
 *   · **只在用户点「附加截图」时**截 ⇒ 平时零采集、零隐私成本。
 *   · 截的是**整屏**（`capture_screen` 是既有原生命令）⇒ 会包含别的应用的
 *     内容 ⇒ 界面上必须写明，且**用户可以随时移除**。
 *   · 落库前**先压缩**（JPEG + 限宽）⇒ 免得一份报告几十 MB。
 *
 * @module services/telemetry/crashScreenshot
 */
import { invoke } from '../tauri';

/** 压缩后的最大宽度（px）。 */
export const CRASH_SCREENSHOT_MAX_WIDTH = 1280;
/** JPEG 质量。 */
export const CRASH_SCREENSHOT_QUALITY = 0.62;
/** 压缩后允许的最大字节数（超出则再降质量）。 */
export const CRASH_SCREENSHOT_MAX_BYTES = 256 * 1024;

/** 一张截图（压缩后）。 */
export interface CrashScreenshot {
  /** data URL（`data:image/jpeg;base64,…`）。 */
  dataUrl: string;
  width: number;
  height: number;
  /** 估算字节数（base64 长度 × 3/4）。 */
  bytes: number;
}

/** ⭐ base64 字节数估算。 */
export function estimateBase64Bytes(base64: string): number {
  const clean = String(base64 ?? '').split(',')[1] ?? String(base64 ?? '');
  return Math.round((clean.length * 3) / 4);
}

/**
 * ⭐ 把 PNG data URL 压成限宽 JPEG。
 *
 * ⚠️ 用 `Image` + `canvas`（**不引新依赖**）⇒ 与 `RichEditor` 的
 *   `html2canvas` 导出路径同款思路，但这里只做**缩放 + 转码**。
 */
export async function compressScreenshot(
  sourceDataUrl: string,
  maxWidth = CRASH_SCREENSHOT_MAX_WIDTH,
  quality = CRASH_SCREENSHOT_QUALITY,
): Promise<CrashScreenshot> {
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持截图压缩');
  }
  const image = await loadImage(sourceDataUrl);
  const scale = image.width > maxWidth ? maxWidth / image.width : 1;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布上下文');
  ctx.drawImage(image, 0, 0, width, height);

  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  // ⭐ 体积兜底：还太大 ⇒ 降质量再试（最多两轮）。
  for (let i = 0; i < 2 && estimateBase64Bytes(dataUrl) > CRASH_SCREENSHOT_MAX_BYTES; i += 1) {
    quality = Math.max(0.3, quality - 0.2);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  }
  return { dataUrl, width, height, bytes: estimateBase64Bytes(dataUrl) };
}

/** 加载图片（Promise 化）。 */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('截图解码失败'));
    image.src = src;
  });
}

/**
 * ⭐ 抓一张**整屏**截图并压缩。
 *
 * ⚠️ 只在**用户点了「附加截图」**之后才调这个函数。
 */
export async function captureCrashScreenshot(): Promise<CrashScreenshot> {
  const result = await invoke<{ base64: string; width: number; height: number }>('capture_screen');
  if (!result?.base64) throw new Error('截图失败：没有拿到图像数据');
  const source = result.base64.startsWith('data:')
    ? result.base64
    : `data:image/png;base64,${result.base64}`;
  return compressScreenshot(source);
}
