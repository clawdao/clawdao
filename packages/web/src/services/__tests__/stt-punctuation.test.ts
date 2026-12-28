/**
 * services/stt-punctuation.ts 的单测（v1.0.37 / plan 150）。
 *
 * 守的是「浏览器语音识别**没有标点**」这条用户报（2026-11-25）。
 *
 * ⭐ 判据要点：
 *   - **已有标点不重复添加**（Chrome 在英文下本来就会给标点）；
 *   - **不臆造语气词**、不改字词、不删字；
 *   - 连接词边界断句 ⇒ 段内才有逗号；
 *   - 空串 / 纯空白不产垃圾。
 */
import { describe, expect, it } from 'vitest';

import { punctuateSegment, punctuateTranscript, isPunctuationOnly } from '../stt-punctuation';

describe('punctuateSegment —— 中文', () => {
  it('① ⭐ 无标点的句子 ⇒ 末尾补句号', () => {
    expect(punctuateSegment('今天天气不错', 'zh-CN')).toBe('今天天气不错。');
  });

  it('② ⭐ 连接词后面断句 ⇒ 补逗号', () => {
    expect(punctuateSegment('我们先去吃饭然后回家', 'zh-CN')).toBe('我们先去吃饭，然后回家。');
  });

  it('③ ⭐ 连接词前面断句 ⇒ 补逗号', () => {
    expect(punctuateSegment('因为下雨所以没出门', 'zh-CN')).toBe('因为下雨，所以没出门。');
  });

  it('④ ⭐ 疑问语气 ⇒ 用问号', () => {
    expect(punctuateSegment('明天几点开会', 'zh-CN')).toBe('明天几点开会？');
    expect(punctuateSegment('这样可以吗', 'zh-CN')).toBe('这样可以吗？');
  });

  it('⑤ ⭐ 已有句末标点 ⇒ 不重复添加', () => {
    expect(punctuateSegment('今天天气不错。', 'zh-CN')).toBe('今天天气不错。');
    expect(punctuateSegment('你好吗？', 'zh-CN')).toBe('你好吗？');
  });

  it('⑥ ⭐ 已有逗号的句子 ⇒ 不重复插逗号', () => {
    expect(punctuateSegment('我们先去吃饭，然后回家', 'zh-CN')).toBe('我们先去吃饭，然后回家。');
  });

  it('⑦ ⭐ 空串 / 纯空白 ⇒ 空输出（不产垃圾标点）', () => {
    expect(punctuateSegment('', 'zh-CN')).toBe('');
    expect(punctuateSegment('   ', 'zh-CN')).toBe('');
  });

  it('⑧ ⭐ 连接词在句首 / 句末 ⇒ 不构成断句', () => {
    expect(punctuateSegment('然后我们出发', 'zh-CN')).toBe('然后我们出发。');
    expect(punctuateSegment('我们等了很久然后', 'zh-CN')).toBe('我们等了很久然后。');
  });

  it('⑨ ⭐ 改不了字词（输入什么字就还是什么字）', () => {
    const input = '我要去北京上海广州';
    const out = punctuateSegment(input, 'zh-CN');
    // 只允许末尾多一个标点 ⇒ 正文字符必须原样保留。
    expect(out.replace(/[。！？，]/g, '')).toBe(input);
  });
});

describe('punctuateSegment —— 英文', () => {
  it('⑩ ⭐ 句首大写 + 末尾句号', () => {
    expect(punctuateSegment('hello world', 'en-US')).toBe('Hello world.');
  });

  it('⑪ ⭐ 连接词 ⇒ 逗号', () => {
    expect(punctuateSegment('we should go but it is late', 'en-US')).toBe(
      'We should go, but it is late.',
    );
  });

  it('⑫ ⭐ 疑问句 ⇒ 问号', () => {
    expect(punctuateSegment('what time is the meeting', 'en-US')).toBe('What time is the meeting?');
  });

  it('⑬ ⭐ 已有标点不重复添加', () => {
    expect(punctuateSegment('Hello world.', 'en-US')).toBe('Hello world.');
  });
});

describe('punctuateTranscript —— 多段拼接', () => {
  it('⑭ ⭐⭐ 多段**原样相连**再整体还原（不凭空造断句）', () => {
    // Chrome 的 final result 粒度比句子细 ⇒ 逐段加句号会造出假断句。
    // 「你好」+「今天天气不错」⇒ 中间**不加**句号（只有末尾一个）。
    expect(punctuateTranscript(['你好', '今天天气不错'], 'zh-CN')).toBe('你好今天天气不错。');
    // 疑问句整体判定（疑问词在句中）⇒ 末尾用问号。
    expect(punctuateTranscript(['你好', '今天天气怎么样'], 'zh-CN')).toBe('你好今天天气怎么样？');
  });

  it('⑮ ⭐ 连接词跨段也能识别', () => {
    expect(punctuateTranscript(['我们先去吃饭', '然后回家'], 'zh-CN')).toBe('我们先去吃饭，然后回家。');
  });

  it('⑯ ⭐ 空段被忽略', () => {
    expect(punctuateTranscript(['', '  ', '你好'], 'zh-CN')).toBe('你好。');
  });

  it('⑰ ⭐ 全空 ⇒ 空串', () => {
    expect(punctuateTranscript([], 'zh-CN')).toBe('');
    expect(punctuateTranscript(['', '   '], 'zh-CN')).toBe('');
  });

  it('⑱ 英文多段 ⇒ 空格分隔', () => {
    expect(punctuateTranscript(['hello', 'world'], 'en-US')).toBe('Hello world.');
  });
});

// ⭐ v1.0.37 / plan 152 —— `isPunctuationOnly`。
//
// 用户 2026-11-26 截图里的碎片 `「。当前的项目。是。」` 里那个孤零零的
// 开头条号，就是 SenseVoice 对**纯噪声**片段的输出 ⇒ 必须被识别出来并丢弃。
describe('isPunctuationOnly —— 丢弃「只有标点」的识别结果', () => {
  it('P1 ⭐ 纯标点 ⇒ true（要丢）', () => {
    expect(isPunctuationOnly('。')).toBe(true);
    expect(isPunctuationOnly('，')).toBe(true);
    expect(isPunctuationOnly('。、！？…')).toBe(true);
    expect(isPunctuationOnly('.')).toBe(true);
    expect(isPunctuationOnly('?!')).toBe(true);
  });

  it('P2 ⭐ 空白 ⇒ true（要丢）', () => {
    expect(isPunctuationOnly('')).toBe(true);
    expect(isPunctuationOnly('   ')).toBe(true);
    expect(isPunctuationOnly('\u3000')).toBe(true);
    expect(isPunctuationOnly(null)).toBe(true);
    expect(isPunctuationOnly(undefined)).toBe(true);
  });

  it('P3 ⭐ 有文字 ⇒ false（要留）', () => {
    expect(isPunctuationOnly('当前的项目')).toBe(false);
    expect(isPunctuationOnly('是。')).toBe(false);
    expect(isPunctuationOnly('。当前的项目。')).toBe(false);
    expect(isPunctuationOnly('hello')).toBe(false);
    expect(isPunctuationOnly('123')).toBe(false);
  });

  it('P4 ⭐ 用户 2026-11-26 截图里的碎片：只有开头的「。」是噪声，后面有内容', () => {
    // 整段应当被保留（去掉标点后还有文字）⇒ 由调用方决定要不要切段。
    expect(isPunctuationOnly('。当前的项目。是。')).toBe(false);
    // 但单独那个「。」要丢。
    expect(isPunctuationOnly('。')).toBe(true);
  });
});
