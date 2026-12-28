// @vitest-environment jsdom
/**
 * hooks/__tests__/useSttEchoGate.test.ts —— 回声门控（plan 197 §29/§30）。
 *
 * 钉住七条契约：
 *  1. 门控开 ⇒ VAD 事件被忽略（CEO 的声音不能被当成用户输入）；
 *  2. 开门 mark 回声窗口恰一次；关门 drop 恰一次；
 *  3. 暖机期（开门后 `BARGE_IN_WARMUP_MS` 内）持续大声**不**触发
 *     （TTS 起音瞬态 / 回声爬升期）；
 *  4. 越过门槛持续 ≥ `BARGE_IN_SUSTAIN_MS` ⇒ `onBargeIn` 恰好**一次**；
 *     低于门槛 / 瞬态响声不触发；
 *  5. ⭐ 自适应门槛（§30）：持续中电平（AEC 残余回声量级）会抬高底噪
 *     ⇒ 门槛随之抬高，同样电平不再触发；更响的真人说话仍能触发；
 *  6. 每次开关门后 barge-in 检测重新武装（fired 标志复位）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useSttEchoGate,
  BARGE_IN_ABS_LEVEL,
  BARGE_IN_CEILING,
  BARGE_IN_SUSTAIN_MS,
  BARGE_IN_WARMUP_MS,
} from '../useSttEchoGate';

describe('useSttEchoGate —— 回声门控', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(onBargeIn = vi.fn()) {
    const dropEcho = vi.fn();
    const markEchoWindow = vi.fn();
    const optionsRef = { current: { onBargeIn } };
    const view = renderHook(() =>
      useSttEchoGate({ optionsRef, markEchoWindow, dropEcho }),
    );
    return { ...view, onBargeIn, dropEcho, markEchoWindow, optionsRef };
  }

  it('⭐ 默认关闭：VAD 放行、关门不丢音频', () => {
    const { result, dropEcho } = setup();
    expect(result.current.allowVadEvents()).toBe(true);
    act(() => result.current.setPlaybackGate(false)); // 幂等：本来就关着
    expect(dropEcho).not.toHaveBeenCalled();
  });

  it('⭐⭐ 门控开 ⇒ VAD 被忽略；门控关 ⇒ 放行 + 丢回声窗口恰一次', () => {
    const { result, dropEcho, markEchoWindow } = setup();
    act(() => result.current.setPlaybackGate(true));
    expect(result.current.allowVadEvents()).toBe(false);
    expect(markEchoWindow).toHaveBeenCalledTimes(1); // 开门即标记回声窗口起点
    act(() => result.current.setPlaybackGate(false));
    expect(result.current.allowVadEvents()).toBe(true);
    expect(dropEcho).toHaveBeenCalledTimes(1);
  });

  it('⭐⭐ 暖机期内持续大声不触发（TTS 起音瞬态 / 回声爬升期）', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));

    // 暖机期内再响也不判打断
    for (let t = 0; t < BARGE_IN_WARMUP_MS - 50; t += 100) {
      act(() => vi.advanceTimersByTime(100));
      act(() => result.current.noteLevel(0.9));
    }
    expect(onBargeIn).not.toHaveBeenCalled();

    // 暖机期过后，正常计时
    act(() => vi.advanceTimersByTime(100)); // 越过 WARMUP
    act(() => result.current.noteLevel(0.9)); // 记起点
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 20));
    act(() => result.current.noteLevel(0.9));
    expect(onBargeIn).toHaveBeenCalledTimes(1);
  });

  it('⭐⭐ 持续大声 ≥ BARGE_IN_SUSTAIN_MS ⇒ onBargeIn 恰好一次', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));

    act(() => result.current.noteLevel(0.3)); // 第一帧：记起点
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS - 50));
    act(() => result.current.noteLevel(0.3));
    expect(onBargeIn).not.toHaveBeenCalled(); // 还不够久

    act(() => vi.advanceTimersByTime(60));
    act(() => result.current.noteLevel(0.3));
    expect(onBargeIn).toHaveBeenCalledTimes(1);

    // 持续再响也不重复触发（一次门控周期只打断一次）
    act(() => vi.advanceTimersByTime(500));
    act(() => result.current.noteLevel(0.3));
    expect(onBargeIn).toHaveBeenCalledTimes(1);

    // ⭐ §31 —— 打断导致的关门把「开口时刻」传给录音器（保留用户开口后的话）；
    //   正常播完的关门不传（整段回声都丢）。
    const { result: r2, dropEcho: drop2 } = setup();
    act(() => r2.current.setPlaybackGate(true));
    act(() => r2.current.setPlaybackGate(false));
    expect(drop2).toHaveBeenLastCalledWith(undefined);
    act(() => r2.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));
    act(() => r2.current.noteLevel(0.9));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 20));
    act(() => r2.current.noteLevel(0.9));
    act(() => r2.current.setPlaybackGate(false));
    expect(drop2).toHaveBeenLastCalledWith(expect.any(Number));
  });

  it('⭐⭐ 低于门槛 / 瞬态响声不触发（防回声与咳嗽误判）', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));

    // 稳定低于门槛（安静底噪）
    for (let i = 0; i < 40; i++) {
      act(() => vi.advanceTimersByTime(50));
      act(() => result.current.noteLevel(0.02));
    }
    expect(onBargeIn).not.toHaveBeenCalled();

    // 瞬态超过门槛后马上回落 ⇒ 计时清零
    act(() => result.current.noteLevel(0.9));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS - 10));
    act(() => result.current.noteLevel(0.01));
    act(() => vi.advanceTimersByTime(2000));
    act(() => result.current.noteLevel(0.9));
    expect(onBargeIn).not.toHaveBeenCalled();
  });

  it('⭐⭐⭐ 自适应门槛：持续中电平回声抬高底噪 ⇒ 同样电平不再触发，更响的说话仍能触发', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));

    // AEC 残余回声量级（0.10，高于绝对下限 0.12？不——0.10 < 0.12 ⇒ 走底噪跟随）：
    // 持续喂入 ⇒ 底噪估计爬向 0.10 ⇒ 门槛爬向 0.30（0.10 × RATIO 3）。
    const echoLevel = 0.1;
    for (let i = 0; i < 300; i++) {
      act(() => result.current.noteLevel(echoLevel));
    }
    expect(onBargeIn).not.toHaveBeenCalled(); // 回声本身绝不触发

    // 此刻门槛 ≈ 0.30：0.25（轻声说话）低于门槛，且会把底噪再抬一点，
    // 但绝不触发 barge-in —— 回声 / 轻声不会打断 CEO 播报：
    act(() => result.current.noteLevel(0.25));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 20));
    act(() => result.current.noteLevel(0.25));
    expect(onBargeIn).not.toHaveBeenCalled();

    // 更响的真人说话（0.9）仍能触发：
    act(() => result.current.noteLevel(0.9)); // 高于门槛 ⇒ 记起点
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 20));
    act(() => result.current.noteLevel(0.9));
    expect(onBargeIn).toHaveBeenCalledTimes(1);
  });

  it('⭐⭐ 绝对下限：底噪极低时门槛收敛到 BARGE_IN_ABS_LEVEL（轻声也能打断）', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));

    // 安静房间：底噪 0.01 ⇒ 门槛 = max(0.03, ABS)=ABS
    for (let i = 0; i < 50; i++) {
      act(() => result.current.noteLevel(0.01));
    }
    // 略高于绝对下限的轻声说话 ⇒ 可打断
    act(() => result.current.noteLevel(BARGE_IN_ABS_LEVEL + 0.05));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 20));
    act(() => result.current.noteLevel(BARGE_IN_ABS_LEVEL + 0.05));
    expect(onBargeIn).toHaveBeenCalledTimes(1);
    expect(BARGE_IN_CEILING).toBeGreaterThan(BARGE_IN_ABS_LEVEL); // 门限关系健全
  });

  it('⭐⭐ 再次开门 ⇒ barge-in 检测重新武装（可多次打断）', () => {
    const { result, onBargeIn } = setup();
    act(() => result.current.setPlaybackGate(true));
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));
    act(() => result.current.noteLevel(0.9));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 10));
    act(() => result.current.noteLevel(0.9));
    expect(onBargeIn).toHaveBeenCalledTimes(1);

    act(() => result.current.setPlaybackGate(false)); // 播报停了
    act(() => result.current.setPlaybackGate(true)); // 下一轮播报开始
    act(() => vi.advanceTimersByTime(BARGE_IN_WARMUP_MS + 10));
    act(() => result.current.noteLevel(0.9));
    act(() => vi.advanceTimersByTime(BARGE_IN_SUSTAIN_MS + 10));
    act(() => result.current.noteLevel(0.9));
    expect(onBargeIn).toHaveBeenCalledTimes(2);
  });
});
