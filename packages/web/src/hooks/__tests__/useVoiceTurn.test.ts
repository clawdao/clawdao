// @vitest-environment jsdom
/**
 * hooks/__tests__/useVoiceTurn.test.ts —— 语音回合控制器
 *
 * 守的是「**说话 → 自动发送 → 听回复**」这条闭环上的每一条分支：
 *
 * - `finish()` 之后自动发送，**优先整段重转写**（断句干净），回退实时文本；
 * - 播报期间 `start()` = barge-in（先打断再聆听）；
 * - `interrupt()` 只打断播报；
 * - **不是本回合发起的流**（排队消息 / 派工回报的后台唤醒）照样播报 ——
 *   这是「异步派工回报能听见」的那一半；另一半（唤醒确实走同一个
 *   `_runSendCycle` ⇒ 回调会触发）由 `voiceTurnCeoWiring.test.ts` 守。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

import { useVoiceTurn, type VoiceTurnStt } from '../useVoiceTurn';

// ── mock：TTS（走浏览器原生分支 ⇒ 不需要 AudioContext）──────────────────────
//
// ⭐ 队列是**串行**的：一句没念完，下一句不会开始。所以「念完」这件事必须可脚本化：
//   - 默认 `autoResolve = true`（一句话立刻念完 ⇒ 断言最终顺序）；
//   - 需要验证「打断 / 串行」的用例把它关掉，手动收尾。
const h = vi.hoisted(() => {
  const spoken: Array<{
    text: string;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (e: unknown) => void;
    started: boolean;
    resolved: boolean;
  }> = [];
  // ⭐ `neverStart` = 模拟「浏览器语音合成静默空转」（一次 start 都不给就直接 end）——
  //   真实浏览器取证到过（2026-12-25，内置 Browser / Electron）。
  const state = { autoResolve: true, neverStart: false };
  const stopSpeech = vi.fn();
  const emit = vi.fn();
  return { spoken, state, stopSpeech, emit };
});

vi.mock('../../services/tts', () => ({
  synthesize: vi.fn(async () => {
    throw new Error('本测试不走合成');
  }),
  speakWithWebSpeech: (
    text: string,
    opts: {
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (e: unknown) => void;
    },
  ) => {
    const entry = {
      text,
      onStart: opts.onStart,
      onEnd: opts.onEnd,
      onError: opts.onError,
      started: false,
      resolved: false,
    };
    h.spoken.push(entry);
    // 正常引擎：先给 start（真实浏览器的事件顺序是 start → end）。
    if (!h.state.neverStart) {
      entry.started = true;
      opts.onStart?.();
    }
    if (h.state.autoResolve) {
      queueMicrotask(() => {
        if (entry.resolved) return;
        entry.resolved = true;
        opts.onEnd?.();
      });
    }
  },
  stopSpeech: (...args: any[]) => h.stopSpeech(...args),
}));

// ── mock：Tauri 事件（头像口型 / STT 防回声）────────────────────────────────
vi.mock('@/services/tauri', () => ({
  emit: (...args: any[]) => h.emit(...args),
}));

const TTS_OPTIONS = { provider: 'web-speech-api', speed: 1 } as any;

function makeStt(overrides: Partial<VoiceTurnStt> = {}): VoiceTurnStt & {
  startListening: ReturnType<typeof vi.fn>;
  stopListening: ReturnType<typeof vi.fn>;
  cancelListening: ReturnType<typeof vi.fn>;
} {
  return {
    transcript: '',
    interimTranscript: '',
    finalTranscript: '',
    isListening: false,
    isProcessing: false,
    error: null,
    startListening: vi.fn(async () => {}),
    stopListening: vi.fn(),
    cancelListening: vi.fn(),
    ...overrides,
  } as any;
}

function renderTurn(
  stt: VoiceTurnStt,
  onSend = vi.fn(),
  opts: { autoRelisten?: boolean } = {},
) {
  const view = renderHook(
    ({ stt: currentStt }: { stt: VoiceTurnStt }) =>
      useVoiceTurn({
        stt: currentStt,
        getTtsOptions: () => TTS_OPTIONS,
        onSend,
        ...opts,
      }),
    { initialProps: { stt } },
  );
  return { ...view, onSend };
}

/**
 * 走完一次「说话 → 自动发送」，让控制器进入**语音语境**（`armed`）。
 *
 * ⭐ 为什么必须走真实发送路径：播报门控要求「只有语音回合发起的会话才播报」
 * （见 `useVoiceTurn` 的两条门控）。直接 `feedStreamText` 现在**不会**播报。
 */
async function renderArmedTurn(onSend = vi.fn()) {
  const stt = makeStt({ isListening: true, transcript: '帮我派个活' });
  const view = renderTurn(stt, onSend);
  await act(async () => {
    view.result.current.finish();
  });
  await act(async () => {
    view.rerender({
      stt: {
        ...stt,
        isListening: false,
        isProcessing: false,
        finalTranscript: '帮我派个活。',
      },
    });
  });
  return { ...view, stt, onSend };
}

/** 冲掉微任务 / 宏任务，让队列把能播的都播出来。 */
async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

/** 手动让当前所有「正在念」的句子念完（`autoResolve = false` 时用）。 */
async function finishSpeaking() {
  await act(async () => {
    for (const entry of h.spoken) {
      if (entry.resolved) continue;
      // ⭐ 正常引擎先给 start（否则会被判成「静默空转」）。
      if (!entry.started) {
        entry.started = true;
        entry.onStart?.();
      }
      entry.resolved = true;
      entry.onEnd?.();
    }
    await Promise.resolve();
  });
  await settle(4);
}

const texts = () => h.spoken.map((s) => s.text);

describe('useVoiceTurn —— 说话 → 自动发送', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = true;
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  it('V1 ⭐ 播报中 start() = barge-in（先打断再聆听）', async () => {
    h.state.autoResolve = false; // 让第一句**一直念着**
    const { result, stt } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    expect(texts()).toEqual(['好的，我来处理。']);
    expect(result.current.phase).toBe('speaking');

    await act(async () => {
      await result.current.start();
    });

    // ⭐ 打断：停播 + 通知头像 + 开始聆听
    expect(h.stopSpeech).toHaveBeenCalled();
    expect(h.emit).toHaveBeenCalledWith('avatar:stop');
    expect(stt.startListening).toHaveBeenCalled();
    expect(result.current.phase).toBe('listening');
  });

  it('V2 ⭐ finish() ⇒ 自动发送，**优先整段重转写**（断句干净）', async () => {
    const stt = makeStt({ isListening: true, transcript: '帮我派个活' });
    const { result, rerender, onSend } = renderTurn(stt);

    await act(async () => {
      result.current.finish();
    });
    expect(stt.stopListening).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled(); // 还在识别中，不抢跑

    // 整段重转写完成
    await act(async () => {
      rerender({
        stt: {
          ...stt,
          isListening: false,
          isProcessing: false,
          finalTranscript: '帮我派个活。',
        },
      });
    });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('帮我派个活。');
    expect(result.current.phase).toBe('thinking');
  });

  it('V3 ⭐ 整段重转写没给出来 ⇒ 回退实时拼接文本（一个字都不丢）', async () => {
    const stt = makeStt({ isListening: true, transcript: '帮我派个活' });
    const { result, rerender, onSend } = renderTurn(stt);

    await act(async () => {
      result.current.finish();
    });
    await act(async () => {
      rerender({ stt: { ...stt, isListening: false, isProcessing: false, finalTranscript: '' } });
    });

    expect(onSend).toHaveBeenCalledWith('帮我派个活');
  });

  it('V4 ⭐ 什么都没识别到 ⇒ 不发送，回 idle', async () => {
    const stt = makeStt({ isListening: true });
    const { result, rerender, onSend } = renderTurn(stt);

    await act(async () => {
      result.current.finish();
    });
    await act(async () => {
      rerender({ stt: { ...stt, isListening: false, isProcessing: false } });
    });

    expect(onSend).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });

  it('V5 ⭐ 没在录音时 finish() ⇒ 不会悬着等（直接 idle）', async () => {
    const stt = makeStt();
    const { result, onSend } = renderTurn(stt);

    await act(async () => {
      result.current.finish();
    });

    expect(stt.stopListening).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });

  it('V6 ⭐ cancel() ⇒ 丢弃识别结果，不发送', async () => {
    const stt = makeStt({ isListening: true, transcript: '不该发出去的话' });
    const { result, rerender, onSend } = renderTurn(stt);

    await act(async () => {
      result.current.finish();
    });
    await act(async () => {
      result.current.cancel();
    });
    await act(async () => {
      rerender({ stt: { ...stt, isListening: false, isProcessing: false } });
    });

    expect(stt.cancelListening).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });
});

describe('useVoiceTurn —— 听回复', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = true;
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  it('V7 ⭐ 流式增量按句播报（第一句生成完就念，不等整段）', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    await settle();

    expect(texts()).toEqual(['好的，我来处理。']);
    // ⭐ 头像口型事件
    expect(h.emit).toHaveBeenCalledWith('avatar:speak', { text: '好的，我来处理。' });

    await act(async () => {
      result.current.feedStreamText('已经派给设计师了。');
    });
    await settle();
    expect(texts()).toEqual(['好的，我来处理。', '已经派给设计师了。']);
  });

  it('V8 ⭐ 尾部残句在 endStream() 时播掉', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理');
    });
    await settle();
    expect(h.spoken).toHaveLength(0); // 还没成句

    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(texts()).toEqual(['好的，我来处理']);
  });

  it('V9 ⭐ 播报稿规整：围栏代码块不念出来', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('看这段：\n```js\nconst a = 1;\n```\n好的。');
      result.current.endStream();
    });
    await settle();

    const joined = texts().join('|');
    expect(joined).not.toContain('const a');
    expect(joined).toContain('好的');
  });

  it('V10 ⭐ interrupt() ⇒ 只打断播报，不开始聆听', async () => {
    h.state.autoResolve = false;
    const { result, stt } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    await act(async () => {
      result.current.interrupt();
    });

    expect(h.stopSpeech).toHaveBeenCalled();
    expect(stt.startListening).not.toHaveBeenCalled();
    expect(result.current.phase).toBe('idle');
  });

  it('V11 ⭐ 打断后 endStream() 不再 flush 残句（不把半句话念出来）', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理');
    });
    await act(async () => {
      result.current.interrupt();
    });
    await act(async () => {
      result.current.endStream();
    });
    await settle();

    expect(h.spoken).toHaveLength(0);
  });

  it('V12 ⭐ 语音语境里的后台唤醒（派工回报）照样播报', async () => {
    const { result, onSend } = await renderArmedTurn();

    // 本回合的回复先结束（没有正文增量也必须回收 phase，见 V21）
    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(result.current.phase).toBe('idle');

    // 之后后台唤醒带来新流 —— 不是本回合发起的，但在语音语境里 ⇒ 照样播报。
    await act(async () => {
      result.current.feedStreamText('派工完成了：首页已上线。');
      result.current.endStream();
    });
    await settle();

    expect(texts()).toContain('派工完成了：首页已上线。');
    expect(onSend).toHaveBeenCalledTimes(1); // 只发过语音回合那一次
    expect(result.current.phase).toBe('idle');
  });

  it('V13 ⭐ 串行：上一句没念完，下一句不会叠上来', async () => {
    h.state.autoResolve = false;
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。');
      result.current.feedStreamText('第二句。');
    });
    await settle();
    expect(texts()).toEqual(['第一句。']);

    await finishSpeaking();
    expect(texts()).toEqual(['第一句。', '第二句。']);
  });
});

/**
 * ⭐⭐ 播报门控 —— 修复前是**无条件播报**：
 *   ① 打字发的消息 / 排队消息 / 无关后台回复全被朗读；
 *   ② 每句播报 `emit('avatar:speak')` ⇒ `useSTT` 立刻 `stopListening()`
 *      ⇒ **用户正在输入框听写时被中途掐断**（直接违背「语音输入完整」）。
 */
describe('useVoiceTurn —— 播报门控（语音语境 + 听写保护 + 入口可恢复）', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = true;
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  it('V19 ⭐ 没进语音语境（打字发送 / 无关后台回复）⇒ **不播报**，也不发 avatar:speak', async () => {
    const stt = makeStt();
    const { result } = renderTurn(stt);

    await act(async () => {
      result.current.feedStreamText('这是打字发的消息的回复。');
    });
    // ⭐ 先给足时间再断言：流式期间就会念出来，不能靠 endStream 的兜底掩盖。
    await settle();
    expect(h.spoken).toHaveLength(0);
    // ⭐ 绝不能发 avatar:speak —— 它会让 useSTT 立刻停录
    expect(h.emit).not.toHaveBeenCalledWith('avatar:speak', expect.anything());

    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(h.spoken).toHaveLength(0);
    expect(result.current.phase).toBe('idle');
  });

  it('V20 ⭐ 用户正在听写时回复到达 ⇒ **不播报**（不掐断听写）', async () => {
    const { result, stt, rerender } = await renderArmedTurn();

    // 用户在输入框开始听写
    await act(async () => {
      rerender({ stt: { ...stt, isListening: true } });
    });

    await act(async () => {
      result.current.feedStreamText('回复到了，但用户正在听写。');
      result.current.endStream();
    });
    await settle();

    expect(h.spoken).toHaveLength(0);
    expect(h.emit).not.toHaveBeenCalledWith('avatar:speak', expect.anything());
  });

  it('V21 ⭐ 回复里没有正文增量（纯工具 / 报错 / 空回复）⇒ 入口必须可恢复', async () => {
    const { result } = await renderArmedTurn();
    expect(result.current.phase).toBe('thinking');

    await act(async () => {
      result.current.endStream(); // 全程没有任何 text_delta
    });
    await settle();

    // ⭐ 修复前只有 prev === 'speaking' 才回收 ⇒ 永远卡在 thinking，而该阶段没有按钮
    expect(result.current.phase).toBe('idle');
  });

  it('V22 ⭐ disarm()（打字发送）⇒ 退出语音语境，之后的回复不播报', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.disarm();
    });
    await act(async () => {
      result.current.feedStreamText('打字发的消息的回复。');
    });
    await settle(); // ⭐ 流式期间就要断言，不能靠 endStream 兜底
    expect(h.spoken).toHaveLength(0);

    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(h.spoken).toHaveLength(0);
  });

  it('V23 ⭐ disarm() 作废正在排队的播报（不留半句话）', async () => {
    h.state.autoResolve = false;
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。');
      result.current.feedStreamText('第二句。');
    });
    await settle();
    expect(texts()).toEqual(['第一句。']);

    await act(async () => {
      result.current.disarm();
    });
    await finishSpeaking();

    expect(texts()).toEqual(['第一句。']); // 第二句已被作废
  });
});

/**
 * ⭐ 播报失败要看得见 —— 修复前失败是**完全静默**的（只有 `console.warn`）：
 * 用户说了话、CEO 也回了话，却听不到任何声音也不知道为什么
 * （没配 TTS / 凭据过期 / 浏览器不支持）。
 *
 * 判别力说明：
 *   - V15 钉住「用户自己打断不算故障」—— 漏了这条，每次正常 barge-in 都会误报。
 *   - V16 / V17 钉住「提示会作废」—— 否则上一回合的红字会一直挂在新回合上。
 */
describe('useVoiceTurn —— 播报失败上浮', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = false; // 句子一直念着 ⇒ 手动触发失败
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  /** 播一句并让它失败，返回 hook 视图（必须先进入语音语境才播报）。 */
  async function failOneSentence(
    reason: unknown,
  ): Promise<Awaited<ReturnType<typeof renderArmedTurn>>> {
    const view = await renderArmedTurn();
    await act(async () => {
      view.result.current.feedStreamText('好的，我来处理。');
    });
    await settle();
    expect(h.spoken).toHaveLength(1);

    await act(async () => {
      h.spoken[0].onError?.(reason);
    });
    await settle();
    return view;
  }

  it('V14 ⭐ 播报失败 ⇒ speechError 可见（带原因 + 告诉用户正文在哪）', async () => {
    const { result } = await failOneSentence(new Error('凭据过期'));

    expect(result.current.speechError).toContain('凭据过期');
    expect(result.current.speechError).toContain('回复内容已显示在会话里');
  });

  it('V15 ⭐ 浏览器原生 interrupted ⇒ **不**算故障（不弹红字）', async () => {
    const { result } = await failOneSentence(new Error('interrupted'));

    expect(result.current.speechError).toBeNull();
  });

  it('V16 ⭐ 新回合 start() ⇒ 上一回合的失败提示作废', async () => {
    const { result } = await failOneSentence(new Error('凭据过期'));
    expect(result.current.speechError).not.toBeNull();

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.speechError).toBeNull();
  });

  it('V17 ⭐ interrupt() ⇒ 失败提示作废（那是他自己停的）', async () => {
    const { result } = await failOneSentence(new Error('凭据过期'));
    expect(result.current.speechError).not.toBeNull();

    await act(async () => {
      result.current.interrupt();
    });

    expect(result.current.speechError).toBeNull();
  });

  it('V18 ⭐ 浏览器语音合成静默空转（无 start 直接 end）⇒ speechError 可见', async () => {
    h.state.neverStart = true; // ⭐ 真实浏览器取证到过：一次 start 都不给就直接 end
    h.state.autoResolve = true;
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    await settle();

    expect(h.spoken).toHaveLength(1);
    expect(result.current.speechError).toContain('未实际发声');
  });
});

/**
 * ⭐⭐ **回合结束 ≠ 播报结束** —— 真实浏览器取证（2026-12-25，plan 197 §10）。
 *
 * 取证：一段 5 句的回复播了约 20 秒，而 `endStream()` 在第一句刚开始播时
 * （`t=9364`）就把 phase 收回 idle ⇒ 用户在整段播报期间**看不到「正在播报…」、
 * 也点不到「打断」**。修复前只有「流式期间」算 speaking。
 */
describe('useVoiceTurn —— 回合结束 ≠ 播报结束', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = false; // 句子一直念着 ⇒ 队列一直在播
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  it('V24 ⭐ 队列还在播时 endStream() ⇒ **保持 speaking**（看得见「正在播报…」+ 能打断）', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。');
    });
    await settle();
    expect(result.current.phase).toBe('speaking');

    await act(async () => {
      result.current.endStream(); // CEO 回合终态，但第一句还没念完
    });
    await settle();

    // ⭐ 修复前这里是 idle ⇒ 播报期间入口不可打断、也没有任何「正在播报」的提示。
    expect(result.current.phase).toBe('speaking');
    expect(result.current.isSpeaking).toBe(true);
  });

  it('V25 ⭐ 队列播完 ⇒ 自动回 idle（不留一个永远 speaking 的入口）', async () => {
    const { result } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。');
    });
    await settle();
    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(result.current.phase).toBe('speaking');

    await finishSpeaking(); // 队列排空

    expect(result.current.phase).toBe('idle');
    expect(result.current.isSpeaking).toBe(false);
  });

  it('V26 ⭐ 播报期间开新回合（barge-in）⇒ listening 不被队列回调覆盖', async () => {
    const { result, stt } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。');
    });
    await settle();
    await act(async () => {
      result.current.endStream();
    });
    await settle();
    expect(result.current.phase).toBe('speaking');

    await act(async () => {
      await result.current.start();
    });
    expect(stt.startListening).toHaveBeenCalled();
    expect(result.current.phase).toBe('listening');

    // 被打断的那句迟到收尾 ⇒ 队列再 notify 一次，**不能**把 listening 覆盖成 idle。
    await finishSpeaking();
    expect(result.current.phase).toBe('listening');
  });
});

/**
 * ⭐⭐ 听写保护（补）：**已排队的句子也必须停**（2026-12-25 真实浏览器取证，plan 197 §12）。
 *
 * 门控 2（`feedStreamText` 里 `stt.isListening` ⇒ 不 push）只挡「听写开始**后**才到的正文」。
 * 但队列里**已经排好**的句子会继续播，而每句开播都会 `emit('avatar:speak')`
 * ⇒ `useSTT` 立刻 `stopListening()` ⇒ 用户刚开的听写被**下一句**掐断。
 *
 * 实测：播报队列还有句子时点输入区 🎙 ⇒ 聆听正常开始，约 6.2s 后第 3 句开播 ⇒ 听写被掐断。
 */
describe('useVoiceTurn —— 听写开始时已排队的句子必须停', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = false; // 第一句一直念着 ⇒ 第二句还排着
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  it('V27 ⭐ 听写开始 ⇒ 在播的句子被停、排队的不再开播（否则下一句会掐断听写）', async () => {
    const { result, rerender, stt } = await renderArmedTurn();

    await act(async () => {
      result.current.feedStreamText('第一句。第二句。');
    });
    await settle();
    expect(result.current.phase).toBe('speaking');
    const spokenBefore = h.spoken.length;
    expect(spokenBefore).toBe(1); // 第一句在播，第二句还在队列里

    // 用户点输入区 🎙 ⇒ `stt.isListening` 变 true（**听写**，不是语音回合）
    await act(async () => {
      rerender({ stt: { ...stt, isListening: true } });
    });
    await settle();

    expect(h.stopSpeech).toHaveBeenCalled(); // 在播的那句被停
    expect(result.current.phase).toBe('idle'); // 入口不再假装「正在播报」

    // ⭐ 关键：把在播那句收尾后，**不会再有新句子开播**
    //   （否则它的 `emit('avatar:speak')` 会让 useSTT 立刻停录 ⇒ 听写被掐断）。
    await finishSpeaking();
    await settle();
    expect(h.spoken.length).toBe(spokenBefore);
  });

  it('V28 ⭐ 听写开始时若还在等 CEO（thinking）⇒ 阶段不变（只停播报）', async () => {
    const { result, rerender, stt } = await renderArmedTurn();
    expect(result.current.phase).toBe('thinking');

    await act(async () => {
      rerender({ stt: { ...stt, isListening: true } });
    });
    await settle();

    expect(result.current.phase).toBe('thinking');
  });
});

/**
 * ⭐⭐ plan 197 §29（2026-12-26 用户真机反馈「无法打断 / 停留 4s 就自动结束语音对话」）
 *
 * 三件事：
 *   ① **连续对话循环**（`autoRelisten`）：一轮播完自动重新聆听 —— 用户没显式停止
 *      （✕ / 打断）会话就不结束；关闭（不传）⇒ V25 的旧行为不变；
 *   ② **回声门控接线**：队列 `isSpeaking` 变化 ⇒ `stt.setPlaybackGate` 开关
 *      （播报期间麦克风保持开着，由 useSTT 忽略 VAD + 关门丢回声音频）；
 *   ③ **`interruptPlayback`**：barge-in 只停播报、不结束聆听会话。
 */
describe('useVoiceTurn —— 连续对话循环（§29）', () => {
  beforeEach(() => {
    h.spoken.length = 0;
    h.state.autoResolve = false;
    h.state.neverStart = false;
    h.stopSpeech.mockReset();
    h.emit.mockReset();
  });

  /** 语音语境 + autoRelisten。 */
  async function renderLoopTurn(onSend = vi.fn()) {
    const stt = makeStt({ isListening: true, transcript: '帮我派个活' });
    const view = renderTurn(stt, onSend, { autoRelisten: true });
    await act(async () => {
      view.result.current.finish();
    });
    await act(async () => {
      view.rerender({
        stt: {
          ...stt,
          isListening: false,
          isProcessing: false,
          finalTranscript: '帮我派个活。',
        },
      });
    });
    return { ...view, stt, onSend };
  }

  it('V29 ⭐ 播完（队列排空）⇒ 仍在聆听（会话不结束），麦克风不重复重启', async () => {
    const { result, stt } = await renderLoopTurn();

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    await settle();
    expect(result.current.phase).toBe('speaking');
    const startCallsBefore = (stt.startListening as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => {
      result.current.endStream(); // CEO 回合终态（队列还在播 ⇒ 保持 speaking）
    });
    await settle();

    await finishSpeaking(); // 队列排空

    // ⭐ 修复前这里是 idle ⇒ 用户视角「会话自己结束了」。
    expect(result.current.phase).toBe('listening');
    // ⭐ §33：麦克风在**发送后**就重开了（见 V34）⇒ 播完不得再重启一次
    //   （重启 = 中间那段空窗期，barge-in 就断了）。
    expect(stt.startListening).toHaveBeenCalledTimes(startCallsBefore);
  });

  it('V30 ⭐ 关闭 autoRelisten ⇒ 播完回 idle（V25 旧行为不变）', async () => {
    const stt = makeStt({ isListening: true, transcript: '帮我派个活' });
    const view = renderTurn(stt);
    await act(async () => {
      view.result.current.finish();
    });
    await act(async () => {
      view.rerender({
        stt: { ...stt, isListening: false, isProcessing: false, finalTranscript: '帮我派个活。' },
      });
    });
    await act(async () => {
      view.result.current.feedStreamText('好的。');
      view.result.current.endStream();
    });
    await finishSpeaking();
    expect(view.result.current.phase).toBe('idle');
  });

  it('V31 ⭐ 队列 isSpeaking ⇒ setPlaybackGate 跟随开关（回声门控接线）', async () => {
    const setPlaybackGate = vi.fn();
    const stt = makeStt({ isListening: true, transcript: '帮我派个活', setPlaybackGate });
    const view = renderTurn(stt, vi.fn(), { autoRelisten: true });
    await act(async () => {
      view.result.current.finish();
    });
    await act(async () => {
      view.rerender({
        stt: { ...stt, isListening: false, isProcessing: false, finalTranscript: '帮我派个活。' },
      });
    });
    const gateCalls = () => setPlaybackGate.mock.calls.map((c) => c[0]);

    await act(async () => {
      view.result.current.feedStreamText('好的。');
    });
    await settle();
    expect(gateCalls()).toContain(true); // 播报开始 ⇒ 门控开（麦克风保持聆听）

    await act(async () => {
      view.result.current.interrupt(); // 用户打断
    });
    expect(gateCalls()).toContain(false); // 播报停 ⇒ 门控关（丢弃回声窗口）
  });

  it('V32 ⭐ interruptPlayback ⇒ 停播报、麦克风不重启、回到聆听（自聆听会话）', async () => {
    const { result, stt } = await renderLoopTurn();

    // 开启语音回合自己的聆听（门控 barge-in 场景：麦克风一直开着）
    await act(async () => {
      await result.current.start();
    });
    const startCalls = (stt.startListening as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => {
      result.current.feedStreamText('好的，我来处理。');
    });
    await settle();
    expect(result.current.phase).toBe('speaking');

    await act(async () => {
      result.current.interruptPlayback();
    });

    expect(h.stopSpeech).toHaveBeenCalled();
    expect(stt.startListening).toHaveBeenCalledTimes(startCalls); // **不**重启麦克风
    expect(result.current.phase).toBe('listening');
  });

  it('V33 ⭐ 空 finish（没识别到文本）+ autoRelisten ⇒ 重新聆听而不是 idle', async () => {
    const stt = makeStt({ isListening: true });
    const view = renderTurn(stt, vi.fn(), { autoRelisten: true });
    await act(async () => {
      view.result.current.finish();
    });
    await act(async () => {
      view.rerender({ stt: { ...stt, isListening: false, isProcessing: false } });
    });
    expect(view.result.current.phase).toBe('listening');
    expect(stt.startListening).toHaveBeenCalled();
  });

  it('V34 ⭐⭐ §33 自动发送后麦克风立刻重开（回复播报期间 barge-in 才可能发生）', async () => {
    const setPlaybackGate = vi.fn();
    const stt = makeStt({ isListening: true, transcript: '帮我查天气', setPlaybackGate });
    const view = renderTurn(stt, vi.fn(), { autoRelisten: true });
    await act(async () => view.result.current.finish());
    await act(async () =>
      view.rerender({
        stt: { ...stt, isListening: false, isProcessing: false, finalTranscript: '帮我查一下天气。' },
      }),
    );

    // ⭐ 修复前：麦克风要等**队列播完**才重开 ⇒ 整个 thinking + speaking 期间没在录
    //   （回声门控 / noteLevel / barge-in 全部不可达）⇒ 真机「还是打不断」。
    expect(stt.startListening).toHaveBeenCalledTimes(1);
    expect(view.result.current.phase).toBe('listening');

    // 播报开始 ⇒ 门控开着，且这是同一场聆听（麦克风一直在录）
    await act(async () => view.result.current.feedStreamText('好的，我看看。'));
    await settle();
    expect(view.result.current.phase).toBe('speaking');
    expect(setPlaybackGate.mock.calls.map((c) => c[0])).toContain(true);

    // barge-in（回声门控持续大声）⇒ 停播报、**不**重启麦克风、回到聆听
    await act(async () => view.result.current.interruptPlayback());
    expect(view.result.current.phase).toBe('listening');
    expect(stt.startListening).toHaveBeenCalledTimes(1);
  });

  it('V35 ⭐⭐ §33 ✕ 取消后队列播完不得再续听（退出对话要退得掉）', async () => {
    const { result, stt } = await renderLoopTurn();
    await act(async () => result.current.feedStreamText('好的，我来处理。'));
    await settle();
    expect(result.current.phase).toBe('speaking');
    const startCalls = (stt.startListening as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => result.current.cancel()); // 用户在 CEO 还在流式输出时按 ✕
    expect(result.current.phase).toBe('idle');
    // CEO 的流在 ✕ **之后**才结束（真实时序：✕ 不会掐断已在跑的回复）
    await act(async () => result.current.endStream());

    await finishSpeaking(); // 队列排空
    // ⭐ 修复前：队列排空 ⇒ 自动续听 ⇒ 麦克风又被打开，✕ 白按了。
    expect(result.current.phase).toBe('idle');
    expect(stt.startListening).toHaveBeenCalledTimes(startCalls);
  });

  it('V36 ⭐ §33 播报中的空回合（噪声误触发）不得掐掉 CEO 的回复', async () => {
    const stt = makeStt({ isListening: true, transcript: '帮我查天气' });
    const view = renderTurn(stt, vi.fn(), { autoRelisten: true });
    await act(async () => view.result.current.finish());
    await act(async () =>
      view.rerender({
        stt: { ...stt, isListening: false, isProcessing: false, finalTranscript: '帮我查天气。' },
      }),
    );
    await act(async () => view.result.current.feedStreamText('好的，我看看。'));
    await settle();
    expect(view.result.current.phase).toBe('speaking');
    // ⭐ 发送后的 `start()`（barge-in 语义）本来就会停一次队列 ⇒ 从这里开始记
    h.stopSpeech.mockClear();

    // 噪声误触发一个空回合（重新开录 ⇒ 什么也没识别到 ⇒ 空文本）
    await act(async () => view.rerender({ stt: { ...stt, isListening: true, transcript: '' } }));
    await act(async () => view.result.current.finish());
    await act(async () =>
      view.rerender({
        stt: { ...stt, isListening: false, isProcessing: false, transcript: '', finalTranscript: '' },
      }),
    );
    // ⭐ 空回合不得走 `start()`（它是 barge-in 语义，会 queue.stop() 掐掉正在播的回复）。
    expect(h.stopSpeech).not.toHaveBeenCalled();
    expect(view.result.current.phase).toBe('speaking');
  });
});
