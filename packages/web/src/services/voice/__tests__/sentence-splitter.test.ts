/**
 * services/voice/__tests__/sentence-splitter.test.ts
 *
 * 守的是**「哪里算一句」**这条契约 —— 播报层的首包延迟完全建立在它上面。
 *
 * ⭐ 判别力说明：
 *   - 「小数 / 域名 / 版本号不被切开」与「中文句末必须切开」是**相反方向**的断言，
 *     任何一方被改坏都会转红；
 *   - 「流末尾的英文候选断点不算」这条只能靠**增量喂入**验证（一次性文本测不出来）；
 *   - 「围栏标记分片到达」模拟真实的 `text_delta` 流（``` 分三次到达）。
 */
import { describe, it, expect } from 'vitest';
import {
  createSentenceSplitter,
  splitIntoSentences,
  findSentenceEnd,
} from '../sentence-splitter';

describe('findSentenceEnd —— 断点判定', () => {
  it('E1 ⭐ 中文句末标点即断（连同收尾引号一起带走）', () => {
    expect(findSentenceEnd('你好。', 0)).toBe(3);
    expect(findSentenceEnd('你好？', 0)).toBe(3);
    // 他说：“好。”后面 —— 断点要吞掉 `。”`
    expect(findSentenceEnd('他说：“好。”后面', 0)).toBe(7);
  });

  it('E2 ⭐ 英文句号必须后接空白（否则不切）', () => {
    // 句末 + 吞掉尾随空白 ⇒ 断点落在下一句开头
    expect(findSentenceEnd('hello world. next', 0)).toBe(13);
    // 没有空白 ⇒ 不是断点
    expect(findSentenceEnd('example.com', 0)).toBe(-1);
    expect(findSentenceEnd('v1.0.2', 0)).toBe(-1);
    expect(findSentenceEnd('3.14', 0)).toBe(-1);
  });

  it('E3 ⭐ 流末尾的**英文**候选断点不算（等更多文本）', () => {
    expect(findSentenceEnd('hello.', 0)).toBe(-1);
    expect(findSentenceEnd('wow!', 0)).toBe(-1);
    // ⭐ 中文句末标点没有歧义（不会是 3.14 / example.com）⇒ 立刻可切
    expect(findSentenceEnd('你好。', 0)).toBe(3);
  });

  it('E4 ⭐ 换行是断句点', () => {
    expect(findSentenceEnd('第一行\n第二行', 0)).toBe(4);
  });
});

describe('createSentenceSplitter —— 流式切分', () => {
  it('S1 ⭐ 增量喂入：半个字也认得，句子在闭合时才吐出', () => {
    const s = createSentenceSplitter();
    expect(s.push('你好')).toEqual([]);
    expect(s.push('，我是')).toEqual([]);
    expect(s.push('CEO。')).toEqual(['你好，我是CEO。']);
    expect(s.peek()).toBe('');
  });

  it('S2 ⭐ 中文句末标点是确定断点 ⇒ 一次喂入多句按序全部吐出', () => {
    const s = createSentenceSplitter();
    expect(s.push('第一句。第二句。第三句。')).toEqual(['第一句。', '第二句。', '第三句。']);
    expect(s.peek()).toBe('');
  });

  it('S2b ⭐ 尾部没成句 ⇒ 留在缓冲区，等 flush', () => {
    const s = createSentenceSplitter();
    expect(s.push('第一句。第二句还没说完')).toEqual(['第一句。']);
    expect(s.peek()).toBe('第二句还没说完');
    expect(s.flush()).toEqual(['第二句还没说完']);
  });

  it('S3 ⭐ flush 之后缓冲区清空', () => {
    const s = createSentenceSplitter();
    s.push('没有句号的一段');
    expect(s.flush()).toEqual(['没有句号的一段']);
    expect(s.flush()).toEqual([]);
    expect(s.peek()).toBe('');
  });

  it('S4 ⭐ 同一批次内的短句与下一句合并（避免「好。」这种碎片）', () => {
    const s = createSentenceSplitter();
    expect(s.push('好。我马上处理。')).toEqual(['好。我马上处理。']);
  });

  it('S4b ⭐ 短句在批次末尾 ⇒ 立即吐出（不能为了合并牺牲首包延迟）', () => {
    const s = createSentenceSplitter();
    expect(s.push('好。')).toEqual(['好。']);
  });

  it('S5 ⭐ 围栏代码块内的文本**不产生句子**（流式播报不能念代码）', () => {
    const s = createSentenceSplitter();
    expect(s.push('我先看代码。')).toEqual(['我先看代码。']);
    s.push('```ts\n');
    expect(s.push('const a = 1;\n')).toEqual([]);
    expect(s.push('const b = 2;\n')).toEqual([]);
    s.push('```\n');
    expect(s.push('改完了。')).toEqual(['改完了。']);
  });

  it('S6 ⭐ 围栏未闭合时，代码内容全部被吞掉（不念半截代码）', () => {
    const s = createSentenceSplitter();
    const out = [...s.push('看这段：\n```\nfunction foo() {}\n'), ...s.flush()];
    expect(out).toEqual(['看这段：']);
    expect(out.join('')).not.toContain('function');
  });

  it('S7 ⭐ 围栏标记**分片到达**也能正确识别（``` 分三次到）', () => {
    const s = createSentenceSplitter();
    expect(s.push('开头。')).toEqual(['开头。']);
    s.push('`');
    s.push('``');
    expect(s.push('ts\nconst x = 1;\n')).toEqual([]);
    s.push('``');
    s.push('`\n');
    expect(s.push('结束。')).toEqual(['结束。']);
  });

  it('S8 ⭐ reset 清空缓冲区与围栏状态（打断时用）', () => {
    const s = createSentenceSplitter();
    s.push('说到一半');
    s.reset();
    expect(s.peek()).toBe('');
    expect(s.flush()).toEqual([]);
  });

  it('S9 ⭐ 英文：句号后接空白才切，且尾随空白被带走', () => {
    const s = createSentenceSplitter();
    expect(s.push('Version 1.5 is ready. ')).toEqual(['Version 1.5 is ready.']);
    expect(s.peek()).toBe('');
  });

  it('S10 ⭐ skipFencedCode=false ⇒ 围栏内容照常切句（调用方已自行剥过）', () => {
    const s = createSentenceSplitter({ skipFencedCode: false });
    const out = [...s.push('```\nconst a = 1;\n```'), ...s.flush()];
    expect(out.join('')).toContain('const a = 1;');
  });
});

describe('splitIntoSentences —— 一次性切分', () => {
  it('C1 ⭐ 去掉纯空白片段并 trim', () => {
    expect(splitIntoSentences('第一句。  第二句！\n\n第三句')).toEqual([
      '第一句。',
      '第二句！',
      '第三句',
    ]);
  });

  it('C2 ⭐ 空输入 ⇒ 空数组', () => {
    expect(splitIntoSentences('')).toEqual([]);
    expect(splitIntoSentences('   ')).toEqual([]);
  });
});
