/**
 * services/__tests__/stt-segments.test.ts — v1.0.37 / plan 153
 *
 * 守的是**「分段拼接不造假断句」**这条契约。
 *
 * ⭐ 用户 2026-11-26 截图里的碎片 `「。当前的项目。是。」` 就是这么来的：
 *   本地模型给**每一段**都加了句末标点，而切点常常落在词与词之间
 *   ⇒ 拼起来是「这个声音。识别是有问题的」这种假句子。
 *
 * ⇒ 实时阶段的规矩：去段首噪声标点 + 去段末**假**句号，段内标点保留。
 */
import { describe, it, expect } from 'vitest';
import {
  normalizeSpeechSegment,
  joinSpeechSegments,
  isWholeTranscribeTooLarge,
  buildFallbackTranscript,
  WHOLE_TRANSCRIBE_MAX_BYTES,
} from '../stt-segments';

describe('normalizeSpeechSegment —— 规整一段识别结果', () => {
  it('S1 ⭐ 段首标点被去掉（模型在段首补的是噪声）', () => {
    expect(normalizeSpeechSegment('。当前的项目')).toBe('当前的项目');
    expect(normalizeSpeechSegment('，你好')).toBe('你好');
    expect(normalizeSpeechSegment('"你好')).toBe('你好');
  });

  it('S2 ⭐ 段末句末标点被去掉（下一段很可能续接）', () => {
    expect(normalizeSpeechSegment('当前的项目是。')).toBe('当前的项目是');
    expect(normalizeSpeechSegment('你能自动提交？')).toBe('你能自动提交');
    expect(normalizeSpeechSegment('识别有问题！')).toBe('识别有问题');
  });

  it('S3 ⭐ 段内标点**保留**（模型对段内韵律的判断是可信的）', () => {
    expect(normalizeSpeechSegment('识别是有问题的，你怎么能自动提交呢。')).toBe(
      '识别是有问题的，你怎么能自动提交呢',
    );
  });

  it('S4 ⭐ 空/空白 ⇒ 空串', () => {
    expect(normalizeSpeechSegment('')).toBe('');
    expect(normalizeSpeechSegment('   ')).toBe('');
    expect(normalizeSpeechSegment('。')).toBe('');
  });
});

describe('joinSpeechSegments —— 多段拼成一条连贯文字', () => {
  it('S5 ⭐ 中文：段间直接相连（假句号消失）', () => {
    // 真机实测的三段（切在词中间）：
    //   「当前的项目是opin motion这个声音。」+「识别是有问题的，你怎么能自动？」+「提交呢我没有让你自动提交啊。」
    const joined = joinSpeechSegments(
      [
        '当前的项目是opin motion这个声音。',
        '识别是有问题的，你怎么能自动？',
        '提交呢我没有让你自动提交啊。',
      ],
      'zh-CN',
    );
    expect(joined).toBe(
      '当前的项目是opin motion这个声音识别是有问题的，你怎么能自动提交呢我没有让你自动提交啊',
    );
    // ⭐ 关键：中间不再有**假**的句号 / 问号。
    expect(joined).not.toContain('。');
    expect(joined).not.toContain('？');
  });

  it('S6 ⭐ 英文：段间用空格', () => {
    expect(joinSpeechSegments(['hello world.', 'how are you?'], 'en-US')).toBe(
      'hello world how are you',
    );
  });

  it('S7 ⭐ 纯标点的段直接被忽略', () => {
    expect(joinSpeechSegments(['。', '你好。', '。'], 'zh-CN')).toBe('你好');
  });

  it('S8 ⭐ 全空 ⇒ 空串', () => {
    expect(joinSpeechSegments([], 'zh-CN')).toBe('');
    expect(joinSpeechSegments(['', '  '], 'zh-CN')).toBe('');
  });
});

describe('isWholeTranscribeTooLarge —— 整段重转写的体积闸门', () => {
  it('W1 ⭐ 低于 / 等于闸门 ⇒ 照常整段重转写', () => {
    expect(isWholeTranscribeTooLarge(0)).toBe(false);
    expect(isWholeTranscribeTooLarge(WHOLE_TRANSCRIBE_MAX_BYTES - 1)).toBe(false);
    // ⚠️ 边界：**等于**闸门不算超限（判据是 `>`）。
    expect(isWholeTranscribeTooLarge(WHOLE_TRANSCRIBE_MAX_BYTES)).toBe(false);
  });

  it('W2 ⭐ 超过闸门 ⇒ 不发请求（回退实时文本）', () => {
    expect(isWholeTranscribeTooLarge(WHOLE_TRANSCRIBE_MAX_BYTES + 1)).toBe(true);
    expect(isWholeTranscribeTooLarge(64 * 1024 * 1024)).toBe(true);
  });

  it('W3 ⭐ 闸门可注入（测试 / 未来调参）', () => {
    expect(isWholeTranscribeTooLarge(11, 10)).toBe(true);
    expect(isWholeTranscribeTooLarge(10, 10)).toBe(false);
  });

  it('W4 ⭐ 非法值不误判成「超限」（拿不到大小就别拦）', () => {
    expect(isWholeTranscribeTooLarge(Number.NaN)).toBe(false);
    expect(isWholeTranscribeTooLarge(-1)).toBe(false);
  });
});

describe('buildFallbackTranscript —— 整段重转写没做成时的兜底文本', () => {
  it('W5 ⭐ 中文：不造假断句，但句末有标点（不再是没标点的流水文字）', () => {
    const text = buildFallbackTranscript(['今天天气不错。', '我们出去走走。'], 'zh-CN');
    // ⭐ 中间**没有**假句号（切点落在词中间），末尾补一个句末标点。
    expect(text).toBe('今天天气不错我们出去走走。');
  });

  it('W6 ⭐ 连接词前补逗号（模型给的段内标点保留）', () => {
    const text = buildFallbackTranscript(
      ['我们先去吃饭。', '然后回家。', '识别是有问题的，你怎么能自动提交呢。'],
      'zh-CN',
    );
    // ⚠️ 句末标点由 `punctuateSegment` 的既有启发式决定：正文里出现疑问词
    //   （「怎么」）⇒ 用问号。这是 Web Speech 路径就在用的同一条规则，
    //   兜底文本不另立一套（单一机制）。
    expect(text).toBe('我们先去吃饭，然后回家识别是有问题的，你怎么能自动提交呢？');
  });

  it('W7 ⭐ 疑问句 ⇒ 句末用问号', () => {
    expect(buildFallbackTranscript(['明天几点开会。'], 'zh-CN')).toBe('明天几点开会？');
    expect(buildFallbackTranscript(['你吃饭了吗。'], 'zh-CN')).toBe('你吃饭了吗？');
  });

  it('W8 ⭐ 英文：段间空格 + 句首大写 + 句末句号', () => {
    expect(buildFallbackTranscript(['hello world.', 'how are you?'], 'en-US')).toBe(
      'Hello world how are you.',
    );
  });

  it('W9 ⭐ 纯标点段被忽略；全空 ⇒ 空串', () => {
    expect(buildFallbackTranscript(['。', '你好。'], 'zh-CN')).toBe('你好。');
    expect(buildFallbackTranscript([], 'zh-CN')).toBe('');
    expect(buildFallbackTranscript(['。', '…'], 'zh-CN')).toBe('');
  });
});
