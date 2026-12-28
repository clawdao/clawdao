/**
 * services/voice/__tests__/audio-player.test.ts
 *
 * 守的是**播放器的两条硬契约**：① `speak()` 播完才 resolve；② `stop()` 后必须尽快 resolve。
 *
 * ⭐ 判别力说明：
 *   - 「合成期间被 stop ⇒ 不再播放」这条钉住了异步竞态 ——
 *     如果实现漏了 `done` 检查，用户打断后那句还是会念出来（实测过的 bug 形态）。
 *   - 「stop 契约」这条如果被破坏，队列会永远等下去 ⇒ 后续句子全部卡死。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  synthesize: vi.fn(),
  speakWithWebSpeech: vi.fn(),
  stopSpeech: vi.fn(),
  isWebSpeechSynthesisSupported: vi.fn(),
}));

vi.mock('../../tts', () => ({
  synthesize: mocks.synthesize,
  speakWithWebSpeech: mocks.speakWithWebSpeech,
  stopSpeech: mocks.stopSpeech,
  isWebSpeechSynthesisSupported: mocks.isWebSpeechSynthesisSupported,
}));

import { createAudioSpeechPlayer } from '../audio-player';
import type { TTSOptions } from '../../tts';

/** 记录每一次 `start()` / `stop()` 的假音源。 */
class FakeSourceNode {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  connect(): void {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
    this.onended?.();
  }
}

const createdNodes: FakeSourceNode[] = [];

class FakeAudioContext {
  state = 'running';
  destination = {};
  createBufferSource(): FakeSourceNode {
    const node = new FakeSourceNode();
    createdNodes.push(node);
    return node;
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const apiOptions: TTSOptions = { provider: 'edge-tts' };

describe('createAudioSpeechPlayer —— 合成播放', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    createdNodes.length = 0;
    mocks.synthesize.mockReset();
    mocks.speakWithWebSpeech.mockReset();
    mocks.stopSpeech.mockReset();
    // ⭐ 默认「浏览器语音不可用」⇒ 合成失败走原来的 onError 路径（P5 / E1 / E6 不变）；
    //   降级那一支由文件末尾的 F 组单独打开。
    mocks.isWebSpeechSynthesisSupported.mockReset();
    mocks.isWebSpeechSynthesisSupported.mockReturnValue(false);
    mocks.synthesize.mockResolvedValue({ duration: 1 } as unknown as AudioBuffer);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('P1 ⭐ 合成 → 播放 → 播完才 resolve', async () => {
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });
    let resolved = false;
    const speaking = player.speak('你好。').then(() => {
      resolved = true;
    });

    await tick();
    expect(createdNodes).toHaveLength(1);
    expect(createdNodes[0].started).toBe(true);
    expect(resolved).toBe(false);

    createdNodes[0].onended?.();
    await speaking;
    expect(resolved).toBe(true);
  });

  it('P2 ⭐ stop 契约：正在播时 stop ⇒ speak 立刻 resolve', async () => {
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });
    const speaking = player.speak('你好。');
    await tick();

    player.stop();
    await expect(speaking).resolves.toBeUndefined();
    expect(mocks.stopSpeech).toHaveBeenCalled();
    expect(createdNodes[0].stopped).toBe(true);
  });

  it('P3 ⭐ 合成期间被 stop ⇒ 不再播放（异步竞态）', async () => {
    let releaseSynthesize: ((b: AudioBuffer) => void) | null = null;
    mocks.synthesize.mockImplementation(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          releaseSynthesize = resolve;
        }),
    );

    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });
    const speaking = player.speak('会被打断的一句。');
    await tick();

    player.stop();
    await speaking;

    // 合成结果在打断之后才回来 ⇒ 不允许再 start。
    releaseSynthesize?.({ duration: 1 } as unknown as AudioBuffer);
    await tick();

    expect(createdNodes).toHaveLength(0);
  });

  it('P4 ⭐ 浏览器原生分支走 speakWithWebSpeech，onEnd 触发 resolve', async () => {
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api', speed: 1.2 }),
    });
    const speaking = player.speak('你好。');

    expect(mocks.speakWithWebSpeech).toHaveBeenCalledTimes(1);
    expect(mocks.synthesize).not.toHaveBeenCalled();

    const call = mocks.speakWithWebSpeech.mock.calls[0];
    const handlers = call[1] as { onEnd: () => void };
    handlers.onEnd();
    await expect(speaking).resolves.toBeUndefined();
  });

  it('P5 ⭐ 合成失败 ⇒ speak 仍然 resolve（不卡死队列）', async () => {
    mocks.synthesize.mockRejectedValue(new Error('TTS 挂了'));
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });

    await expect(player.speak('会失败的一句。')).resolves.toBeUndefined();
    expect(createdNodes).toHaveLength(0);
  });

  it('P6 ⭐ 预合成与播放共用缓存（同一句只合成一次）', async () => {
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });

    await player.prepare?.('同一句话。');
    const speaking = player.speak('同一句话。');
    await tick();

    expect(mocks.synthesize).toHaveBeenCalledTimes(1);
    createdNodes[0].onended?.();
    await speaking;
  });

  it('P7 ⭐ prepare 失败不抛（留给 speak 报错）', async () => {
    mocks.synthesize.mockRejectedValue(new Error('预合成失败'));
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });

    await expect(player.prepare?.('一句。')).resolves.toBeUndefined();
  });

  it('P8 ⭐ 浏览器原生分支的 prepare 不合成', async () => {
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
    });
    await player.prepare?.('一句。');
    expect(mocks.synthesize).not.toHaveBeenCalled();
  });

  it('P9 ⭐ onSpeak / onInterrupt 回调被调用', async () => {
    const onSpeak = vi.fn();
    const onInterrupt = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => apiOptions,
      onSpeak,
      onInterrupt,
    });

    const speaking = player.speak('你好。');
    await tick();
    expect(onSpeak).toHaveBeenCalledWith('你好。');

    player.stop();
    await speaking;
    expect(onInterrupt).toHaveBeenCalled();
  });
});

/**
 * ⭐ 播报失败上浮（`onError`）—— 修复前失败是**完全静默**的（只有 `console.warn`）：
 * 用户说了话、CEO 也回了话，却听不到任何声音也不知道为什么。
 *
 * 判别力说明：
 *   - E2 钉住「被打断后迟到的失败不算错」—— 漏了 `done` 判断 ⇒ 用户一点打断
 *     反而弹一条红字，误报成故障。
 *   - E4/E5 钉住浏览器原生的 `interrupted` / `canceled` / `cancelled`
 *     不算错 —— 漏了正则 ⇒ 每次正常打断都误报。
 */
describe('createAudioSpeechPlayer —— 播报失败上浮', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    createdNodes.length = 0;
    mocks.synthesize.mockReset();
    mocks.speakWithWebSpeech.mockReset();
    mocks.stopSpeech.mockReset();
    // ⭐ 默认「浏览器语音不可用」⇒ 合成失败走原来的 onError 路径（P5 / E1 / E6 不变）；
    //   降级那一支由文件末尾的 F 组单独打开。
    mocks.isWebSpeechSynthesisSupported.mockReset();
    mocks.isWebSpeechSynthesisSupported.mockReturnValue(false);
    mocks.synthesize.mockResolvedValue({ duration: 1 } as unknown as AudioBuffer);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('E1 ⭐ 合成失败 ⇒ onError 带上「原因 + 那句话」，且 speak 仍 resolve', async () => {
    mocks.synthesize.mockRejectedValue(new Error('凭据过期'));
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions, onError });

    await expect(player.speak('会失败的一句。')).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledTimes(1);
    const [error, text] = onError.mock.calls[0];
    expect((error as Error).message).toBe('凭据过期');
    expect(text).toBe('会失败的一句。');
  });

  it('E2 ⭐ 被打断后迟到的合成失败 ⇒ **不**上抛（用户自己停的，不是故障）', async () => {
    let rejectSynthesize: ((e: unknown) => void) | null = null;
    mocks.synthesize.mockImplementation(
      () =>
        new Promise<AudioBuffer>((_resolve, reject) => {
          rejectSynthesize = reject;
        }),
    );
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions, onError });

    const speaking = player.speak('会被打断的一句。');
    await tick();
    player.stop();
    await speaking;

    rejectSynthesize?.(new Error('合成迟到失败'));
    await tick();

    expect(onError).not.toHaveBeenCalled();
  });

  it('E3 ⭐ 浏览器原生报错 ⇒ onError 上抛 + speak resolve', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    const speaking = player.speak('念不出来的一句。');
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as {
      onError: (e: unknown) => void;
    };
    handlers.onError(new Error('synthesis-failed'));
    await expect(speaking).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][1]).toBe('念不出来的一句。');
  });

  it('E4 ⭐ 浏览器原生的 interrupted / canceled 不算故障（Error 形态）', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    for (const reason of ['interrupted', 'canceled', 'cancelled']) {
      const speaking = player.speak(`一句。`);
      const handlers = mocks.speakWithWebSpeech.mock.calls.at(-1)?.[1] as {
        onError: (e: unknown) => void;
      };
      handlers.onError(new Error(reason));
      await speaking;
    }

    expect(onError).not.toHaveBeenCalled();
  });

  it('E5 ⭐ 浏览器原生的 canceled 不算故障（字符串形态）', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    const speaking = player.speak('一句。');
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as {
      onError: (e: unknown) => void;
    };
    handlers.onError('canceled');
    await speaking;

    expect(onError).not.toHaveBeenCalled();
  });

  it('E6 ⭐ 没传 onError 也不抛（失败路径永远不卡死队列）', async () => {
    mocks.synthesize.mockRejectedValue(new Error('TTS 挂了'));
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions });

    await expect(player.speak('一句。')).resolves.toBeUndefined();
  });

  /**
   * ⭐ 静默空转（真实浏览器取证，2026-12-25，内置 Browser / Electron）：
   * `speechSynthesis.speak()` 可能**一次 `start` 都不给就直接 `end`**
   * —— 队列以为「播完了」，用户一点声音都听不到，且此前**没有任何提示**。
   * 对照组：即使在真实点击处理函数里同步 `speak()` 也一样（不是缺用户手势）。
   */
  it('E7 ⭐ 浏览器没给 start 就直接 end ⇒ onError 上抛（静默空转不算成功）', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    const speaking = player.speak('其实没声音的一句。');
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as { onEnd: () => void };
    handlers.onEnd(); // ⭐ 没有先 onStart
    await expect(speaking).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as Error).message).toBe('浏览器语音合成未实际发声');
    expect(onError.mock.calls[0][1]).toBe('其实没声音的一句。');
  });

  it('E8 ⭐ 正常引擎 start → end ⇒ **不**上抛（不误报）', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    const speaking = player.speak('正常的一句。');
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as {
      onStart: () => void;
      onEnd: () => void;
    };
    handlers.onStart();
    handlers.onEnd();
    await expect(speaking).resolves.toBeUndefined();

    expect(onError).not.toHaveBeenCalled();
  });

  it('E9 ⭐ 被打断后迟到的 end ⇒ 不上抛（用户自己停的）', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => ({ provider: 'web-speech-api' }),
      onError,
    });

    const speaking = player.speak('被打断的一句。');
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as { onEnd: () => void };
    player.stop();
    await speaking;

    handlers.onEnd(); // 迟到
    expect(onError).not.toHaveBeenCalled();
  });
});

/**
 * F 组 —— **外部合成失败 ⇒ 自动降级到浏览器原生合成**（真机取证 2026-12-25）。
 *
 * ⭐ 为什么需要：桌面端默认 TTS 是 Edge TTS（外部免费服务），真机实测握手
 *   `403 Forbidden`（Microsoft 自 2026-10 起强制 v2 `Sec-MS-GEC`）⇒
 *   修复前整条「说 → 听回复」在**没有任何声音**的情况下断掉。
 *   现在：降级成功 ⇒ 用户听得到（不算失败，走 onDegraded）；降级也失败 ⇒ 才上抛 onError。
 */
describe('createAudioSpeechPlayer —— 外部合成失败降级', () => {
  beforeEach(() => {
    vi.stubGlobal('AudioContext', FakeAudioContext);
    createdNodes.length = 0;
    mocks.synthesize.mockReset();
    mocks.speakWithWebSpeech.mockReset();
    mocks.stopSpeech.mockReset();
    mocks.isWebSpeechSynthesisSupported.mockReset();
    mocks.isWebSpeechSynthesisSupported.mockReturnValue(true);
    mocks.synthesize.mockRejectedValue(new Error('Failed to connect to Edge TTS: 403 Forbidden'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('F1 ⭐ 合成失败 + 浏览器语音可用 ⇒ 降级播报，不上抛 onError', async () => {
    const onError = vi.fn();
    const onDegraded = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => apiOptions,
      onError,
      onDegraded,
    });

    const speaking = player.speak('会失败的一句。');
    await tick();

    expect(mocks.speakWithWebSpeech).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(onDegraded).toHaveBeenCalledTimes(1);
    expect((onDegraded.mock.calls[0][0] as Error).message).toContain('403');

    // 降级那一路播完才 resolve（队列不会卡住）。
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as {
      onStart: () => void;
      onEnd: () => void;
    };
    handlers.onStart();
    handlers.onEnd();
    await expect(speaking).resolves.toBeUndefined();
  });

  it('F2 ⭐ 降级后浏览器语音也报错 ⇒ 仍然上抛 onError（不能静默）', async () => {
    const onError = vi.fn();
    const onDegraded = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => apiOptions,
      onError,
      onDegraded,
    });

    const speaking = player.speak('一句。');
    await tick();
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as { onError: (e: Error) => void };
    handlers.onError(new Error('synthesis-failed'));

    await expect(speaking).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('F3 ⭐ 降级后静默空转（无 start 直接 end）⇒ 上抛 onError', async () => {
    const onError = vi.fn();
    const player = createAudioSpeechPlayer({ getOptions: () => apiOptions, onError });

    const speaking = player.speak('一句。');
    await tick();
    const handlers = mocks.speakWithWebSpeech.mock.calls[0][1] as { onEnd: () => void };
    handlers.onEnd(); // 没给 onStart

    await expect(speaking).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect((onError.mock.calls[0][0] as Error).message).toBe('浏览器语音合成未实际发声');
  });

  it('F4 ⭐ 被打断后迟到的合成失败 ⇒ 既不降级也不上抛', async () => {
    let rejectSynthesize: ((e: unknown) => void) | null = null;
    mocks.synthesize.mockImplementation(
      () =>
        new Promise<AudioBuffer>((_resolve, reject) => {
          rejectSynthesize = reject;
        }),
    );
    const onError = vi.fn();
    const onDegraded = vi.fn();
    const player = createAudioSpeechPlayer({
      getOptions: () => apiOptions,
      onError,
      onDegraded,
    });

    const speaking = player.speak('会被打断的一句。');
    await tick();
    player.stop();
    rejectSynthesize?.(new Error('迟到的失败'));

    await expect(speaking).resolves.toBeUndefined();
    expect(mocks.speakWithWebSpeech).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(onDegraded).not.toHaveBeenCalled();
  });
});
