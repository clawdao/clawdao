/**
 * services/voice/__tests__/speech-queue.test.ts
 *
 * 守的是**「串行 + 可打断 + 预合成」**三条调度契约。
 *
 * ⭐ 判别力说明：
 *   - 「打断后过期的 speak 才结束」这条只能靠**手动控制 resolve 时机**验证
 *     —— 如果实现里漏了代次令牌，Q2 会在 `finishNext()` 之后把队列里
 *     已经清掉的句子重新念出来（这正是「用户已经开口了 CEO 还在念」的 bug）。
 */
import { describe, it, expect } from 'vitest';
import { createSpeechQueue, type SpeechPlayer } from '../speech-queue';

/** 让异步链推进一拍。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** 可控的假 player：`speak` 挂起，由测试决定何时播完 / 失败。 */
function createFakePlayer() {
  const spoken: string[] = [];
  const prepared: string[] = [];
  let stopCount = 0;
  const inFlight: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];

  const player: SpeechPlayer = {
    speak(text: string): Promise<void> {
      spoken.push(text);
      return new Promise<void>((resolve, reject) => {
        inFlight.push({ resolve, reject });
      });
    },
    prepare(text: string): Promise<void> {
      prepared.push(text);
      return Promise.resolve();
    },
    stop(): void {
      stopCount += 1;
    },
  };

  return {
    player,
    spoken,
    prepared,
    get stopCount(): number {
      return stopCount;
    },
    /** 让当前这一句「播完」。 */
    finishNext(): void {
      inFlight.shift()?.resolve();
    },
    /** 让当前这一句「失败」。 */
    failNext(message = 'boom'): void {
      inFlight.shift()?.reject(new Error(message));
    },
  };
}

describe('createSpeechQueue —— 串行播放', () => {
  it('Q1 ⭐ 严格串行：上一句没播完，下一句不开始', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('第一句。');
    q.enqueue('第二句。');
    await tick();

    expect(fake.spoken).toEqual(['第一句。']);
    expect(q.state()).toEqual({ isSpeaking: true, pending: 1, current: '第一句。' });

    fake.finishNext();
    await tick();

    expect(fake.spoken).toEqual(['第一句。', '第二句。']);
  });

  it('Q2 ⭐ 全部播完后回到空闲', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('只有一句。');
    await tick();
    expect(q.state().isSpeaking).toBe(true);

    fake.finishNext();
    await tick();

    expect(q.state()).toEqual({ isSpeaking: false, pending: 0, current: null });
  });

  it('Q3 ⭐ 预合成：播当前句时并行合成下一句', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('第一句。');
    q.enqueue('第二句。');
    await tick();

    expect(fake.prepared).toEqual(['第二句。']);
  });

  it('Q4 ⭐ 单句失败不卡死队列（跳过它继续播）', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('会失败的一句。');
    q.enqueue('下一句。');
    await tick();

    fake.failNext('TTS 服务挂了');
    await tick();

    expect(fake.spoken).toEqual(['会失败的一句。', '下一句。']);
  });

  it('Q5 ⭐ 空串 / 纯空白被忽略', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('');
    q.enqueue('   ');
    await tick();

    expect(fake.spoken).toEqual([]);
    expect(q.state().isSpeaking).toBe(false);
  });
});

describe('createSpeechQueue —— 打断（barge-in）', () => {
  it('Q6 ⭐ stop 立刻停播 + 清空队列 + 通知 player', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('a');
    q.enqueue('b');
    q.enqueue('c');
    await tick();

    q.stop();

    expect(fake.stopCount).toBe(1);
    expect(q.state()).toEqual({ isSpeaking: false, pending: 0, current: null });
  });

  it('Q7 ⭐ 打断后「过期的 speak 才结束」也不会把队列念下去', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('a');
    q.enqueue('b');
    await tick();
    expect(fake.spoken).toEqual(['a']);

    q.stop();
    // ⭐ 打断后，a 这一句的合成/播放才结束 —— 实现必须作废它。
    fake.finishNext();
    await tick();

    expect(fake.spoken).toEqual(['a']);
    expect(q.state().isSpeaking).toBe(false);
  });

  it('Q8 ⭐ 打断后重新入队可以正常播（队列没被永久锁死）', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.enqueue('a');
    await tick();
    q.stop();
    fake.finishNext();
    await tick();

    q.enqueue('新的问题。');
    await tick();
    expect(fake.spoken).toEqual(['a', '新的问题。']);
  });
});

describe('createSpeechQueue —— 状态订阅', () => {
  it('Q9 ⭐ 订阅者收到状态变化，退订后不再收到', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);
    const seen: boolean[] = [];

    const unsubscribe = q.subscribe((s) => seen.push(s.isSpeaking));
    q.enqueue('一句。');
    await tick();
    fake.finishNext();
    await tick();

    expect(seen).toContain(true);
    expect(seen[seen.length - 1]).toBe(false);

    const before = seen.length;
    unsubscribe();
    q.enqueue('另一句。');
    await tick();
    expect(seen.length).toBe(before);
  });

  it('Q10 ⭐ 订阅者抛错不影响队列', async () => {
    const fake = createFakePlayer();
    const q = createSpeechQueue(fake.player);

    q.subscribe(() => {
      throw new Error('listener boom');
    });
    q.enqueue('一句。');
    await tick();

    expect(fake.spoken).toEqual(['一句。']);
  });
});
