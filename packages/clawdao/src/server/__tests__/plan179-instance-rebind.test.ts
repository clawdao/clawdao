/**
 * plan 179 —— 「重新连接」必须真的能把本机换绑到当前账号。
 *
 * 背景：plan 178 把 409 判成终态并给了「重新连接」出口，但 force 重新配对
 * 只换设备令牌、不换 instanceId ⇒ 服务端 `user_instances.instanceId → userId`
 * 仍旧指向旧账号 ⇒ 每点一次仍是 409（真机 13 条 register-blocked）。
 *
 * 本测试钉死：只有**显式重新连接**探测到冲突时才轮换身份；网络 / 5xx 不换。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { rebindInstanceIfConflict } from '../commands/issue-agent';
import { IssueAgentApiError } from '../issue-agent/client';
import { ensureInstanceIdentity, loadInstanceIdentity, rotateInstanceIdentity } from '../issue-agent/instance';

let tmpConfig: string;
let savedConfig: string | undefined;

beforeEach(() => {
  tmpConfig = mkdtempSync(join(tmpdir(), 'clawdao-plan179-'));
  savedConfig = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpConfig;
});

afterEach(() => {
  if (savedConfig === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedConfig;
  rmSync(tmpConfig, { recursive: true, force: true });
});

describe('plan 179 — instanceId 跨账号冲突的换绑', () => {
  test('rotateInstanceIdentity：换 id、留机器名、立刻落盘', () => {
    const before = ensureInstanceIdentity('devs-Mac-mini-2.local');
    const after = rotateInstanceIdentity();
    expect(after.instanceId).not.toBe(before.instanceId);
    expect(after.deviceName).toBe(before.deviceName);
    expect(loadInstanceIdentity()?.instanceId).toBe(after.instanceId);
  });

  test('409「已注册到另一个账号」⇒ 轮换身份 + rotated=true', async () => {
    const before = ensureInstanceIdentity('Mac');
    const result = await rebindInstanceIfConflict(async () => {
      throw new IssueAgentApiError('这台机器已经注册到另一个账号，请在本机重新注册', 409);
    });
    expect(result.rotated).toBe(true);
    expect(result.instanceId).not.toBe(before.instanceId);
    expect(loadInstanceIdentity()?.instanceId).toBe(result.instanceId);
  });

  test('老服务端 403 + 等价文案 ⇒ 同样按冲突处理', async () => {
    const before = ensureInstanceIdentity('Mac');
    const result = await rebindInstanceIfConflict(async () => {
      throw new IssueAgentApiError('这台机器已经注册到另一个账号', 403);
    });
    expect(result.rotated).toBe(true);
    expect(result.instanceId).not.toBe(before.instanceId);
  });

  test('网络 / 5xx ⇒ 不换身份（可恢复错误换身份只会丢托管定向）', async () => {
    const before = ensureInstanceIdentity('Mac');
    const result = await rebindInstanceIfConflict(async () => {
      throw new IssueAgentApiError('service unavailable', 503);
    });
    expect(result.rotated).toBe(false);
    expect(result.instanceId).toBe(before.instanceId);
    expect(loadInstanceIdentity()?.instanceId).toBe(before.instanceId);
  });

  test('注册成功 ⇒ 不换身份（重复「重新连接」不会无谓换 id）', async () => {
    const before = ensureInstanceIdentity('Mac');
    let seenId = '';
    const result = await rebindInstanceIfConflict(async instanceId => {
      seenId = instanceId;
      return { registered: true };
    });
    expect(seenId).toBe(before.instanceId);
    expect(result.rotated).toBe(false);
    expect(result.instanceId).toBe(before.instanceId);
  });
});
