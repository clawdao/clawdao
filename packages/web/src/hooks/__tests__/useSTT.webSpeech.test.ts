// @vitest-environment jsdom
/**
 * hooks/__tests__/useSTT.webSpeech.test.ts — v1.0.33-fix（语音输入直写输入框）
 *
 * 覆盖 `useSTT` 在 Web Speech API 模式下的三个收尾契约：
 *
 *   1. **停止后不能立刻把 isListening 置 false** —— 「会话结束」必须等
 *      `onend`。提前置 false 会让宿主以为会话已结束，在最后一段 interim
 *      到达之前就把文字提交进输入框 ⇒ 说话结尾那几个字直接丢。
 *
 *   2. **onend 收尾要把最后一段 interim 并进 transcript** —— 否则用户说
 *      到一半的最后几个字（浏览器还没标成 final）会消失。
 *
 *   3. **同一条结果不能被累加两遍** —— Web Speech 的 `event.results` 是
 *      累积数组，一条结果从 interim 转成 final 时 `resultIndex` 会退回
 *      指向它；无脑累加会出现「你好你好」。
 *
 * ⭐ v1.0.37 / plan 150 —— 浏览器路径的 transcript 现在**带标点**
 *   （用户报「默认的浏览器语音识别没有标点符号」）
 *   ⇒ 期望值从 `'你好'` 变成 `'你好。'`（详见 `services/stt-punctuation.ts`）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSTT } from '../useSTT';

// useSTT 会 `listen('avatar:speak')`（Tauri 事件）来在 TTS 播放时暂停识别。
// jsdom 里没有 Tauri 运行时 ⇒ 这里把事件订阅 mock 掉。
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

/** 一个可脚本化的假 SpeechRecognition。 */
class FakeRecognition {
  static last: FakeRecognition | null = null;

  lang = '';
  continuous = false;
  interimResults = false;
  started = false;
  stopped = false;

  onstart: (() => void) | null = null;
  onresult: ((e: any) => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.last = this;
  }

  start() {
    this.started = true;
    this.onstart?.();
  }

  stop() {
    this.stopped = true;
    // 真实浏览器里 onend 是异步触发的；这里同步触发，测试才好断言。
    this.onend?.();
  }

  abort() {
    this.stopped = true;
    this.onend?.();
  }

  /** 模拟一次识别结果。`results` 是累积数组。 */
  emit(resultIndex: number, results: Array<{ text: string; isFinal: boolean }>) {
    this.onresult?.({
      resultIndex,
      // 每条结果 = 一个类数组（[0].transcript）+ 一个 isFinal 标记，
      // 与浏览器 SpeechRecognitionEvent 的形状一致。
      results: results.map((r) => Object.assign([{ transcript: r.text }], { isFinal: r.isFinal })),
    });
  }
}

describe('useSTT — Web Speech 收尾契约', () => {
  beforeEach(() => {
    FakeRecognition.last = null;
    (window as any).SpeechRecognition = FakeRecognition;
    (window as any).webkitSpeechRecognition = undefined;
    // jsdom 的 navigator.userAgent 里没有 safari 关键字 ⇒ isWebSpeechSupported() 为 true
  });

  afterEach(() => {
    delete (window as any).SpeechRecognition;
    delete (window as any).webkitSpeechRecognition;
  });

  it('onend 收尾时把最后一段 interim 并进 transcript（说话结尾不丢字）', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api' }));

    await act(async () => {
      result.current.startListening();
    });

    // 第一段已定稿
    await act(async () => {
      FakeRecognition.last!.emit(0, [{ text: '你好', isFinal: true }]);
    });
    expect(result.current.transcript).toBe('你好。');

    // 第二段还是临时状态（浏览器还没定稿）
    await act(async () => {
      FakeRecognition.last!.emit(1, [
        { text: '你好', isFinal: true },
        { text: '我想问', isFinal: false },
      ]);
    });
    expect(result.current.interimTranscript).toBe('我想问');

    // 停止 ⇒ onend ⇒ 收尾
    await act(async () => {
      result.current.stopListening();
    });

    // 结尾的「我想问」必须被并进来
    expect(result.current.transcript).toBe('你好我想问。');
    expect(result.current.interimTranscript).toBe('');
    expect(result.current.isListening).toBe(false);
  });

  it('同一条结果从 interim 转 final 时不会被累加两遍', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api' }));

    await act(async () => {
      result.current.startListening();
    });

    // 第一次：还是临时
    await act(async () => {
      FakeRecognition.last!.emit(0, [{ text: '你好', isFinal: false }]);
    });
    expect(result.current.transcript).toBe('');
    expect(result.current.interimTranscript).toBe('你好');

    // 第二次：同一条结果变成 final（resultIndex 退回 0）
    await act(async () => {
      FakeRecognition.last!.emit(0, [{ text: '你好', isFinal: true }]);
    });
    expect(result.current.transcript).toBe('你好。');
    expect(result.current.interimTranscript).toBe('');
  });

  it('停止后 isListening 仍为 true，直到 onend 真正到来', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api' }));

    await act(async () => {
      result.current.startListening();
    });
    expect(result.current.isListening).toBe(true);

    // 模拟「stop() 之后、onend 之前」的窗口：宿主此时绝不能认为会话已结束。
    const recognition = FakeRecognition.last!;
    recognition.stop = function patchedStop() {
      this.stopped = true;
      // 故意不触发 onend
    };
    await act(async () => {
      result.current.stopListening();
    });
    expect(result.current.isListening).toBe(true);
  });

  it('旧会话的 onend 晚到时，不会把新会话收掉', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api' }));

    // ── 第一场 ──
    await act(async () => {
      result.current.startListening();
    });
    const first = FakeRecognition.last!;
    await act(async () => {
      FakeRecognition.last!.emit(0, [{ text: '第一句', isFinal: true }]);
    });
    await act(async () => {
      result.current.stopListening();
    });
    expect(result.current.isListening).toBe(false);
    expect(result.current.transcript).toBe('第一句。');

    // ── 第二场 ──
    await act(async () => {
      result.current.startListening();
    });
    expect(result.current.isListening).toBe(true);
    const second = FakeRecognition.last!;
    expect(second).not.toBe(first);
    // 新会话的 transcript 是干净的
    expect(result.current.transcript).toBe('');

    // 第一场的 onend 姗姗来迟（个别内核会补发）—— 不能把第二场收掉
    await act(async () => {
      first.onend?.();
    });
    expect(result.current.isListening).toBe(true);
    expect(result.current.transcript).toBe('');
  });

  it('⭐⭐ 旧会话的 onerror 不会污染新会话（上一场的报错不该弹到这一场）', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api' }));

    // ── 第一场 ──
    await act(async () => {
      result.current.startListening();
    });
    const first = FakeRecognition.last!;
    await act(async () => {
      result.current.stopListening();
    });

    // ── 第二场 ──
    await act(async () => {
      result.current.startListening();
    });
    expect(result.current.error).toBeNull();

    // 第一场姗姗来迟的报错 —— 不能写进第二场的界面
    await act(async () => {
      first.onerror?.({ error: 'not-allowed' });
    });
    expect(result.current.error).toBeNull();
  });

  it('⭐⭐ 浏览器路径的 transcript 带标点（用户报「默认的浏览器语音识别没有标点符号」）', async () => {
    const { result } = renderHook(() => useSTT({ provider: 'web-speech-api', language: 'zh-CN' }));

    await act(async () => {
      result.current.startListening();
    });
    await act(async () => {
      FakeRecognition.last!.emit(0, [{ text: '我们先去吃饭然后回家', isFinal: true }]);
    });

    // 连接词处断句 + 末尾句号。
    expect(result.current.transcript).toBe('我们先去吃饭，然后回家。');
  });
});
