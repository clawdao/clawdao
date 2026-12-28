/**
 * always-approve-realtime.test.ts — 「始终授权」🔓 的**实时**生效 + 按会话隔离
 *
 * ## 这条守卫在防什么（用户实测，2026-10-25）
 *
 * 用户报：**「授权是选中状态，但是仍然提示没有开启「始终授权」」**。
 *
 * 真机取证（`~/ClawDao/sessions/ceo/ceo-1792902787233-1.jsonl`）：
 *   - 07:09:30Z / 07:10:33Z / 07:11:36Z ⇒ 三次「审批超时（60s 无响应）」
 *     ⇒ 第 3 次触发熔断 ⇒ CEO 回话「请开启始终授权」
 *   - 08:50:25Z 用户发**新回合** ⇒ 08:50:31.630（**+1ms**）第一次 bash 就成功
 *     ⇒ 新回合的授权是好的 ⇒ **开关本身没坏**
 *
 * ⇒ 断链点是**时序**：sidecar 原来只在**回合开始**读一次授权态
 *   （`promptEmployee` → `setApprovalContext`）⇒ 用户在回合**进行中**打开
 *   开关 ⇒ sidecar 毫不知情 ⇒ 本回合照样被拦 ⇒ 熔断 ⇒ CEO 说出那句让用户
 *   摸不着头脑的话（按钮明明是亮的）。
 *
 * ## 三条防线（每条都带**对照组** ⇒ 量具自证）
 *
 *   ① 实时：`setAlwaysApprove` ⇒ **当前回合**立刻放行
 *   ② 隔离：per-session ⇒ A 开授权**不影响** B
 *   ③ 通道：真端点 `POST /api/approval/always-approve` ⇒ 真的改到了状态
 *      （且**没被** `/api/approval/:id` 参数路由抢走 —— 这是真隐患：
 *      Hono 的静态段 vs 参数段匹配顺序一旦反了，前端的同步会**静默失败**）
 *
 * ⭐⭐⭐ **每条行为断言都配一个对照组**：只写「开了会放行」的话，
 *   在「根本没生效」的代码上也可能绿（因为它压根没走到判定）。
 *   ⇒ 对照组断言「**没**开授权时仍然会被拦」⇒ 量具能看见坏行为。
 *
 * Run: `bun test src/server/__tests__/always-approve-realtime.test.ts`
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from 'hono';
import type { ExtensionAPI, ToolCallEvent } from '@earendil-works/pi-coding-agent';

import {
  setApprovalContext,
  clearApprovalContext,
  getApprovalContext,
  setAlwaysApprove,
  resolveAlwaysApprove,
  createPendingApproval,
  resolveApproval,
  __resetApprovalState,
} from '../approval-state';
import { createApprovalGateExtension } from '../extensions/approval-gate';
import { registerApprovalRoutes } from '../routes/approval';
import { getAuthToken } from '../auth';
import { busSubscribe, busGetSubscriberCount } from '../ws-bus';

const SESSION_A = 'clawdao:ceo:ceo-1792902787233-1';
const SESSION_B = 'clawdao:employee:worker-1';

/**
 * ⭐ 端点请求的头。
 *
 * `authMiddleware` 在**没有**配置 token 时放行（开发模式），但本机装了
 * sidecar ⇒ `~/.clawdao/agent-server.token` 存在 ⇒ token 非空 ⇒ 401。
 * ⇒ 有 token 就带上，没有也不带（两种环境都能跑）。
 */
function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

beforeEach(() => {
  __resetApprovalState();
  delete process.env.CLAWDAO_APPROVAL_GATE;
  // ⭐ 短超时 —— 否则**断言失败**的那条用例会等满默认的 60s
  //   （变异验证时实测：失败路径挂了 60s 才报出来）。
  //   100ms 足够走完「发布审批 → 等不到 → 超时」的全链路。
  process.env.CLAWDAO_APPROVAL_TIMEOUT_MS = '100';
});

afterEach(() => {
  __resetApprovalState();
  delete process.env.CLAWDAO_APPROVAL_TIMEOUT_MS;
});

/**
 * ⭐ 捕获 **某个会话专属** 的 tool_call 处理器。
 *
 * 用 per-session 工厂（生产路径），不是全局单槽入口。
 *
 * ⚠️ 返回类型必须**显式标注**：TS 对「只在闭包里被赋值」的变量不做收窄跟踪
 *   ⇒ 推导出来是 `never` ⇒ 调用处报 "Type 'never' has no call signatures"。
 */
function captureHandler(
  sessionKey: string,
): (event: ToolCallEvent) => Promise<unknown> {
  let handler: ((event: ToolCallEvent) => Promise<unknown>) | null = null;
  const fakePi = {
    on: (_name: string, h: (event: ToolCallEvent) => Promise<unknown>) => {
      handler = h;
    },
  } as unknown as ExtensionAPI;
  createApprovalGateExtension(sessionKey)(fakePi);
  if (!handler) throw new Error('extension did not register a tool_call handler');
  return handler;
}

function bashEvent(command: string): ToolCallEvent {
  return { type: 'tool_call', toolCallId: 'tc-1', toolName: 'bash', input: { command } } as ToolCallEvent;
}

describe('⭐⭐⭐ ① 「始终授权」的实时生效（用户实测的那个 bug）', () => {
  test('回合进行中打开开关 ⇒ 当前回合的下一次 bash 立刻放行', async () => {
    // 回合开始时授权是**关**的（用户还没点）。
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });
    const handler = captureHandler(SESSION_A);

    // ⭐⭐ 必须先挂上订阅者 —— 否则 gate 会走「headless 放行」分支，
    //   那样「放行」就**不能证明**是授权生效（量具会假绿）。
    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION_A, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      // 用户在回合进行中点开「始终授权」🔓 ⇒ sidecar 立刻知道。
      setAlwaysApprove(SESSION_A, true);

      // ⇒ 下一次 bash 直接放行（不再等审批、更不会 60s 超时）。
      await expect(handler(bashEvent('bun test'))).resolves.toBeUndefined();
      expect(
        events.length,
        '开了授权却还是发了审批事件 ⇒ 实时生效没接上',
      ).toBe(0);
    } finally {
      unsub();
    }
  });

  test('⭐ 对照组：没有开授权时**仍然会被拦**（否则上面的断言是假绿）', async () => {
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });
    const handler = captureHandler(SESSION_A);

    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION_A, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      const pending = handler(bashEvent('rm -rf node_modules'));
      await new Promise((r) => setTimeout(r, 20));
      // 对照组：审批事件**真的**发出了 ⇒ 说明上面的「放行」不是因为没走到判定。
      expect(events.length, '对照组失效：没开授权却没有发审批事件 ⇒ 量具看不见坏行为').toBe(1);
      expect(resolveApproval(events[0].approvalId, { approved: true })).toBe(true);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      unsub();
    }
  });

  test('回合进行中**关掉**开关 ⇒ 立刻恢复逐次询问（反向也要实时）', async () => {
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: true });
    const handler = captureHandler(SESSION_A);
    // 一开始是开的 ⇒ 放行。
    await expect(handler(bashEvent('ls'))).resolves.toBeUndefined();

    // 用户关掉 ⇒ 立刻恢复拦截。
    setAlwaysApprove(SESSION_A, false);
    const events: Array<{ approvalId: string }> = [];
    const unsub = busSubscribe(SESSION_A, (event) => {
      if (event.type === 'approval_required') {
        events.push(event.payload as { approvalId: string });
      }
    });
    try {
      const pending = handler(bashEvent('ls'));
      await new Promise((r) => setTimeout(r, 20));
      expect(events.length, '关掉开关后仍然放行 ⇒ 实时性只做了一半').toBe(1);
      expect(resolveApproval(events[0].approvalId, { approved: true })).toBe(true);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      unsub();
    }
  });

  test('回合开始时优先用**实时覆盖值**（前端这次没带也不该丢授权）', () => {
    // 用户上一轮开过授权（override=true）。
    setAlwaysApprove(SESSION_A, true);
    // 新一轮：前端这次请求里带的是 false（页面刷新丢状态等）。
    expect(resolveAlwaysApprove(SESSION_A, false)).toBe(true);
    // 没有 override 时，请求里带什么就是什么。
    expect(resolveAlwaysApprove(SESSION_B, true)).toBe(true);
    expect(resolveAlwaysApprove(SESSION_B, undefined)).toBe(false);
  });

  test('覆盖值跨回合保留（回合结束只清 context，不清用户意图）', () => {
    setAlwaysApprove(SESSION_A, true);
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });
    clearApprovalContext(SESSION_A);
    expect(resolveAlwaysApprove(SESSION_A, false)).toBe(true);
  });
});

describe('⭐⭐⭐ ② 按会话隔离（并发回合不能互相覆盖）', () => {
  test('A 开授权**不影响** B：B 仍然要审批', async () => {
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });
    setApprovalContext({ sessionKey: SESSION_B, alwaysApprove: false });

    setAlwaysApprove(SESSION_A, true);

    const handlerA = captureHandler(SESSION_A);
    const handlerB = captureHandler(SESSION_B);

    // ⭐⭐⭐ **两个会话都必须挂订阅者** ——
    //   否则 gate 走「headless ⇒ 直接放行」分支 ⇒ 断言里的「放行」变成假象
    //   （量具假绿！变异验证实测：不挂订阅者时，退回全局单槽的代码也全绿）。
    const eventsA: Array<{ approvalId: string }> = [];
    const eventsB: Array<{ approvalId: string }> = [];
    const unsubA = busSubscribe(SESSION_A, (event) => {
      if (event.type === 'approval_required') {
        eventsA.push(event.payload as { approvalId: string });
      }
    });
    const unsubB = busSubscribe(SESSION_B, (event) => {
      if (event.type === 'approval_required') {
        eventsB.push(event.payload as { approvalId: string });
      }
    });
    try {
      // A 放行（它开了授权）。
      await expect(handlerA(bashEvent('ls'))).resolves.toBeUndefined();
      expect(eventsA.length, 'A 开了授权却仍被拦 ⇒ 隔离/实时没接上').toBe(0);

      // ⭐ B 仍然被拦（旧的全局单槽实现下，B 会把 A 的 true 覆盖掉，或反过来）。
      const pending = handlerB(bashEvent('ls'));
      await new Promise((r) => setTimeout(r, 20));
      expect(eventsB.length, 'B 被 A 的授权串台放行了 ⇒ 隔离没做').toBe(1);
      expect(resolveApproval(eventsB[0].approvalId, { approved: true })).toBe(true);
      await expect(pending).resolves.toBeUndefined();
    } finally {
      unsubA();
      unsubB();
    }
  });

  test('审批事件发到**发起方**的 topic（不是别人的）', async () => {
    // ⭐ 关键：A 是**最近活跃**的会话 ⇒ 全局单槽实现会把 A 的 key 错发给
    //   B 的 tool_call ⇒ 事件跑到 A 的 topic 上（下面 seenA 就会变成 1）。
    setApprovalContext({ sessionKey: SESSION_B, alwaysApprove: false });
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });

    const seenA: string[] = [];
    const seenB: string[] = [];
    const unsubA = busSubscribe(SESSION_A, (e) => {
      if (e.type === 'approval_required') seenA.push((e.payload as { sessionKey: string }).sessionKey);
    });
    const unsubB = busSubscribe(SESSION_B, (e) => {
      if (e.type === 'approval_required') seenB.push((e.payload as { sessionKey: string }).sessionKey);
    });
    try {
      const handlerB = captureHandler(SESSION_B);
      const pending = handlerB(bashEvent('ls'));
      await new Promise((r) => setTimeout(r, 20));
      expect(seenA.length, 'A 的 topic 上收到了 B 的审批事件 ⇒ gate 用错了会话').toBe(0);
      expect(seenB.length).toBe(1);
      expect(seenB[0]).toBe(SESSION_B);
      resolveApproval('x', { approved: true }); // no-op（未知 id）
    } finally {
      unsubA();
      unsubB();
    }
  });
});

describe('⭐⭐⭐ ③ 真端点：POST /api/approval/always-approve', () => {
  function buildApp(): Hono {
    const app = new Hono();
    registerApprovalRoutes(app);
    return app;
  }

  test('端点真的改到了授权态（且没被 `/api/approval/:id` 抢走）', async () => {
    const app = buildApp();
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });

    const res = await app.request('/api/approval/always-approve', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ sessionKey: SESSION_A, always: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success?: boolean; always?: boolean };
    // ⭐ 关键断言：不能是 `:id` 路由的 `idempotent` 回执 —— 那样说明
    //   **静态段被参数段抢走了** ⇒ 前端的同步会静默失败。
    expect(body.success).toBe(true);
    expect(body.always, '端点没有真的改到授权态（被 :id 路由吃掉了？）').toBe(true);

    // ⇒ gate 立刻放行。
    const handler = captureHandler(SESSION_A);
    await expect(handler(bashEvent('ls'))).resolves.toBeUndefined();
  });

  test('参数缺失 ⇒ 400（不是静默成功）', async () => {
    const app = buildApp();
    const noKey = await app.request('/api/approval/always-approve', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ always: true }),
    });
    expect(noKey.status).toBe(400);

    const noFlag = await app.request('/api/approval/always-approve', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ sessionKey: SESSION_A }),
    });
    expect(noFlag.status).toBe(400);
  });

  test('⭐ 旧的 `:id` 决策通道**没被**破坏（参数路由仍然工作）', async () => {
    const app = buildApp();
    const p = createPendingApproval('approval-xyz', SESSION_A, 'bash', 1000);
    const res = await app.request('/api/approval/approval-xyz', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ approved: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success?: boolean; idempotent?: boolean };
    expect(body.success).toBe(true);
    expect(body.idempotent, '未知 id 才是 idempotent；已知 id 不该是').toBeUndefined();
    await expect(p).resolves.toEqual({ approved: true });
  });
});

describe('⭐ 熔断文案：不能再误导「按钮明明是亮的」', () => {
  test('文案说的是「确认已开启」而不是「请开启」', async () => {
    process.env.CLAWDAO_APPROVAL_TIMEOUT_MS = '40';
    setApprovalContext({ sessionKey: SESSION_A, alwaysApprove: false });
    const handler = captureHandler(SESSION_A);

    // ⭐ 必须挂订阅者 —— 否则 gate 走 headless 分支直接放行，压根到不了熔断。
    const unsub = busSubscribe(SESSION_A, () => { /* 只为让 gate 认为有人在听 */ });
    try {
      // 连 3 次超时 ⇒ 熔断。
      let last: { block?: boolean; reason?: string } | undefined;
      for (let i = 0; i < 3; i++) {
        const pending = handler(bashEvent('ls'));
        await new Promise((r) => setTimeout(r, 60));
        last = (await pending) as { block?: boolean; reason?: string };
      }
      expect(last?.block).toBe(true);
      expect(last?.reason).toContain('已开启');
      expect(
        last?.reason,
        '文案还在说「请开启始终授权」⇒ 用户开关已开时会被误导（用户实测）',
      ).not.toMatch(/请.{0,4}开启「始终授权」/);
    } finally {
      unsub();
    }
  });
});
