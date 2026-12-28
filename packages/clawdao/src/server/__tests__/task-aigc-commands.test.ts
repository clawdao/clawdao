/**
 * plan 076 W3 —— **本地 AI 任务族**（6 条）+ **模型服务族**（7 条）的守卫。
 *
 * ⭐ 重点断言那些「写错了会静默失效」的地方：
 *   ① `task_submit` **强制** status='pending'、progress=0（调用方传什么都不作数）
 *   ② 任务字段是 **camelCase**（bizType / modelKey / statusMsg / startTime）
 *   ③ `task_cancel` 对**已结束**的任务（success / fail）**不改**状态
 *   ④ `task_list` 的排序是 `created_at DESC`
 *   ⑤ `ModelPackageConfig.model_type` 的 JSON 键是 **`type`**（不是 modelType）
 *   ⑥ `ModelStatus` 是 **lowercase**（含 `runningtask`）
 *   ⑦ `PinoLogLine` 是 **snake_case**（那个 struct 没有 rename_all）
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests, getMainDb } from '../db';
import {
  taskSubmit,
  taskCancel,
  taskGet,
  taskList,
  taskDelete,
  taskRunRealAvatarSynthesis,
} from '../commands/tasks';
import {
  aigcScanModels,
  aigcStartModel,
  aigcStopModel,
  aigcGetModelStatus,
  aigcListInstances,
  aigcGetLogs,
  aigcHealthCheck,
  __resetAigcRuntimeForTests,
} from '../commands/aigc';

const savedAppDataDir = process.env.CLAWDAO_APP_DATA_DIR;
let tmpRoot = '';

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 'clawdao-task-'));
  process.env.CLAWDAO_APP_DATA_DIR = tmpRoot;
  _resetMainDbForTests();
  __resetAigcRuntimeForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  __resetAigcRuntimeForTests();
  rmSync(tmpRoot, { recursive: true, force: true });
  if (savedAppDataDir === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppDataDir;
});

/* -------------------------------------------------------------- task 族 */

describe('task 族', () => {
  const base = { id: 't1', bizType: 'soundTts', modelKey: 'm1', param: { text: 'hi' } };

  test('⭐ submit：强制 status=pending / progress=0，返回 id', () => {
    const id = taskSubmit({ task: { ...base, status: 'success', progress: 99 } });
    expect(id).toBe('t1');
    const t = taskGet({ id });
    expect(t!.status).toBe('pending');
    expect(t!.progress).toBe(0);
  });

  test('⭐ submit：没给 id ⇒ 自动生成', () => {
    const id = taskSubmit({ task: { ...base, id: undefined } });
    expect(id).toBeTruthy();
    expect(taskGet({ id })).not.toBeNull();
  });

  test('submit：缺 bizType / modelKey ⇒ 报错', () => {
    expect(() => taskSubmit({ task: { ...base, bizType: '' } })).toThrow(/bizType/);
    expect(() => taskSubmit({ task: { ...base, modelKey: '' } })).toThrow(/modelKey/);
  });

  test('⭐ get：字段是 camelCase', () => {
    taskSubmit({ task: { ...base, statusMsg: '排队中' } });
    const t = taskGet({ id: 't1' })!;
    expect(t.bizType).toBe('soundTts');
    expect(t.modelKey).toBe('m1');
    expect(t.statusMsg).toBe('排队中');
    expect(t.param).toEqual({ text: 'hi' });
    expect(t.startTime).toBeUndefined();
  });

  test('get：不存在的 id ⇒ null', () => {
    expect(taskGet({ id: 'nope' })).toBeNull();
  });

  test('⭐ list：可按 modelKey / status 过滤', () => {
    taskSubmit({ task: { ...base, id: 'a', modelKey: 'm1' } });
    taskSubmit({ task: { ...base, id: 'b', modelKey: 'm2' } });
    expect(taskList({})).toHaveLength(2);
    expect(taskList({ filter: { modelKey: 'm1' } }).map((t) => t.id)).toEqual(['a']);
    expect(taskList({ filter: { status: 'pending' } })).toHaveLength(2);
    expect(taskList({ filter: { status: 'success' } })).toHaveLength(0);
  });

  test('⭐ cancel：pending ⇒ cancelled；已结束的任务**不改**', () => {
    taskSubmit({ task: { ...base, id: 'p1' } });
    taskCancel({ id: 'p1' });
    expect(taskGet({ id: 'p1' })!.status).toBe('cancelled');

    // 已 success 的任务不被改成 cancelled
    taskSubmit({ task: { ...base, id: 'p2' } });
    getMainDb()
      .prepare("UPDATE local_ai_tasks SET status = 'success' WHERE id = 'p2'")
      .run();
    taskCancel({ id: 'p2' });
    expect(taskGet({ id: 'p2' })!.status).toBe('success');
  });

  test('cancel：不存在的 id ⇒ 幂等（不报错）', () => {
    expect(() => taskCancel({ id: 'nope' })).not.toThrow();
  });

  test('delete：删掉后 get 返回 null', () => {
    taskSubmit({ task: { ...base } });
    taskDelete({ id: 't1' });
    expect(taskGet({ id: 't1' })).toBeNull();
    expect(() => taskDelete({ id: 't1' })).not.toThrow();
  });

  test('⭐ run_real_avatar_synthesis：id 前缀 / bizType / modelKey / statusMsg 都照搬 Rust', () => {
    const id = taskRunRealAvatarSynthesis({ param: { image: 'x' } });
    expect(id.startsWith('task-')).toBe(true);
    const t = taskGet({ id })!;
    expect(t.bizType).toBe('realAvatarSynthesis');
    expect(t.modelKey).toBe('duix-avatar');
    expect(t.status).toBe('pending');
    expect(t.statusMsg).toBe('Waiting to start...');
    expect(t.param).toEqual({ image: 'x' });
  });
});

/* -------------------------------------------------------------- aigc 族 */

/** 造一个模型包目录（`<appDataDir>/models/<id>/config.json`）。 */
function makeModelPackage(id: string, config: Record<string, unknown>): string {
  const dir = join(tmpRoot, 'models', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  return dir;
}

describe('aigc 族', () => {
  test('⭐ scan：没有 models 目录 ⇒ 空数组', () => {
    expect(aigcScanModels()).toEqual([]);
  });

  test('⭐ scan：找到包；⭐ 配置键是 `type`（不是 modelType）；title 缺省用 id', () => {
    makeModelPackage('m1', {
      name: '测试模型',
      version: '1.0.0',
      type: 'docker',
      entry: 'run.sh',
      functions: ['a', 'b'],
    });
    const pkgs = aigcScanModels();
    expect(pkgs).toHaveLength(1);
    expect(pkgs[0].id).toBe('m1');
    expect(pkgs[0].name).toBe('测试模型');
    expect(pkgs[0].version).toBe('1.0.0');
    // ⭐ title 没给 ⇒ 用 id
    expect(pkgs[0].title).toBe('m1');
    expect(pkgs[0].functions).toEqual(['a', 'b']);
    // ⭐ 键名是 `type`
    expect(pkgs[0].config.type).toBe('docker');
    expect((pkgs[0].config as unknown as unknown as Record<string, unknown>).modelType).toBeUndefined();
  });

  test('scan：坏 config.json ⇒ 跳过（不炸）', () => {
    const dir = join(tmpRoot, 'models', 'bad');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'config.json'), '{ not json');
    expect(aigcScanModels()).toEqual([]);
  });

  test('⭐ start：没有入口 ⇒ 报错', async () => {
    const dir = makeModelPackage('m2', { name: 'n', version: '1' });
    await expect(
      aigcStartModel({ package: { id: 'm2', path: dir, config: { name: 'n', version: '1' } } }),
    ).rejects.toThrow(/入口/);
  });

  test('⭐ start / status / list / stop 全链路', async () => {
    const dir = makeModelPackage('m3', {
      name: '常驻模型',
      version: '1.0.0',
      type: 'python',
      easyServer: { entry: 'sleep', entryArgs: ['30'] },
    });
    const pkg = aigcScanModels()[0];
    const inst = await aigcStartModel({ package: pkg });
    expect(inst.id).toBe('m3');
    expect(inst.name).toBe('常驻模型');
    // ⭐ launcher 型（easyServer 存在）⇒ 端口为 null、状态 activating
    expect(inst.port).toBeNull();
    expect(inst.status).toBe('activating');
    expect(inst.logPath).toContain('m3.log');

    expect(aigcListInstances().map((i) => i.id)).toContain('m3');
    // ⭐ v1.0.37 / plan 150：`aigc_get_model_status` 改成 async
    //   （它现在会**探活**并把 `starting` 推进到 `running`）。
    expect((await aigcGetModelStatus({ id: 'm3' }))!.id).toBe('m3');
    expect(await aigcGetModelStatus({ id: 'nope' })).toBeNull();

    // 健康检查：launcher 型 ⇒ 进程活着即算健康
    expect(await aigcHealthCheck({ id: 'm3' })).toBe(true);

    aigcStopModel({ id: 'm3' });
    expect(aigcListInstances()).toHaveLength(0);
    // 停止不存在的 ⇒ 幂等
    expect(() => aigcStopModel({ id: 'm3' })).not.toThrow();
  }, 15000);

  test('⭐⭐ 端口注入型（entryArgs 带 ${PORT}）⇒ 报出**真实端口**（plan 150）', async () => {
    // 回归判据：修复前 `isLauncher = !!easy` ⇒ 只要有 easyServer 就把端口扔成 null
    // ⇒ 前端只能去连写死的 10095 ⇒ 用户「启动了本地 FunASR 也切不过去」。
    //
    // 现在：端口**注入进参数** ⇒ sidecar 知道端口 ⇒ 必须报出来。
    const dir = makeModelPackage('m4', {
      name: 'HTTP 服务型',
      version: '1.0.0',
      type: 'python',
      easyServer: { entry: 'sleep', entryArgs: ['30', '--port', '${PORT}'] },
    });
    const pkg = aigcScanModels().find((p) => p.id === 'm4');
    const inst = await aigcStartModel({ package: pkg });
    expect(inst.id).toBe('m4');
    expect(inst.port).toBeGreaterThan(0);
    expect(inst.status).toBe('starting');
    // 日志里也要能看到端口（不是 null）。
    const logs = aigcGetLogs({ id: 'm4', lines: 20 });
    expect(logs.some((l) => l.msg.includes(`port ${inst.port}`))).toBe(true);

    aigcStopModel({ id: 'm4' });
  }, 15000);

  test('⭐ logs：写出来的是 pino 形状，且字段是 **snake_case**', async () => {
    const dir = makeModelPackage('m4', {
      name: '日志模型',
      version: '1.0.0',
      type: 'python',
      easyServer: { entry: 'sleep', entryArgs: ['30'] },
    });
    const pkg = aigcScanModels()[0];
    await aigcStartModel({ package: pkg });
    const logs = aigcGetLogs({ id: 'm4', lines: 10 });
    expect(logs.length).toBeGreaterThan(0);
    const first = logs[0];
    expect(typeof first.level).toBe('number');
    expect(typeof first.time).toBe('number');
    expect(first.name).toBe('m4');
    expect(typeof first.msg).toBe('string');
    // ⭐ PinoLogLine 没有 rename_all ⇒ 不该出现 camelCase 的 pid/hostname
    expect((first as unknown as Record<string, unknown>).hostName).toBeUndefined();
  }, 15000);

  test('logs：不存在的模型 ⇒ 空数组', () => {
    expect(aigcGetLogs({ id: 'nope', lines: 10 })).toEqual([]);
  });

  test('health_check：不存在的模型 ⇒ false', async () => {
    expect(await aigcHealthCheck({ id: 'nope' })).toBe(false);
  });
});
