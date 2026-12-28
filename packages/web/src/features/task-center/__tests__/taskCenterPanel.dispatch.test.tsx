/**
 * fix-53 W6 —— 「任务中心」的**口径边界**：只放队列作业，不放派工。
 *
 * 用户 2026-10-31 追问：「任务中心的任务（循环、定时或非输入框任务，比如安装等），
 * 与派工的任务，是不是不一样？派工的任务是临时的、中间形态，可以不显示在任务中心里？」
 *
 * 设计结论（见 `TaskCenterPanel.tsx` 头注 / plan fix-53 §8）：
 *   · **任务中心 = 队列作业**（taskQueue：定时/循环、应用安装、组织/IM 任务）
 *     —— 有队列语义（pending/queued/running…、dependsOn、重试、取消）
 *   · **派工 = 会话内的临时子回合**（dispatch.slice）—— 依附 CEO 回合，
 *     不能重试/删除，10 分钟展示窗 + 24h 落盘 ⇒ **不进任务中心**
 *   · 派工的入口 = 老板页右栏「任务」Tab + 员工 Tab 的任务会话（fix-53）
 *
 * 判据：
 *   W6a 只有派工时 ⇒ **空状态**（而不是把派工列出来）
 *   W6b 队列作业照常列出
 *   W6c 派工**不**混进列表 / 统计
 *   W6d 页面常驻口径说明（告诉用户派工去哪看）
 *   W6e 接线守卫：App 的「任务」角标**不**把派工算进去（否则又会「角标有、列表空」）
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { TaskCenterPanel } from '../TaskCenterPanel';
import { dispatchReducer, dispatchStarted } from '../../../store/slices/dispatch.slice';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

function renderPanel(taskQueueItems: any[], dispatchItems: any[] = []) {
  const store = configureStore({
    reducer: {
      dispatch: dispatchReducer,
      taskQueue: (state = { items: taskQueueItems }) => state,
    },
  });
  // 用真实 action 把派工塞进真实切片（与 SSE `dispatch.started` 同源）
  for (const d of dispatchItems) store.dispatch(dispatchStarted(d));
  render(
    <Provider store={store}>
      <TaskCenterPanel />
    </Provider>,
  );
}

const DISPATCH = {
  dispatchId: 'd-1',
  sessionKey: 'clawdao:ceo:ceo-1',
  employeeId: 'jason',
  employeeName: 'Jason',
  employeeSessionKey: 'clawdao:employee:jason:s1',
  taskTitle: '撰写 v1.0.33 发布说明',
  startedAt: '2026-10-31T14:00:00.000Z',
  status: 'running' as const,
};

describe('fix-53 W6 —— 任务中心只放队列作业', () => {
  it('⭐⭐ W6a —— 只有派工时 ⇒ 空状态（不把临时子任务混进队列列表）', () => {
    renderPanel([], [DISPATCH]);
    expect(screen.getByTestId('task-center-empty')).toBeTruthy();
    expect(screen.queryByText('撰写 v1.0.33 发布说明')).toBeNull();
    expect(screen.queryByTestId('task-row-queue')).toBeNull();
  });

  it('W6b —— 队列作业照常列出（定时/安装这类真·任务）', () => {
    renderPanel(
      [{ id: 't-1', status: 'running', content: '安装应用 X', assigneeId: 'lisa', progress: 40 }],
      [],
    );
    expect(screen.getByText('安装应用 X')).toBeTruthy();
    expect(screen.getByTestId('task-row-queue')).toBeTruthy();
    expect(screen.queryByTestId('task-center-empty')).toBeNull();
  });

  it('⭐⭐ W6c —— 两者同时存在时，列表**只**多队列项（派工不混进来）', () => {
    renderPanel(
      [{ id: 't-1', status: 'done', content: '安装应用 X', assigneeId: 'lisa' }],
      [DISPATCH],
    );
    expect(screen.getAllByTestId('task-row-queue')).toHaveLength(1);
    expect(screen.queryByText('撰写 v1.0.33 发布说明')).toBeNull();
    // 统计里也不含派工
    expect(screen.getByText(/运行中 0/)).toBeTruthy();
  });

  it('W6d —— 页面常驻口径说明（派工去哪看）', () => {
    renderPanel([], [DISPATCH]);
    const note = screen.getByTestId('task-center-scope-note');
    expect(note.textContent).toContain('派工');
    expect(note.textContent).toContain('老板');
  });

  it('⭐⭐ W6e —— 接线守卫：App 的「任务」角标不把派工算进去', () => {
    const app = stripSourceComments(
      readFileSync(join(__dirname, '../../../App.tsx'), 'utf-8'),
    );
    const start = app.indexOf("item.key === 'taskCenter'");
    expect(start, 'App.tsx 里找不到 taskCenter 角标').toBeGreaterThan(-1);
    const next = app.indexOf('item.key ===', start + 10);
    const block = app.slice(start, next > start ? next : start + 400);
    expect(block, '任务角标只应统计 runningTasksCount').toContain('runningTasksCount');
    expect(block, '任务角标不得再含派工（否则又会「角标有、列表空」）').not.toContain(
      'runningDispatchCount',
    );
  });
});
