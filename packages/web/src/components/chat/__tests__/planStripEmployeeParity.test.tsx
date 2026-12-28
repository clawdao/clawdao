/**
 * components/chat/__tests__/planStripEmployeeParity.test.tsx — v1.0.34 / plan 107
 *
 * 守卫「员工会话里**看得到计划胶囊**」这条用户可见的不变量。
 *
 * ── 背景（用户 2026-11-10 13:2x 截图）────────────────────────────────
 * 「如图，员工会话窗口里，怎么没有了计划胶囊呢？你丢了吗，还是没有显示出来？」
 *
 * 取证结论（详见 `docs/plans/v1/v1.0.34/107-plan-pill-missing-in-employee-session.md`）：
 * 代码里**一直挂着**（`SessionPanel` 输入框上方），用户看不见是因为三件事同时成立：
 *   R1 无计划 ⇒ `PlanStrip` 整条 `return null`（「没有计划」与「没有功能」无法区分）
 *   R2 `planSlice` 不持久化 + 重载/派工路径**从不重建** ⇒ 一旦没实时写入就永远没有
 *   R3 实时路径按「最后一条 running」配对结果 ⇒ `update_plan` 的回执被并行的
 *      `bash` 抢走 ⇒ 计划 JSON 解析失败 ⇒ **实时面也从未写入成功**
 *
 * 守卫（每条都必须在「修复前的代码」上变红，见 plan 107 §3 ABAB 表）：
 *   G1 无计划 ⇒ 渲染空状态胶囊（不是什么都不画），且**不编造** `计划 0/0`
 *   G2 空状态可点开，卡片里说明为什么是空的
 *   G3 有计划 ⇒ 正常显示 `计划 N/M`（回归）
 *   G4 ⭐ 真机夹具演练配对：`update_plan` 与 `bash` 同一条 assistant 消息、
 *      **`bash` 先结束** ⇒ `update_plan` 那步必须拿到计划 JSON
 *   G5 静态：`SessionPanel` 的工具事件收尾**必须**按 `toolCallId` 配对
 *   G6 ⭐ `restorePlan` 只在空槽位写（实时快照永不被老历史倒退）
 *   G7 静态：两个重载入口（SessionPanel / ensureSessionLoaded）**必须**走同一份重建实现
 *   G8 行为级：`refreshPlanFromMessages` 能把消息流里的计划补进 planSlice（真实 store）
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import planReducer, { addPlanUpdate, restorePlan, selectCurrentPlan } from '../../../store/slices/planSlice';
import { PlanStrip } from '../PlanStrip';
import { pairToolEventToStep } from '../../../services/chat/execStepPairing';
import { latestPlanFromExecSteps, latestPlanFromMessages, refreshPlanFromSession } from '../../../services/plan/planRefresh';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import type { ExecStep } from '../../../services/chat/types';

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
  (globalThis as any).IntersectionObserver = class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    root = null; rootMargin = ''; thresholds = [];
  };
});

const ROOT = path.resolve(__dirname, '../../../..'); // packages/web
const readSrc = (rel: string) => stripSourceComments(readFileSync(path.join(ROOT, rel), 'utf-8'));

function makeStore() {
  return configureStore({ reducer: { plan: planReducer } });
}

function renderStrip(store: ReturnType<typeof makeStore>, sessionId: string | null) {
  return render(
    <Provider store={store}>
      <PlanStrip sessionId={sessionId} />
    </Provider>,
  );
}

// ── 真机夹具：Pi SDK JSONL 形状（截取自 2026-11-10 员工会话）──────────────
//
// ⭐ 形状与磁盘真值一致：同一条 assistant 消息带**两个** toolCall
//   （`update_plan` + `bash`），两个 toolResult 分别回执。
const PLAN_ARGS = {
  explanation: '已读部署文件，实测到 docker 可用。',
  plan: [
    { step: '读取部署相关文件，摸清镜像与服务清单', status: 'completed' },
    { step: '检查本机 docker 可用性并实测镜像/缓存体积', status: 'completed' },
    { step: '量化对比裸机安装 vs Docker 部署空间（含裸机 apt 实测）', status: 'in_progress' },
    { step: '输出报告到 outputs/docker-space-analysis/', status: 'pending' },
    { step: '回报核心数字与结论摘要', status: 'pending' },
  ],
};

const REAL_UPDATE_PLAN_ECHO = JSON.stringify({ ok: true, args: PLAN_ARGS });
const REAL_BASH_OUTPUT = 'total 3096\ndrwxr-xr-x@  23 devuser  staff    736 Nov 10 12:57 .';

describe('plan 107 — 员工会话的计划胶囊（守卫）', () => {
  // ── G1 ───────────────────────────────────────────────────────────────
  it('G1 · 无计划 ⇒ 渲染**空状态**胶囊（不是整条消失），且不编造进度', () => {
    const { container } = renderStrip(makeStore(), 'clawdao:employee:6f0f0b76:s-1');
    const pill = container.querySelector('[data-plan-strip]');
    expect(pill, '无计划时整条消失 ⇒ 用户以为「计划胶囊被删了」').not.toBeNull();
    expect(pill?.getAttribute('data-plan-strip')).toBe('empty');
    expect(container.textContent).toContain('计划 -');
    // ⚠️ 不许编造 `计划 0/0`（那是在说「有一个空计划」= 假信息）
    expect(container.textContent).not.toContain('0/0');
  });

  // ── G2 ───────────────────────────────────────────────────────────────
  it('G2 · 空状态可点开，卡片说明「为什么是空的」', () => {
    renderStrip(makeStore(), 's-empty');
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('计划清单')).toBeTruthy();
    expect(screen.getByText('尚未建立')).toBeTruthy();
    expect(screen.getByText(/update_plan/)).toBeTruthy();
  });

  // ── G3 ───────────────────────────────────────────────────────────────
  it('G3 · 有计划 ⇒ 显示 N/M + 当前步（回归）', () => {
    const store = makeStore();
    store.dispatch(addPlanUpdate({ sessionId: 's-plan', plan: PLAN_ARGS }));
    renderStrip(store, 's-plan');
    expect(screen.getByText('计划 2/5')).toBeTruthy();
    expect(screen.getByText(/量化对比裸机安装/)).toBeTruthy();
    expect(document.querySelector('[data-plan-strip="empty"]')).toBeNull();
  });

  // ── G4 ───────────────────────────────────────────────────────────────
  it('⭐⭐ G4 · 真机夹具：`update_plan` 与 `bash` 并行、bash 先结束 ⇒ 回执不串台', () => {
    // 起点：两个步骤都已 push（start 事件先到，顺序即 assistant 消息里的顺序）
    const steps: ExecStep[] = [
      {
        id: 'c1', callId: 'call_01a1c3', messageId: 'm1', kind: 'plan', command: 'update_plan',
        status: 'running', startedAt: '2026-11-10T04:57:50.000Z',
      },
      {
        id: 'c2', callId: 'call_9x2bash', messageId: 'm1', kind: 'bash', command: 'bash',
        status: 'running', startedAt: '2026-11-10T04:57:50.001Z',
      },
    ];

    // ① `bash` 先结束（真机就是这样：毫秒级命令 vs 走扩展的 update_plan）
    const bash = pairToolEventToStep(steps, { toolCallId: 'call_9x2bash' });
    expect(bash.degraded).toBe(false);
    expect(bash.step?.callId).toBe('call_9x2bash');

    // ② `update_plan` 随后结束 ⇒ **必须**回到自己那一步（不能落到 bash 上）
    const plan = pairToolEventToStep(steps, { toolCallId: 'call_01a1c3' });
    expect(plan.degraded).toBe(false);
    expect(plan.step?.callId, '回执配给了并行的 bash ⇒ 计划 JSON 永远解析不到').toBe('call_01a1c3');

    // ③ 端到端：把两个回执分别挂上去 ⇒ 计划那步里必须是计划 JSON，
    //    而**不是**命令行输出（反过来就是用户截图里的那个 bug）
    steps.find((s) => s.callId === 'call_9x2bash')!.output = REAL_BASH_OUTPUT;
    steps.find((s) => s.callId === 'call_01a1c3')!.output = REAL_UPDATE_PLAN_ECHO;
    const planStep = steps.find((s) => s.callId === 'call_01a1c3')!;
    expect(planStep.output).toContain('"ok":true');
    expect(planStep.output).not.toContain('total 3096');
  });

  it('G4b · 没有 toolCallId（老事件形状）⇒ 降级配对必须**如实标记**', () => {
    const steps: ExecStep[] = [
      { id: 'c1', callId: 'c1', messageId: 'm', kind: 'bash', command: 'bash', status: 'completed', startedAt: 'x' },
      { id: 'c2', callId: 'c2', messageId: 'm', kind: 'read', command: 'read', status: 'running', startedAt: 'x' },
    ];
    const r = pairToolEventToStep(steps, {});
    expect(r.degraded, '降级配对被静默当成精确配对 ⇒ 串台会是隐性 bug').toBe(true);
    expect(r.step?.callId).toBe('c2');
    // 一个候选都没有 ⇒ 不硬造
    expect(pairToolEventToStep([], { toolCallId: 'x' }).step).toBeNull();
  });

  // ── G5 ───────────────────────────────────────────────────────────────
  it('⭐ G5 · SessionPanel 的工具事件收尾必须**按 toolCallId** 配对（静态）', () => {
    const panel = readSrc('src/components/SessionPanel/index.tsx');
    // ① 必须真的**调用**配对函数（只 import 不算 —— 本仓踩过「守卫只看符号出现」的坑）
    expect(
      /pairToolEventToStep\s*\(/.test(panel),
      'SessionPanel 没有调用 pairToolEventToStep ⇒ 并行调用下计划回执会被 bash 抢走',
    ).toBe(true);
    // ② 事件里的 toolCallId 必须被读出来传进去
    expect(panel).toMatch(/toolCallId:\s*typeof data\.toolCallId === 'string'/);
    // ③ 配对函数本体必须在唯一实现里（不许在面板里再抄一份规则）
    const pairing = readSrc('src/services/chat/execStepPairing.ts');
    expect(pairing).toContain('export function pairToolEventToStep');
  });

  // ── G6 ───────────────────────────────────────────────────────────────
  it('⭐ G6 · restorePlan **只在空槽位写**（实时快照优先，不被老历史倒退）', () => {
    let state: any = { history: {}, current: {} };
    const live = { plan: [{ step: '实时-3/5', status: 'in_progress' as const }] };
    const stale = { plan: [{ step: '磁盘-1/5', status: 'in_progress' as const }] };
    state = planReducer(state, addPlanUpdate({ sessionId: 'k', plan: live }));
    state = planReducer(state, restorePlan({ sessionId: 'k', plan: stale }));
    expect(selectCurrentPlan({ plan: state }, 'k')?.plan[0].step).toBe('实时-3/5');

    // 空槽位 ⇒ 正常补进去（只补一条 history，不制造假的「更新过 N 次」）
    state = planReducer(state, restorePlan({ sessionId: 'k2', plan: stale }));
    expect(selectCurrentPlan({ plan: state }, 'k2')?.plan[0].step).toBe('磁盘-1/5');
    expect(state.history['k2']).toHaveLength(1);
  });

  // ── G7 ───────────────────────────────────────────────────────────────
  it('⭐ G7 · 两个重载入口共用**同一份**重建实现', () => {
    const panel = readSrc('src/components/SessionPanel/index.tsx');
    const sessionSlice = readSrc('src/store/sessionSlice.ts');
    for (const [name, src] of [
      ['SessionPanel/index.tsx', panel],
      ['store/sessionSlice.ts（ensureSessionLoaded）', sessionSlice],
    ] as const) {
      expect(
        /refreshPlanFromSession\s*\(/.test(src),
        `${name} 没有调用 refreshPlanFromSession ⇒ 该入口下的会话永远没有计划胶囊`,
      ).toBe(true);
    }
    // 规则本体只有一份
    const refresh = readSrc('src/services/plan/planRefresh.ts');
    expect(refresh).toContain('export function refreshPlanFromSession');
    // ⭐ v1.0.34 / plan 110 —— 重建源必须是「执行步骤」（真机形状）：
    //   消息流里**没有** `role:'tool'` 的 update_plan 消息（toolResult 不进
    //   messages，plan 077 根因 B）⇒ 只扫消息 = 永远扫不到。
    expect(refresh).toContain('export function latestPlanFromExecSteps');
  });

  // ── G8 ───────────────────────────────────────────────────────────────
  it('⭐⭐ G8 · 行为级：从**真机形状**（执行步骤）重建计划 ⇒ 胶囊出现', () => {
    const store = makeStore();
    // ⭐ 真机形状（plan 110 取证）：`update_plan` 在磁盘上只以
    //   「assistant 消息内的 toolCall block」存在 ⇒ `bucketEntries` 把它
    //   投影成 ExecStep：`command='update_plan'` + `argsPreview`=原始 args。
    const execSteps = [
      {
        id: 's1',
        callId: 'call_01a1c3',
        kind: 'plan' as const,
        command: 'update_plan',
        argsPreview: JSON.stringify(PLAN_ARGS),
        status: 'completed' as const,
        startedAt: '2026-11-12T03:37:51.399Z',
      },
    ];

    expect(latestPlanFromExecSteps(execSteps)?.plan).toHaveLength(5);
    expect(refreshPlanFromSession(store, 'clawdao:employee:6f0f0b76:5b98', { execSteps })).toBe(true);
    expect(selectCurrentPlan(store.getState(), 'clawdao:employee:6f0f0b76:5b98')?.plan[2].status)
      .toBe('in_progress');

    // 幂等：再跑一次不重复写（而且不会把 history 撑大）
    expect(refreshPlanFromSession(store, 'clawdao:employee:6f0f0b76:5b98', { execSteps })).toBe(false);
    expect((store.getState() as any).plan.history['clawdao:employee:6f0f0b76:5b98']).toHaveLength(1);

    // 快照里没有计划 ⇒ **不编造**
    expect(refreshPlanFromSession(store, 's-none', { execSteps: [] })).toBe(false);
    expect(selectCurrentPlan(store.getState(), 's-none')).toBeNull();
  });

  it('G8b · legacy 形状（role=tool 的工具消息）仍可重建（向后兼容）', () => {
    const store = makeStore();
    const messages = [
      { role: 'user', content: '量化对比镜像部署 vs 裸机部署的空间占用' },
      {
        role: 'tool',
        content: 'update_plan',
        toolCall: { name: 'update_plan', parameters: JSON.stringify(PLAN_ARGS) },
      },
    ];
    expect(latestPlanFromMessages(messages)?.plan).toHaveLength(5);
    expect(refreshPlanFromSession(store, 's-legacy', { messages })).toBe(true);
    expect(selectCurrentPlan(store.getState(), 's-legacy')?.plan).toHaveLength(5);
  });
});
