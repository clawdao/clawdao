/**
 * computer-use-verify.test.ts —— 动作后采样验证的判据（plan 197 §19 B3）
 *
 * 钉住 opensky 源码口径：单像素三通道差和 > 84 记为不同；
 * 容忍上限 `min(320, max(78, ceil(像素数 × 0.003)))`；边框 4px 不参与比较。
 */

import { describe, expect, it } from 'vitest';

import {
  comparedPixelCount,
  countDifferentPixels,
  decodeBase64,
  patchChanged,
  verifyTolerance,
} from '../computer-use-verify';

const W = 240;
const H = 108;

function solid(width: number, height: number, rgba: [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    out[i * 4] = rgba[0];
    out[i * 4 + 1] = rgba[1];
    out[i * 4 + 2] = rgba[2];
    out[i * 4 + 3] = rgba[3];
  }
  return out;
}

/** 把一块区域改成另一个颜色（模拟「点了之后这里变了」）。 */
function paint(
  src: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgba: [number, number, number, number],
): Uint8Array {
  const out = new Uint8Array(src);
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const i = (y * width + x) * 4;
      out[i] = rgba[0];
      out[i + 1] = rgba[1];
      out[i + 2] = rgba[2];
      out[i + 3] = rgba[3];
    }
  }
  return out;
}

describe('容忍上限', () => {
  it('240×108 的标准采样区 ⇒ 容忍 78 个像素', () => {
    const pixels = comparedPixelCount(W, H);
    expect(pixels).toBe((W - 8) * (H - 8));
    expect(verifyTolerance(pixels)).toBe(78);
  });

  it('极小区域也至少 78', () => {
    expect(verifyTolerance(10)).toBe(78);
  });

  it('超大区域封顶 320', () => {
    expect(verifyTolerance(1_000_000)).toBe(320);
  });
});

describe('差分判定', () => {
  it('完全一样 ⇒ 无变化', () => {
    const a = solid(W, H, [10, 20, 30, 255]);
    const b = solid(W, H, [10, 20, 30, 255]);
    const r = patchChanged(a, b, W, H);
    expect(r.changed).toBe(false);
    expect(r.different).toBe(0);
  });

  it('只有几个像素抖动（光标 / 动画）⇒ 判无变化', () => {
    const a = solid(W, H, [10, 20, 30, 255]);
    const b = paint(a, W, 100, 50, 5, 5, [200, 200, 200, 255]); // 25 像素
    const r = patchChanged(a, b, W, H);
    expect(r.different).toBe(25);
    expect(r.changed).toBe(false);
  });

  it('一大块区域变了 ⇒ 判有变化', () => {
    const a = solid(W, H, [10, 20, 30, 255]);
    const b = paint(a, W, 20, 20, 60, 60, [240, 240, 240, 255]);
    const r = patchChanged(a, b, W, H);
    expect(r.changed).toBe(true);
    expect(r.different).toBeGreaterThan(r.tolerance);
  });

  it('⭐ 边框 4px 的变化不参与比较', () => {
    const a = solid(W, H, [10, 20, 30, 255]);
    // 只改最外圈 4px
    let b = paint(a, W, 0, 0, W, 4, [250, 250, 250, 255]);
    b = paint(b, W, 0, H - 4, W, 4, [250, 250, 250, 250]);
    const r = patchChanged(a, b, W, H);
    expect(r.different).toBe(0);
    expect(r.changed).toBe(false);
  });

  it('差值刚好 84 不算不同（判据是 > 84）', () => {
    const a = solid(W, H, [0, 0, 0, 255]);
    // 每个通道差 28 ⇒ 和 = 84 ⇒ 不算不同
    const b = solid(W, H, [28, 28, 28, 255]);
    expect(countDifferentPixels(a, b, W, H)).toBe(0);
    // 和 = 87 ⇒ 算不同
    const c = solid(W, H, [29, 29, 29, 255]);
    expect(countDifferentPixels(a, c, W, H)).toBeGreaterThan(0);
  });

  it('尺寸对不上 ⇒ 抛错（不静默判「无变化」）', () => {
    const a = solid(W, H, [0, 0, 0, 255]);
    const b = solid(10, 10, [0, 0, 0, 255]);
    expect(() => countDifferentPixels(a, b, W, H)).toThrow();
  });
});

describe('base64 解码', () => {
  it('解出原始字节', () => {
    const bytes = new Uint8Array([0, 1, 250, 255]);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    expect(decodeBase64(btoa(bin))).toEqual(bytes);
  });
});
