/**
 * plan 122 W7 · **编排器启动条件**的守卫 —— v1.0.35。
 *
 * 这一层不测网络（真端点由 server-core 的集成树覆盖），只钉死「什么时候该起、
 * 什么时候不该起」——这是「本机在线」语义的入口：
 * - **未配对 ⇒ 不起**（没设备令牌既不能注册也不能长轮询）；
 * - **显式关闭（配置/env）⇒ 不起**（用户/运维的明确意愿优先）；
 * - **已配对且未配置 ⇒ 起**（跨端「立即执行」的默认体验：装好登录后本机就该在线）；
 * - `stop` 幂等、`status` 未启动时返回 `null`（前端据此显示「本机执行器未上报」）。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetMainDbForTests } from '../db';
import { clearCredentials, saveCredentials } from '../issue-agent/credentials';
import {
  managedOrchestratorStatus,
  startManagedOrchestrator,
  stopManagedOrchestrator,
} from '../managed-issues/boot';
import { daemonConfigPath } from '../managed-issues/config';

let tmpAppData: string;
let tmpConfig: string;
let savedAppData: string | undefined;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpAppData = mkdtempSync(join(tmpdir(), 'clawdao-w7boot-app-'));
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-w7boot-cfg-'));
  savedAppData = process.env.CLAWDAO_APP_DATA_DIR;
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_APP_DATA_DIR = tmpAppData;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfig;
  delete process.env.CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED;
  delete process.env.CLAWDAO_ISSUE_REPO_PATH;
  _resetMainDbForTests();
  stopManagedOrchestrator();
  clearCredentials();
});

afterEach(() => {
  stopManagedOrchestrator();
  clearCredentials();
  delete process.env.CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED;
  delete process.env.CLAWDAO_ISSUE_REPO_PATH;
  _resetMainDbForTests();
  if (savedAppData === undefined) delete process.env.CLAWDAO_APP_DATA_DIR;
  else process.env.CLAWDAO_APP_DATA_DIR = savedAppData;
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  rmSync(tmpAppData, { recursive: true, force: true });
  rmSync(tmpConfig, { recursive: true, force: true });
});

function writeConfig(value: Record<string, unknown>): void {
  writeFileSync(daemonConfigPath(), JSON.stringify(value, null, 2), 'utf-8');
}

function pair(): void {
  saveCredentials({
    schemaVersion: 1,
    serverUrl: 'https://hub.test',
    deviceId: 'dev-1',
    deviceName: 'Mac',
    deviceToken: 'cld_device_token_for_test',
    agentRole: 'both',
    capabilities: [ 'triage', 'fix' ],
    repoScopes: [ 'clawdao' ],
    pairedAt: new Date().toISOString(),
  });
}

describe('⭐⭐ 编排器启动条件', () => {
  test('未配对 ⇒ 不起（reason=not-paired，不碰网络）', async () => {
    const result = await startManagedOrchestrator();
    expect(result).toEqual({ started: false, reason: 'not-paired' });
    expect(managedOrchestratorStatus()).toBeNull();
  });

  test('配置显式关闭 ⇒ 不起（reason=disabled）', async () => {
    pair();
    writeConfig({ managedIssues: { enabled: false } });
    const result = await startManagedOrchestrator();
    expect(result).toEqual({ started: false, reason: 'disabled' });
    expect(managedOrchestratorStatus()).toBeNull();
  });

  test('env 显式关闭优先于配置 ⇒ 不起', async () => {
    pair();
    writeConfig({ managedIssues: { enabled: true } });
    process.env.CLAWDAO_MANAGED_ORCHESTRATOR_ENABLED = '0';
    const result = await startManagedOrchestrator();
    expect(result).toEqual({ started: false, reason: 'disabled' });
  });

  test('已配对且未配置 ⇒ 起（默认体验；status 含持久化 instanceId）', async () => {
    pair();
    const started = await startManagedOrchestrator();
    expect(started.started).toBe(true);
    expect(started.instanceId).toBeTruthy();
    const status = managedOrchestratorStatus();
    expect(status?.running).toBe(true);
    expect(status?.instanceId).toBe(started.instanceId!);
    // 幂等：再启动一次返回同一个实例
    const again = await startManagedOrchestrator();
    expect(again.started).toBe(true);
    expect(again.instanceId).toBe(started.instanceId!);
    stopManagedOrchestrator();
    expect(managedOrchestratorStatus()).toBeNull();
  });
});
