/**
 * __tests__/plan080-event-noise.test.ts —— v1.0.34 / plan 080
 *
 * 盯的是「**空正文 text 事件在源头就被丢掉**」这件事（2026-11-01 真机卡死）。
 *
 * ⭐ 为什么要有**接线级**守卫（光测纯函数不够）：
 *   把 `isNoiseEvent` 写对了但**没接上**（或接在了 `busPublish` 之后），
 *   前端照样被 300~420 帧/秒的空帧淹死 ⇒ React #185 ⇒ 弹窗点不动。
 *   ⇒ G2 静态读源码：判据必须**在 `noteOutput` 之后**、**在订阅者/bus 之前**，
 *     且命中即 `return`。
 *
 * ⚠️ 静态扫描**先剥注释再匹配** —— 本仓在这个坑上栽过三次
 *   （fix-26 G7 / fix-27 G16 / fix-39 M5），详见 `helpers/strip-comments.ts`。
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isNoiseEvent } from '../event-noise';
import { stripComments } from './helpers/strip-comments';

const SRC_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'pi-runtime.ts');

describe('isNoiseEvent —— 判据真值表', () => {
  test('空正文 text 事件 ⇒ 噪声（这是真机上 300~420 帧/秒的那种帧）', () => {
    expect(isNoiseEvent({ type: 'text', payload: { text: '' } })).toBe(true);
  });

  test('非空 text ⇒ 不是噪声', () => {
    expect(isNoiseEvent({ type: 'text', payload: { text: '好的' } })).toBe(false);
  });

  test('纯空白 ⇒ **不是**噪声（流式 markdown 里空白是内容）', () => {
    // 列表换行 / 代码块缩进都会被拆成独立的增量帧；丢掉它们会让
    // 「实时视图 ≠ 重载视图」（fix-44 的立身之本）。
    expect(isNoiseEvent({ type: 'text', payload: { text: ' ' } })).toBe(false);
    expect(isNoiseEvent({ type: 'text', payload: { text: '\n' } })).toBe(false);
    expect(isNoiseEvent({ type: 'text', payload: { text: '\n  \n' } })).toBe(false);
  });

  test('thinking 事件即便正文为空也不是噪声（判据只认 text）', () => {
    expect(isNoiseEvent({ type: 'thinking', payload: { text: '' } })).toBe(false);
    expect(isNoiseEvent({ type: 'tool_event', payload: { text: '' } })).toBe(false);
  });

  test('plan039 的 unknown 静默桩**不碰**（动它会改变 message_end 配对语义）', () => {
    expect(
      isNoiseEvent({ type: 'unknown', payload: { __plan039_silent_drop: true } }),
    ).toBe(false);
    expect(isNoiseEvent({ type: 'unknown', payload: { text: '' } })).toBe(false);
  });

  test('形状不完整时不抛错、一律判非噪声（宁可不丢）', () => {
    expect(isNoiseEvent({})).toBe(false);
    expect(isNoiseEvent({ type: 'text' })).toBe(false);
    expect(isNoiseEvent({ type: 'text', payload: {} })).toBe(false);
    expect(isNoiseEvent({ type: 'text', payload: { text: 0 } })).toBe(false);
    expect(isNoiseEvent({ type: 'text', payload: { text: null } })).toBe(false);
  });
});

describe('接线级 —— 判据必须真的装在发布路径上', () => {
  const code = stripComments(readFileSync(SRC_PATH, 'utf-8'));

  /** 找某个锚点，找不到直接失败（避免「锚点漂了 ⇒ 断言恒真」）。 */
  function indexOfOrFail(needle: string): number {
    const i = code.indexOf(needle);
    expect(i, `锚点未命中（源码变了？）：${needle}`).toBeGreaterThan(-1);
    return i;
  }

  test('判据装在 noteOutput 之后（空帧仍算「还活着」，不算停滞）', () => {
    const noteOutputIdx = indexOfOrFail('getStallWatchdog().noteOutput(sessionKey');
    const noiseIdx = indexOfOrFail('isNoiseEvent(finalEvent');
    expect(noiseIdx).toBeGreaterThan(noteOutputIdx);
  });

  test('判据装在订阅者与 busPublish 之前，且命中即 return（整帧不发）', () => {
    const noiseIdx = indexOfOrFail('isNoiseEvent(finalEvent');
    const subscribersIdx = indexOfOrFail('for (const cb of entry.subscribers)');
    const busIdx = indexOfOrFail('busPublish(sessionKey, finalEvent)');
    expect(noiseIdx).toBeLessThan(subscribersIdx);
    expect(noiseIdx).toBeLessThan(busIdx);

    // ⭐ 「判了但没 return」= 只做了个记号，噪声照样往下走 ⇒ 必须钉住 `return;`
    const line = code
      .slice(noiseIdx, code.indexOf('\n', noiseIdx))
      .trim();
    expect(line).toContain('return');
  });

  test('判的是**映射后**的事件（`payload.text` 只存在于映射结果上）', () => {
    // 若有人改成判原始 SDK 事件（`event.text`），空帧判据会失效 ——
    // 原始事件的正文在不同 vendor 版本里位置不一样，而 `finalEvent`
    // 是 `mapEvent` 的稳定产物。
    expect(code).toContain('isNoiseEvent(finalEvent');
  });
});
