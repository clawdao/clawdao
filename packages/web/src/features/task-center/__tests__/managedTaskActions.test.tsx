/**
 * ⭐ 2026-12-11 —— 用户批注的接线守卫：
 *
 * ① **定时任务不许再污染当前 CEO 会话**（`cronBridge` 不再捕获当前 CEO 会话；
 *    `taskQueue.slice` 里定时任务的通知只进它自己的执行会话，标题标注「定时 · 」）；
 * ② **承接单要能看执行历史 + 绑定项目**（行上有入口，不再只有一句「到发现›反馈改托管」）。
 */
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../services/tauri', () => ({
  invoke: vi.fn(async () => ({ ok: true })),
  isTauriMode: () => false,
}));

import { invoke } from '../../../services/tauri';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { UnifiedTaskList } from '../components/UnifiedTaskList';
import { managedToUnified, type UnifiedTask } from '../unifiedTask';

const WEB_SRC = join(__dirname, '../../..');

const MANAGED: UnifiedTask = managedToUnified({
  publicNo: 'CL-3',
  title: 'Windows 兼容性',
  remoteStatus: 'open',
  autoManage: { mgEnabled: true, mgMode: 'normal', assigneeId: 'emp-1' },
  managed: { status: 'running', percent: 0 },
});

const SCHEDULED: UnifiedTask = {
  id: 'st-1',
  name: '每日科技图文简报',
  content: '每日科技图文简报',
  kind: 'cron',
  status: 'scheduled',
  source: 'scheduled',
  priority: 'normal',
  runCount: 34,
  failCount: 0,
  nextRun: '2026-12-12T06:00:00.000Z',
};

function renderList() {
  return render(
    <UnifiedTaskList
      tasks={[MANAGED, SCHEDULED]}
      onEdit={() => {}}
      onToggle={() => {}}
      onDelete={() => {}}
      onTrigger={() => {}}
    />,
  );
}

describe('承接单行 —— 执行历史 + 绑定项目入口', () => {
  it('⭐⭐ 承接单行有「执行历史」按钮（旧实现被 isScheduled 挡掉 ⇒ 一行历史都看不到）', () => {
    renderList();
    expect(screen.getByTestId('task-history-CL-3')).toBeTruthy();
  });

  it('⭐⭐ 承接单行有「绑定项目」入口', () => {
    renderList();
    expect(screen.getByTestId('task-bind-CL-3')).toBeTruthy();
  });

  it('定时任务行的历史入口不受影响', () => {
    renderList();
    expect(screen.getByTestId('task-history-st-1')).toBeTruthy();
  });
});

describe('定时任务 —— 不再污染当前 CEO 会话', () => {
  const cronBridge = stripSourceComments(
    readFileSync(join(WEB_SRC, 'services/agentRouter/cronBridge.ts'), 'utf-8'),
  );
  const taskQueue = stripSourceComments(
    readFileSync(join(WEB_SRC, 'store/slices/taskQueue.slice.ts'), 'utf-8'),
  );

  it('⭐⭐ cronBridge 不再捕获「此刻用户正在看的 CEO 会话」', () => {
    expect(cronBridge).not.toContain('currentCeoSessionId');
  });

  it('⭐⭐ 定时任务的通知落点不是 CEO 会话（noticeSessionId 对它恒为 null）', () => {
    expect(taskQueue).toContain('isScheduledTask');
    expect(taskQueue).toMatch(/isScheduledTask\s*\?\s*null\s*:\s*resolveNoticeSessionId/);
  });

  it('⭐ 定时任务的会话标题标注「定时 · 」（前缀走 sessionSource 的唯一常量）', () => {
    expect(taskQueue).toContain('SCHEDULED_SESSION_TITLE_PREFIX');
    expect(taskQueue).not.toMatch(/`定时 · /);
  });
});

describe('定时任务 —— 行内指定员工 / 承接单按项目名绑定', () => {
  it('⭐ 给了员工清单 + 回调 ⇒ 未指定员工的定时任务行出现「指定员工」下拉', () => {
    const onAssignEmployee = vi.fn();
    render(
      <UnifiedTaskList
        tasks={[SCHEDULED]}
        onEdit={() => {}}
        onToggle={() => {}}
        onDelete={() => {}}
        onTrigger={() => {}}
        employees={[{ id: 'emp-1', name: '小王' }]}
        onAssignEmployee={onAssignEmployee}
      />,
    );
    const select = screen.getByTestId('task-assign-employee-st-1') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'emp-1' } });
    expect(onAssignEmployee).toHaveBeenCalledWith(SCHEDULED, 'emp-1');
  });

  it('⚠️ 不给员工清单（裸渲染）⇒ 不出现下拉（历史行为不变）', () => {
    renderList();
    expect(screen.queryByTestId('task-assign-employee-st-1')).toBeNull();
  });

  it('⭐ 绑定项目：标题里命中唯一项目名 ⇒ 预填路径（不自动绑定）', () => {
    render(
      <UnifiedTaskList
        tasks={[managedToUnified({ publicNo: 'CL-9', title: 'lims-web 登录页报错' })]}
        onEdit={() => {}}
        onToggle={() => {}}
        onDelete={() => {}}
        onTrigger={() => {}}
        projects={[
          { id: 'p1', name: 'clawdao', path: '/code/clawdao' },
          { id: 'p2', name: 'lims-web', path: '/code/lims-web' },
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId('task-bind-CL-9'));
    const input = screen.getByTestId('task-bind-input-CL-9') as HTMLInputElement;
    expect(input.value).toBe('/code/lims-web');
    expect(screen.getByTestId('task-bind-hint-CL-9').textContent).toContain('lims-web');
    // 命中 ≠ 绑定：仍要点「绑定」才写 sidecar。
    expect(invoke).not.toHaveBeenCalled();
  });
});
