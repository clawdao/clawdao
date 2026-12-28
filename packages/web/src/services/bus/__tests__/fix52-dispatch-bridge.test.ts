/**
 * fix-52 守卫 G7 —— 派工开始事件 ⇒ 任务 Tab 的列表。
 *
 * 真机（2026-10-31）：派工执行期间右侧「任务」Tab 一直是「暂无任务」，
 * 因为 sidecar 只发 `dispatch.completed`、前端也只渲染 `taskQueue`
 * （fix-39 之后 CEO 派工不再进 taskQueue）。
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  DISPATCH_STARTED_EVENT_TYPE,
  handleDispatchStartedEvent,
  isDispatchStartedEvent,
} from '../dispatchBridge';
import { handleDispatchCompletedEvent } from '../dispatchReportBridge';
import { store } from '../../../store';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const PACKAGES_ROOT = resolve(__dirname, '../../../../..');
const SIDECAR_ROOT = resolve(PACKAGES_ROOT, 'clawdao/src/server');
const WEB_ROOT = resolve(PACKAGES_ROOT, 'web');

function runningItems(dispatchId: string) {
  return store.getState().dispatch.items.filter((it) => it.dispatchId === dispatchId);
}

describe('G7 派工开始 ⇒ 列表立刻可见', () => {
  test('合法 started 帧 ⇒ 插入一条 running，且带员工会话 key', () => {
    const dispatchId = 'd-fix52-1';
    const ok = handleDispatchStartedEvent({
      type: DISPATCH_STARTED_EVENT_TYPE,
      dispatchId,
      sessionKey: 'clawdao:ceo:ceo-1',
      employeeId: 'lisa',
      employeeName: 'Lisa',
      employeeSessionKey: 'clawdao:employee:lisa',
      taskTitle: '重派 v6 脚本优化任务',
      startedAt: '2026-10-31T06:21:08.000Z',
      status: 'running',
    });
    expect(ok).toBe(true);
    const [item] = runningItems(dispatchId);
    expect(item.status).toBe('running');
    expect(item.employeeSessionKey).toBe('clawdao:employee:lisa');
    expect(item.taskTitle).toContain('v6');
  });

  test('畸形帧 ⇒ 静默丢弃（SSE 来源不可信）', () => {
    expect(isDispatchStartedEvent({ type: DISPATCH_STARTED_EVENT_TYPE })).toBe(false);
    expect(handleDispatchStartedEvent({ type: 'dispatch.started', employeeId: '' })).toBe(false);
    expect(handleDispatchStartedEvent(null)).toBe(false);
  });

  test('completed ⇒ 同一条目收敛成 done（任务 Tab 不再永久「进行中」）', () => {
    const dispatchId = 'd-fix52-2';
    handleDispatchStartedEvent({
      type: DISPATCH_STARTED_EVENT_TYPE,
      dispatchId,
      sessionKey: 'clawdao:ceo:ceo-2',
      employeeId: 'jason',
      employeeName: 'Jason',
      employeeSessionKey: 'clawdao:employee:jason',
      taskTitle: '整理技能案例',
      startedAt: '2026-10-31T06:22:00.000Z',
      status: 'running',
    });
    handleDispatchCompletedEvent({
      type: 'dispatch.completed',
      sessionKey: 'clawdao:ceo:ceo-2',
      employeeId: 'jason',
      employeeName: 'Jason',
      ok: true,
      reply: 'done',
      text: '【员工回报】done',
      dispatchId,
      at: '2026-10-31T06:22:12.000Z',
    });
    const [item] = runningItems(dispatchId);
    expect(item.status).toBe('done');
    expect(item.endedAt).toBe('2026-10-31T06:22:12.000Z');
  });

  test('⭐⭐ 进行中角标：右侧任务 Tab / 左栏「员工」有数字；左栏「任务」只数队列作业', () => {
    const panelSrc = readFileSync(
      resolve(WEB_ROOT, 'src/stage/components/right-panel.tsx'),
      'utf-8',
    );
    // ⚠️ 读源码必须先剥注释（本仓已踩过三次：注释里的示例会让守卫恒绿/恒红）。
    const appSrc = stripSourceComments(
      readFileSync(resolve(WEB_ROOT, 'src/App.tsx'), 'utf-8'),
    );
    // 右侧「任务」Tab：红色数字 + 明确的 data-testid（CEO 会话内的派工视图）
    expect(panelSrc).toContain('right-panel-tasks-running-badge');
    expect(panelSrc).toContain('runningTotalCount');
    expect(panelSrc).toContain('runningDispatchCount');
    // 左侧「员工」：在跑会话 + **在途派工单数**（口径 = `computeEmployeeTabBadgeCount`）。
    //   ⭐ v1.0.38 —— 旧口径按 `employeeSessionKey` **去重**（还丢掉了没有 key
    //     的条目）⇒ 同一员工 2 单在途只算 1，而列表那侧按单数是 2
    //     （真机 2026-12-08：「明明 2 个任务，怎么显示 1？」）⇒ 已改为按单计数。
    expect(appSrc).toContain('computeEmployeeTabBadgeCount');
    expect(appSrc, '员工角标不得再按 employeeSessionKey 去重').not.toContain(
      'runningDispatchSessionCount',
    );

    // ⭐⭐⭐ fix-53 §8 —— 左栏「任务」= **队列作业**，**不含派工**：
    //   派工是会话里的临时子回合（不能重试/删除、10 分钟就消失），
    //   混进任务中心会让「角标有、列表空」再次发生。
    expect(appSrc, '任务角标不得再与派工相加').not.toContain(
      'runningTasksCount + runningDispatchCount',
    );
    const start = appSrc.indexOf("item.key === 'taskCenter'");
    expect(start, 'App.tsx 里找不到 taskCenter 角标').toBeGreaterThan(-1);
    const next = appSrc.indexOf('item.key ===', start + 10);
    const block = appSrc.slice(start, next > start ? next : start + 400);
    expect(block).toContain('runningTasksCount');
    expect(block, '任务角标不得含派工').not.toContain('runningDispatchCount');
  });

  test('⭐ 跨端契约：sidecar 真的发 started，前端真的挂在常驻订阅里', () => {
    const sidecarSrc = readFileSync(
      resolve(SIDECAR_ROOT, 'extensions/dispatch-async.ts'),
      'utf-8',
    );
    const adapterSrc = readFileSync(
      resolve(WEB_ROOT, 'src/services/adapters/agent-server.ts'),
      'utf-8',
    );
    expect(sidecarSrc).toContain("DISPATCH_STARTED_EVENT_TYPE = 'dispatch.started'");
    expect(sidecarSrc).toContain('publishStarted(');
    expect(adapterSrc).toContain('handleDispatchStartedEvent(data)');
  });
});
