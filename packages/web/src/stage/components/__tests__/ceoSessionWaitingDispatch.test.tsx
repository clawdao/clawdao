/**
 * `ceoSessionWaitingDispatch.test.tsx` —— v1.0.38 守卫：
 * 右栏 CEO 会话行的「**已派工、等员工回报**」标记（琥珀徽章 + 琥珀底色）。
 *
 * ── 这个文件守什么 ────────────────────────────────────────────────────
 *   G1 有**在途**派工（running / queued）⇒ 出现「等待回报」chip。
 *   G2 派工**完成**（done / failed）⇒ chip **自动消失**（数据源是
 *      `dispatch.items` 的收敛，不靠组件内存状态、不靠额外轮询）。
 *   G3 tooltip 写清在等谁（单单 = 员工名 + 开始时刻；多单 = 位数 + 名字列表）。
 *   G4 等待态有**琥珀**行底色；**选中态优先级最高**；「运行中」蓝徽章不回归。
 *   G5 单一机制：右栏必须走 `selectWaitingDispatchesForSession`
 *      （不许自己写一遍 `status === 'running' || status === 'queued'`）。
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CeoSessionRow } from '../CeoSessionRow';
import {
  buildWaitingDispatchMap,
  waitingDispatchTooltip,
  WAITING_DISPATCH_BADGE_LABEL,
  type WaitingDispatchInfo,
} from '../ceoSessionWaiting';
import type { DispatchItem } from '../../../store/slices/dispatch.slice';
import type { CeoChatSession } from '../../../store/slices/ceoChat.slice';

/** CEO 会话 id `ceo-A` ⇒ key `clawdao:ceo:ceo-A`（`toCeoSessionKey` 口径）。 */
const CEO_SESSION_ID = 'ceo-A';
const CEO_SESSION_KEY = 'clawdao:ceo:ceo-A';

function makeDispatch(partial: Partial<DispatchItem> = {}): DispatchItem {
  return {
    dispatchId: 'd-1',
    sessionKey: CEO_SESSION_KEY,
    employeeId: 'emp-1',
    employeeName: 'Zuckerberg',
    taskTitle: '把上一版本遗留的问题做成…',
    startedAt: '2026-12-09T18:15:00.000Z',
    status: 'running',
    ...partial,
  } as DispatchItem;
}

function makeSession(partial: Partial<CeoChatSession> = {}): CeoChatSession {
  return {
    id: CEO_SESSION_ID,
    title: '把上一版本遗留的问题做成…',
    createdAt: '2026-12-09T18:00:00.000Z',
    updatedAt: '2026-12-09T18:15:00.000Z',
    messages: [],
    ...partial,
  } as CeoChatSession;
}

/** 最小 harness：只把「在途派工」喂进行组件（父组件的真实算法见 G5）。 */
function RowHarness({
  waiting,
  isActive = false,
  isRunning = false,
}: {
  waiting: readonly WaitingDispatchInfo[];
  isActive?: boolean;
  isRunning?: boolean;
}) {
  return (
    <CeoSessionRow
      session={makeSession()}
      displayTitle="把上一版本遗留的问题做成…"
      isActive={isActive}
      isRunning={isRunning}
      waitingDispatches={waiting}
      isPinned={false}
      isRenaming={false}
      renameDraft=""
      onRenameDraftChange={() => {}}
      onStartRename={() => {}}
      onCancelRename={() => {}}
      onCommitRename={() => {}}
      onSelect={() => {}}
      onTogglePin={() => {}}
      onDelete={() => {}}
    />
  );
}

describe('v1.0.38 —— CEO 会话行的「等待回报」标记', () => {
  it('G1 ⭐⭐ 有在途派工 ⇒ 出现「等待回报」chip', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [makeDispatch()]);
    render(<RowHarness waiting={waiting.get(CEO_SESSION_KEY) ?? []} />);

    const chip = screen.getByTestId('ceo-session-waiting-dispatch');
    expect(chip).toBeTruthy();
    expect(chip.textContent).toContain(WAITING_DISPATCH_BADGE_LABEL);
  });

  it('G1b ⭐⭐ queued（排队中）**也算**在途（与员工 Tab 角标同一口径）', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [
      makeDispatch({ status: 'queued' }),
    ]);
    expect(waiting.get(CEO_SESSION_KEY)).toHaveLength(1);
  });

  it('G1c ⭐ 没有在途派工 ⇒ 不渲染 chip', () => {
    render(<RowHarness waiting={[]} />);
    expect(screen.queryByTestId('ceo-session-waiting-dispatch')).toBeNull();
  });

  it('G2 ⭐⭐ 派工完成（done / failed）⇒ chip 自动消失', () => {
    const running = buildWaitingDispatchMap([CEO_SESSION_ID], [makeDispatch()]);
    const { rerender } = render(
      <RowHarness waiting={running.get(CEO_SESSION_KEY) ?? []} />,
    );
    expect(screen.getByTestId('ceo-session-waiting-dispatch')).toBeTruthy();

    // 回报到达 ⇒ `dispatch.items` 收敛成 done ⇒ 徽章消失。
    const done = buildWaitingDispatchMap([CEO_SESSION_ID], [
      makeDispatch({ status: 'done' }),
    ]);
    expect(done.get(CEO_SESSION_KEY)).toBeUndefined();
    rerender(<RowHarness waiting={done.get(CEO_SESSION_KEY) ?? []} />);
    expect(screen.queryByTestId('ceo-session-waiting-dispatch')).toBeNull();

    const failed = buildWaitingDispatchMap([CEO_SESSION_ID], [
      makeDispatch({ status: 'failed' }),
    ]);
    expect(failed.get(CEO_SESSION_KEY)).toBeUndefined();
  });

  it('G2b ⭐⭐ 派工**别的**会话 ⇒ 不串台（切走再切回来也不会错标）', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [
      makeDispatch({ dispatchId: 'd-other', sessionKey: 'clawdao:ceo:ceo-B' }),
    ]);
    expect(waiting.get(CEO_SESSION_KEY)).toBeUndefined();
    expect(waiting.size).toBe(0);
  });

  it('G3 ⭐ tooltip 写清在等谁（单单：员工名 + 开始时刻）', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [makeDispatch()]);
    const tip = waitingDispatchTooltip(waiting.get(CEO_SESSION_KEY));
    expect(tip).toContain('等待 Zuckerberg 完成派工');
    // 时刻只断言「有一段时刻」⇒ 不依赖运行机器的时区。
    expect(tip).toMatch(/·\s*\d/);
  });

  it('G3b ⭐ tooltip 多单 ⇒ 写「等待 N 位员工完成派工」并列出名字', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [
      makeDispatch({ dispatchId: 'd-1', employeeName: 'Zuckerberg' }),
      makeDispatch({ dispatchId: 'd-2', employeeName: '小林' }),
    ]);
    const tip = waitingDispatchTooltip(waiting.get(CEO_SESSION_KEY));
    expect(tip).toContain('等待 2 位员工完成派工');
    expect(tip).toContain('Zuckerberg');
    expect(tip).toContain('小林');
  });

  it('G4 ⭐ 等待态 = 琥珀底色；选中态优先级最高；蓝色「运行中」语义不变', () => {
    const waiting = buildWaitingDispatchMap([CEO_SESSION_ID], [makeDispatch()]);
    const list = waiting.get(CEO_SESSION_KEY) ?? [];

    // 等待态 ⇒ 琥珀底 + 琥珀 chip。
    const { container, rerender } = render(<RowHarness waiting={list} />);
    const row = container.querySelector('[data-testid="ceo-session-row"]')!;
    expect(row.className).toContain('amber');
    expect(screen.getByTestId('ceo-session-waiting-dispatch')).toBeTruthy();

    // 选中态 ⇒ 盖过琥珀底（且 chip 仍在）。
    rerender(<RowHarness waiting={list} isActive />);
    const activeRow = container.querySelector('[data-testid="ceo-session-row"]')!;
    expect(activeRow.className).toContain('ring-claude-accent/30');
    expect(activeRow.className).not.toContain('ring-amber-500/25');
    expect(screen.getByTestId('ceo-session-waiting-dispatch')).toBeTruthy();

    // 「运行中」（CEO 本轮在跑）⇒ 仍是蓝色，且与琥珀 chip **并存**。
    rerender(<RowHarness waiting={list} isRunning />);
    const runningRow = container.querySelector('[data-testid="ceo-session-row"]')!;
    expect(runningRow.className).toContain('blue-500/[0.10]');
    expect(screen.getByText('运行中')).toBeTruthy();
    expect(screen.getByTestId('ceo-session-waiting-dispatch')).toBeTruthy();
  });

  it('G5 ⭐⭐ 单一机制：右栏必须走既有 selector，且不再就地写一遍在途判据', () => {
    // ⭐ 读源码的守卫**必须先剥注释**（否则注释里的字也会满足匹配 ⇒ 恒绿）。
    const src = readFileSync(
      join(__dirname, '..', 'right-panel.tsx'),
      'utf8',
    );
    const code = src
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join('\n');

    // ① 右栏确实把在途派工喂给了会话行。
    expect(code).toMatch(/buildWaitingDispatchMap/);
    expect(code).toMatch(/waitingDispatches=/);
    // ② 在途判据**只有一处** ⇒ 本文件不得再出现手写的
    //    `status === 'running' || status === 'queued'`。
    expect(code).not.toMatch(/status\s*===\s*'running'\s*\|\|\s*\w+\.status\s*===\s*'queued'/);
    // ③ 徽章文案只有一个来源（常量）⇒ 行组件必须引用它。
    const rowCode = readFileSync(join(__dirname, '..', 'CeoSessionRow.tsx'), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
      .join('\n');
    expect(rowCode).toMatch(/WAITING_DISPATCH_BADGE_LABEL/);
  });
});
