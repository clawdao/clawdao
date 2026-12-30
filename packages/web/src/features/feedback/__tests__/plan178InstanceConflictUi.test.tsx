/**
 * features/feedback/__tests__/plan178InstanceConflictUi.test.tsx
 * —— plan 178「409 终态」的**前端展示逻辑**守卫（v1.0.39 / 2026-12-09）。
 *
 * ## 病根（用户 2026-12-09 报）
 *
 * 旧界面只有一行黄字（`lastRegistrationError`），既不说「为什么收不到托管单」，
 * 也不给**任何出口** ⇒ 用户看着「无提示的无限重连」无能为力。
 *
 * ## 本文件盯的三件事
 *
 * 1. **终态 vs 可自愈分开**：`blocked`（`instanceId` 已绑到别的账号）= 终态
 *    ⇒ 文案必须说清「这台机器已绑定到另一个账号（同一 DAO 内），需要重新连接以改绑到当前账号」；
 *    `retrying`（网络 / 5xx）⇒ 告诉用户在自动重试（指数退避），**不用他动手**；
 * 2. **状态条不撒谎**：`blocked` 时不能再显示「正在领取托管单」；
 * 3. **出口真的接上**：终态分支必须渲染「重新连接」按钮并调用 `reconnect()`
 *    （= `force` 重新配对 → 覆盖凭据 → 重建本机执行器）。
 *
 * ⚠️ **源码级守卫先剥注释再匹配**（仓库铁律：不剥注释的守卫恒绿）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '@/test-utils/stripSourceComments';
import type { DaemonFact } from '../../task-center/orchestration';
import { normalizeManagedCommandResult } from '../../task-center/useManagedIssues';
import { describeDaemon, describeInstanceRegistration } from '../dispatchState';

function daemonOf(over: Partial<DaemonFact> = {}): DaemonFact {
  return {
    running: true,
    lastPollAt: '2026-12-09T00:00:00.000Z',
    lastRegisteredAt: null,
    lastRegistrationError: null,
    registrationState: 'registered',
    registrationBlockedReason: null,
    nextRegistrationAt: null,
    ...over,
  };
}

const BLOCKED_MESSAGE = '这台机器已经注册到另一个账号，请在本机重新注册';

describe('⭐⭐ 终态（blocked）必须说清「另一个账号」+ 给出口', () => {
  it('blocked ⇒ terminal=true，文案含「已绑定到另一个账号 / 同一 DAO / 重新连接」', () => {
    const view = describeInstanceRegistration(
      daemonOf({ registrationState: 'blocked', registrationBlockedReason: BLOCKED_MESSAGE }),
    );
    expect(view).not.toBeNull();
    expect(view!.terminal).toBe(true);
    expect(view!.label).toContain('另一个账号');
    expect(view!.label).toContain('同一 DAO');
    expect(view!.label).toContain('重新连接');
    // 服务端原话**原样透出**（不翻译、不吞）
    expect(view!.detail).toBe(BLOCKED_MESSAGE);
  });

  it('blocked 但服务端没给原因 ⇒ 仍然给终态提示（不因缺 detail 就不提示）', () => {
    const view = describeInstanceRegistration(
      daemonOf({ registrationState: 'blocked', registrationBlockedReason: null, lastRegistrationError: null }),
    );
    expect(view!.terminal).toBe(true);
    expect(view!.detail).toBeNull();
  });
});

describe('⭐ 可自愈错误（retrying）不催用户动手', () => {
  it('retrying + 原因 ⇒ terminal=false，文案说明「指数退避自动重试」', () => {
    const view = describeInstanceRegistration(
      daemonOf({ registrationState: 'retrying', lastRegistrationError: 'HTTP 502' }),
    );
    expect(view).not.toBeNull();
    expect(view!.terminal).toBe(false);
    expect(view!.label).toContain('指数退避');
    expect(view!.detail).toBe('HTTP 502');
    // 不能出现「需要重新连接以改绑」这种误导（这不是账户绑定问题）
    expect(view!.label).not.toContain('另一个账号');
  });

  it('注册正常 / 没有 daemon ⇒ 不渲染任何提示（返回 null）', () => {
    expect(describeInstanceRegistration(daemonOf())).toBeNull();
    expect(describeInstanceRegistration(null)).toBeNull();
    expect(describeInstanceRegistration(undefined)).toBeNull();
  });
});

describe('⭐ 状态条不撒谎（blocked 时不能再说「正在领取托管单」）', () => {
  it('blocked ⇒ online=false + 文案指向「重新连接」', () => {
    const info = describeDaemon(daemonOf({ registrationState: 'blocked' }));
    expect(info.online).toBe(false);
    expect(info.text).toContain('另一个账号');
    expect(info.text).toContain('重新连接');
  });

  it('正常 ⇒ 仍然是「正在领取托管单」', () => {
    expect(describeDaemon(daemonOf()).text).toContain('正在领取托管单');
  });
});

describe('⭐ sidecar 事实必须被前端**收下**（不能像 plan 123 那样再丢一次）', () => {
  it('normalizeManagedCommandResult 透传 registrationState / blockedReason / nextRegistrationAt', () => {
    const normalized = normalizeManagedCommandResult({
      instanceId: 'cli-mac-1',
      daemon: {
        running: true,
        lastPollAt: null,
        lastRegisteredAt: null,
        lastRegistrationError: BLOCKED_MESSAGE,
        registrationState: 'blocked',
        registrationBlockedReason: BLOCKED_MESSAGE,
        nextRegistrationAt: null,
      },
      items: [],
    });
    expect(normalized.daemon?.registrationState).toBe('blocked');
    expect(normalized.daemon?.registrationBlockedReason).toBe(BLOCKED_MESSAGE);
    expect(normalized.daemon?.nextRegistrationAt).toBeNull();
  });

  it('未知 registrationState 值 ⇒ null（不猜、不冒充 blocked）', () => {
    const normalized = normalizeManagedCommandResult({
      daemon: { running: true, registrationState: 'weird' },
      items: [],
    });
    expect(normalized.daemon?.registrationState).toBeNull();
  });
});

describe('⭐ 出口真的接上（源码守卫 · 先剥注释）', () => {
  const segmentPath = join(__dirname, '..', 'components', 'FeedbackSegment.tsx');
  const source = stripSourceComments(readFileSync(segmentPath, 'utf8'));
  // ⭐ plan 202：注册提示条 UI 抽到 FeedbackRuntimeNotices（单一机制，工作台/发现双栏共用）
  const noticesPath = join(__dirname, '..', 'components', 'FeedbackRuntimeNotices.tsx');
  const noticesSource = stripSourceComments(readFileSync(noticesPath, 'utf8'));

  it('注册提示条用 describeInstanceRegistration（终态与可自愈分开）', () => {
    expect(source).toContain('describeInstanceRegistration');
    expect(noticesSource).toContain('data-terminal');
  });

  it('终态分支渲染「重新连接」按钮并调用 reconnect()', () => {
    expect(noticesSource).toContain('feedback-instance-reconnect');
    // 终态分支里必须出现 `onClick={onReconnect}`（由上层接上 reconnect）
    expect(noticesSource).toMatch(/registrationProblem\.terminal[\s\S]{0,600}onReconnect/);
    expect(source).toMatch(/onReconnect=\{reconnect\}/);
  });
});
