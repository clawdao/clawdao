/**
 * plan 134 —— **执行记录可寻址**（`task_executions.session_key`）守卫。
 *
 * ── 这条守卫守的是哪段需求（2026-11-19 用户原话）─────────────────────────
 *
 * 「执行结果，也在任务中心的定时任务里添加一个执行历史即可，
 *   打开历史会有执行列表，**点开就能进行对应的员工执行会话**。」
 *
 * ⇒ 「点开进会话」需要**一条事实能指向一个会话**。
 * 而 `task_executions` 原本**没有**任何会话寻址信息
 * ⇒ 只存「结果长什么样」，不存「它是在哪个会话里跑的」。
 *
 * ── 为什么落一列而不是靠推导 ──────────────────────────────────────────────
 *
 * 备选 (a)：按任务**推导**会话 key（`clawdao:employee:<emp>:task-<task>-<run>`）。
 *   ⇒ 零改表，但会话策略一变（plan 133 的「一任务一会话」→ plan 134 的
 *     「每次执行一个会话」）就**全部断链**。
 * 备选 (b)：执行时把**当次真的用的**会话 key **落库**。
 *   ⇒ 点哪条就是哪条；策略再变也不影响历史记录的可寻址性。
 *
 * ⇒ 选 (b)。**执行历史是「事实」，事实自带寻址信息，不靠推导。**
 *
 * ── 本文件守的判据 ───────────────────────────────────────────────────────
 *
 * 1. 记执行时带 `sessionKey` ⇒ **落库**（不是丢在内存里）。
 * 2. 列执行历史时**读得回来**（camelCase `sessionKey`）。
 * 3. 存量行 / 没带 key 的调用 ⇒ `null`（**不编造**）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  scheduledTaskCreate,
  scheduledTaskRecordExecution,
  scheduledTaskListExecutions,
} from '../commands/scheduled-task';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-plan134-'));
  process.env.CLAWDAO_APP_DATA_DIR = tmpRoot;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

const baseInput = {
  orgId: 'org-1',
  name: '每日科技图文简报',
  content: '收集 AI 领域最近的最新资讯',
  triggerType: 'cron',
  triggerConfig: { cronExpression: '0 6 * * *' },
};

describe('plan 134 · 执行记录的会话寻址', () => {
  test('① 记执行时带 sessionKey ⇒ 落库（事实自带寻址，不靠推导）', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    const sessionKey = 'clawdao:employee:emp-1:task-task-1-run-abc';

    scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-1',
      status: 'completed',
      result: '今天的三条 AI 新闻：……',
      sessionKey,
    });

    const row = getMainDb()
      .prepare('SELECT session_key FROM task_executions WHERE id = ?')
      .get('exec-1') as { session_key: string | null };
    expect(row.session_key).toBe(sessionKey);
  });

  test('② 列执行历史时读得回来（camelCase sessionKey）', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    const sessionKey = 'clawdao:employee:emp-1:task-task-1-run-abc';
    scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-1',
      status: 'completed',
      result: 'ok',
      sessionKey,
    });

    const rows = scheduledTaskListExecutions({ taskId: task.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sessionKey).toBe(sessionKey);
  });

  test('③ 没带 key ⇒ null（不编造；界面据此**不显示**「查看会话」按钮）', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-legacy',
      status: 'failed',
      error: '授权超时',
    });

    const rows = scheduledTaskListExecutions({ taskId: task.id });
    expect(rows[0]!.sessionKey).toBeNull();
  });

  test('④ 多次执行各自记自己的 key（点第 N 期 = 第 N 期的会话）', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-1',
      status: 'completed',
      result: '第 1 期',
      sessionKey: 'clawdao:employee:emp-1:task-t-run-1',
    });
    scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-2',
      status: 'completed',
      result: '第 2 期',
      sessionKey: 'clawdao:employee:emp-1:task-t-run-2',
    });

    const rows = scheduledTaskListExecutions({ taskId: task.id });
    const byId = new Map(rows.map((r) => [r.id, r.sessionKey]));
    expect(byId.get('exec-1')).toBe('clawdao:employee:emp-1:task-t-run-1');
    expect(byId.get('exec-2')).toBe('clawdao:employee:emp-1:task-t-run-2');
  });
});
