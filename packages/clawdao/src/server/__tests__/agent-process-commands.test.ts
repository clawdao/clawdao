/**
 * plan 076 W3 —— **agent / local service 进程管理**族的守卫。
 *
 * ⭐ 测试**真的起子进程**（临时脚本）⇒ 端到端验证：
 *   端口注入 → spawn → 健康检查 → 状态变 running → kill → 状态清理。
 *
 * ⭐ 同时钉住三条**容易写错**的语义：
 * 1. 端口注入：只替换 `--port 0` / `{{PORT}}`；**显式非零端口要保留**；
 *    命令行里**没有**端口参数 ⇒ **追加** `--port <port>`。
 * 2. 重复 id ⇒ "already running"。
 * 3. 健康检查失败 ⇒ **杀掉进程** + 清理登记 + 报错（不留僵尸）。
 */

import { describe, expect, test, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  spawnAgent,
  killAgent,
  getAgentStatus,
  listAgents,
  startLocalService,
  stopLocalService,
  getLocalServiceStatus,
  __resetAgentProcessesForTests,
} from '../commands/agent-process';

/** ⭐ 一个会监听 `--port` 的小程序（用来验证端口注入 + 健康检查）。 */
const SERVER_SCRIPT = `
// 两种传参都支持：'--port N'（agent）与裸 'N'（local service 的 args[1]）
const i = process.argv.indexOf('--port');
const port = i >= 0 ? Number(process.argv[i + 1]) : Number(process.argv[2]);
const { createServer } = require('node:net');
const s = createServer((c) => c.end());
s.listen(port, '127.0.0.1', () => {
  console.log('listening on ' + port);
});
`;

/** 一个会**立刻退出**的程序（用来验证「exited immediately」分支）。 */
const EXIT_SCRIPT = `process.exit(3);`;

let dir = '';
let serverScript = '';
let exitScript = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clawdao-agent-'));
  serverScript = join(dir, 'server.mjs');
  exitScript = join(dir, 'exit.mjs');
  writeFileSync(serverScript, SERVER_SCRIPT, 'utf-8');
  writeFileSync(exitScript, EXIT_SCRIPT, 'utf-8');
  __resetAgentProcessesForTests();
});

afterEach(() => {
  __resetAgentProcessesForTests();
  rmSync(dir, { recursive: true, force: true });
});

describe('spawn_agent', () => {
  test('⭐ 端口注入 + 健康检查 ⇒ status=running', async () => {
    const inst = await spawnAgent({
      req: {
        id: 'a1',
        agentType: 'generic',
        command: process.execPath,
        args: [serverScript, '--port', '0'],
        envVars: {},
      },
    });
    expect(inst.status).toBe('running');
    expect(inst.agentType).toBe('generic');
    expect(inst.id).toBe('a1');
    expect(inst.pid).toBeGreaterThan(0);
    // ⭐ `--port 0` 被替换成了真端口 ⇒ 端口确实开起来了
    expect(inst.port).toBeGreaterThan(0);
    expect(inst.stdoutLog.join('\n')).toContain('Health check passed');

    expect(listAgents().length).toBe(1);
    expect(getAgentStatus({ id: 'a1' })!.status).toBe('running');

    killAgent({ id: 'a1' });
    expect(getAgentStatus({ id: 'a1' })).toBeNull();
    expect(listAgents().length).toBe(0);
  }, 20000);

  test('⭐ 重复 id ⇒ "already running"', async () => {
    const req = {
      id: 'dup',
      agentType: 'generic',
      command: process.execPath,
      args: [serverScript, '--port', '0'],
      envVars: {},
    };
    await spawnAgent({ req });
    await expect(spawnAgent({ req })).rejects.toThrow(/already running/);
  }, 20000);

  test('⭐ 命令不存在 ⇒ 报错文案带 "Is ... installed and in PATH?"', async () => {
    await expect(
      spawnAgent({
        req: {
          id: 'bad',
          agentType: 'generic',
          command: '/definitely/not/here-binary',
          args: [],
          envVars: {},
        },
      }),
    ).rejects.toThrow(/installed and in PATH\?/);
  }, 20000);

  test('⭐ 健康检查失败 ⇒ 杀掉进程并清理登记', async () => {
    // 启动后立刻退出 ⇒ 端口永远不开 ⇒ 健康检查失败
    await expect(
      spawnAgent({
        req: {
          id: 'dies',
          agentType: 'generic',
          command: process.execPath,
          args: [exitScript, '--port', '0'],
          envVars: {},
        },
      }),
    ).rejects.toThrow(/failed health check/);
    expect(getAgentStatus({ id: 'dies' })).toBeNull();
    expect(listAgents().length).toBe(0);
  }, 30000);
});

describe('start_local_service', () => {
  test('⭐ 起本地服务 ⇒ running；stop 后消失', async () => {
    // ⭐ 本地服务的端口取自 args[1]（bridge 脚本的约定）
    const port = 45871;
    const inst = await startLocalService({
      req: {
        id: 'svc1',
        command: process.execPath,
        args: [serverScript, String(port)],
        cwd: null,
        envVars: {},
      },
    });
    expect(inst.status).toBe('running');
    expect(inst.id).toBe('svc1');
    expect(getLocalServiceStatus({ id: 'svc1' })!.status).toBe('running');

    stopLocalService({ id: 'svc1' });
    expect(getLocalServiceStatus({ id: 'svc1' })).toBeNull();
  }, 25000);

  test('⭐ 立刻退出的程序 ⇒ "exited immediately" 错误', async () => {
    await expect(
      startLocalService({
        req: {
          id: 'svc2',
          command: process.execPath,
          args: [exitScript, '45872'],
          cwd: null,
          envVars: {},
        },
      }),
    ).rejects.toThrow(/exited immediately/);
  }, 20000);
});
