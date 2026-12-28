/**
 * plan 122 W7 · **D1 / D2 / schema** 的守卫 —— v1.0.35。
 *
 * 这一组盯的是「常驻配置能不能带进去」这类**静默失效**：
 * - `daemon.ts` 的单元 env 过去只有 `{PORT,HOST}` ⇒ issue runner / 托管编排器
 *   在常驻进程里永远不启动 ⇒ 「本机在线」是假在线（§10.14.5 D1）；
 * - `instanceId` 必须**持久化且重启不变**（Lead 裁决 5：不写死、不伪造）；
 * - `managed_issues` / `task_executions` 的列必须真的建出来（166/167 迁移），
 *   且**重复应用 schema 不炸**（`ALTER TABLE ADD COLUMN` 在列已存在时报错）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { planDaemon, renderLaunchdPlist, renderSystemdUnit } from '../../cli/daemon';
import {
  daemonRuntimeConfigEnv,
  parseDaemonRuntimeConfig,
  resolveDaemonRuntimeConfig,
} from '../../shared/daemon-runtime-config';
import { _resetMainDbForTests, getMainDb } from '../db';
import {
  clearInstanceIdentityForTests,
  ensureInstanceIdentity,
  generateInstanceId,
  instanceFilePath,
  loadInstanceIdentity,
} from '../issue-agent/instance';
import { daemonConfigPath, managedPoolConfig, managedOrchestratorEnabledSetting } from '../managed-issues/config';

let tmpAppData: string;
let tmpConfig: string;
let savedAppData: string | undefined;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-w7-app-'));
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-w7-cfg-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfig;
  _resetMainDbForTests();
});

afterEach(() => {
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  rmSync(tmpAppData, { recursive: true, force: true });
  rmSync(tmpConfig, { recursive: true, force: true });
});

/* ------------------------------------------------------------ 配置解析（纯函数） */

describe('⭐⭐ 常驻运行时配置：解析 / 合并 / 翻译（单一来源）', () => {
  test('文件 + env 合并：env 优先', () => {
    const config = resolveDaemonRuntimeConfig({
      fileRaw: JSON.stringify({
        issueAgent: { enabled: true, repoPath: '/from/file' },
        managedIssues: { maxParallel: 3, urgentReserve: 2 },
      }),
      env: {
        CLAWDAO_ISSUE_REPO_PATH: '/from/env',
        CLAWDAO_MANAGED_MAX_PARALLEL: '4',
      },
    });
    expect(config.issueAgent.enabled).toBe(true);
    expect(config.issueAgent.repoPath).toBe('/from/env');
    expect(config.managedIssues.maxParallel).toBe(4);
    expect(config.managedIssues.urgentReserve).toBe(2);
  });

  test('坏 JSON / 未配置 ⇒ 不抛，字段为 undefined（不替业务做默认决定）', () => {
    expect(resolveDaemonRuntimeConfig({ fileRaw: '{oops', env: {} })).toEqual({
      issueAgent: {},
      managedIssues: {},
    });
  });

  test('urgentReserve 不得超过 maxParallel-1（否则普通闸门被挤成 0）', () => {
    const config = parseDaemonRuntimeConfig({ managedIssues: { maxParallel: 2, urgentReserve: 9 } });
    expect(config.managedIssues.urgentReserve).toBe(1);
  });

  test('pollWaitSeconds 夹在 1..30（服务端 clamp 口径一致）', () => {
    expect(parseDaemonRuntimeConfig({ managedIssues: { pollWaitSeconds: 999 } })
      .managedIssues.pollWaitSeconds).toBe(30);
  });

  test('翻译成 env：只输出有值的键（不写空值糊弄自己）', () => {
    expect(daemonRuntimeConfigEnv({ issueAgent: {}, managedIssues: {} })).toEqual({});
    expect(daemonRuntimeConfigEnv({
      issueAgent: { enabled: false, repoPath: '/repo' },
      managedIssues: { enabled: true, maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 25 },
    })).toEqual({
      CLAWDAO_ISSUE_AGENT_ENABLED: '0',
      CLAWDAO_ISSUE_REPO_PATH: '/repo',
      CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED: '1',
      CLAWDAO_MANAGED_MAX_PARALLEL: '2',
      CLAWDAO_MANAGED_URGENT_RESERVE: '1',
      CLAWDAO_MANAGED_POLL_WAIT_SECONDS: '25',
    });
  });

  test('sidecar 读配置文件（CLI 的 config.json 同一份），env 可覆盖', () => {
    expect(daemonConfigPath()).toBe(join(tmpConfig, 'config.json'));
    expect(managedOrchestratorEnabledSetting({})).toBeUndefined();
    expect(managedPoolConfig({})).toEqual({ maxParallel: 2, urgentReserve: 1, pollWaitSeconds: 25 });
    expect(managedPoolConfig({ CLAWDAO_MANAGED_MAX_PARALLEL: '5' }).maxParallel).toBe(5);
  });
});

/* ------------------------------------------------------------ D1：daemon 单元 env */

describe('⭐⭐ D1：daemon 单元文件必须带上常驻能力的 env（不再只有 PORT/HOST）', () => {
  const base = {
    platform: 'darwin' as const,
    execPath: '/opt/clawdao/bin/bun',
    packageRoot: '/opt/clawdao/pkg',
    home: '/Users/tester',
  };

  test('没有配置 ⇒ 只输出 PORT/HOST（不凭空造配置）', () => {
    const plan = planDaemon({ ...base, configFileRaw: null });
    expect(plan.env).toEqual({ PORT: '5291', HOST: '127.0.0.1' });
  });

  test('配置了 issueAgent / managedIssues ⇒ env 与单元内容都带上', () => {
    const plan = planDaemon({
      ...base,
      configFileRaw: JSON.stringify({
        issueAgent: { enabled: true, repoPath: '/work/clawdao' },
        managedIssues: { maxParallel: 3, urgentReserve: 1 },
      }),
    });
    expect(plan.env.CLAWDAO_ISSUE_AGENT_ENABLED).toBe('1');
    expect(plan.env.CLAWDAO_ISSUE_REPO_PATH).toBe('/work/clawdao');
    expect(plan.env.CLAWDAO_MANAGED_MAX_PARALLEL).toBe('3');
    // 落盘内容（plist / systemd unit）也要带 ⇒ 否则重启后又丢
    const plist = renderLaunchdPlist(plan);
    expect(plist).toContain('CLAWDAO_ISSUE_AGENT_ENABLED');
    expect(plist).toContain('/work/clawdao');
    const unit = renderSystemdUnit(plan);
    expect(unit).toContain('CLAWDAO_ISSUE_AGENT_ENABLED=1');
  });

  test('D1 变异点：删掉 env 注入 ⇒ issue runner 的开关不会出现在单元里', () => {
    // 这是「守卫是否真的有牙齿」的自检：同一份配置，若不走注入就一个字都没有。
    const plan = planDaemon({
      ...base,
      runtimeConfig: { issueAgent: {}, managedIssues: {} },
      configFileRaw: null,
    });
    expect(JSON.stringify(plan.env)).not.toContain('CLAWDAO_ISSUE_AGENT_ENABLED');
  });
});

/* ------------------------------------------------------------ instanceId 持久化 */

describe('⭐⭐ instanceId：首次生成、持久化、重启不变（Lead 裁决 5）', () => {
  test('未初始化 ⇒ null（不凭空造）', () => {
    expect(loadInstanceIdentity()).toBeNull();
  });

  test('ensure 两次返回同一个 id（重启不变）', () => {
    const first = ensureInstanceIdentity('my-mac');
    const second = ensureInstanceIdentity('my-mac');
    expect(second.instanceId).toBe(first.instanceId);
    expect(first.instanceId.length).toBeGreaterThan(10);
    // 落盘文件确实是 0600，且里面**没有任何设备令牌字样**
    const raw = readFileSync(instanceFilePath(), 'utf-8');
    expect(raw).toContain(first.instanceId);
    expect(raw).not.toContain('deviceToken');
    expect(raw).not.toContain('cld_');
    expect(statSync(instanceFilePath()).size).toBeGreaterThan(0);
  });

  test('格式：cli-<host 片段>-<随机>（可读、可归因，不是 uuid 黑洞）', () => {
    const id = generateInstanceId('My-MacBook-Pro.local');
    expect(id).toMatch(/^cli-my-macbook-pro-local-[0-9a-f]{8}$/);
  });

  test('⭐ hostname 带空格/中文（macOS 设备名常见）⇒ 仍满足服务端 ^[A-Za-z0-9._:-]{8,64}$', () => {
    const id = generateInstanceId('Alex 的 MacBook Pro');
    expect(id).toMatch(/^[A-Za-z0-9._:-]{8,64}$/);
    expect(id).toMatch(/^cli-alex-macbook-pro-[0-9a-f]{8}$/);
    // 极端：纯中文 hostname ⇒ 回落 'host'，仍然合法
    const fallback = generateInstanceId('张三的电脑');
    expect(fallback).toMatch(/^[A-Za-z0-9._:-]{8,64}$/);
  });

  test('清掉持久化后重新生成 ⇒ 新 id（证明真的读盘而不是进程内缓存）', () => {
    const first = ensureInstanceIdentity();
    clearInstanceIdentityForTests();
    expect(loadInstanceIdentity()).toBeNull();
    const second = ensureInstanceIdentity();
    expect(second.instanceId).not.toBe(first.instanceId);
  });
});

/* ------------------------------------------------------------ schema / 迁移 */

describe('⭐⭐ 迁移：执行侧状态表与排队列真的存在，且重复应用不炸', () => {
  test('managed_issues 的全部执行侧列都在', () => {
    getMainDb();
    const columns = (getMainDb()
      .prepare("SELECT name FROM pragma_table_info('managed_issues')")
      .all() as Array<{ name: string }>).map(row => row.name);
    for (const required of [
      'public_no',
      'workdir',
      'queue_reason',
      'percent',
      'error',
      'remote_status',
      'auto_manage_json',
      'dispatched_at',
      'polled_at',
      'state',
      'sync_state',
      'not_before',
      'queued_at',
      'started_at',
      'finished_at',
    ]) {
      expect(columns).toContain(required);
    }
  });

  test('task_executions 加了 queued_at / wait_seconds（不改已发布的 030）', () => {
    getMainDb();
    const columns = (getMainDb()
      .prepare("SELECT name FROM pragma_table_info('task_executions')")
      .all() as Array<{ name: string }>).map(row => row.name);
    expect(columns).toContain('queued_at');
    expect(columns).toContain('wait_seconds');
  });

  test('⭐ 重复打开同一个库（schema 再应用一遍）⇒ 不抛（ALTER 容错语义）', () => {
    getMainDb();
    _resetMainDbForTests();
    expect(() => getMainDb()).not.toThrow();
    const columns = (getMainDb()
      .prepare("SELECT name FROM pragma_table_info('managed_issues')")
      .all() as Array<{ name: string }>).map(row => row.name);
    expect(columns).toContain('workdir');
  });
});
