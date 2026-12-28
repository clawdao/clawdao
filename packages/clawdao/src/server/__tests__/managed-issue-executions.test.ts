/**
 * ⭐ 2026-12-11 —— **承接单的执行历史 / 执行员工 / 每次执行独立会话**（用户批注）。
 *
 * 钉住四件事：
 * 1. **执行员工取用户指定的那位**（本机登记 → 服务端 `auto_manage.assigneeId` → env → 兜底），
 *    不再只看环境变量（旧实现 ⇒ 界面写着「指派给张三」，实际跑的是 `issue-fixer`）；
 * 2. **每次执行一个会话**（`managed-<publicNo>-<execId>`）⇒ 历史里点第 N 次看到的就是第 N 次；
 * 3. **执行记录只追加、不覆盖**（同一条单跑两次 ⇒ 两条记录，各带各的 `session_key`）；
 * 4. 命令面 `managed_issue_list_executions` 的形状**对齐定时任务**（前端复用同一个面板）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { managedIssueListExecutions } from '../commands/managed-issue';
import { resolveManagedEmployeeId } from '../managed-issues/employee';
import { beginManagedRun, endManagedRun } from '../managed-issues/execution';
import { getManagedIssue, upsertManagedIssue } from '../managed-issues/store';

let tmpAppData: string;
let savedAppData: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-managed-exec-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  rmSync(tmpAppData, { recursive: true, force: true });
});

describe('resolveManagedEmployeeId —— 执行员工的唯一解析口', () => {
  test('⭐⭐ 本机登记的指定人优先（旧实现只看 env ⇒ 指定的员工完全不生效）', () => {
    expect(
      resolveManagedEmployeeId({
        assigneeId: 'emp-zhangsan',
        autoManage: { assigneeId: 'emp-lisi' },
        env: { CLAWDAO_MANAGED_EMPLOYEE_ID: 'env-emp' },
      }),
    ).toBe('emp-zhangsan');
  });

  test('⭐ 没有本机登记时用服务端 auto_manage.assigneeId', () => {
    expect(
      resolveManagedEmployeeId({
        assigneeId: '   ',
        autoManage: { assigneeId: 'emp-lisi' },
        env: {},
      }),
    ).toBe('emp-lisi');
  });

  test('都没有 ⇒ 环境变量 ⇒ 兜底 issue-fixer（存量单继续跑）', () => {
    expect(resolveManagedEmployeeId({ env: { CLAWDAO_MANAGED_EMPLOYEE_ID: 'env-emp' } })).toBe('env-emp');
    expect(resolveManagedEmployeeId({ env: { CLAWDAO_ISSUE_AGENT_EMPLOYEE_ID: 'env-2' } })).toBe('env-2');
    expect(resolveManagedEmployeeId({ env: {} })).toBe('issue-fixer');
  });
});

describe('执行记录 —— 每次执行一条 + 每次执行一个会话', () => {
  function seedIssue(): void {
    upsertManagedIssue({
      publicNo: 'CL-3',
      title: 'Windows 兼容性',
      issueType: 'bug',
      assigneeId: 'emp-zhangsan',
      autoManage: { mgEnabled: true, mgMode: 'normal', assigneeId: 'emp-zhangsan' },
    });
  }

  test('⭐⭐ 跑两次 ⇒ 两条记录，各带各的会话 key（不覆盖）', async () => {
    seedIssue();
    const row = getManagedIssue('CL-3')!;

    const first = beginManagedRun({ row, workdir: '/repo/a', startedAt: '2026-12-11T08:00:00.000Z' });
    endManagedRun({ execId: first.execId, status: 'done', finishedAt: '2026-12-11T08:00:10.000Z' });

    const second = beginManagedRun({ row, workdir: '/repo/a', startedAt: '2026-12-11T09:00:00.000Z' });
    endManagedRun({
      execId: second.execId,
      status: 'failed',
      error: '上游 404',
      finishedAt: '2026-12-11T09:00:05.000Z',
    });

    expect(first.execId).not.toBe(second.execId);
    expect(first.sessionId).toBe(`managed-CL-3-${first.execId}`);
    expect(first.sessionKey).toBe(`clawdao:employee:emp-zhangsan:managed-CL-3-${first.execId}`);
    expect(first.employeeId).toBe('emp-zhangsan');

    const result = (await managedIssueListExecutions({ publicNo: 'CL-3' })) as {
      executions: Array<Record<string, unknown>>;
    };
    expect(result.executions).toHaveLength(2);
    // 新的在前
    expect(result.executions[0].id).toBe(second.execId);
    expect(result.executions[0].status).toBe('failed');
    expect(result.executions[0].error).toBe('上游 404');
    expect(result.executions[0].durationSeconds).toBe(5);
    // ⭐ 形状对齐定时任务：`done` → `completed`（前端面板同一条渲染链路）
    expect(result.executions[1].status).toBe('completed');
    expect(result.executions[1].sessionKey).toBe(first.sessionKey);
    expect(result.executions[1].durationSeconds).toBe(10);
  });

  test('⭐ 未指定员工 ⇒ 回落兜底执行人，会话 key 仍是独立的一次一key', () => {
    upsertManagedIssue({ publicNo: 'CL-9', title: '无指定人' });
    const row = getManagedIssue('CL-9')!;
    const run = beginManagedRun({ row, workdir: '/repo/b' });
    expect(run.employeeId).toBe('issue-fixer');
    expect(run.sessionKey.startsWith('clawdao:employee:issue-fixer:managed-CL-9-')).toBe(true);
  });

  test('⭐ 绑定项目 ⇒ workdir 写进本机执行侧（不动服务端事实）', async () => {
    seedIssue();
    const row = getManagedIssue('CL-3')!;
    const run = beginManagedRun({ row, workdir: '/repo/bound' });
    expect(run.sessionId).toContain('managed-CL-3-');
    const result = (await managedIssueListExecutions({ publicNo: 'CL-3' })) as {
      executions: Array<Record<string, unknown>>;
    };
    expect(result.executions[0].workdir).toBe('/repo/bound');
  });
});
