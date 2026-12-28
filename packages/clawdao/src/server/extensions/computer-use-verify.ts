/**
 * computer-use-verify.ts —— 动作后采样验证（**纯逻辑**，可单测）
 *
 * ## 为什么需要它（plan 197 §17.5 ③）
 *
 * 模型说「我点了确定」，画面其实没变 —— 这在桌面操作里是**最贵的错误**：
 * 后面每一步都建立在一个没发生的动作上。
 * opensky 的做法是：动作前后各采一小块屏幕，逐像素比对，**没变化就当没生效**，
 * 直接跳过后续依赖步骤（`controls/review.js patchMatches()` + `guard.js after()`）。
 *
 * ## 判据（照抄 opensky 源码口径）
 *
 * | 环节 | 数值 |
 * |---|---|
 * | 采样区域 | 240×108 像素（内缩 `edge = 4`，忽略边框的抗锯齿抖动） |
 * | 单像素「不同」 | 三通道差之和 **> 84** |
 * | 容忍上限 | `min(320, max(78, ceil(像素数 × 0.003)))` —— 过滤动画 / 光标闪烁 |
 * | 判「无变化」后 | 隔 **120ms** 复采一次，仍无变化才认定没生效 |
 *
 * ⚠️ **只证明「画面变了 / 没变」**，不证明「变对了」—— 那要看下一张截图。
 */

import {
  COMPUTER_USE_VERIFY_CHANNEL_DIFF_SUM,
  COMPUTER_USE_VERIFY_EDGE,
} from '../../shared/computer-use-contract';

/**
 * 容忍上限（允许「不同」像素的最大数量）。
 *
 * @param pixelCount 参与比较的像素数（已扣掉边框）
 */
export function verifyTolerance(pixelCount: number): number {
  const scaled = Math.ceil(pixelCount * 0.003);
  return Math.min(320, Math.max(78, scaled));
}

/**
 * 两块采样（原始 RGBA，行优先）之间有多少像素「不同」。
 *
 * @returns 不同像素数；尺寸不一致 / 长度对不上 ⇒ 抛错（调用方按「无法判定」处理）
 */
export function countDifferentPixels(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
): number {
  const expected = width * height * 4;
  if (before.length !== expected || after.length !== expected) {
    throw new Error(
      `采样尺寸对不上：期望 ${expected} 字节，实际 ${before.length} / ${after.length}`,
    );
  }
  const edge = COMPUTER_USE_VERIFY_EDGE;
  let different = 0;
  for (let y = edge; y < height - edge; y += 1) {
    for (let x = edge; x < width - edge; x += 1) {
      const i = (y * width + x) * 4;
      const diff =
        Math.abs(before[i] - after[i]) +
        Math.abs(before[i + 1] - after[i + 1]) +
        Math.abs(before[i + 2] - after[i + 2]);
      if (diff > COMPUTER_USE_VERIFY_CHANNEL_DIFF_SUM) different += 1;
    }
  }
  return different;
}

/** 参与比较的像素数（扣掉四周 `edge`）。 */
export function comparedPixelCount(width: number, height: number): number {
  const edge = COMPUTER_USE_VERIFY_EDGE;
  const w = Math.max(0, width - edge * 2);
  const h = Math.max(0, height - edge * 2);
  return w * h;
}

/**
 * 画面**有没有变**。
 *
 * @returns `{ changed, different, tolerance }`（`different` / `tolerance` 便于排障）
 */
export function patchChanged(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
): { changed: boolean; different: number; tolerance: number } {
  const different = countDifferentPixels(before, after, width, height);
  const tolerance = verifyTolerance(comparedPixelCount(width, height));
  return { changed: different > tolerance, different, tolerance };
}

/** base64 → 字节（不依赖 Node Buffer ⇒ 浏览器侧也能用）。 */
export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}
