/**
 * plan 076 W3 —— **ffmpeg 族**的守卫。
 *
 * ⭐ 测试**不假设机器上装没装 ffmpeg**（装了 / 没装两种都得过）⇒
 *   断言的是「**契约与结构**」，不是「这台机器的状态」。
 */

import { describe, expect, test } from 'bun:test';

import {
  detectFfmpeg,
  detectHwaccel,
  ffmpegConvert,
  ffmpegMerge,
} from '../commands/ffmpeg';

describe('detect_ffmpeg', () => {
  test('返回 { available, version, path }，且 path 恒为 null（与 Rust 一致）', () => {
    const info = detectFfmpeg();
    expect(typeof info.available).toBe('boolean');
    expect(typeof info.version).toBe('string');
    expect(info.path).toBeNull();
    // 装了的话 version 不能是空串（Rust 解析第三段）
    if (info.available) expect(info.version.length).toBeGreaterThan(0);
  });
});

describe('detect_hwaccel', () => {
  test('⭐ 固定 5 个候选，名字与编码器照搬 Rust', () => {
    const list = detectHwaccel();
    expect(list.length).toBe(5);
    expect(list.map((h) => h.name)).toEqual([
      'NVENC',
      'AMF',
      'QSV',
      'VideoToolbox',
      'VAAPI',
    ]);
    expect(list.map((h) => h.encoder)).toEqual([
      'h264_nvenc',
      'h264_amf',
      'h264_qsv',
      'h264_videotoolbox',
      'h264_vaapi',
    ]);
    for (const h of list) expect(typeof h.available).toBe('boolean');
  });
});

describe('ffmpeg_convert / ffmpeg_merge', () => {
  test('⭐ 转换：返回 { success, outputPath, stdout, stderr }', () => {
    // 用一个不存在的输入 ⇒ ffmpeg 会失败（success=false）或直接跑不起来（抛错）。
    let result: unknown;
    try {
      result = ffmpegConvert({
        req: {
          inputPath: '/definitely/not/here.mp4',
          outputPath: '/tmp/clawdao-ffmpeg-test-out.mp4',
          videoCodec: null,
          audioCodec: null,
          hwaccel: null,
          extraArgs: null,
        },
      });
    } catch (err) {
      // 机器上没装 ffmpeg ⇒ 抛错也是正确行为（Rust 侧同样会 Err）
      expect(String(err)).toContain('ffmpeg');
      return;
    }
    const r = result as { success: boolean; outputPath: string; stdout: string; stderr: string };
    expect(r.success).toBe(false);
    expect(r.outputPath).toBe('/tmp/clawdao-ffmpeg-test-out.mp4');
    expect(typeof r.stdout).toBe('string');
    expect(typeof r.stderr).toBe('string');
  });

  test('merge：入参形状（videoPath / audioPath / outputPath）', () => {
    try {
      const r = ffmpegMerge({
        videoPath: '/definitely/not/here.mp4',
        audioPath: '/definitely/not/here.wav',
        outputPath: '/tmp/clawdao-ffmpeg-test-merge.mp4',
      });
      expect(r.success).toBe(false);
      expect(r.outputPath).toBe('/tmp/clawdao-ffmpeg-test-merge.mp4');
    } catch (err) {
      expect(String(err)).toContain('ffmpeg');
    }
  });
});
