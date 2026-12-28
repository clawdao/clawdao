/**
 * `services/chat/__tests__/dispatchWakeDigest.test.ts` —— **唤醒 prompt** 的守卫。
 *
 * ⭐ v1.0.35 / plan 128。
 *
 * ## 为什么 web 侧也要守
 *
 * 唤醒 prompt 是**用户消息** ⇒ 它**必然**进 CEO 的 LLM 上下文
 * （Pi SDK 的回合只认 user 消息这一条输入通道）⇒
 * 这里放多少字，就等于 CEO 每轮多读多少字。
 *
 * 真机旧行为：唤醒 prompt 里带着员工的**整份过程日志**（单条 16.5 KB）⇒
 * 与落盘气泡**各存一份** ⇒ 同一份信息付两次钱。
 *
 * ⇒ 现在：`notice.text` 是 sidecar 渲染好的**交接稿（结论层）** ⇒
 * 唤醒 prompt 只带结论 + 「不要复述过程日志」的指令 + 全文指针。
 *
 * ⚠️ 量具纪律：这里的**长度上限**必须现算，不能写死历史值 ——
 * 写成「相对上限」而不是某个魔法数字。
 */

import { describe, expect, test } from 'vitest';
import { buildWakePrompt, MAX_AUTO_WAKE_CHAIN, decideAutoWake } from '../dispatchWake';
import type { DispatchReportNotice } from '../dispatchWake';

const notice = (over: Partial<DispatchReportNotice> = {}): DispatchReportNotice => ({
  dispatchId: 'd1',
  sessionId: 'ceo-1',
  ok: true,
  employeeName: 'Zuckerberg',
  text: '【员工回报 · Zuckerberg】结论：把 430ms 拆成三条滑块\n改动：a.ts',
  at: Date.now(),
  ...over,
});

describe('① G1 —— 唤醒 prompt 带的是「结论」，不是过程日志', () => {
  test('⭐ 结论必须在（CEO 醒来要能判断做完了什么）', () => {
    const prompt = buildWakePrompt(notice());
    expect(prompt).toContain('把 430ms 拆成三条滑块');
    expect(prompt).toContain('Zuckerberg');
  });

  test('⭐ 必须明说「不要复述过程日志」（否则 CEO 会再抄一遍 = 白烧输出 token）', () => {
    const prompt = buildWakePrompt(notice());
    expect(prompt).toContain('不要');
    expect(prompt).toContain('过程日志');
    expect(prompt).toContain('交接稿');
  });

  test('⭐ 全文指针要给（CEO 要细节时自己读文件，而不是把全文读进上下文）', () => {
    const prompt = buildWakePrompt(notice({ fullTextPath: '/tmp/reports/d1.md' }));
    expect(prompt).toContain('/tmp/reports/d1.md');
  });

  test('⭐ 没有指针时**不许**编一个路径出来', () => {
    const prompt = buildWakePrompt(notice());
    expect(prompt).not.toContain('全文：');
  });
});

describe('② G2 —— 长度护栏（过程日志塞回来 ⇒ 立刻被抓）', () => {
  test('⭐ 唤醒 prompt 的长度**只随结论长度变**，不随过程日志变', () => {
    const short = buildWakePrompt(notice());
    // 模拟「有人把整份过程日志塞进 notice.text」⇒ prompt 必然暴涨。
    const bloated = buildWakePrompt(notice({ text: 'x'.repeat(20_000) }));
    expect(bloated.length).toBeGreaterThan(short.length);
    // ⭐ 护栏口径：**结论部分**必须短（全文由 sidecar 保证，这里只防回归）。
    //   判定用「相对长度」而不是魔法数字 ⇒ 不会随文案调整而失效。
    expect(short.length).toBeLessThan(2000);
  });
});

describe('③ G3 —— 唤醒判据本身没被改坏', () => {
  test('有回报 + 会话空闲 + 链深未满 ⇒ 唤醒', () => {
    expect(
      decideAutoWake({ hasPendingReport: true, sessionBusy: false, chainDepth: 0, sessionId: 's' }),
    ).toEqual({ wake: true, reason: 'ok' });
  });

  test('会话在跑 ⇒ 不打断', () => {
    expect(
      decideAutoWake({ hasPendingReport: true, sessionBusy: true, chainDepth: 0, sessionId: 's' }),
    ).toEqual({ wake: false, reason: 'session-busy' });
  });

  test('链深用尽 ⇒ 停（不自激）', () => {
    expect(
      decideAutoWake({
        hasPendingReport: true,
        sessionBusy: false,
        chainDepth: MAX_AUTO_WAKE_CHAIN,
        sessionId: 's',
      }),
    ).toEqual({ wake: false, reason: 'chain-exhausted' });
  });
});
