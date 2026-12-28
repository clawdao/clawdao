/**
 * services/telemetry/__tests__/plan131-crash-context.test.tsx —— v1.0.35 / plan 131
 *
 * 守的是「**崩溃报告能不能自己讲清楚**」：
 *
 *   G1 报告结构 v2：操作位置（context）+ 错误细节（来源/行列号/形态）+ app 段归位
 *   G2 指纹：无栈崩溃**按消息分流**（修「所有无栈拒绝撞成一个指纹」）
 *   G3 采集边界：**只采结构身份，不采用户内容**（隐私不倒退）
 *
 * ⚠️ 现场依据：用户 2026-11-18 的崩溃报告只有
 *   `{ name: 'UnhandledRejection', message: 'Command plugin:dialog|confirm not allowed by ACL' }`
 *   ⇒ 没有位置、没有形态、没有栈 ⇒ 根本看不出「当时在干什么」。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  buildCrashBundle,
  crashBundleKeys,
  type CrashAppInfo,
} from '../crashBundle';
import { computeFingerprint, messageDigest, normalizeForFingerprint } from '../crashSignals';
import {
  _resetCrashContextForTests,
  getCrashContext,
  installCrashContextTracker,
  recordCrashBusEvent,
  setCrashView,
} from '../crashContext';

const APP: CrashAppInfo = {
  version: '1.0.35',
  platform: 'darwin',
  arch: 'arm64',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
  isDev: false,
  gatewayPort: 5291,
};

beforeEach(() => {
  _resetCrashContextForTests();
});

afterEach(() => {
  _resetCrashContextForTests();
});

/* ─────────────────── G1 —— 报告结构 v2 ─────────────────── */

describe('G1 —— 崩溃报告结构 v2（操作位置 + 错误细节 + app 归位）', () => {
  it('⭐ schemaVersion 升到 2（老数据可辨）', () => {
    const bundle = buildCrashBundle({ signal: 'E3', app: APP });
    expect(bundle.schemaVersion).toBe(2);
    expect(crashBundleKeys()).toContain('context');
  });

  it('⭐ context 段把「操作位置」带进报告', () => {
    const bundle = buildCrashBundle({
      signal: 'E3',
      app: APP,
      context: {
        view: 'taskCenter',
        route: '/taskCenter',
        origin: 'tauri://localhost',
        isTauri: true,
        lastAction: {
          kind: 'click',
          tag: 'button',
          role: 'button',
          testId: 'task-delete-*',
          path: 'div > ul > li > button',
          labelSource: 'title',
          at: '2026-11-18T10:18:00.000Z',
        },
        openDialogs: ['安全审批'],
        recentLogs: [{ level: 'warn', message: 'native confirm unavailable', at: '2026-11-18T10:17:59.000Z' }],
        busTypeCounts: { 'session.turn_end': 2 },
      },
    });
    expect(bundle.context?.view).toBe('taskCenter');
    expect(bundle.context?.origin).toBe('tauri://localhost');
    expect(bundle.context?.lastAction?.testId).toBe('task-delete-*');
    expect(bundle.context?.openDialogs).toEqual(['安全审批']);
    expect(bundle.context?.busTypeCounts).toEqual({ 'session.turn_end': 2 });
  });

  it('⭐ error 段补全「来源 / 行列号 / 拒绝形态」', () => {
    const bundle = buildCrashBundle({
      signal: 'E3',
      app: APP,
      error: {
        name: 'UnhandledRejection',
        message: 'Command plugin:dialog|confirm not allowed by ACL',
        stack: '',
        source: 'unhandledrejection',
        reasonKind: 'string',
        rawReason: 'Command plugin:dialog|confirm not allowed by ACL',
      },
    });
    expect(bundle.error?.source).toBe('unhandledrejection');
    expect(bundle.error?.reasonKind).toBe('string');
    expect(bundle.error?.rawReason).toContain('not allowed by ACL');
    // ⭐ 无栈 ⇒ 必须**明说**「没有栈」，不能让人误以为采集漏了。
    expect(bundle.error?.stackTop).toBe('');
  });

  it('⭐ app.arch 是**真实架构**，UA 归位到 app.userAgent', () => {
    const bundle = buildCrashBundle({ signal: 'E3', app: APP });
    expect(bundle.app.arch).toBe('arm64');
    expect(bundle.app.arch).not.toContain('Mozilla');
    expect(bundle.app.userAgent).toContain('Mozilla');
  });

  it('⭐ 带 context 的 bundle 里**依然没有**正文类字段（白名单不倒退）', () => {
    const bundle = buildCrashBundle({
      signal: 'E3',
      app: APP,
      error: { name: 'Error', message: 'boom', stack: 'at x (a.ts:1:1)' },
      context: {
        view: 'taskCenter',
        lastAction: {
          kind: 'click',
          tag: 'button',
          labelSource: 'own-text',
          at: '2026-11-18T10:18:00.000Z',
        },
        recentLogs: [{ level: 'error', message: 'boom', at: '2026-11-18T10:18:00.000Z' }],
      },
    });
    const json = JSON.stringify(bundle);
    for (const forbidden of ['"text"', '"content"', '"prompt"', '"sessionKey"', '"employeeId"']) {
      expect(json, `bundle 里出现了 ${forbidden} ⇒ 白名单被破了`).not.toContain(forbidden);
    }
  });
});

/* ─────────────────── G2 —— 指纹分流 ─────────────────── */

describe('G2 —— 无栈崩溃按消息分流（不再全部撞成一个指纹）', () => {
  it('⭐ 两个**不同**的无栈字符串拒绝 ⇒ 指纹不同', () => {
    const a = computeFingerprint('E3', 'UnhandledRejection', '', 'Command plugin:dialog|confirm not allowed by ACL');
    const b = computeFingerprint('E3', 'UnhandledRejection', '', 'fetch failed: ECONNREFUSED');
    expect(a).not.toBe(b);
  });

  it('⭐ 同一条消息的**变量差异**不拆散指纹（24h 去重不能失效）', () => {
    const a = computeFingerprint('E3', 'UnhandledRejection', '', 'failed after 1200ms');
    const b = computeFingerprint('E3', 'UnhandledRejection', '', 'failed after 980ms');
    expect(a).toBe(b);
  });

  it('⭐ 归一化把数字 / UUID / 引号串换成 #', () => {
    expect(normalizeForFingerprint('failed at 12:03:45')).toBe('failed at #');
    expect(normalizeForFingerprint('id 9f3ac1de-1234-1234-1234-1234567890ab')).toBe('id #');
    expect(normalizeForFingerprint('删除「我的年度总结」')).toBe('删除#');
    // ⭐ 数字**连单位**一起吃掉（否则 1200ms 与 980ms 会分成两个指纹）。
    expect(normalizeForFingerprint('failed after 1200ms')).toBe('failed after #');
  });

  it('⭐ 摘要只出哈希（不泄漏原文）', () => {
    const digest = messageDigest('Command plugin:dialog|confirm not allowed by ACL');
    expect(digest).not.toContain('ACL');
    expect(digest).toMatch(/^[0-9a-z]+$/);
  });

  it('⭐ 有栈时仍以**栈位置**为主（消息变了不换指纹）', () => {
    const stack = 'Error: boom\n    at doThing (/Users/alice/app/src/x.ts:12:3)';
    const a = computeFingerprint('E1', 'Error', stack, 'boom one');
    const b = computeFingerprint('E1', 'Error', stack, 'boom two');
    expect(a).toBe(b);
  });
});

/* ─────────────────── G3 —— 采集边界（隐私） ─────────────────── */

describe('G3 —— 操作位置只采**结构身份**，不采用户内容', () => {
  it('⭐ 点击记录的是元素身份，**不含按钮文案**', () => {
    installCrashContextTracker();
    const button = document.createElement('button');
    button.setAttribute('data-testid', 'task-delete-9f3ac1de1234');
    button.setAttribute('title', '删除');
    button.textContent = '删除任务「我的年度总结」';
    document.body.appendChild(button);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const ctx = getCrashContext();
    expect(ctx.lastAction?.tag).toBe('button');
    expect(ctx.lastAction?.testId).toBe('task-delete-*');
    // ⭐ 文案（可能含任务名）**不进报告**。
    expect(JSON.stringify(ctx)).not.toContain('年度总结');
    // ⭐ 只记「标签来源」，不记内容。
    expect(ctx.lastAction?.labelSource).toBe('title');
    button.remove();
  });

  it('⭐ 输入框里的按键**不记录**（用户在打字 ⇒ 隐私）', () => {
    installCrashContextTracker();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(getCrashContext().lastAction).toBeUndefined();
    input.remove();
  });

  it('⭐ 可打印字符的按键**不记录**（只有非文本键 / 快捷键才记）', () => {
    installCrashContextTracker();
    const div = document.createElement('div');
    document.body.appendChild(div);
    div.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    expect(getCrashContext().lastAction).toBeUndefined();
    div.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(getCrashContext().lastAction?.kind).toBe('keydown');
    div.remove();
  });

  it('⭐ 视图 / 路由 / origin 在快照里', () => {
    setCrashView('taskCenter');
    const ctx = getCrashContext();
    expect(ctx.view).toBe('taskCenter');
    expect(ctx.route).toContain('/');
    expect(ctx.origin).toBeTruthy();
  });

  it('⭐ bus 事件只记**类型**（不带 payload / topic）', () => {
    recordCrashBusEvent('session.turn_end');
    recordCrashBusEvent('session.turn_end');
    recordCrashBusEvent('dispatch.started');
    const ctx = getCrashContext();
    expect(ctx.busTypeCounts).toEqual({ 'session.turn_end': 2, 'dispatch.started': 1 });
  });

  it('⭐ console 的 warn / error 进「最近日志」（脱敏）', () => {
    installCrashContextTracker();
    console.warn('原生确认框不可用 /Users/alice/secret/path');
    const ctx = getCrashContext();
    expect(ctx.recentLogs?.[0]?.level).toBe('warn');
    expect(ctx.recentLogs?.[0]?.message).not.toContain('/Users/alice');
  });
});
