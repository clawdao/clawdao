/**
 * services/voice/__tests__/speech-streamer.test.ts
 *
 * 守的是「流式回复 → 排队播报」这条链路的四条规则：
 * 成句才播、代码块不播、超长截断、打断后不再补播。
 *
 * ⭐ 判别力说明：T7「取消后 end 不 flush」守的是**打断场景**——
 * 如果实现漏了 `cancelled` 检查，用户开口打断后，回合的 `finally`
 * 会把半句尾巴重新念出来。
 */
import { describe, it, expect, vi } from 'vitest';
import { createSpeechStreamer, DEFAULT_OVERFLOW_HINT } from '../speech-streamer';

function createFakeQueue() {
  const enqueued: string[] = [];
  const stop = vi.fn();
  return {
    queue: {
      enqueue: (text: string) => enqueued.push(text),
      stop,
    },
    enqueued,
    stop,
  };
}

describe('createSpeechStreamer —— 流式播报', () => {
  it('T1 ⭐ 成句才入队（半句留在缓冲区）', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('好的，我来');
    expect(fake.enqueued).toEqual([]);

    s.push('处理这件事。');
    expect(fake.enqueued).toEqual(['好的，我来处理这件事。']);
  });

  it('T2 ⭐ end 把没成句的尾部也播掉', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('第一句。后面没有句号');
    expect(fake.enqueued).toEqual(['第一句。']);

    s.end();
    expect(fake.enqueued).toEqual(['第一句。', '后面没有句号']);
  });

  it('T3 ⭐ 围栏代码块不播（流式未闭合也安全）', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('我先看代码。');
    s.push('```ts\nconst a = 1;\n');
    s.push('```\n');
    s.push('改完了。');
    s.end();

    expect(fake.enqueued).toEqual(['我先看代码。', '改完了。']);
    expect(fake.enqueued.join('')).not.toContain('const');
  });

  it('T4 ⭐ 每句都过播报稿规整（Markdown 符号不会念出来）', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('已派给 **Zuckerberg**。\n');
    s.push('详见 [文档](https://x.com)。\n');
    s.end();

    expect(fake.enqueued).toEqual(['已派给 Zuckerberg。', '详见 文档。']);
  });

  it('T5 ⭐ 超过上限 ⇒ 停止播报正文，改为播一句提示', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue, maxChars: 20 });

    s.push('这是一句比较长的话。');
    s.push('这是第二句同样很长的话。');
    s.push('这是第三句。');
    s.end();

    expect(fake.enqueued).toEqual(['这是一句比较长的话。', DEFAULT_OVERFLOW_HINT]);
    expect(s.state().truncated).toBe(true);
  });

  it('T6 ⭐ 自定义提示语生效', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({
      queue: fake.queue,
      maxChars: 5,
      overflowHint: '内容太长，请看屏幕。',
    });

    s.push('一二三四五六七八。');
    s.end();

    expect(fake.enqueued).toEqual(['内容太长，请看屏幕。']);
  });

  it('T7 ⭐ 取消后停止队列，且 end 不再补播半句', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('第一句。说了一半');
    expect(fake.enqueued).toEqual(['第一句。']);

    s.cancel();
    expect(fake.stop).toHaveBeenCalledTimes(1);

    // 回合 finally 仍然会来 end() ⇒ 必须被忽略。
    s.end();
    s.push('迟到的新增量。');
    s.end();

    expect(fake.enqueued).toEqual(['第一句。']);
    expect(s.state().cancelled).toBe(true);
  });

  it('T8 ⭐ reset 之后可以重新接收', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue, maxChars: 10 });

    s.push('一句很长很长很长的话。');
    s.end();
    expect(s.state().truncated).toBe(true);

    s.reset();
    expect(s.state()).toEqual({ spokenChars: 0, truncated: false, cancelled: false });

    s.push('新的一句。');
    s.end();
    expect(fake.enqueued[fake.enqueued.length - 1]).toBe('新的一句。');
  });

  it('T9 ⭐ spokenChars 累计已播报长度', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('一二三。');
    s.push('四五六。');
    s.end();

    expect(s.state().spokenChars).toBe(8);
  });

  it('T10 ⭐ 纯空白 / 纯标点的句子不入队', () => {
    const fake = createFakeQueue();
    const s = createSpeechStreamer({ queue: fake.queue });

    s.push('第一句。\n\n\n   \n');
    s.end();

    expect(fake.enqueued).toEqual(['第一句。']);
  });
});
