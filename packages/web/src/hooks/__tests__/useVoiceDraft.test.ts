// @vitest-environment jsdom
/**
 * hooks/__tests__/useVoiceDraft.test.ts — v1.0.33-fix（语音输入直写输入框）
 *
 * 用户实测反馈（2026-10-22）：
 *   「语音输入有问题，不能直接将语音识别的文字输入到输入框里，怪怪的」
 *
 * 本 hook 负责三件事，逐条用测试钉住：
 *
 *   1. **实时显示** —— 聆听过程中，识别文字（已定稿 + 临时）必须出现在
 *      `displayValue` 里（即输入框里），而不是等停止录音。
 *   2. **收尾提交** —— 会话结束后，`onChange` 必须被调用一次，把识别文字
 *      追加进输入框（函数式更新 ⇒ 不覆盖用户手敲的文字）。
 *   3. **不重复 / 不丢** —— 同一段文字不能追加两次；下一场会话开始
 *      （transcript 清零）后，新文字仍然要能进框。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useVoiceDraft, type VoiceDraftStt } from '../useVoiceDraft';

/** 一个最小可用的 STT 状态（只保留 hook 关心的四个字段）。 */
function stt(partial: Partial<VoiceDraftStt> = {}): VoiceDraftStt {
  return {
    transcript: '',
    interimTranscript: '',
    isListening: false,
    isProcessing: false,
    ...partial,
  };
}

describe('useVoiceDraft — 语音文字直写输入框', () => {
  it('聆听过程中：识别文字实时出现在 displayValue 里（不用等停止录音）', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '', onChange }),
      { initialProps: { s: stt({ isListening: true, interimTranscript: '你好' }) } },
    );

    // 临时识别文字已经在框里
    expect(result.current.displayValue).toBe('你好');
    expect(result.current.isVoiceActive).toBe(true);

    // 已定稿的部分也实时进框
    rerender({
      s: stt({ isListening: true, transcript: '你好世界', interimTranscript: '你好' }),
    });
    expect(result.current.displayValue).toBe('你好世界你好');

    // 聆听过程中**不**写回输入框（避免与用户手敲打架）
    expect(onChange).not.toHaveBeenCalled();
  });

  it('会话结束：识别文字被追加进输入框（函数式更新，不覆盖已有文字）', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '已有草稿', onChange }),
      {
        initialProps: {
          s: stt({ isListening: true, transcript: '你好', interimTranscript: '世界' }),
        },
      },
    );

    // 聆听中：显示值 = 已有文字 + 识别文字
    expect(result.current.displayValue).toBe('已有草稿你好世界');

    // 会话结束（不聆听、不处理中）⇒ 提交
    rerender({ s: stt({ transcript: '你好世界' }) });
    expect(onChange).toHaveBeenCalledTimes(1);
    const updater = onChange.mock.calls[0][0];
    expect(typeof updater).toBe('function');
    expect(updater('已有草稿')).toBe('已有草稿你好世界');
  });

  it('同一段文字不会被追加两次', () => {
    const onChange = vi.fn();
    const { rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '', onChange }),
      { initialProps: { s: stt({ transcript: '你好' }) } },
    );

    expect(onChange).toHaveBeenCalledTimes(1);

    // 父组件因为别的原因重渲染 —— 不应再次提交
    rerender({ s: stt({ transcript: '你好' }) });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('下一场会话（transcript 清零）之后，新文字仍能进框', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '', onChange }),
      { initialProps: { s: stt({ transcript: '第一句' }) } },
    );
    expect(onChange).toHaveBeenCalledTimes(1);

    // 新会话开始：useSTT 把 transcript 清零
    rerender({ s: stt({ isListening: true }) });
    expect(result.current.displayValue).toBe('');

    // 新会话说话
    rerender({ s: stt({ isListening: true, transcript: '第二句' }) });
    expect(result.current.displayValue).toBe('第二句');

    // 新会话结束 ⇒ 第二句也要提交
    rerender({ s: stt({ transcript: '第二句' }) });
    expect(onChange).toHaveBeenCalledTimes(2);
    const updater = onChange.mock.calls[1][0];
    expect(updater('第一句')).toBe('第一句第二句');
  });

  it('API 型 provider：转写完成（isProcessing 翻 false）后才提交', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '', onChange }),
      {
        initialProps: {
          s: stt({ isProcessing: true, transcript: '转写好的文字' }),
        },
      },
    );

    // 转写窗口内：文字已经在框里可见，但还没提交
    expect(result.current.displayValue).toBe('转写好的文字');
    expect(onChange).not.toHaveBeenCalled();

    // 转写完成
    rerender({ s: stt({ transcript: '转写好的文字' }) });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('⭐ §33 commitOnEnd=false（对白模式自动发送）：文字不进输入框，也不重复显示', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ s }: { s: VoiceDraftStt }) =>
        useVoiceDraft({ stt: s, value: '', onChange, commitOnEnd: false }),
      { initialProps: { s: stt({ isListening: true, transcript: '帮我查天气' }) } },
    );

    // 聆听中：照样边说边出字
    expect(result.current.displayValue).toBe('帮我查天气');

    // 会话结束（自动发送已完成）⇒ 不写回输入框
    rerender({ s: stt({ transcript: '帮我查天气。' }) });
    expect(onChange).not.toHaveBeenCalled();
    // ⭐ 也不能还铺在输入框里（否则一按发送就重发一遇）
    expect(result.current.displayValue).toBe('');
  });
});
