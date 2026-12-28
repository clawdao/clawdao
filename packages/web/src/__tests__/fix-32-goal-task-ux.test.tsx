/**
 * fix-32-goal-task-ux.test.tsx — v1.0.33 / fix-32 守卫（前端侧）
 *
 * 钉住 2026-10-25 用户实测反馈的四条现象：
 *
 * ① 执行很慢 / 很久没完成一步
 *    ⇒ 根因在侧写（计划被拒 + 被拒仍算进展 + 轻推被重置）⇒
 *      侧写守卫在 `packages/clawdao/src/server/__tests__/fix-32-plan-contract-and-progress.test.ts`；
 *      本文件钉**前端这一侧**：计划快照必须能落地、两个面必须显示**同一个**计划。
 *
 * ② `update_plan` 与「计划清单」弹窗不同步
 *    ⇒ 消息流渲染**原始 args**、弹窗渲染**侧写快照** ⇒ 两面必然可能不同。
 *    ⇒ 守卫：同一份原始 args ⇒ 两面渲染出的计划**逐字相同**。
 *
 * ③ 没有任何目标标识（老板页）
 *    ⇒ 守卫：老板页**必须**挂「目标」胶囊，且无目标时不占位。
 *
 * ④ 停止按钮无响应 / 不知道后台停没停
 *    ⇒ 守卫：注册表必须**透传**后台的 `cancelled`；停止脚注必须有
 *      「正在停止…」这一档（不许一上来就说「已停」）。
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import goalReducer, { goalUpserted } from '../store/slices/goalSlice';
import { validatePlanArgs } from '../services/plan/mcp-tool';
import { parsePlanFromChatMessage } from '../components/chat/PlanBlock';
import { GoalPill } from '../components/chat/GoalPill';
import { StopFootnote, MessageStopSeparator } from '../components/ChatBubble';
import { canAbortTask } from '../services/chat/stopGate';
import {
  chatTaskRegistry,
  STOP_NOTE_NOT_RUNNING,
  STOP_NOTE_STOPPING,
  STOP_NOTE_UNCONFIRMED,
} from '../services/chat/chatTaskRegistry';
import { coercePlanItems, normalizePlanArgs } from '@clawdao/clawdao/shared/plan-normalize';
import type { SessionGoal } from '../services/goal/types';

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

function makeGoal(overrides: Partial<SessionGoal> = {}): SessionGoal {
  return {
    sessionId: 'clawdao:employee:ceo',
    goalId: 'goal-1',
    objective: '把海报生成器做成完整可视化流水线',
    status: 'active',
    tokenBudget: 100000,
    tokensUsed: 12000,
    timeUsedSeconds: 300,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeStore(goal: SessionGoal | null) {
  const store = configureStore({
    reducer: { goal: goalReducer },
    preloadedState: {
      goal: {
        bySession: goal ? { [goal.sessionId]: goal } : {},
        pending: {},
        error: null,
      },
    },
  });
  return store;
}

/* ── G1：前端计划校验器与共享实现同源 ─────────────────────────────── */

describe('G1 — 计划校验器同源（fix-32 W1）', () => {
  it('多个 in_progress ⇒ 不再拒绝，而是归一化', () => {
    const result = validatePlanArgs({
      plan: [
        { step: 'a', status: 'in_progress' },
        { step: 'b', status: 'in_progress' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.args.plan.map((p) => p.status)).toEqual(['in_progress', 'pending']);
  });

  it('⭐ 前端校验器与共享实现结果**逐字一致**', () => {
    const raw = {
      explanation: '继续',
      plan: [
        { step: ' a ', status: 'in_progress' },
        { step: 'b', status: 'in_progress' },
        { step: 'c', status: 'completed' },
      ],
    };
    const viaWeb = validatePlanArgs(raw);
    const viaShared = normalizePlanArgs(raw);
    expect(viaWeb.ok).toBe(true);
    expect(viaShared.kind).toBe('ok');
    if (!viaWeb.ok || viaShared.kind !== 'ok') return;
    expect(viaWeb.args.plan).toEqual(viaShared.args.plan);
  });
});

/* ── G2：消息流与弹窗显示**同一个**计划 ────────────────────────────── */

describe('G2 — 两个面必须同源（fix-32 W1）', () => {
  const rawArgs = {
    explanation: '恢复执行',
    plan: [
      { step: '量化 HTML⇌SVG 像素 diff', status: 'in_progress' },
      { step: '收口剩余 CSS 变量契约', status: 'in_progress' },
      { step: '实现 P2-T4 poster-diff 工具', status: 'completed' },
    ],
  };

  it('⭐ 消息流解析 == 弹窗快照（同一份原始 args ⇒ 逐字相同）', () => {
    // 弹窗那一侧：planSlice 里的快照来自侧写 echo（已归一化）。
    const popupSide = coercePlanItems(rawArgs.plan).items;
    // 消息流那一侧：直接渲染原始 args。
    const fromChat = parsePlanFromChatMessage({
      toolResults: [
        { name: 'update_plan', content: JSON.stringify(rawArgs) },
      ],
    });
    expect(fromChat).not.toBeNull();
    expect(fromChat!.plan).toEqual(popupSide);
  });

  it('⭐ 归一化后只剩一个 in_progress（两个面都不会出现两个进行中）', () => {
    const fromChat = parsePlanFromChatMessage({
      toolResults: [
        { name: 'update_plan', content: JSON.stringify(rawArgs) },
      ],
    });
    const inProgress = fromChat!.plan.filter((p) => p.status === 'in_progress');
    expect(inProgress.length).toBe(1);
  });
});

/* ── G3：老板页的目标胶囊 ───────────────────────────────────────────── */

describe('G3 — 老板页「目标」胶囊（fix-32 W3）', () => {
  it('无目标 ⇒ 不渲染（不占位）', () => {
    const store = makeStore(null);
    const { container } = render(
      <Provider store={store}>
        <GoalPill sessionKey="clawdao:employee:ceo" />
      </Provider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it('有目标 ⇒ 渲染「目标」+ 目标文本 + 状态', () => {
    const store = makeStore(makeGoal());
    render(
      <Provider store={store}>
        <GoalPill sessionKey="clawdao:employee:ceo" />
      </Provider>,
    );
    expect(screen.getByTestId('goal-pill')).toBeTruthy();
    expect(screen.getByText('目标')).toBeTruthy();
    expect(screen.getByText('把海报生成器做成完整可视化流水线')).toBeTruthy();
    expect(screen.getByText('进行中')).toBeTruthy();
  });

  it('展开后提供「暂停 / 完成 / 清除」动作（用户能人为介入）', () => {
    const store = makeStore(makeGoal());
    render(
      <Provider store={store}>
        <GoalPill sessionKey="clawdao:employee:ceo" />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('goal-pill'));
    expect(screen.getByTestId('goal-pill-pause')).toBeTruthy();
    expect(screen.getByTestId('goal-pill-complete')).toBeTruthy();
    expect(screen.getByTestId('goal-pill-clear')).toBeTruthy();
  });

  it('⭐ 老板页必须挂上这颗胶囊（否则用户看不到任何目标标识）', () => {
    const src = readRepoFile('stage/components/ceo-chat.tsx');
    expect(src).toContain('<GoalPill');
    expect(src).toContain('GoalPill');
  });
});

/* ── G4：停止链路必须「如实回传 + 即时反馈」 ───────────────────────── */

describe('G4 — 停止（fix-32 W4）', () => {
  it('⭐ 注册表把后台的 cancelled **透传**出去（不再丢弃）', async () => {
    const registry = new (chatTaskRegistry.constructor as new () => typeof chatTaskRegistry)();
    registry.register({
      sessionId: 's-cancel',
      aborter: async () => ({ cancelled: true }),
    });
    await expect(registry.abort('s-cancel')).resolves.toEqual({ cancelled: true });
    registry.__resetForTests();
  });

  it('⭐ 停止脚注必须有三档文案（「正在停止…」不许直接说「已停」）', () => {
    expect(STOP_NOTE_STOPPING).toContain('正在停止');
    expect(STOP_NOTE_NOT_RUNNING).toContain('后台');
    expect(STOP_NOTE_UNCONFIRMED).toContain('未送达');
  });

  it('「正在停止…」时，脚注显示的**不是**「在此处停止」', () => {
    render(<StopFootnote at={new Date().toISOString()} note={STOP_NOTE_STOPPING} />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('正在停止');
    expect(text).not.toContain('在此处停止');
  });

  it('未确认时，分隔线必须说「未送达」（不许说成已停）', () => {
    render(<MessageStopSeparator at={new Date().toISOString()} note={STOP_NOTE_UNCONFIRMED} />);
    const text = document.body.textContent ?? '';
    expect(text).toContain('未送达');
    expect(text).not.toContain('在此处停止');
  });

  it('⭐ 停止闸门：本地 ref 掉链子、但注册表确实有在跑的回合 ⇒ **仍然要能停**', () => {
    // ⭐ 这正是「关闭按钮无响应」的根因：旧判据只看本地 ref ⇒ 整回合误杀。
    expect(canAbortTask({ localProcessing: false, hasRegistryEntry: true })).toBe(true);
    expect(canAbortTask({ localProcessing: true, hasRegistryEntry: false })).toBe(true);
    expect(canAbortTask({ localProcessing: true, hasRegistryEntry: true })).toBe(true);
    // 两边都说没在跑 ⇒ 不许乱停（不能停别的会话的东西）。
    expect(canAbortTask({ localProcessing: false, hasRegistryEntry: false })).toBe(false);
  });

  it('⭐ 老板页的停止闸门必须用这个判据（不许退回单点 ref）', () => {
    const src = readRepoFile('stage/hooks/useCeoChat.ts');
    expect(src).toContain('canAbortTask({');
    expect(src).toContain('hasRegistryEntry: Boolean(entry)');
  });
});

/** 读仓库内文件（源码级守卫用）。 */
function readRepoFile(rel: string): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { resolve } = require('node:path') as typeof import('node:path');
  return readFileSync(resolve(__dirname, '..', rel), 'utf8');
}
