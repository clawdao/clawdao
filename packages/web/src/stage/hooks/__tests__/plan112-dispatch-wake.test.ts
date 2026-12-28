/**
 * plan112-dispatch-wake.test.ts — v1.0.34 / plan 112 守卫
 *
 * ## 这个文件钉住什么（2026-11-12 真机取证）
 *
 * 老板会话「请使用 ffmpeg-skill ，按照 PPT风格…」派了两次工，
 * 两次员工会话都「执行了很长时间也没有结果」。
 *
 * ⭐⭐⭐ **根因：派工回报只写气泡，从不唤醒回合。**
 *
 * 派工是**异步**的（fix-43）⇒ CEO 回合在派工那一刻就结束了 ⇒
 * 回报到达时**没有任何回合在跑** ⇒ 回报只是「一条气泡」⇒ 用户不知情。
 *
 * | 时刻(CST) | 事件 | 证据 |
 * |---|---|---|
 * | 11:23:20 | CEO 派工给 Jobs（工具立刻返回） | `ceo-1794450275323-10.jsonl` L9 |
 * | 11:24:01 | **CEO 回合结束**（「已派工…他正在执行」） | 同上 L25 |
 * | 12:22:24 | 派工回报写进 CEO 会话 | 同上 L26（`custom_message` / `dispatch-report`） |
 * | **12:22→17:28** | ⛔ **老板页静止 5 小时 4 分钟** | 侧写日志该会话零回合 |
 * | 17:28:18 | 用户手动发消息 ⇒ CEO 才醒过来（读到 12:22 的**陈旧**回报） | 同上 L27 |
 *
 * | 守卫 | 环节 | 旧代码下必须红 |
 * |---|---|---|
 * | G1 | 唤醒判据（纯函数） | ✅ 红（判据不存在） |
 * | G2 | 唤醒正文必须带回报原文 | ✅ 红 |
 * | G3 | 派工回报必须登记成「待唤醒」 | ✅ 红 |
 * | G4 | slice 记账（幂等 / 链深 / 手动发言清零） | ✅ 红 |
 * | G5 | hook 接线（消费 ⇒ 发起续跑 ⇒ 链深 +1） | ✅ 红 |
 * | G6 | 用户手动发言 ⇒ 链深清零 | ✅ 红 |
 *
 * @module stage/hooks/__tests__/plan112-dispatch-wake
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import {
  buildWakePrompt,
  decideAutoWake,
  MAX_AUTO_WAKE_CHAIN,
  WAKE_NOTICE_PREFIX,
  type DispatchReportNotice,
} from '../../../services/chat/dispatchWake';
import reducer, {
  autoWakeStarted,
  dispatchReportArrived,
  dispatchReportConsumed,
  selectAutoWakeChain,
  selectPendingDispatchReport,
  userTurnSpoke,
} from '../../../store/slices/dispatchWake.slice';
import { handleDispatchCompletedEvent } from '../../../services/bus/dispatchReportBridge';
import { store } from '../../../store';
import { createSession, setActiveSession } from '../../../store/slices/ceoChat.slice';

// ⭐ `__dirname` = `packages/web/src/stage/hooks/__tests__` ⇒ 上溯 4 级到 `packages/web`。
const WEB_ROOT = resolve(__dirname, '../../../..');

/** 读前端源码（接线守卫用）。 */
function readWebSrc(rel: string): string {
  return readFileSync(resolve(WEB_ROOT, 'src', rel), 'utf-8');
}

/* ──────────────────────────────────────────────────────────────────────
 * G1 — 唤醒判据（纯函数）
 * ──────────────────────────────────────────────────────────────────── */

describe('G1 — decideAutoWake', () => {
  const base = {
    hasPendingReport: true,
    sessionBusy: false,
    chainDepth: 0,
    sessionId: 'ceo-1',
  };

  test('空闲 + 有回报 + 链深未满 ⇒ 唤醒', () => {
    expect(decideAutoWake(base)).toEqual({ wake: true, reason: 'ok' });
  });

  test('没有待唤醒的回报 ⇒ 不唤醒', () => {
    expect(decideAutoWake({ ...base, hasPendingReport: false })).toEqual({
      wake: false,
      reason: 'no-pending-report',
    });
  });

  test('⭐ 会话在跑 ⇒ 不打断（回报留在 pending 里，等它跑完）', () => {
    expect(decideAutoWake({ ...base, sessionBusy: true })).toEqual({
      wake: false,
      reason: 'session-busy',
    });
  });

  test('⭐ 链深超限 ⇒ 停止自动唤醒（不自激）', () => {
    expect(decideAutoWake({ ...base, chainDepth: MAX_AUTO_WAKE_CHAIN })).toEqual({
      wake: false,
      reason: 'chain-exhausted',
    });
  });

  test('没有会话 ⇒ 不唤醒', () => {
    expect(decideAutoWake({ ...base, sessionId: null })).toEqual({
      wake: false,
      reason: 'no-session',
    });
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G2 — 唤醒正文
 * ──────────────────────────────────────────────────────────────────── */

describe('G2 — buildWakePrompt 必须带上回报原文', () => {
  const notice: DispatchReportNotice = {
    dispatchId: 'd1',
    sessionId: 'ceo-1',
    ok: false,
    employeeName: 'Jobs',
    text: '【员工回报 · Jobs · 失败】LLM 请求失败: 已达到 Token Plan 用量上限',
    at: 1,
  };

  test('⭐ 必须包含回报原文（CEO 醒来要知道到底发生了什么）', () => {
    const prompt = buildWakePrompt(notice);
    expect(prompt).toContain('Token Plan');
    expect(prompt).toContain('Jobs');
  });

  test('⭐ 必须标明这是**自动续跑**（用户一眼能认出来源）', () => {
    // ⭐ v1.0.36 / plan 146 —— 口径改了：前缀从「【系统自动续跑 · 派工回报 · …】」
    //   变成「【派工结果回流 · 自动续跑】」（= 你派出去的那个任务的回执，
    //   不是「系统把你叫醒」那种指令腔）。断言跟着口径走。
    expect(buildWakePrompt(notice)).toContain('自动续跑');
    expect(buildWakePrompt(notice)).toContain(WAKE_NOTICE_PREFIX);
  });

  test('成功与失败的措辞不同', () => {
    expect(buildWakePrompt({ ...notice, ok: true })).toContain('已完成');
    expect(buildWakePrompt(notice)).toContain('失败');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G3 — 派工回报必须登记成「待唤醒」
 * ──────────────────────────────────────────────────────────────────── */

describe('G3 — 派工回报必须登记成「待唤醒」', () => {
  test('⭐ handleDispatchCompletedEvent ⇒ 状态里有「待唤醒」', () => {
    const sessionId = 'ceo-plan112-wake-1';
    store.dispatch(createSession({ id: sessionId, title: 't' }));
    store.dispatch(setActiveSession(sessionId));

    handleDispatchCompletedEvent({
      type: 'dispatch.completed',
      sessionKey: `clawdao:ceo:${sessionId}`,
      employeeId: 'fae65bed-0d04-4ca2-8235-4f02029f3962',
      employeeName: 'Jobs',
      ok: false,
      reply: '',
      error: '已达到 Token Plan 用量上限',
      dispatchId: 'f9885d0d-696b-4484-8ff6-0138f1f97860',
      text: '【员工回报 · Jobs · 失败】已达到 Token Plan 用量上限',
      at: '2026-11-12T04:22:24.800Z',
    });

    const pending = selectPendingDispatchReport(
      store.getState() as any,
      sessionId,
    );
    expect(pending).toBeTruthy();
    expect(pending!.dispatchId).toBe('f9885d0d-696b-4484-8ff6-0138f1f97860');
    expect(pending!.ok).toBe(false);
    expect(pending!.employeeName).toBe('Jobs');
    expect(pending!.text).toContain('Token Plan');
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G4 — slice 记账
 * ──────────────────────────────────────────────────────────────────── */

describe('G4 — dispatchWake slice 记账', () => {
  const notice: DispatchReportNotice = {
    dispatchId: 'd1',
    sessionId: 'ceo-1',
    ok: true,
    employeeName: 'Jobs',
    text: '【员工回报 · Jobs】做完了',
    at: 1,
  };

  test('登记 ⇒ 选得到', () => {
    const s = reducer(undefined, dispatchReportArrived(notice));
    expect(selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-1')).toEqual(
      notice,
    );
  });

  test('⭐ 同一 dispatchId 重复到达 ⇒ 不覆盖（幂等：重连重放）', () => {
    let s = reducer(undefined, dispatchReportArrived(notice));
    s = reducer(s, dispatchReportArrived({ ...notice, text: '重放的旧正文' }));
    expect(
      selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-1')!.text,
    ).toBe('【员工回报 · Jobs】做完了');
  });

  test('⭐ 新的 dispatchId ⇒ 覆盖成更新的那条', () => {
    let s = reducer(undefined, dispatchReportArrived(notice));
    s = reducer(
      s,
      dispatchReportArrived({ ...notice, dispatchId: 'd2', text: '更新的正文' }),
    );
    expect(
      selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-1')!.text,
    ).toBe('更新的正文');
  });

  test('消费 ⇒ 摘掉', () => {
    let s = reducer(undefined, dispatchReportArrived(notice));
    s = reducer(s, dispatchReportConsumed({ sessionId: 'ceo-1' }));
    expect(selectPendingDispatchReport({ dispatchWake: s } as any, 'ceo-1')).toBeNull();
  });

  test('⭐ 自动续跑 ⇒ 链深 +1；用户发言 ⇒ 清零', () => {
    let s = reducer(undefined, autoWakeStarted({ sessionId: 'ceo-1' }));
    s = reducer(s, autoWakeStarted({ sessionId: 'ceo-1' }));
    expect(selectAutoWakeChain({ dispatchWake: s } as any, 'ceo-1')).toBe(2);
    s = reducer(s, userTurnSpoke({ sessionId: 'ceo-1' }));
    expect(selectAutoWakeChain({ dispatchWake: s } as any, 'ceo-1')).toBe(0);
  });

  test('不同会话的链深互不影响', () => {
    const s = reducer(undefined, autoWakeStarted({ sessionId: 'ceo-1' }));
    expect(selectAutoWakeChain({ dispatchWake: s } as any, 'ceo-2')).toBe(0);
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * G5 / G6 — hook 接线（源码级守卫）
 *
 * ⭐ 为什么用源码级而不是 renderHook：
 *   `useCeoChat` 的回合会打到真实网关（`classifyIntent` → LLM）⇒
 *   renderHook 形态的测试要么超时、要么把真网关拖进来。
 *   ⇒ 接线部分钉在源码上（与本仓既有守卫同款），
 *   行为部分由 G1（判据）+ G4（记账）覆盖。
 * ──────────────────────────────────────────────────────────────────── */

describe('G5/G6 — useCeoChat 的自动续跑接线', () => {
  // ⭐⭐⭐ v1.0.36 / plan 145 —— **先剥注释**再匹配：
  //   不剥的话，注释里提到一个符号名就算「接线还在」⇒ 守卫恒绿、变异漏过
  //   （本仓已踩同款坑 3 次）。
  const src = stripSourceComments(readWebSrc('stage/hooks/useCeoChat.ts'));
  // 判据所在的**纯逻辑模块**（plan 145 把批量判据搬了进去）。
  const judgeSrc = stripSourceComments(readWebSrc('services/chat/dispatchWake.ts'));

  // ⭐⭐⭐ v1.0.36 / plan 145 —— 唤醒从「**只管当前会话**」升级为「**按会话**」。
  //
  //   旧口径（active-session scoped）：回报落在别的会话 ⇒ 永远读不到
  //   ⇒ 永远不唤醒 ⇒ 用户只能手动点一下那个会话（真机 2026-11-23）。
  //   ⇒ 现在：遍历**全部**会话的待唤醒回报，每条按**它自己的会话**判定。
  test('G5 ⭐ 必须订阅「待唤醒的回报」并按会话取出', () => {
    expect(src).toContain('selectPendingDispatchReportsBySession');
    expect(src).toContain('selectAutoWakeChainBySession');
  });

  test('G5 ⭐ 必须用**唯一的判据**（不许自己另写一套「在跑吗」）', () => {
    // ⭐ v1.0.36 / plan 145 —— 判据搬进纯函数 `planAutoWakeTargets`
    //   （hook 里只调它，不自己另写一套）。
    expect(src).toContain('planAutoWakeTargets');
    expect(src).not.toContain('decideAutoWake(');
    // 判据本身（`decideAutoWake`）**仍然只有一份**，且住在纯逻辑模块里。
    expect(judgeSrc).toContain('decideAutoWake');
    // ⭐ v1.0.36 / plan 145 —— 判据的会话参数是「**这一条回报自己的会话**」。
    expect(src).toContain('isTurnProcessing(turnStateRef.current, sid)');
    // ⭐ v1.0.34 / plan 120 —— 占位键从字面量 `'ceo'` 收成常量
    //   `CEO_MODULE_KEY`（单一真相源，6 个调用点共用）⇒ 断言跟着口径走。
    expect(src).toContain('chatTaskRegistry.hasLivePlaceholder(sid, CEO_MODULE_KEY)');
  });

  test('G5 ⭐ 必须真的发起一轮续跑（带回报正文）', () => {
    expect(src).toContain('buildWakePrompt');
    expect(src).toContain('_runSendCycle(');
  });

  test('G5 ⭐ 必须先「消费」再发（幂等：effect 重跑不会重复唤醒）', () => {
    const consumeIdx = src.indexOf('dispatch(dispatchReportConsumed(');
    const runIdx = src.indexOf('buildWakePrompt(notice)');
    expect(consumeIdx).toBeGreaterThan(-1);
    expect(runIdx).toBeGreaterThan(-1);
    expect(consumeIdx).toBeLessThan(runIdx);
  });

  test('G5 ⭐ 自动续跑必须记链深（防自激）', () => {
    expect(src).toContain('dispatch(autoWakeStarted(');
  });

  test('G6 ⭐ 用户手动发言必须清零链深', () => {
    expect(src).toContain('dispatch(userTurnSpoke(');
  });

  test('⭐ 自动续跑**不许**走 `send`（否则会自己把链深清零）', () => {
    const wakeIdx = src.indexOf('buildWakePrompt(notice)');
    const sendIdx = src.indexOf('const send = useCallback(');
    expect(wakeIdx).toBeGreaterThan(-1);
    expect(sendIdx).toBeGreaterThan(-1);
    // 唤醒段必须在 `send` 定义**之后**（用 `_runSendCycle` 而不是 `send`）。
    expect(wakeIdx).toBeGreaterThan(sendIdx);
  });
});
