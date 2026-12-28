// @vitest-environment node
/**
 * turn-end-detector.test.ts —— 两段式回合结束确认（plan 197 §27）。
 *
 * 钉住「900ms 停顿 ≠ 说完」这条真机教训：只有确认窗口内没有续说，才允许
 * 自动发送；用户重新开口 / 出现 interim 必须立刻取消待发送。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createTurnEndDetector,
  VOICE_DIALOG_SILENCE_MS,
  VOICE_DIALOG_CONFIRM_MS,
} from '../turn-end-detector';

describe('turn-end-detector —— 两段式回合结束确认', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('常量与 plan 197 §21/§27 对齐', () => {
    expect(VOICE_DIALOG_SILENCE_MS).toBe(700);
    expect(VOICE_DIALOG_CONFIRM_MS).toBe(800);
  });

  it('T1 停顿只进入确认窗口，确认期满才结束一次', () => {
    const onTurnEnd = vi.fn();
    const d = createTurnEndDetector({ onTurnEnd });
    d.onPause();
    expect(d.isPending()).toBe(true);
    vi.advanceTimersByTime(VOICE_DIALOG_CONFIRM_MS - 1);
    expect(onTurnEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
    expect(d.isPending()).toBe(false);
  });

  it('T2 续说确认窗口内重新开口 ⇒ 取消待发送（不会把半句话发出去）', () => {
    const onTurnEnd = vi.fn();
    const d = createTurnEndDetector({ onTurnEnd });
    d.onPause();
    vi.advanceTimersByTime(600);
    d.onSpeechStart();
    expect(d.isPending()).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(onTurnEnd).not.toHaveBeenCalled();
  });

  it('T3 续说后再次停顿 ⇒ 重新计时，仍只触发一次', () => {
    const onTurnEnd = vi.fn();
    const d = createTurnEndDetector({ onTurnEnd });
    d.onPause();
    vi.advanceTimersByTime(VOICE_DIALOG_CONFIRM_MS - 100); // 没到期
    d.onSpeechStart();
    d.onPause();
    vi.advanceTimersByTime(VOICE_DIALOG_CONFIRM_MS - 100); // 重新计时后仍未到期
    expect(onTurnEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
  });

  it('T4 Web Speech final 进入确认；随后 interim 取消；再 final 重新确认', () => {
    const onTurnEnd = vi.fn();
    const d = createTurnEndDetector({ onTurnEnd });
    d.onFinalText();
    vi.advanceTimersByTime(VOICE_DIALOG_CONFIRM_MS - 100); // 没到期
    d.onSpeechActivity(); // 用户还在说
    vi.advanceTimersByTime(2000);
    expect(onTurnEnd).not.toHaveBeenCalled();
    d.onFinalText();
    vi.advanceTimersByTime(VOICE_DIALOG_CONFIRM_MS);
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
  });

  it('T5 cancel / 重复 onPause 不产生重复触发或悬挂计时器', () => {
    const onTurnEnd = vi.fn();
    const d = createTurnEndDetector({ onTurnEnd, confirmMs: 500 });
    d.onPause();
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(onTurnEnd).not.toHaveBeenCalled();
    d.onPause();
    d.onPause();
    vi.advanceTimersByTime(500);
    expect(onTurnEnd).toHaveBeenCalledTimes(1);
  });
});
