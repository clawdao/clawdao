// @vitest-environment jsdom
/**
 * hooks/__tests__/useAudioRecorder.drop.test.ts —— 回声窗口丢弃（plan 197 §29）。
 *
 * 钉住 `dropUpToNow()` 的两条契约：
 *  1. 被丢弃的 chunk 既不进 `takeSegmentBlob`、也不进 `takeAllBlob`
 *     （CEO 播报期间录到的回声不能污染整段重转写）；
 *  2. 丢弃后再录的 chunk 照常可取（不漏用户的下一句话）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useAudioRecorder } from '../useAudioRecorder';

let chunks: string[] = [];
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported() {
    return true;
  }
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor() {
    FakeRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.onstop?.();
  }
}

describe('useAudioRecorder —— dropUpToNow（回声窗口丢弃）', () => {
  beforeEach(() => {
    chunks = [];
    FakeRecorder.instances = [];
    (globalThis as any).MediaRecorder = FakeRecorder;
    (globalThis as any).navigator = {
      ...(globalThis as any).navigator,
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [] }),
      },
    };
  });

  async function startWithChunks() {
    const view = renderHook(() => useAudioRecorder());
    await act(async () => {
      await view.result.current.startRecordingWithStream({ getTracks: () => [] } as any);
    });
    const recorder = FakeRecorder.instances.at(-1)!;
    const feed = (label: string) =>
      act(() => recorder.ondataavailable?.({ data: new Blob([label]) }));
    return { view, recorder, feed };
  }

  it('⭐⭐ 回声窗口：mark→drop 之间的音频被物理删除，门控开之前的用户语音保留', async () => {
    const { view, feed } = await startWithChunks();
    await feed('u1'); // 用户的话（门控开之前的音频必须保留 —— 整段重转写还要用）
    await feed('u2');
    act(() => view.result.current.markEchoWindowStart()); // 门控开
    await feed('echo'); // CEO 播报期间录到的回声
    act(() => view.result.current.dropEchoWindow()); // 关门（播完 / 被打断）
    await feed('u3'); // 用户下一句

    const all = await act(async () => view.result.current.takeAllBlob());
    const text = await (all as unknown as Blob).text();
    expect(text).toContain('u1');
    expect(text).toContain('u2');
    expect(text).not.toContain('echo'); // ⭐ 回声被丢弃
    expect(text).toContain('u3');

    // 分段同样取不到回声（水位线同步推进）
    const seg = await act(async () => view.result.current.takeSegmentBlob());
    const segText = await (seg as unknown as Blob).text();
    expect(segText).not.toContain('echo');
    expect(segText).toContain('u3');
  });

  it('⭐⭐⭐ barge-in 关门传「开口时刻」⇒ 只删回声，用户开口后的话保留（plan 197 §31）', async () => {
    const { view, feed } = await startWithChunks();
    await feed('u1');
    act(() => view.result.current.markEchoWindowStart()); // 门控开
    await feed('echo1'); // 纯回声
    // 回声比开口早一个 chunk 以上（实现按 100ms 粒度多留一个 chunk 余量，防切字）。
    await new Promise((r) => setTimeout(r, 130));
    const onset = Date.now(); // 用户开始说话（barge-in 的「开口时刻」）
    await feed('speech1'); // 用户打断时说的话 —— 修复前会被整段删掉
    await new Promise((r) => setTimeout(r, 5));
    await feed('speech2');
    act(() => view.result.current.dropEchoWindow(onset)); // 触发打断 ⇒ 关门

    const all = await act(async () => view.result.current.takeAllBlob());
    const text = await (all as unknown as Blob).text();
    expect(text).not.toContain('echo1'); // 回声仍被丢弃
    expect(text).toContain('speech1'); // ⭐ 用户开头的话不再被切
    expect(text).toContain('speech2');
    expect(text).toContain('u1');
  });

  it('⭐ 没调 dropUpToNow ⇒ takeAllBlob 行为不变（回归保护）', async () => {
    const { view, feed } = await startWithChunks();
    await feed('a');
    await feed('b');
    const all = await act(async () => view.result.current.takeAllBlob());
    const text = await (all as unknown as Blob).text();
    expect(text).toContain('a');
    expect(text).toContain('b');
  });
});
