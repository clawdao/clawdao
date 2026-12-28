/**
 * 「没有可用的模型」时到底缺什么 —— 状态机守卫（2026-10-11）。
 *
 * ── 缺陷（先于守卫存在，用户实测反馈）─────────────────────────────────
 *   `llm-handler.ts` 与 `SessionPanel/index.tsx` 各自写死了一句：
 *     「❌ 还没有可用的模型，已为你打开登录 / 配置引导。」
 *   而用户**当前就是登录态**（官方算力余额、DAO 都读得到）
 *   ⇒ 界面让一个已登录用户去「登录」。
 *
 *   这不是「文案不够友好」，是**把确定知道的事说成不知道**——
 *   与 Δ47/Δ70「读不到不许显示成 0」同一条纪律。
 *
 * ── 本守卫的承重断言 ──────────────────────────────────────────────────
 *   ① 已登录 + 有条目 + 开着官方算力 + 目录同步失败
 *      ⇒ 必须说「平台侧问题」，**一个字都不许出现「登录」**。
 *   ② 「登录」这两个字只能出现在**真的没登录**的那一支。
 */
import { describe, it, expect } from 'vitest';

import { diagnoseNoUsableModel } from '../llmSetupDiagnose';

const GATEWAY_ID = 'api-llm-ddn-official';

const baseEntries = [{ type: 'llm', enabled: true, category: 'remote', id: GATEWAY_ID }];

describe('diagnoseNoUsableModel：说清到底缺什么', () => {
  it('① ⭐⭐ 用户诉求本体：已登录 + 开着官方算力 + 平台侧故障 ⇒ 绝不引导去登录', () => {
    const d = diagnoseNoUsableModel({
      entries: baseEntries,
      activeModelIds: { llm: GATEWAY_ID },
      loggedIn: true,
      balance: { available: 1_000_000 },
      gatewaySyncReason: 'gateway-unavailable',
    });
    expect({ reason: d.reason }).toEqual({ reason: 'gateway-unavailable' });
    expect({ mentionsLogin: d.copy.includes('登录') }).toEqual({ mentionsLogin: false });
    // 也不能说「去配模型」—— 他配好了
    expect({ saysConfigureModel: /配置.*模型|添加.*模型/.test(d.copy) })
      .toEqual({ saysConfigureModel: false });
  });

  it('② 「登录」只能出现在真的没登录那一支', () => {
    const notLogged = diagnoseNoUsableModel({
      entries: baseEntries,
      activeModelIds: { llm: GATEWAY_ID },
      loggedIn: false,
      balance: { available: 1_000_000 },
    });
    expect({ reason: notLogged.reason, mentionsLogin: notLogged.copy.includes('登录') })
      .toEqual({ reason: 'no-login', mentionsLogin: true });

    // 已登录的同一场景 ⇒ 不得再提登录
    const logged = diagnoseNoUsableModel({
      entries: baseEntries,
      activeModelIds: { llm: GATEWAY_ID },
      loggedIn: true,
      balance: { available: 1_000_000 },
    });
    expect({ mentionsLogin: logged.copy.includes('登录') }).toEqual({ mentionsLogin: false });
  });

  it('③ 真的一条模型都没有 ⇒ 才可以说「去配模型」，且登录态要体现在措辞里', () => {
    const loggedIn = diagnoseNoUsableModel({ entries: [], activeModelIds: {}, loggedIn: true });
    const loggedOut = diagnoseNoUsableModel({ entries: [], activeModelIds: {}, loggedIn: false });
    expect({ loggedInReason: loggedIn.reason }).toEqual({ loggedInReason: 'no-model' });
    expect({ differ: loggedIn.copy !== loggedOut.copy }).toEqual({ differ: true });
    expect({ loggedOutMentionsLogin: loggedOut.copy.includes('登录') })
      .toEqual({ loggedOutMentionsLogin: true });
  });

  it('④ 判据顺序承重：有条目 + 开着网关 ⇒ 不许退回「去配模型」', () => {
    for (const balance of [{ available: 0 }, { available: null }, { available: 1 }]) {
      const d = diagnoseNoUsableModel({
        entries: baseEntries,
        activeModelIds: { llm: GATEWAY_ID },
        loggedIn: true,
        balance,
      });
      expect({ available: balance.available, reason: d.reason })
        .not.toEqual({ available: balance.available, reason: 'no-model' });
    }
  });

  it('⑤ 余额读不到 ⇒ 不得说成「用完了」（Δ70）', () => {
    const unknown = diagnoseNoUsableModel({
      entries: baseEntries,
      activeModelIds: { llm: GATEWAY_ID },
      loggedIn: true,
      balance: null,
    });
    expect({ reason: unknown.reason }).toEqual({ reason: 'gateway-unavailable' });
    expect({ saysUsedUp: unknown.copy.includes('用完') }).toEqual({ saysUsedUp: false });
  });

  it('⑥ 日上限用完 ⇒ 与余额用完是**两件事**（明天会恢复 vs 不会）', () => {
    const daily = diagnoseNoUsableModel({
      entries: baseEntries,
      activeModelIds: { llm: GATEWAY_ID },
      loggedIn: true,
      balance: { available: 500_000, dailyCap: 200_000, dailyUsed: 200_000 },
    });
    expect({ reason: daily.reason, mentionsTomorrow: daily.copy.includes('明天') })
      .toEqual({ reason: 'daily-cap', mentionsTomorrow: true });
  });

  it('⑦ 不是官方算力 + 有条目 ⇒ 是凭证问题，不是「没配模型」', () => {
    const d = diagnoseNoUsableModel({
      entries: [{ type: 'llm', enabled: true, category: 'api', id: 'api-llm-deepseek' }],
      activeModelIds: { llm: 'api-llm-deepseek' },
      loggedIn: true,
    });
    expect({ reason: d.reason }).toEqual({ reason: 'no-api-key' });
  });

  it('⑧ 空转自证：这些断言对同一份输入不会恒真（删掉条件应当改变结论）', () => {
    // 反向对照：同一个 entries/activeIds，把 loggedIn 翻过来，结论必须变。
    const a = diagnoseNoUsableModel({
      entries: baseEntries, activeModelIds: { llm: GATEWAY_ID }, loggedIn: false, balance: { available: 1 },
    });
    const b = diagnoseNoUsableModel({
      entries: baseEntries, activeModelIds: { llm: GATEWAY_ID }, loggedIn: true, balance: { available: 1 },
    });
    expect({ differ: a.reason !== b.reason }).toEqual({ differ: true });
  });
});