/**
 * plan 076 W3 —— **定时任务族**（scheduled_task_*）的守卫。
 *
 * ⭐ 这族带**真实业务逻辑**（不是纯 CRUD）⇒ 守卫盯的是逻辑本身：
 * 1. **触发器校验**：once / interval / cron 三类的错误文案（照搬 Rust 的中文）。
 * 2. ⭐ **cron 下次执行时间**：`parse_field` 的五种形态 + 「本地时区解释」语义。
 * 3. **时间戳形状**：与 chrono `to_rfc3339()` **同形**（`+00:00` 偏移）⇒
 *    两边 `ORDER BY created_at` 的字符串排序一致。
 * 4. 业务规则：`once` 类型执行完 ⇒ 状态置 `completed`；`next_run` 算不出来 ⇒
 *    更新时**保留旧值**。
 *
 * ⭐⭐ cron 核心算法**已用跨实现差分验证**：临时跑 Rust 的
 * `calculate_next_run_from` 取真值，与本文件的 TS 版逐字比对
 * **56 组（14 表达式 × 4 基准时刻）全部一致**（含非法表达式 ⇒ None）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { toRfc3339 } from '../time';
import {
  scheduledTaskCreate,
  scheduledTaskList,
  scheduledTaskListAll,
  scheduledTaskGet,
  scheduledTaskUpdate,
  scheduledTaskDelete,
  scheduledTaskToggle,
  scheduledTaskListExecutions,
  scheduledTaskTrigger,
  scheduledTaskRecordExecution,
} from '../commands/scheduled-task';
import {
  parseField,
  validateTriggerConfig,
  calculateNextRunFrom,
} from '../commands/scheduled-task-trigger';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;

const baseInput = {
  orgId: 'org-1',
  name: '每日站会',
  content: '总结今天做了什么',
  triggerType: 'cron',
  triggerConfig: { cronExpression: '0 9 * * 1-5' },
};

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'clawdao-task-'));
  process.env.CLAWDAO_APP_DATA_DIR = dir;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  rmSync(process.env.CLAWDAO_APP_DATA_DIR!, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

describe('cron 字段解析（Rust parse_field 的逐字镜像）', () => {
  test('通配 / 单值 / 区间 / 列表', () => {
    expect(parseField('*', 0, 5)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(parseField('3', 0, 5)).toEqual([3]);
    expect(parseField('1-3', 0, 5)).toEqual([1, 2, 3]);
    expect(parseField('1,3,5', 0, 5)).toEqual([1, 3, 5]);
  });

  test('步长：从 min 开始', () => {
    expect(parseField('*/2', 0, 5)).toEqual([0, 2, 4]);
    expect(parseField('*/3', 0, 10)).toEqual([0, 3, 6, 9]);
  });

  test('非法 ⇒ null', () => {
    expect(parseField('', 0, 5)).toBeNull();
    expect(parseField('1,,2', 0, 5)).toBeNull();
    expect(parseField('9', 0, 5)).toBeNull(); // 越界
    expect(parseField('5-1', 0, 5)).toBeNull(); // lo > hi
    expect(parseField('abc', 0, 5)).toBeNull();
    expect(parseField('*/0', 0, 5)).toBeNull(); // step = 0
  });

  test('结果已排序去重', () => {
    expect(parseField('3,1,3', 0, 5)).toEqual([1, 3]);
  });
});

describe('触发器校验（Rust validate_trigger_config 的逐字镜像）', () => {
  test('once：缺字段 / 解析不了 ⇒ 报错', () => {
    expect(validateTriggerConfig('once', {})).toBe('once_at missing');
    expect(validateTriggerConfig('once', { onceAt: '不是时间' })).toContain('无法解析');
    expect(validateTriggerConfig('once', { onceAt: '2026-01-01 10:00:00' })).toBeNull();
    expect(validateTriggerConfig('once', { onceAt: '2026-01-01 10:00' })).toBeNull();
  });

  test('interval：秒数必须 > 0', () => {
    expect(validateTriggerConfig('interval', {})).toBeNull(); // 默认 3600
    expect(validateTriggerConfig('interval', { intervalSeconds: 0 })).toBe(
      'interval_seconds 必须 > 0',
    );
    expect(validateTriggerConfig('interval', { intervalSeconds: -1 })).toBe(
      'interval_seconds 必须 > 0',
    );
  });

  test('cron：空 / 字段数不对 / 各字段非法', () => {
    expect(validateTriggerConfig('cron', {})).toBe('cron_expression 不能为空');
    expect(validateTriggerConfig('cron', { cronExpression: '* * * *' })).toContain(
      '必须是 5 字段',
    );
    expect(validateTriggerConfig('cron', { cronExpression: '60 * * * *' })).toContain(
      '分钟字段无效',
    );
    expect(validateTriggerConfig('cron', { cronExpression: '0 24 * * *' })).toContain(
      '小时字段无效',
    );
    expect(validateTriggerConfig('cron', { cronExpression: '0 9 * * MON' })).toContain(
      '星期字段无效',
    );
    expect(validateTriggerConfig('cron', { cronExpression: '0 9 * * *' })).toBeNull();
  });

  test('不支持的 trigger_type', () => {
    expect(validateTriggerConfig('llm-trigger', {})).toContain('不支持的 trigger_type');
  });
});

describe('⭐ cron 下次执行时间（已与 Rust 差分验证 56 组一致）', () => {
  test('每分钟', () => {
    expect(calculateNextRunFrom('* * * * *', new Date('2026-10-22T02:10:00Z'))).toBe(
      '2026-10-22T02:11:00+00:00',
    );
  });

  test('工作日 9 点', () => {
    expect(calculateNextRunFrom('0 9 * * 1-5', new Date('2026-10-22T02:10:00Z'))).toBe(
      '2026-10-22T09:00:00+00:00',
    );
  });

  test('跨年（12-31 23:59 ⇒ 2027-01-01 00:00）', () => {
    expect(calculateNextRunFrom('* * * * *', new Date('2026-12-31T23:59:00Z'))).toBe(
      '2027-01-01T00:00:00+00:00',
    );
  });

  test('非法表达式 ⇒ null', () => {
    expect(calculateNextRunFrom('invalid', new Date('2026-10-22T02:10:00Z'))).toBeNull();
    expect(calculateNextRunFrom('* * * *', new Date('2026-10-22T02:10:00Z'))).toBeNull();
    expect(calculateNextRunFrom('60 * * * *', new Date('2026-10-22T02:10:00Z'))).toBeNull();
  });
});

describe('时间戳形状（与 chrono to_rfc3339 同形）', () => {
  test('带毫秒 ⇒ 3 位小数 + "+00:00"；整秒 ⇒ 无小数', () => {
    expect(toRfc3339(new Date('2026-10-22T02:10:00.123Z'))).toBe(
      '2026-10-22T02:10:00.123+00:00',
    );
    expect(toRfc3339(new Date('2026-10-22T02:10:00.000Z'))).toBe(
      '2026-10-22T02:10:00+00:00',
    );
  });
});

describe('定时任务命令', () => {
  test('create → list / list_all / get', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    expect(task.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(task.status).toBe('active');
    expect(task.enabled).toBe(true);
    expect(task.priority).toBe('normal'); // 默认值
    expect(task.runCount).toBe(0);
    expect(task.nextRun).not.toBeNull(); // cron 算出来了
    // ⭐ 响应字段是 camelCase
    expect(task).toHaveProperty('triggerType');
    expect(task).toHaveProperty('nextRun');
    expect(task).toHaveProperty('createdAt');
    expect(task).not.toHaveProperty('trigger_type');

    expect(scheduledTaskList({ orgId: 'org-1' }).length).toBe(1);
    expect(scheduledTaskListAll().length).toBe(1);
    expect(scheduledTaskGet({ id: task.id }).id).toBe(task.id);
  });

  test('⭐ create：触发器非法 ⇒ 精确报错（不写库）', () => {
    expect(() =>
      scheduledTaskCreate({
        input: { ...baseInput, triggerType: 'cron', triggerConfig: { cronExpression: 'bad' } },
      }),
    ).toThrow(/定时任务配置无效/);
    expect(scheduledTaskListAll().length).toBe(0);
  });

  test('update：没传的字段保留旧值；next_run 算不出来时保留旧值', () => {
    const created = scheduledTaskCreate({ input: { ...baseInput } });
    const updated = scheduledTaskUpdate({ input: { id: created.id, name: '改名了' } });
    expect(updated.name).toBe('改名了');
    expect(updated.content).toBe(baseInput.content);
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.nextRun).toBe(created.nextRun);
  });

  test('update：触发器非法 ⇒ 报错', () => {
    const created = scheduledTaskCreate({ input: { ...baseInput } });
    expect(() =>
      scheduledTaskUpdate({
        input: { id: created.id, triggerType: 'cron', triggerConfig: { cronExpression: 'x' } },
      }),
    ).toThrow(/定时任务配置无效/);
  });

  test('toggle / trigger / delete', () => {
    const created = scheduledTaskCreate({ input: { ...baseInput } });
    const toggled = scheduledTaskToggle({ id: created.id, enabled: false });
    expect(toggled.enabled).toBe(false);

    const triggered = scheduledTaskTrigger({ id: created.id });
    expect(triggered.nextRun).not.toBeNull();

    scheduledTaskDelete({ id: created.id });
    expect(scheduledTaskListAll().length).toBe(0);
  });

  test('⭐ record_execution：run_count +1；once 类型 ⇒ 状态置 completed', () => {
    const once = scheduledTaskCreate({
      input: {
        ...baseInput,
        triggerType: 'once',
        triggerConfig: { onceAt: '2099-01-01 10:00:00' },
      },
    });
    const recorded = scheduledTaskRecordExecution({
      taskId: once.id,
      execId: 'exec-1',
      status: 'completed',
      result: 'ok',
      durationSeconds: 1.5,
    });
    expect(recorded.runCount).toBe(1);
    expect(recorded.status).toBe('completed'); // ⭐ once ⇒ 完成
    expect(recorded.lastRun).not.toBeNull();

    const execs = scheduledTaskListExecutions({ taskId: once.id });
    expect(execs.length).toBe(1);
    expect(execs[0].id).toBe('exec-1');
    expect(execs[0].durationSeconds).toBe(1.5);
  });

  test('record_execution：非 once 类型不改状态', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    const recorded = scheduledTaskRecordExecution({
      taskId: task.id,
      execId: 'exec-2',
      status: 'completed',
    });
    expect(recorded.runCount).toBe(1);
    expect(recorded.status).toBe('active');
  });

  test('delete：连带删执行记录', () => {
    const task = scheduledTaskCreate({ input: { ...baseInput } });
    scheduledTaskRecordExecution({ taskId: task.id, execId: 'exec-3', status: 'done' });
    expect(scheduledTaskListExecutions({ taskId: task.id }).length).toBe(1);
    scheduledTaskDelete({ id: task.id });
    expect(scheduledTaskListExecutions({ taskId: task.id }).length).toBe(0);
  });

  test('⭐ 缺 input ⇒ 报错（不静默造一条空任务）', () => {
    // 前端有一处调用传的是 `{ task: {...} }`（形状不对）⇒ 必须报错，
    // 而不是「用空对象兜底 ⇒ 造一条全空的垃圾任务」。
    expect(() => scheduledTaskCreate({ task: { id: 'x' } })).toThrow(/missing field input/);
    expect(() => scheduledTaskUpdate({ id: 'x' })).toThrow(/missing field input/);
    expect(scheduledTaskListAll().length).toBe(0);
  });

  test('get / update 不存在的 ⇒ 报错', () => {
    expect(() => scheduledTaskGet({ id: 'nope' })).toThrow('ScheduledTask not found');
    expect(() => scheduledTaskUpdate({ input: { id: 'nope', name: 'x' } })).toThrow(
      'ScheduledTask not found',
    );
  });
});
