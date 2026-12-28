/**
 * __tests__/issue-mode-routing.test.ts —— 老板页 `issueMode` 接线（plan 126 W4 · S2）
 *
 * ⭐ 守的是 **C2「令牌不出渲染进程」** 的**行为**那一半：
 *
 *   1. web 传来的 `issueToolContext`（含明文租约令牌）**一律丢弃** ——
 *      渲染进程碰不到令牌 ⇒ 拿不到「可提权到 issue 写操作」的凭据；
 *   2. **普通会话永远拿不到 issue 工具** —— 必须**同时**满足：
 *      显式 `issueMode === true` + 带 `publicNo` + **sidecar 自己的登记表命中**；
 *   3. 命中时注入的 `issueToolContext.leaseToken` 来自 **sidecar 的登记表**，
 *      **不是**请求体里来的。
 *
 * ⚠️ 配套守卫：`tool-gating.test.ts` 的
 *   「normal chat never exposes issue_* tools even though they are registered」
 *   ⇒ 本文件只管「路由层给不给 issue 上下文」，工具放行仍由 `tool-gating` 管。
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { _resetLeaseRegistryForTests, setLease } from '../issue-agent/lease';
import { saveCredentials } from '../issue-agent/credentials';
import { resolveIssueTurnContext } from '../routes/employee';

let tmpHome: string;
let savedHome: string | undefined;

beforeEach(() => {
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-issue-mode-'));
  savedHome = process.env.CLAWDAO_CONFIG_HOME;
  process.env.CLAWDAO_CONFIG_HOME = tmpHome;
  _resetLeaseRegistryForTests();
  // ⭐ 本机已配对（设备令牌）⇒ sidecar 能构造出 issue 工具要用的客户端。
  saveCredentials({
    schemaVersion: 1,
    serverUrl: 'https://hub.test',
    deviceId: 'dev-1',
    deviceName: 'fixer-1',
    deviceToken: 'cld_test_token',
    agentRole: 'issue-fixer',
    capabilities: [ 'fix' ],
    repoScopes: [ 'clawdao' ],
    pairedAt: new Date().toISOString(),
  });
});

afterEach(() => {
  _resetLeaseRegistryForTests();
  if (savedHome === undefined) delete process.env.CLAWDAO_CONFIG_HOME;
  else process.env.CLAWDAO_CONFIG_HOME = savedHome;
  rmSync(tmpHome, { recursive: true, force: true });
});

function holdLease(publicNo = 'CL-1') {
  setLease({
    publicNo,
    leaseToken: 'lt_sidecar_token',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimedAt: new Date().toISOString(),
  });
}

describe('⭐ plan 126 W4 / S2 —— 老板页 issueMode 接线', () => {
  test('⭐ 普通回合（没有 issueMode）⇒ 什么都不注入', () => {
    holdLease('CL-1');
    expect(resolveIssueTurnContext({ prompt: '今天天气不错' })).toEqual({});
    expect(resolveIssueTurnContext({ prompt: 'x', publicNo: 'CL-1' })).toEqual({});
  });

  test('⭐ issueMode 不是**真** true ⇒ 不注入（不许字符串/数字冒充）', () => {
    holdLease('CL-1');
    expect(resolveIssueTurnContext({ issueMode: 'true', publicNo: 'CL-1' })).toEqual({});
    expect(resolveIssueTurnContext({ issueMode: 1, publicNo: 'CL-1' })).toEqual({});
  });

  test('⭐⭐ 显式 issueMode + publicNo，但 **sidecar 查不到租约** ⇒ 不注入（普通会话）', () => {
    const out = resolveIssueTurnContext({ issueMode: true, publicNo: 'CL-404' });
    expect(out.issueMode).toBeUndefined();
    expect(out.issueToolContext).toBeUndefined();
  });

  test('⭐⭐ 显式 issueMode + publicNo + **sidecar 登记表命中** ⇒ 注入工具上下文', () => {
    holdLease('CL-1');
    const out = resolveIssueTurnContext({ issueMode: true, publicNo: 'CL-1' });
    expect(out.issueMode).toBe(true);
    expect(out.issueToolContext?.publicNo).toBe('CL-1');
    // ⭐ 令牌来自 **sidecar 自己的登记表**。
    expect(out.issueToolContext?.leaseToken).toBe('lt_sidecar_token');
  });

  test('⭐⭐⭐ web 传来的 issueToolContext **一律丢弃**（令牌不许经过渲染进程）', () => {
    holdLease('CL-1');
    const out = resolveIssueTurnContext({
      issueMode: true,
      publicNo: 'CL-1',
      // ⚠️ 恶意/越权的渲染进程塞一个自己的令牌进来。
      issueToolContext: { publicNo: 'CL-1', leaseToken: 'lt_from_renderer' },
    });
    // ⛔ 渲染进程那份**没有**被采纳 ⇒ 用的仍是 sidecar 登记表里的那一份。
    expect(out.issueToolContext?.leaseToken).toBe('lt_sidecar_token');
    expect(out.issueToolContext?.leaseToken).not.toBe('lt_from_renderer');
  });

  test('⭐⭐⭐ 没有租约时，即使 web 塞了 issueToolContext 也不注入（普通会话）', () => {
    const out = resolveIssueTurnContext({
      issueMode: true,
      publicNo: 'CL-404',
      issueToolContext: { publicNo: 'CL-404', leaseToken: 'lt_from_renderer' },
    });
    expect(out.issueMode).toBeUndefined();
    expect(out.issueToolContext).toBeUndefined();
  });

  test('⭐ 带编号但**没有** issueMode ⇒ 不注入（不许从编号反推）', () => {
    holdLease('CL-1');
    expect(resolveIssueTurnContext({ publicNo: 'CL-1' })).toEqual({});
  });
});
