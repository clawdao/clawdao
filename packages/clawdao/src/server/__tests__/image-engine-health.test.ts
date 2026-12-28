/**
 * image-engine-health 测试（v1.0.39 / plan 189）。
 *
 * 背景：安装包里图片处理引擎的 wasm 没随产物发布 ⇒ SDK 把所有图片静默换成
 * 占位文字，模型回「不支持图片识别」。本模块的判据是「最小的合法图片能不能
 * 真的被处理」，而不是「模型声明支持图片」。
 */
import { describe, expect, it } from 'bun:test';

import {
  buildImageEngineUnavailableWarning,
  buildProbePng,
  ensureImageEngineChecked,
  getImageEngineStatus,
  probeImageEngine,
  setImageEngineStatusForTests,
  type ResizeFn,
} from '../image-engine-health';

const resizeOk: ResizeFn = async () => ({
  data: 'AAAA',
  mimeType: 'image/png',
  originalWidth: 1,
  originalHeight: 1,
  width: 1,
  height: 1,
  wasResized: false,
});

describe('probeImageEngine', () => {
  it('探针图是一张合法的 1×1 PNG', () => {
    const png = buildProbePng();
    // PNG 签名 + IHDR + IEND 都在；宽高各为 1。
    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(Buffer.from(png.subarray(12, 16)).toString('ascii')).toBe('IHDR');
    expect(Buffer.from(png.subarray(16, 24)).readUInt32BE(0)).toBe(1);
    expect(Buffer.from(png.subarray(16, 24)).readUInt32BE(4)).toBe(1);
    expect(Buffer.from(png.subarray(png.length - 8, png.length - 4)).toString('ascii')).toBe('IEND');
  });

  it('能处理探针图 ⇒ ok', async () => {
    expect(await probeImageEngine(resizeOk)).toBe('ok');
  });

  it('SDK 对探针图返回 null（引擎没加载）⇒ unavailable', async () => {
    expect(await probeImageEngine(async () => null)).toBe('unavailable');
  });

  it('缩放过程抛错 ⇒ unavailable（不向外抛）', async () => {
    expect(
      await probeImageEngine(async () => {
        throw new Error('boom');
      }),
    ).toBe('unavailable');
  });
});

describe('ensureImageEngineChecked', () => {
  it('进程内只判定一次，之后直接读缓存', async () => {
    setImageEngineStatusForTests('unknown');
    // 真实 SDK：开发环境下引擎必须可用（否则本测试就是在坏掉的引擎上跑的）。
    expect(await ensureImageEngineChecked()).toBe('ok');
    // 缓存生效：即使再次调用也不重新判定（这里没法注入失败的引擎，只验证状态保持）。
    expect(await ensureImageEngineChecked()).toBe('ok');
    expect(getImageEngineStatus()).toBe('ok');
    setImageEngineStatusForTests('unknown');
  });
});

describe('buildImageEngineUnavailableWarning', () => {
  it('说清三件事：是安装包缺陷、不是图太大或模型不支持、不要绕路', () => {
    const text = buildImageEngineUnavailableWarning(2);
    expect(text).toContain('附了 2 张图');
    expect(text).toContain('安装包缺陷');
    expect(text).toContain('不是图片太大');
    expect(text).toContain('不要用缩图 / 切块 / read 工具');
    expect(text).toContain('不要为此派工');
    expect(text).toContain('不要假装看到了图');
    expect(text.startsWith('<system-warning source="clawdao-runtime" level="error">')).toBe(true);
    expect(text.endsWith('</system-warning>\n\n')).toBe(true);
  });
});
