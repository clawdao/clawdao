/**
 * plan 133 —— **定时任务的「执行参数」**（授权 / 能力 / 思考 / 浏览器）守卫。
 *
 * ── 这条守卫守的是哪段事故（2026-11-19 真机）────────────────────────────
 *
 * 用户的循环定时任务**总是提示「未授权」而执行失败**。
 * 取证不是推测，是用户本机 `clawdao.db` 里的执行记录原文：
 *
 *   「连续两次授权超时（各 60 秒），第三次会触发强制收尾，所以我停手汇报。」
 *   「`bash` 连续两次等待授权超时（各 60s）」
 *
 * ⇒ 真因：**定时任务走的是派工路**（`taskQueue` → `employeeAdapter` → sidecar prompt），
 *   而这条路**从不带** `alwaysApprove` ⇒ 审批门按「交互回合」处理
 *   ⇒ `bash` / `write` / `edit` 每次等满 60s 等一个**根本没人能点的**弹窗
 *   ⇒ 连续 3 次超时后熔断 ⇒ 任务停在「授权超时」。
 *
 * ⇒ 修法：**授权 / 技能是任务定义的一部分** ⇒ 落库 ⇒ 随任务下发。
 *
 * ── 本文件守的判据 ───────────────────────────────────────────────────────
 *
 * 1. **净化**：`runtime_prefs` 是用户可写的 JSON ⇒ 未知键 / 错类型 / 非法档位
 *    一律丢弃（不许灌进 prompt 载荷）。
 * 2. **落库 + 回读**：create / update 都要存住它，list / get 要读得回来。
 * 3. **update 的 undefined ≠ null**：`undefined` = 不改（沿用库里那份）；
 *    `null` = 清空。分不清这两者 ⇒ 编辑任务会把已有配置悄悄抹掉。
 * 4. **存量行不受影响**：老任务没有这一列 ⇒ 语义 = 旧行为（不授权 / 不限能力）
 *    ⇒ 老任务不会被**悄悄放大权限**。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  scheduledTaskCreate,
  scheduledTaskUpdate,
  scheduledTaskGet,
  scheduledTaskListAll,
  sanitizeRuntimePrefs,
} from '../commands/scheduled-task';
import {
  __resetCronServiceForTests,
  rehydrateCronJobsFromDb,
  listCronJobs,
} from '../cron-service';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-plan133-'));
  process.env.CLAWDAO_APP_DATA_DIR = tmpRoot;
  _resetMainDbForTests();
  __resetCronServiceForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  __resetCronServiceForTests();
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

describe('plan 133 · runtime_prefs 净化', () => {
  test('合法字段原样保留', () => {
    expect(
      sanitizeRuntimePrefs({
        capabilityIds: ['web-search', 'kb-search'],
        thinkingLevel: 'high',
        allowBrowser: false,
        alwaysApprove: true,
      }),
    ).toEqual({
      capabilityIds: ['web-search', 'kb-search'],
      thinkingLevel: 'high',
      allowBrowser: false,
      alwaysApprove: true,
    });
  });

  test('未知键被丢弃（用户可写的 JSON ⇒ 不许灌进 prompt 载荷）', () => {
    const out = sanitizeRuntimePrefs({
      alwaysApprove: true,
      evilKey: 'rm -rf /',
      __proto__: { polluted: true },
    });
    expect(out.alwaysApprove).toBe(true);
    expect(Object.keys(out)).toEqual(['alwaysApprove']);
  });

  test('非法思考档位被丢弃（白名单校验）', () => {
    expect(sanitizeRuntimePrefs({ thinkingLevel: 'turbo' }).thinkingLevel).toBeUndefined();
    expect(sanitizeRuntimePrefs({ thinkingLevel: 'max' }).thinkingLevel).toBe('max');
  });

  test('类型不对的字段被丢弃；空 capabilityIds 归一为「不限能力」', () => {
    expect(sanitizeRuntimePrefs({ alwaysApprove: 'yes' }).alwaysApprove).toBeUndefined();
    expect(sanitizeRuntimePrefs({ allowBrowser: 1 }).allowBrowser).toBeUndefined();
    expect(sanitizeRuntimePrefs({ capabilityIds: [] }).capabilityIds).toBeUndefined();
    expect(sanitizeRuntimePrefs({ capabilityIds: ['a', 1, '  ', 'b'] }).capabilityIds)
      .toEqual(['a', 'b']);
  });

  test('垃圾输入不炸（解析失败 / 非对象 ⇒ 空）', () => {
    expect(sanitizeRuntimePrefs('not json')).toEqual({});
    expect(sanitizeRuntimePrefs(undefined)).toEqual({});
    expect(sanitizeRuntimePrefs(null)).toEqual({});
    expect(sanitizeRuntimePrefs([1, 2])).toEqual({});
    expect(sanitizeRuntimePrefs(42)).toEqual({});
  });
});

describe('plan 133 · runtime_prefs 落库 / 回读', () => {
  test('create 存住执行参数，get / list 读得回来', () => {
    const created = scheduledTaskCreate({
      input: {
        ...baseInput,
        runtimePrefs: {
          alwaysApprove: true,
          capabilityIds: ['web-search'],
          thinkingLevel: 'medium',
        },
      },
    });
    expect(created.runtimePrefs).toEqual({
      alwaysApprove: true,
      capabilityIds: ['web-search'],
      thinkingLevel: 'medium',
    });

    expect(scheduledTaskGet({ id: created.id }).runtimePrefs).toEqual(created.runtimePrefs);
    const listed = scheduledTaskListAll();
    expect(listed[0]!.runtimePrefs).toEqual(created.runtimePrefs);

    // 落库形态：一列 JSON 串（不是散列 ⇒ 以后加字段不用改表）。
    const row = getMainDb()
      .prepare('SELECT runtime_prefs FROM scheduled_tasks WHERE id = ?')
      .get(created.id) as { runtime_prefs: string };
    expect(JSON.parse(row.runtime_prefs).alwaysApprove).toBe(true);
  });

  test('update：undefined = 不改（沿用库里那份）；null = 清空', () => {
    const created = scheduledTaskCreate({
      input: { ...baseInput, runtimePrefs: { alwaysApprove: true, capabilityIds: ['x'] } },
    });

    // 改名字但**不碰** runtimePrefs ⇒ 原样保留（编辑表单没碰这个字段时不该抹掉）。
    const kept = scheduledTaskUpdate({
      input: { id: created.id, name: '改了名字' },
    });
    expect(kept.runtimePrefs).toEqual({ alwaysApprove: true, capabilityIds: ['x'] });

    // 显式传 null ⇒ 清空（回到旧行为）。
    const cleared = scheduledTaskUpdate({
      input: { id: created.id, runtimePrefs: null },
    });
    expect(cleared.runtimePrefs).toEqual({});
  });

  test('存量行（没有这一列的老任务）⇒ 旧行为，不被悄悄放大权限', () => {
    const created = scheduledTaskCreate({ input: { ...baseInput } });
    expect(created.runtimePrefs).toEqual({});
    expect(created.runtimePrefs.alwaysApprove).toBeUndefined();
  });
});

describe('plan 133 · gateway 重启后执行参数不丢', () => {
  test('rehydrate 从 DB 恢复时把 runtime_prefs 一起恢复', () => {
    scheduledTaskCreate({
      input: {
        ...baseInput,
        runtimePrefs: { alwaysApprove: true, capabilityIds: ['web-search'] },
      },
    });

    // 模拟 gateway 重启：内存表清空（DB 不动）⇒ 重新恢复。
    __resetCronServiceForTests();
    expect(listCronJobs()).toHaveLength(0);

    const restored = rehydrateCronJobsFromDb();
    expect(restored).toBe(1);

    const jobs = listCronJobs();
    expect(jobs[0]!.runtimePrefs).toEqual({
      alwaysApprove: true,
      capabilityIds: ['web-search'],
    });
  });
});
